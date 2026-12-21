// Run from apps/api with: node --import tsx --test src/mcp/mcp.test.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import express from 'express';
import * as store from '../store';
import { generateToken } from '../auth/tokens';
import { REDIRECT_ALLOWLIST, exchangeCode, issueCode, registerClient, validateAuthorize, type Scope, type TokenInfo } from '../oauth/service';
import { oauthRouter } from '../oauth/routes';
import { runFrontDoor, runGate, runLightsScene, type ActionDeps } from './actions';
import { buildHomeStatus, mapEntrances, type StatusSources } from './home-status';
import { mcpRouter } from './server';
import { guardedLockCommand } from '../routes/locks';

const dir = mkdtempSync(join(tmpdir(), 'energy-mcp-'));
process.env.STATE_FILE = join(dir, 'state.json');
after(() => rmSync(dir, { recursive: true, force: true }));

const REDIRECT = REDIRECT_ALLOWLIST[0];
const ALL: Scope[] = ['home:read', 'lights:write', 'door:write'];

function info(scopes: Scope[] = ALL, userId = 'admin1'): TokenInfo {
  return { grantId: 'g1', clientId: 'c1', clientName: 'Claude', userId, scopes };
}

function fakeDeps() {
  const calls: string[] = [];
  const gateResult: { ok?: boolean; error?: string } = { ok: true };
  const deps: ActionDeps = {
    applyScene: async (id, on) => void calls.push(`scene:${id}:${on}`),
    lockCommand: async (id, action, user, by) => void calls.push(`lock:${id}:${action}:${user.role}:${by.source}`),
    lightsBlock: async () => ({ scene: 'Garden', on: true }),
    doorBlock: async () => ({ name: 'Front Door', state: 'locked' }),
    gateCommand: async (id, actor) => {
      calls.push(`gate:${id}:${actor}`);
      return gateResult;
    },
    gates: () => [
      { id: 'g-bottom', name: 'Bottom gate' },
      { id: 'g-garage', name: 'Garage' },
    ],
  };
  return { deps, calls, gateResult };
}

beforeEach(() => {
  store.update((s) => {
    s.auth.oauth = store.defaultOAuth();
    s.auth.users = [
      { id: 'admin1', email: 'a@x.test', name: 'Admin', role: 'admin', passwordHash: null, twoFactor: { enabled: false, channel: 'email' }, createdAt: 1 },
      { id: 'user1', email: 'u@x.test', name: 'User', role: 'user', passwordHash: null, twoFactor: { enabled: false, channel: 'email' }, createdAt: 1 },
    ];
    s.lightScenes = [{ id: 'sc1', name: 'Garden', favorite: true, members: [{ lightId: 'l1', on: true }] }];
    s.integrations = { intesis: null, loqed: { locks: [{ id: 'loqed-1', name: 'Front Door', host: '10.0.0.1', mac: 'aa' }] } } as never;
  });
});

// ---- write-tool gating -------------------------------------------------------------------------

test('lights_scene: scope missing → refused, device untouched', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runLightsScene(info(['home:read']), { on: true }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /lights:write/);
  assert.deepEqual(calls, []);
});

test('lights_scene: applies the widget scene on and off', async () => {
  const { deps, calls } = fakeDeps();
  assert.equal((await runLightsScene(info(), { on: true }, deps)).ok, true);
  assert.equal((await runLightsScene(info(), { on: false }, deps)).ok, true);
  assert.deepEqual(calls, ['scene:sc1:true', 'scene:sc1:false']);
});

test('lights_scene: no scene configured → refused', async () => {
  store.update((s) => void (s.lightScenes = []));
  const { deps, calls } = fakeDeps();
  const r = await runLightsScene(info(), { on: true }, deps);
  assert.equal(r.ok, false);
  assert.deepEqual(calls, []);
});

test('front_door: scope missing → refused', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runFrontDoor(info(['home:read', 'lights:write']), { action: 'open' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /door:write/);
  assert.deepEqual(calls, []);
});

test('front_door: Settings switch off → refused', async () => {
  store.update((s) => void (s.auth.oauth.widget.doorEnabled = false));
  const { deps, calls } = fakeDeps();
  const r = await runFrontDoor(info(), { action: 'lock' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /switched off/);
  assert.deepEqual(calls, []);
});

test('front_door: non-admin token → refused (even lock)', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runFrontDoor(info(ALL, 'user1'), { action: 'open' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /admin/);
  assert.deepEqual(calls, []);
});

test('front_door: no front lock configured → refused (no guessing another lock)', async () => {
  store.update((s) => void ((s.integrations as { loqed: { locks: { name: string }[] } }).loqed.locks[0].name = 'Gym Garage'));
  const { deps, calls } = fakeDeps();
  const r = await runFrontDoor(info(), { action: 'open' }, deps);
  assert.equal(r.ok, false);
  assert.deepEqual(calls, []);
});

test('front_door: admin + scope + switch on → one command via the shared guard', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runFrontDoor(info(), { action: 'open' }, deps);
  assert.equal(r.ok, true);
  assert.deepEqual(calls, ['lock:loqed-1:open:admin:claude-connector']);
  assert.deepEqual(r.data?.door, { name: 'Front Door', state: 'locked' });
});

