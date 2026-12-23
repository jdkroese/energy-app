// Access rules and request handling of the real server, checked as anonymous, wall tablet, member and admin.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PASSWORD, startServer, type Role, type TestServer } from '../test-support/server';

let s: TestServer;
before(async () => {
  s = await startServer({ env: { ANTHROPIC_API_KEY: 'test', OAUTH_ISSUER: 'https://home.example.test' } });
});
after(() => s.stop());

const status = async (role: Role | null, method: string, path: string, body?: unknown, headers?: Record<string, string>) =>
  (await s.call(role, method, path, body, headers)).status;
const body = (r: Response) => r.json() as Promise<Record<string, any>>;

/** Send the path exactly as written (fetch would normalise it). */
const rawStatus = (path: string, role: Role) =>
  new Promise<number>((ok, no) => {
    const u = new URL(s.url);
    request({ host: u.hostname, port: u.port, path, method: 'PUT', headers: { cookie: `sid=test-session-${role}`, 'content-type': 'application/json' } }, (r) => {
      r.resume();
      ok(r.statusCode ?? 0);
    }).on('error', no).end('{"reserve":5}');
  });

test('every /api route in the source needs a session, except the known public ones', async () => {
  const PUBLIC = [/^\/api\/health$/, /^\/api\/auth\//, /^\/api\/oauth\//, /^\/api\/mcp$/, /callback/, /webhook/, /^\/api\/media\/alarm/]; // the speakers fetch the alarm sound
  const src = readFileSync('src/index.ts', 'utf8');
  const routes = [...src.matchAll(/app\.(get|post|put|patch|delete)\(\s*"(\/api\/[^"]+)"/g)].map((m) => [m[1].toUpperCase(), m[2]]);
  assert.ok(routes.length > 100, `only ${routes.length} routes found`);
  const open: string[] = [];
  for (const [method, path] of routes) {
    if (PUBLIC.some((re) => re.test(path))) continue;
    const code = await status(null, method, path.replace(/:[A-Za-z]+/g, 'x'), method === 'GET' ? undefined : {});
    if (code !== 401) open.push(`${method} ${path} → ${code}`);
  }
  assert.deepEqual(open, []);
});

test('the wall tablet cannot change household settings, scenarios or read bills', async () => {
  const cases: [string, string, unknown?][] = [
    ['PUT', '/api/settings/whatsapp', { number: '+31 600 000 001' }],
    ['PATCH', '/api/alerts/channels', { type: 'push', enabled: true }],
    ['PATCH', '/api/settings/events-config', { highLoadKw: 9 }],
    ['PATCH', '/api/settings/voltage-monitor', {}],
    ['PUT', '/api/scenarios/balanced', { reserve: 5 }],
    ['POST', '/api/scenarios/balanced/apply', {}],
    ['GET', '/api/invoices'],
    ['GET', '/api/events/export'],
    ['POST', '/api/integrations/airzone/test', {}],
    ['POST', '/api/integrations/sungrow/test', {}],
    ['POST', '/api/integrations/rainbird/test', {}],
  ];
  for (const [m, p, b] of cases) assert.equal(await status('kiosk', m, p, b), 403, `${m} ${p}`);
});

test('admin routes refuse members and the wall tablet', async () => {
  for (const role of ['user', 'kiosk'] as const) {
    assert.equal(await status(role, 'POST', '/api/auth/users', { email: 'x@example.test', name: 'x', role: 'admin' }), 403);
    assert.equal(await status(role, 'POST', '/api/rooms', { name: 'x' }), 403);
    assert.equal(await status(role, 'POST', '/api/schedules', {}), 403);
  }
});

test('a member may re-check the saved connection but not probe another address', async () => {
  const probe = (host: string) => s.call('user', 'POST', '/api/integrations/airzone/test', { host });
  assert.equal((await probe('127.0.0.1:1')).status, 400);
  const rain = await s.call('user', 'POST', '/api/integrations/rainbird/test', { host: '127.0.0.1:1', password: 'x' });
  assert.equal(rain.status, 400);
  assert.equal(await status('user', 'POST', '/api/integrations/sungrow/test', { dongles: [{ ip: '127.0.0.1' }] }), 400);
  assert.equal(await status('admin', 'POST', '/api/integrations/airzone/test', { host: 'a/b?c' }), 400);
});

test('scenario edits keep only known, well-typed fields', async () => {
  assert.equal(await status('user', 'PUT', '/api/scenarios/balanced', { reserve: 'all', name: 'Balanced', extra: 1, weights: { save: 'x', self: 0.5 } }), 200);
  const { scenarios } = await body(await s.call('user', 'GET', '/api/scenarios'));
  const saved = (Array.isArray(scenarios) ? scenarios.find((x: any) => x.id === 'balanced') : scenarios.balanced) ?? {};
  assert.equal(typeof saved.reserve, 'number');
  assert.equal(saved.extra, undefined);
  assert.equal(saved.weights.self, 0.5);
  assert.equal(typeof saved.weights.save, 'number');
  assert.equal(await status('user', 'PUT', '/api/scenarios/has%20space', {}), 400);
});

test('names that would reach an object prototype are refused', async () => {
  for (const p of ['/api/scenarios/__proto__', '/api/scenarios/constructor', '/api/scenarios/%5F_proto__', '/api/scenarios/%']) {
    assert.equal(await rawStatus(p, 'user'), 400, p);
  }
  assert.equal(await status('user', 'POST', '/api/scenarios/toString/apply', {}), 502);
});

test('state changes sent from another site are refused', async () => {
  const send = (headers: Record<string, string>) => status('user', 'PATCH', '/api/alerts/channels', { type: 'push', enabled: true }, headers);
  assert.equal(await send({ 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await send({ 'sec-fetch-site': 'same-site' }), 403);
  assert.equal(await send({ origin: 'https://other.example' }), 403);
  assert.equal(await send({ origin: 'null' }), 403);
  assert.equal(await send({ 'sec-fetch-site': 'same-origin' }), 200);
  assert.equal(await send({ origin: 'https://home.example.test' }), 200);
  assert.equal(await send({}), 200);
});

test('responses carry protective headers and errors stay short', async () => {
  const r = await s.call(null, 'GET', '/api/health');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.deepEqual(Object.keys(await body(r)).sort(), ['ok', 'service', 'time']);
  assert.ok(Object.keys(await body(await s.call('user', 'GET', '/api/health'))).length > 3);

  const bad = await fetch(`${s.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(bad.status, 400);
  assert.deepEqual(await body(bad), { error: 'Bad request', code: 'BAD_INPUT' });
});

test('recipes only keep web addresses for photo and source', async () => {
  const r = await s.call('user', 'POST', '/api/kitchen/recipes', {
    title: 'T', ingredients: [{ es: 'agua', name: 'water', qty: 1, unit: 'l' }], steps: [{ text: 'Boil.' }],
    photo: 'javascript:alert(1)', sourceUrl: 'javascript:alert(1)',
  });
  const { recipe } = await body(r);
  assert.equal(recipe.photo, null);
  assert.equal(recipe.sourceUrl, undefined);
});

test('push subscriptions must point at a public https address', async () => {
  const sub = (endpoint: unknown) => status('user', 'POST', '/api/push/subscribe', { subscription: { endpoint, keys: { p256dh: 'a', auth: 'b' } } });
  assert.equal(await sub('http://8.8.8.8/x'), 400);
  assert.equal(await sub('https://127.0.0.1/x'), 400);
  assert.equal(await sub('https://192.168.1.138/x'), 400);
  assert.equal(await sub({ a: 1 }), 502);
  assert.equal(await sub('https://8.8.8.8/x'), 200);
});

test('invoice uploads: only a PDF is stored, wrong types are refused', async () => {
  const parsed = { facturaNum: 'T-1', warnings: [] };
  const save = (extra: object) => s.call('admin', 'POST', '/api/invoices', { parsed, ...extra });
  assert.equal((await save({ pdfBase64: Buffer.from('<html>').toString('base64') })).status, 200);
  assert.equal(await status('admin', 'GET', '/api/invoices/T-1/pdf'), 404);
  assert.equal((await save({ pdfBase64: Buffer.from('%PDF-1.4 x').toString('base64') })).status, 200);
  assert.equal(await status('user', 'GET', '/api/invoices/T-1/pdf'), 200);
  assert.equal((await save({ edits: 'x' })).status, 400);
});

test('only an admin-entered WhatsApp number may receive account messages', async () => {
  assert.equal(await status('admin', 'PUT', '/api/settings/whatsapp', { number: '+31 600 000 002' }), 200);
  assert.equal(s.state().channels.whatsapp.setByMember, undefined);
  const r = await s.call('user', 'PUT', '/api/settings/whatsapp', { number: '+31 600 000 003' });
  assert.equal(r.status, 200);
  assert.equal((await body(r)).channels.whatsapp.setByMember, undefined);
  assert.equal(s.state().channels.whatsapp.setByMember, true);
});

test('repeated wrong passwords stop being checked, also for unknown addresses', async () => {
  const login = (email: string, ip: string) =>
    fetch(`${s.url}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `1.2.3.4, ${ip}` }, body: JSON.stringify({ email, password: 'wrong-password' }),
    });
  for (let i = 0; i < 31; i++) assert.equal((await login(`nobody${i}@example.test`, '9.9.9.9')).status, 401);
  assert.match(s.log(), /sign-in throttled user=- ip=9\.9\.9\.9/);
  const other = await fetch(`${s.url}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '8.8.4.4' }, body: JSON.stringify({ email: 'admin@example.test', password: PASSWORD }),
  });
  assert.equal(other.status, 200);
});

test('guesses from one address do not lock the owner out elsewhere', async () => {
  const login = (ip: string, password: string) =>
    fetch(`${s.url}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ email: 'user@example.test', password }),
    });
  for (let i = 0; i < 6; i++) assert.equal((await login('7.7.7.7', 'wrong-password')).status, 401);
  assert.equal((await login('7.7.7.7', PASSWORD)).status, 401);
  assert.equal((await login('6.6.6.6', PASSWORD)).status, 200);
});

