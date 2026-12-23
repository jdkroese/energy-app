// Critical flows against the real server: sign-in, session, sign-out, reset, setup, the main reads and
// writes, and the admin area. Behaviour here must not change when the hardening changes.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { PASSWORD, startServer, type TestServer } from '../test-support/server';

let s: TestServer;
before(async () => { s = await startServer({ env: { AUTH_DEBUG_SECRETS: '1' } }); });
after(() => s.stop());

const cookieOf = (r: Response) => (r.headers.get('set-cookie') ?? '').split(';')[0];
const body = (r: Response) => r.json() as Promise<Record<string, any>>;
const json = (cookie = '') => ({ 'content-type': 'application/json', ...(cookie ? { cookie } : {}) });
const post = (path: string, data: unknown, cookie = '') =>
  fetch(s.url + path, { method: 'POST', headers: json(cookie), body: JSON.stringify(data) });

test('health is public and everything else needs a session', async () => {
  assert.equal((await body(await s.call(null, 'GET', '/api/health'))).ok, true);
  assert.equal((await s.call(null, 'GET', '/api/settings/events-config')).status, 401);
});

test('sign in, read the session, sign out', async () => {
  const bad = await post('/api/auth/login', { email: 'user@example.test', password: 'wrong-password' });
  assert.equal(bad.status, 401);
  const ok = await post('/api/auth/login', { email: 'User@Example.test', password: PASSWORD });
  assert.equal(ok.status, 200);
  assert.equal((await body(ok)).user.role, 'user');
  const cookie = cookieOf(ok);
  assert.match(ok.headers.get('set-cookie') ?? '', /HttpOnly.*SameSite=Lax/i);
  const me = await fetch(`${s.url}/api/auth/me`, { headers: { cookie } });
  assert.equal((await body(me)).user.email, 'user@example.test');
  assert.equal((await post('/api/auth/logout', {}, cookie)).status, 200);
  assert.equal((await fetch(`${s.url}/api/auth/me`, { headers: { cookie } })).status, 401);
});

test('admin adds a member who sets a password through the setup link', async () => {
  const r = await s.call('admin', 'POST', '/api/auth/users', { email: 'new@example.test', name: 'New', role: 'user' });
  const { setupToken } = await body(r);
  const done = await post('/api/auth/setup', { token: setupToken, password: 'a new members password', name: 'New' });
  assert.equal(done.status, 200);
  assert.equal((await fetch(`${s.url}/api/auth/me`, { headers: { cookie: cookieOf(done) } })).status, 200);
});

test('recipes: create, read, update, delete', async () => {
  const made = await s.call('user', 'POST', '/api/kitchen/recipes', {
    title: 'Test soup', ingredients: [{ es: 'agua', name: 'water', qty: 1, unit: 'l' }], steps: [{ text: 'Boil.' }], photo: 'https://example.com/a.jpg',
  });
  assert.equal(made.status, 200);
  const { recipe } = await body(made);
  assert.equal((await s.call('user', 'GET', `/api/kitchen/recipes/${recipe.id}`)).status, 200);
  const up = await s.call('user', 'PUT', `/api/kitchen/recipes/${recipe.id}`, { ...recipe, title: 'Better soup' });
  assert.equal((await body(up)).recipe.title, 'Better soup');
  assert.equal((await s.call('user', 'DELETE', `/api/kitchen/recipes/${recipe.id}`)).status, 200);
});

test('admin writes: rooms, schedules, light scenes', async () => {
  assert.equal((await s.call('admin', 'POST', '/api/rooms', { name: 'Test room' })).status, 200);
  assert.equal((await s.call('admin', 'POST', '/api/lights/scenes', { name: 'Evening', members: [] })).status, 200);
  const sched = await s.call('admin', 'POST', '/api/schedules', { name: 'Morning', scope: { kind: 'unit', deviceId: 'd1' } });
  assert.equal(sched.status, 200);
});

test('household settings a member can change today still work', async () => {
  assert.equal((await s.call('user', 'PUT', '/api/settings/whatsapp', { number: '+31 600 000 000' })).status, 200);
  assert.equal((await s.call('user', 'PATCH', '/api/alerts/channels', { type: 'push', enabled: true })).status, 200);
  assert.equal((await s.call('user', 'PATCH', '/api/settings/events-config', { highLoadKw: 9 })).status, 200);
  assert.equal((await s.call('user', 'GET', '/api/scenarios')).status, 200);
});

// Last: a reset signs the account out everywhere.
test('password reset with the emailed link, once', async () => {
  assert.equal((await post('/api/auth/request-reset', { email: 'user@example.test' })).status, 200);
  assert.equal((await post('/api/auth/request-reset', { email: 'nobody@example.test' })).status, 200);
  await new Promise((r) => setTimeout(r, 200));
  const token = /reset link for user@example\.test: \S+token=(\S+)/.exec(s.log())?.[1] ?? '';
  assert.ok(token);
  const next = 'another long password';
  assert.equal((await post('/api/auth/reset', { token, password: 'short' })).status, 400);
  assert.equal((await post('/api/auth/reset', { token, password: next })).status, 200);
  assert.equal((await post('/api/auth/reset', { token, password: next })).status, 400);
  assert.equal((await post('/api/auth/login', { email: 'user@example.test', password: next })).status, 200);
});