test('front_door: a failing lock surfaces as a refusal', async () => {
  const { deps } = fakeDeps();
  deps.lockCommand = async () => {
    throw new Error('bridge key rejected');
  };
  const r = await runFrontDoor(info(), { action: 'lock' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /bridge key rejected/);
});

// ---- gate --------------------------------------------------------------------------------------

test('gate: scope missing → refused, nothing sent', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runGate(info(['home:read', 'lights:write']), { gate: 'Garage' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /door:write/);
  assert.deepEqual(calls, []);
});

test('gate: Settings switch off → refused', async () => {
  store.update((s) => void (s.auth.oauth.widget.doorEnabled = false));
  const { deps, calls } = fakeDeps();
  const r = await runGate(info(), { gate: 'Garage' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /switched off/);
  assert.deepEqual(calls, []);
});

test('gate: non-admin token → refused', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runGate(info(ALL, 'user1'), { gate: 'Garage' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /admin/);
  assert.deepEqual(calls, []);
});

test('gate: unknown gate → refused, nothing sent', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runGate(info(), { gate: 'Moat' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /Moat/);
  assert.deepEqual(calls, []);
});

test('gate: matches by id or by trimmed case-insensitive name; actor carries the client', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runGate(info(), { gate: '  bottom GATE ' }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.message, 'Bottom gate: command sent.');
  assert.deepEqual(r.data?.gate, { id: 'g-bottom', name: 'Bottom gate' });
  assert.equal((await runGate(info(), { gate: 'g-garage' }, deps)).ok, true);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^gate:g-bottom:Admin via Claude connector \(Claude\)$/);
  assert.match(calls[1], /^gate:g-garage:/);
});

test('gate: an error from the 1Control request comes back as a refusal', async () => {
  const { deps, gateResult } = fakeDeps();
  gateResult.ok = undefined;
  gateResult.error = 'Wait 15 seconds between commands.';
  const r = await runGate(info(), { gate: 'Garage' }, deps);
  assert.equal(r.ok, false);
  assert.match(r.message, /Wait 15 seconds/);
});

test('home_status: entrances map last 0 → null and empty outcome → null', () => {
  const out = mapEntrances([
    { id: 'a', name: 'Top gate', last: 0, outcome: '' },
    { id: 'b', name: 'Garage', last: Date.UTC(2026, 11, 21, 8, 0, 0), outcome: 'Command accepted' },
  ]);
  assert.deepEqual(out, [
    { id: 'a', name: 'Top gate', last: null, outcome: null },
    { id: 'b', name: 'Garage', last: '2026-12-21T08:00:00.000Z', outcome: 'Command accepted' },
  ]);
});

// ---- home_status ------------------------------------------------------------------------------

test('home_status: every source offline → nulls, never a throw', async () => {
  const boom = () => Promise.reject(new Error('offline'));
  const s = await buildHomeStatus({ live: boom, car: boom, door: boom, lights: boom, entrances: boom, todayActual: boom, solarForecast: boom } as StatusSources);
  assert.equal(s.verdict, null);
  assert.equal(s.solarKw, null);
  assert.equal(s.homeKw, null);
  assert.equal(s.gridKw, null);
  assert.deepEqual(s.battery, { pct: null, kw: null });
  assert.equal(s.car, null);
  assert.equal(s.door, null);
  assert.deepEqual(s.lights, { scene: null, on: null });
  assert.deepEqual(s.entrances, []);
  assert.deepEqual(s.today, { solar: null, home: null, solarForecast: null });
  assert.ok(!Number.isNaN(Date.parse(s.at)));
});