test('sign-in codes work only in the browser that passed the password, and strangers cannot use up the tries', async () => {
  const post = (path: string, data: object, headers: Record<string, string> = {}) =>
    fetch(`${s.url}/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) });
  const email = 'twostep@example.test';
  const first = await post('login', { email, password: PASSWORD });
  assert.equal((await body(first)).step, 'otp');
  const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0];
  const hash = s.state().auth.otps.find((o: any) => o.userId === 'u-twostep').codeHash;
  let code = '';
  for (let i = 0; i < 1_000_000 && !code; i++) {
    const c = String(i).padStart(6, '0');
    if (createHash('sha256').update(c).digest('hex') === hash) code = c;
  }
  assert.ok(code);
  for (let i = 0; i < 15; i++) assert.equal((await post('verify-otp', { email, code: '000000' }, { 'x-forwarded-for': '5.5.5.5' })).status, 401);
  assert.equal((await post('verify-otp', { email, code })).status, 401);
  assert.equal((await post('verify-otp', { email, code }, { cookie })).status, 200);
  assert.equal((await post('verify-otp', { email, code }, { cookie })).status, 401);
});

test('recipe text is bounded and a price on a regular item is only for display', async () => {
  const made = await body(await s.call('user', 'POST', '/api/kitchen/recipes', {
    title: 'long', tags: ['t'.repeat(500)], season: ['constructor', 'summer'], ingredients: [{ name: 'n'.repeat(5000), es: 'e'.repeat(5000), qty: 1, unit: 'g' }],
  }));
  assert.equal(made.recipe.ingredients[0].name.length, 200);
  assert.equal(made.recipe.tags[0].length, 60);
  assert.deepEqual(made.recipe.season, ['summer']);
  assert.equal(await status('kiosk', 'PUT', '/api/kitchen/plan', { date: new Date().toISOString().slice(0, 10), recipeId: 'http://'.repeat(14_000) }), 400);
  await s.call('user', 'PUT', '/api/kitchen/staples', { staples: [{ name: 'neg', productId: '22222', priceEur: -890, defaultQty: 1 }, { name: 'pos', productId: '33333', priceEur: 5, defaultQty: 1 }] });
  const { draft } = await body(await s.call('user', 'POST', '/api/kitchen/order/draft/from-plan', {}));
  for (const l of draft.lines) assert.equal(l.priceEur ?? null, null);
});

test('odd input on the public account routes is refused quietly', async () => {
  for (const path of ['login', 'verify-otp', 'request-reset', 'reset', 'setup']) {
    const odd = { toString: 1, valueOf: 1 };
    const code = await status(null, 'POST', `/api/auth/${path}`, { email: odd, password: odd, code: odd, token: odd });
    assert.ok(code < 500, `${path} → ${code}`);
  }
});

test('the server decides the price of an order line and covers the whole quantity', async () => {
  const line = { label: 'big', productId: '1111', source: 'regular', unit: 'count', qty: 100, priceEur: 0.01 };
  const { draft } = await body(await s.call('user', 'PUT', '/api/kitchen/order/draft', { lines: [line, { ...line, productId: '2222', priceEur: -5000 }] }));
  for (const l of draft.lines) assert.equal(l.priceEur ?? null, null);
  assert.equal(await status('user', 'POST', '/api/kitchen/order/fill-cart', {}), 400);
});

test('reading a week stores nothing and strange dates are refused', async () => {
  const day = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10);
  const { plan } = await body(await s.call('kiosk', 'GET', `/api/kitchen/plan?week=${day}`));
  assert.equal(plan.days.length, 7);
  assert.ok(!readFileSync(`${s.dir}/kitchen.json`, 'utf8').includes(plan.weekStart));
  assert.equal(await status('kiosk', 'GET', '/api/kitchen/plan?week=2025-99-99'), 400);
});

test('alert notes stay bounded and the tablet does not see contact details', async () => {
  assert.equal(await status('kiosk', 'POST', `/api/alerts/${'x'.repeat(300)}/ack`, {}), 400);
  const { channels } = await body(await s.call('kiosk', 'GET', '/api/settings'));
  assert.equal(channels.whatsapp.number, '');
  assert.equal(channels.email.address, '');
});

test('a deleted member no longer receives notifications', async () => {
  const made = await body(await s.call('admin', 'POST', '/api/auth/users', { email: 'gone@example.test', name: 'G', role: 'user' }));
  const setup = await fetch(`${s.url}/api/auth/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: made.setupToken, password: 'a long enough password', name: 'G' }),
  });
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0];
  const sub = { subscription: { endpoint: 'https://8.8.4.4/gone', keys: { p256dh: 'a', auth: 'b' } } };
  const r = await fetch(`${s.url}/api/push/subscribe`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(sub) });
  assert.equal(r.status, 200);
  const has = () => s.state().pushSubscriptions.some((x: any) => x.endpoint === 'https://8.8.4.4/gone');
  assert.ok(has());
  const id = s.state().auth.users.find((u: any) => u.email === 'gone@example.test').id;
  assert.equal(await status('admin', 'DELETE', `/api/auth/users/${id}`), 200);
  assert.ok(!has());
});

