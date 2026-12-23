// Small shared protections, without a server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request } from 'express';
import { clientIp, jsonReviver, safeMessage } from './http';
import { publicFetch } from '../kitchen/ssrf';
import { assertStrongPassword, verifyPassword as verify } from '../auth/password';
import { rateLimited, resetLimit } from '../auth/ratelimit';

const req = (peer: string, headers: Record<string, string>) => ({ socket: { remoteAddress: peer }, headers }) as unknown as Request;

test('client address: forwarding headers count only behind the local proxy', () => {
  assert.equal(clientIp(req('203.0.113.9', { 'x-forwarded-for': '1.1.1.1' })), '203.0.113.9');
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' })), '203.0.113.9');
  assert.equal(clientIp(req('::1', { 'x-forwarded-for': '1.1.1.1, 127.0.0.1', 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  assert.equal(clientIp(req('::ffff:127.0.0.1', { 'x-forwarded-for': '192.168.1.5', 'cf-connecting-ip': '1.1.1.1' })), '192.168.1.5');
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': 'junk' })), '127.0.0.1');
});

test('JSON bodies cannot carry a prototype', () => {
  const o = JSON.parse('{"a":1,"__proto__":{"role":"admin"}}', jsonReviver);
  assert.deepEqual(Object.keys(o), ['a']);
  assert.equal(o.role, undefined);
});

test('error text loses query strings', () => {
  assert.equal(safeMessage(new Error('GET https://api.example.com/v1?key=abc failed')), 'GET https://api.example.com/v1 failed');
});

test('outbound fetch refuses a name that resolves to this machine, at connection time', async () => {
  const srv = createServer((_q, r) => r.end('inside')).listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  const { port } = srv.address() as AddressInfo;
  await assert.rejects(publicFetch(`http://localhost:${port}/`), /private address/);
  srv.close();
});

test('passwords: no account and oversized input both fail', async () => {
  assert.equal(await verify('anything at all', null), false);
  assert.equal(await verify('no such account', null), false);
  assert.throws(() => assertStrongPassword('x'.repeat(2000)));
});

test('rate limit counts, and a reset clears it', () => {
  assert.equal(rateLimited('t', 1, 1000), false);
  assert.equal(rateLimited('t', 1, 1000), true);
  resetLimit('t');
  assert.equal(rateLimited('t', 1, 1000), false);
});