test('home_status: shape, sign conventions, capacity-weighted battery', async () => {
  const ok = (v: unknown) => () => Promise.resolve(v);
  const src = {
    live: ok({
      solar: { kw: 8.44 }, home: { kw: 1.6 }, grid: { kw: 1.2, dir: 'exporting' },
      sonnen: { soc: 50, kw: 0.9, dir: 'charging' }, tesla: { soc: 90, kw: 1.0, dir: 'charging' },
    }),
    car: ok({ kw: 3.7, state: 'charging', solarOnly: true }),
    door: ok({ name: 'Front Door', state: 'locked' }),
    lights: ok({ scene: 'Garden', on: false }),
    entrances: ok([{ id: 'g-bottom', name: 'Bottom gate', last: null, outcome: null }]),
    todayActual: ok({ solar: new Array(24).fill(1), home: new Array(24).fill(0.5) }),
    solarForecast: ok(new Array(24).fill(2)),
  } as StatusSources;
  const s = await buildHomeStatus(src);
  assert.equal(s.solarKw, 8.4);
  assert.equal(s.gridKw, -1.2); // negative = export
  assert.equal(s.battery.kw, 1.9); // positive = charging
  assert.equal(s.battery.pct, Math.round((50 * 9.2 + 90 * 27) / (9.2 + 27)));
  assert.equal(s.verdict, 'Exporting');
  assert.equal(s.today.solar?.length, 24);
  assert.ok(JSON.stringify(s).length < 16 * 1024);
});

test('home_status: one battery offline → the other alone; discharging = Battery-powered', async () => {
  const ok = (v: unknown) => () => Promise.resolve(v);
  const s = await buildHomeStatus({
    live: ok({ solar: { kw: 0 }, home: { kw: 2 }, grid: { kw: 0, dir: 'idle' }, sonnen: { soc: 0, kw: 0, dir: 'idle', offline: true }, tesla: { soc: 40, kw: 2, dir: 'discharging' } }),
    car: ok(null), door: ok(null), lights: ok({ scene: null, on: null }), entrances: ok([]), todayActual: ok(null), solarForecast: ok(null),
  } as StatusSources);
  assert.deepEqual(s.battery, { pct: 40, kw: -2 });
  assert.equal(s.verdict, 'Battery-powered');
});

// ---- HTTP: 401 shape, protocol, tools ----------------------------------------------------------

async function serve() {
  const { deps, calls } = fakeDeps();
  const app = express();
  app.use(express.json());
  app.use(oauthRouter());
  app.use(mcpRouter(deps, async () => ({ at: 'now', solarKw: null })));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, calls, close: () => server.close() };
}