test('no reset link, code or address reaches the log', async () => {
  const ask = (email: string) => status(null, 'POST', '/api/auth/request-reset', { email });
  assert.equal(await ask('user@example.test'), 200);
  assert.equal(await ask('kiosk@local'), 200);
  await new Promise((r) => setTimeout(r, 300));
  assert.doesNotMatch(s.log(), /token=|@example\.test/);
  assert.equal(s.state().auth.resetTokens.filter((t: any) => t.userId === 'u-kiosk').length, 0);
});

test('AI routes are limited per person', async () => {
  let last = 0;
  for (let i = 0; i < 31; i++) last = await status('user', 'POST', '/api/kitchen/recipes/generate', {});
  assert.equal(last, 429);
  assert.notEqual(await status('admin', 'POST', '/api/kitchen/recipes/generate', {}), 429);
});

test('wrong types in admin settings are dropped and odd recipe numbers corrected', async () => {
  const { settings } = await body(await s.call('admin', 'PUT', '/api/devices/dev1/settings', { room: { a: 1 }, comfortCeilingC: 'x', comfortFloorC: 18, roomId: null }));
  assert.equal(settings.room, undefined);
  assert.equal(settings.comfortCeilingC, undefined);
  assert.equal(settings.comfortFloorC, 18);
  const made = await body(await s.call('user', 'POST', '/api/kitchen/recipes', { title: 'half', servingsBase: 0.3 }));
  assert.equal(made.recipe.servingsBase, 1);
});
