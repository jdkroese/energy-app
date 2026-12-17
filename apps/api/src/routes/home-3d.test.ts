// Run from apps/api with node --import tsx --test src/routes/home-3d.test.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { requireAuth } from '../auth/middleware';
import { createSession } from '../auth/sessions';
import { update } from '../store';
import { createHome3dRouter } from './home-3d';

test('3D Home private viewer', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'energy-home-3d-'));
  const original = process.env.STATE_FILE;
  process.env.STATE_FILE = join(dir, 'state.json');
  t.after(async () => {
    if (original === undefined) delete process.env.STATE_FILE;
    else process.env.STATE_FILE = original;
    await rm(dir, { recursive: true, force: true });
  });

  function login(role: 'admin' | 'user') {
    update((s) => {
      s.auth.users.push({
        id: role, email: role + '@example.test', name: role, role, passwordHash: null,
        twoFactor: { enabled: false, channel: 'email' }, createdAt: Date.now(),
      });
    });
    return 'sid=' + createSession(role, { ip: '127.0.0.1', ua: 'test' });
  }

  const admin = login('admin');
  const user = login('user');
  const bytes = Buffer.from('<html>Test viewer</html>');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const app = express();
  app.use(requireAuth);
  app.use('/api/home-3d', createHome3dRouter(digest));
  app.use('/pinned', createHome3dRouter());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = 'http://127.0.0.1:' + addr.port;
  const url = origin + '/api/home-3d';
  const get = (cookie: string) => fetch(url, { headers: { cookie } });
  const put = (cookie: string, body = bytes, headers = {}, target = url) =>
    fetch(target, { method: 'PUT', body, headers: { cookie, origin, 'content-type': 'application/octet-stream', ...headers } });

  await t.test('authentication, role and same-origin checks precede upload', async () => {
    assert.equal((await get('')).status, 401);
    assert.equal((await put('')).status, 401);
    assert.equal((await put(user)).status, 403);
    assert.equal((await put(admin, bytes, { origin: 'https://other.example' })).status, 403);
    assert.equal((await put(admin, bytes, { 'sec-fetch-site': 'same-site' })).status, 403);
    assert.equal((await get(user)).status, 404);
  });

  await t.test('only the specified binary and size are accepted', async () => {
    assert.equal((await put(admin, bytes, { 'content-type': 'text/html' })).status, 415);
    assert.equal((await put(admin, Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
    assert.equal((await put(admin, bytes, {}, origin + '/pinned')).status, 422);
    assert.equal((await get(user)).status, 404);
  });

  await t.test('the verified model is shared across sessions and survives rejected writes', async () => {
    assert.equal((await put(admin, bytes, { 'sec-fetch-site': 'same-origin' })).status, 204);
    assert.equal((await put(admin, Buffer.from('changed'))).status, 422);
    const res = await get(user);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
    await writeFile(join(dir, 'home-3d.bin'), 'corrupt');
    assert.equal((await get(admin)).status, 404);
  });
});