function bearerFor(scopes: Scope[]): string {
  const client = registerClient({ redirect_uris: [REDIRECT] });
  const verifier = generateToken();
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const { params } = validateAuthorize(
    { client_id: client.id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256' },
    'https://home.hirobo.nl/api/mcp',
  );
  const code = issueCode(params, 'admin1', scopes);
  return exchangeCode({ code, clientId: client.id, redirectUri: REDIRECT, verifier }).access_token;
}

const rpc = (id: number, method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const hdr = (token?: string) => ({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

test('MCP endpoint: no / bad token → 401 + WWW-Authenticate with resource_metadata', async () => {
  const s = await serve();
  try {
    for (const method of ['GET', 'POST']) {
      const r = await fetch(`${s.base}/api/mcp`, { method, headers: hdr(), body: method === 'POST' ? rpc(1, 'tools/list') : undefined });
      assert.equal(r.status, 401);
      assert.equal(r.headers.get('www-authenticate'), 'Bearer resource_metadata="https://home.hirobo.nl/.well-known/oauth-protected-resource/api/mcp"');
    }
    const bad = await fetch(`${s.base}/api/mcp`, { method: 'POST', headers: hdr('nope'), body: rpc(1, 'tools/list') });
    assert.equal(bad.status, 401);
    assert.match(bad.headers.get('www-authenticate') ?? '', /error="invalid_token"/);
  } finally {
    s.close();
  }
});

test('MCP endpoint: initialize, tools/list (annotations), tools/call, GET → 405', async () => {
  const s = await serve();
  try {
    const t = bearerFor(ALL);
    const init = await fetch(`${s.base}/api/mcp`, {
      method: 'POST',
      headers: hdr(t),
      body: rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } }),
    });
    assert.equal(init.status, 200);
    assert.equal(((await init.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name, 'home');

    const list = (await (await fetch(`${s.base}/api/mcp`, { method: 'POST', headers: hdr(t), body: rpc(2, 'tools/list') })).json()) as {
      result: { tools: { name: string; annotations: Record<string, boolean> }[] };
    };
    const by = Object.fromEntries(list.result.tools.map((x) => [x.name, x.annotations]));
    assert.deepEqual(Object.keys(by).sort(), ['front_door', 'gate', 'home_status', 'lights_scene']);
    assert.equal(by.home_status.readOnlyHint, true);
    assert.equal(by.lights_scene.readOnlyHint, false);
    assert.equal(by.lights_scene.destructiveHint, false); // plain write → one tap
    assert.equal(by.lights_scene.idempotentHint, true);
    assert.equal(by.front_door.destructiveHint, true);
    assert.equal(by.gate.destructiveHint, true);
    assert.equal(by.gate.readOnlyHint, undefined);

    const call = (await (
      await fetch(`${s.base}/api/mcp`, { method: 'POST', headers: hdr(t), body: rpc(3, 'tools/call', { name: 'home_status', arguments: {} }) })
    ).json()) as { result: { structuredContent: { at: string } } };
    assert.equal(call.result.structuredContent.at, 'now');

    const get = await fetch(`${s.base}/api/mcp`, { headers: hdr(t) });
    assert.equal(get.status, 405);
  } finally {
    s.close();
  }
});

test('MCP tools/call: write tools over HTTP honour scopes and the write rate limit', async () => {
  const s = await serve();
  try {
    const readOnly = bearerFor(['home:read']);
    const r = (await (
      await fetch(`${s.base}/api/mcp`, { method: 'POST', headers: hdr(readOnly), body: rpc(1, 'tools/call', { name: 'front_door', arguments: { action: 'open' } }) })
    ).json()) as { result: { isError?: boolean; structuredContent: { message: string } } };
    assert.equal(r.result.isError, true);
    assert.match(r.result.structuredContent.message, /door:write/);
    assert.deepEqual(s.calls, []);

    const full = bearerFor(ALL);
    let limited = 0;
    for (let i = 0; i < 12; i++) {
      const j = (await (
        await fetch(`${s.base}/api/mcp`, { method: 'POST', headers: hdr(full), body: rpc(10 + i, 'tools/call', { name: 'lights_scene', arguments: { on: true } }) })
      ).json()) as { result: { structuredContent: { message: string } } };
      if (/Too many/.test(j.result.structuredContent.message)) limited++;
    }
    assert.equal(limited, 2); // 10 per minute per token
  } finally {
    s.close();
  }
});

test('OAuth HTTP: discovery docs, registration allowlist, authorize redirects, token endpoint', async () => {
  const s = await serve();
  try {
    const as = (await (await fetch(`${s.base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    assert.equal(as.issuer, 'https://home.hirobo.nl');
    assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp', '/api/.well-known/oauth-authorization-server']) {
      assert.equal((await fetch(`${s.base}${p}`)).status, 200, p);
    }
    const prm = (await (await fetch(`${s.base}/.well-known/oauth-protected-resource/api/mcp`)).json()) as Record<string, unknown>;
    assert.equal(prm.resource, 'https://home.hirobo.nl/api/mcp');

    const bad = await fetch(`${s.base}/api/oauth/register`, { method: 'POST', headers: hdr(), body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }) });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: string }).error, 'invalid_redirect_uri');
    const good = await fetch(`${s.base}/api/oauth/register`, { method: 'POST', headers: hdr(), body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }) });
    assert.equal(good.status, 201);
    const clientId = ((await good.json()) as { client_id: string }).client_id;

    const challenge = createHash('sha256').update(generateToken()).digest('base64url');
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' });
    const noSession = await fetch(`${s.base}/api/oauth/authorize?${q}`, { redirect: 'manual' });
    assert.equal(noSession.status, 302);
    const loc = noSession.headers.get('location') ?? '';
    assert.ok(loc.startsWith('/login?next='));
    assert.match(decodeURIComponent(loc), /\/oauth\/consent\?client_id=/);

    const badRedirect = await fetch(`${s.base}/api/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: 'https://evil.example/cb', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256' })}`, { redirect: 'manual' });
    assert.equal(badRedirect.status, 400); // never redirected to an unregistered URI

    const badPkce = await fetch(`${s.base}/api/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'plain', state: 's1' })}`, { redirect: 'manual' });
    assert.equal(badPkce.status, 302);
    assert.match(badPkce.headers.get('location') ?? '', /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?error=invalid_request/);

    const tok = await fetch(`${s.base}/api/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=authorization_code&code=bad&client_id=' + clientId });
    assert.equal(tok.status, 400);
    assert.equal(((await tok.json()) as { error: string }).error, 'invalid_grant');

    // consent + settings endpoints need an admin session
    assert.equal((await fetch(`${s.base}/api/oauth/consent?${q}`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/settings/iphone-widget`)).status, 401);
  } finally {
    s.close();
  }
});

test('shared lock guard: non-admin cannot open, admin needs confirm:true', async () => {
  const user = { id: 'user1', email: 'u@x.test', name: 'User', role: 'user' };
  const admin = { id: 'admin1', email: 'a@x.test', name: 'Admin', role: 'admin' };
  await assert.rejects(guardedLockCommand('loqed-1', 'open', true, user), /admin-only/);
  await assert.rejects(guardedLockCommand('loqed-1', 'unlock', true, user), /admin-only/);
  await assert.rejects(guardedLockCommand('loqed-1', 'open', false, admin), /confirm/);
  await assert.rejects(guardedLockCommand('nope', 'open', true, admin), /Unknown lock/);
});
