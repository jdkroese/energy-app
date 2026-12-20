// Run from apps/api with: node --import tsx --test src/oauth/service.test.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import * as store from '../store';
import { generateToken } from '../auth/tokens';
import {
  OAuthError,
  REDIRECT_ALLOWLIST,
  exchangeCode,
  issueCode,
  parseScopes,
  refresh,
  registerClient,
  revokeGrant,
  revokeToken,
  validateAuthorize,
  verifyAccessToken,
} from './service';

const dir = mkdtempSync(join(tmpdir(), 'energy-oauth-'));
process.env.STATE_FILE = join(dir, 'state.json');
after(() => rmSync(dir, { recursive: true, force: true }));

const RESOURCE = 'https://home.test/api/mcp';
const REDIRECT = REDIRECT_ALLOWLIST[0];

const user = (id: string, role: 'admin' | 'user') => ({
  id,
  email: `${id}@x.test`,
  name: id,
  role,
  passwordHash: null,
  twoFactor: { enabled: false, channel: 'email' as const },
  createdAt: 1,
});

beforeEach(() => {
  store.update((s) => {
    s.auth.oauth = store.defaultOAuth();
    s.auth.users = [user('u1', 'admin')];
  });
});

function pkce() {
  const verifier = generateToken(); // 43 url-safe chars
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function authorize(clientId: string, challenge: string, extra: Record<string, unknown> = {}) {
  return validateAuthorize(
    { client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', ...extra },
    RESOURCE,
  );
}

function fullFlow(scopes: ('home:read' | 'lights:write' | 'door:write')[] = ['home:read', 'lights:write', 'door:write']) {
  const client = registerClient({ client_name: 'Claude', redirect_uris: [REDIRECT] });
  const { verifier, challenge } = pkce();
  const { params } = authorize(client.id, challenge);
  const code = issueCode(params, 'u1', scopes);
  const tokens = exchangeCode({ code, clientId: client.id, redirectUri: REDIRECT, verifier });
  return { client, verifier, challenge, code, tokens };
}

const code = (e: unknown) => (e as OAuthError).code;

test('registration only accepts allowlisted redirect URIs', () => {
  for (const uri of REDIRECT_ALLOWLIST) assert.ok(registerClient({ redirect_uris: [uri] }).id);
  for (const bad of ['https://evil.example/cb', 'https://claude.ai/api/mcp/auth_callback/x', 'http://claude.ai/api/mcp/auth_callback', 'https://claude.ai.evil.com/api/mcp/auth_callback']) {
    assert.throws(() => registerClient({ redirect_uris: [bad] }), (e) => code(e) === 'invalid_redirect_uri');
  }
  assert.throws(() => registerClient({ redirect_uris: [REDIRECT, 'https://evil.example/cb'] }), (e) => code(e) === 'invalid_redirect_uri');
  assert.throws(() => registerClient({}), (e) => code(e) === 'invalid_redirect_uri');
});

test('client registrations are capped; unused ones are pruned after a day', () => {
  for (let i = 0; i < 20; i++) registerClient({ redirect_uris: [REDIRECT] });
  assert.throws(() => registerClient({ redirect_uris: [REDIRECT] }), (e) => code(e) === 'invalid_client_metadata');
  store.update((s) => {
    s.auth.oauth.clients.forEach((c) => (c.createdAt -= 25 * 3600_000));
  });
  assert.ok(registerClient({ redirect_uris: [REDIRECT] }).id);
});

test('authorize requires S256 PKCE, a registered redirect and a matching resource', () => {
  const c = registerClient({ redirect_uris: [REDIRECT] });
  const { challenge } = pkce();
  assert.throws(() => authorize(c.id, challenge, { code_challenge_method: 'plain' }), (e) => code(e) === 'invalid_request');
  assert.throws(() => authorize(c.id, 'short'), (e) => code(e) === 'invalid_request');
  assert.throws(() => authorize(c.id, challenge, { redirect_uri: REDIRECT_ALLOWLIST[1] }), (e) => code(e) === 'invalid_request');
  assert.throws(() => authorize(c.id, challenge, { response_type: 'token' }), (e) => code(e) === 'unsupported_response_type');
  assert.throws(() => authorize(c.id, challenge, { resource: 'https://other.example/mcp' }), (e) => code(e) === 'invalid_target');
  assert.throws(() => authorize('nope', challenge), (e) => code(e) === 'invalid_client');
  assert.equal(authorize(c.id, challenge, { resource: RESOURCE }).params.resource, RESOURCE);
});

test('scopes: unknown dropped, empty = all', () => {
  assert.deepEqual(parseScopes('home:read bogus'), ['home:read']);
  assert.deepEqual(parseScopes(undefined), ['home:read', 'lights:write', 'door:write']);
});

test('code exchange: PKCE verified, code single-use', () => {
  const { client, verifier, code: c, tokens } = fullFlow();
  assert.equal(tokens.token_type, 'Bearer');
  assert.equal(tokens.expires_in, 3600);
  assert.equal(verifyAccessToken(tokens.access_token)?.userId, 'u1');
  // replaying the same code fails (and the first success is not re-issuable)
  assert.throws(() => exchangeCode({ code: c, clientId: client.id, redirectUri: REDIRECT, verifier }), (e) => code(e) === 'invalid_grant');
});

test('code exchange: wrong verifier burns the code; wrong redirect / client fail', () => {
  const client = registerClient({ redirect_uris: [REDIRECT] });
  const other = registerClient({ redirect_uris: [REDIRECT] });
  const { verifier, challenge } = pkce();
  const { params } = authorize(client.id, challenge);
  const wrongVerifier = generateToken();
  let c = issueCode(params, 'u1', ['home:read']);
  assert.throws(() => exchangeCode({ code: c, clientId: client.id, redirectUri: REDIRECT, verifier: wrongVerifier }), (e) => code(e) === 'invalid_grant');
  assert.throws(() => exchangeCode({ code: c, clientId: client.id, redirectUri: REDIRECT, verifier }), (e) => code(e) === 'invalid_grant'); // burned
  c = issueCode(params, 'u1', ['home:read']);
  assert.throws(() => exchangeCode({ code: c, clientId: other.id, redirectUri: REDIRECT, verifier }), (e) => code(e) === 'invalid_grant');
  c = issueCode(params, 'u1', ['home:read']);
  assert.throws(() => exchangeCode({ code: c, clientId: client.id, redirectUri: REDIRECT_ALLOWLIST[1], verifier }), (e) => code(e) === 'invalid_grant');
});

test('code expires after 60 s', () => {
  const client = registerClient({ redirect_uris: [REDIRECT] });
  const { verifier, challenge } = pkce();
  const { params } = authorize(client.id, challenge);
  const c = issueCode(params, 'u1', ['home:read']);
  const rec = store.get().auth.oauth.codes[0];
  assert.ok(rec.expiresAt - Date.now() <= 60_000);
  store.update((s) => {
    s.auth.oauth.codes[0].expiresAt = Date.now() - 1;
  });
  assert.throws(() => exchangeCode({ code: c, clientId: client.id, redirectUri: REDIRECT, verifier }), (e) => code(e) === 'invalid_grant');
});

test('access token expires after 1 h; refresh lives 60 d', () => {
  const { tokens } = fullFlow();
  const g = store.get().auth.oauth.grants[0];
  assert.ok(Math.abs(g.accessExpiresAt - Date.now() - 3600_000) < 5_000);
  assert.ok(Math.abs(g.refreshExpiresAt - Date.now() - 60 * 86400_000) < 5_000);
  store.update((s) => {
    s.auth.oauth.grants[0].accessExpiresAt = Date.now() - 1;
  });
  assert.equal(verifyAccessToken(tokens.access_token), null);
});

test('refresh rotates both tokens; the old access token stops working', () => {
  const { client, tokens } = fullFlow();
  const next = refresh({ refreshToken: tokens.refresh_token, clientId: client.id });
  assert.notEqual(next.refresh_token, tokens.refresh_token);
  assert.equal(verifyAccessToken(tokens.access_token), null);
  assert.ok(verifyAccessToken(next.access_token));
  assert.equal(next.scope, 'home:read lights:write door:write');
});

test('reusing a rotated refresh token revokes the whole grant', () => {
  const { client, tokens } = fullFlow();
  const next = refresh({ refreshToken: tokens.refresh_token, clientId: client.id });
  assert.throws(() => refresh({ refreshToken: tokens.refresh_token, clientId: client.id }), (e) => code(e) === 'invalid_grant');
  assert.equal(store.get().auth.oauth.grants.length, 0);
  assert.equal(verifyAccessToken(next.access_token), null);
  assert.throws(() => refresh({ refreshToken: next.refresh_token, clientId: client.id }), (e) => code(e) === 'invalid_grant');
});

test('refresh is bound to its client and expires', () => {
  const { client, tokens } = fullFlow();
  const other = registerClient({ redirect_uris: [REDIRECT] });
  assert.throws(() => refresh({ refreshToken: tokens.refresh_token, clientId: other.id }), (e) => code(e) === 'invalid_grant');
  store.update((s) => {
    s.auth.oauth.grants[0].refreshExpiresAt = Date.now() - 1;
  });
  assert.throws(() => refresh({ refreshToken: tokens.refresh_token, clientId: client.id }), (e) => code(e) === 'invalid_grant');
});

test('revocation by access token, refresh token and grant id', () => {
  let f = fullFlow();
  revokeToken(f.tokens.access_token);
  assert.equal(verifyAccessToken(f.tokens.access_token), null);
  f = fullFlow();
  revokeToken(f.tokens.refresh_token);
  assert.equal(store.get().auth.oauth.grants.length, 0);
  f = fullFlow();
  assert.equal(revokeGrant(store.get().auth.oauth.grants[0].id), true);
  assert.equal(verifyAccessToken(f.tokens.access_token), null);
  revokeToken('garbage'); // never throws
});

test('only sha256 hashes are stored — no raw code or token reaches state.json', () => {
  const { tokens, code: c } = fullFlow();
  const onDisk = readFileSync(process.env.STATE_FILE as string, 'utf8');
  for (const raw of [tokens.access_token, tokens.refresh_token, c]) assert.equal(onDisk.includes(raw), false);
  const g = store.get().auth.oauth.grants[0];
  assert.equal(g.accessHash, createHash('sha256').update(tokens.access_token).digest('hex'));
});

test('verifyAccessToken carries scopes + client name', () => {
  const { tokens } = fullFlow(['home:read']);
  const info = verifyAccessToken(tokens.access_token);
  assert.deepEqual(info?.scopes, ['home:read']);
  assert.equal(info?.clientName, 'Claude');
  assert.equal(verifyAccessToken(undefined), null);
  assert.equal(verifyAccessToken('nope'), null);
});

test('tokens stop working once the granting user is demoted or removed', () => {
  const { tokens } = fullFlow();
  assert.ok(verifyAccessToken(tokens.access_token));
  store.update((s) => {
    s.auth.users = [user('u1', 'user')];
  });
  assert.equal(verifyAccessToken(tokens.access_token), null);
  store.update((s) => {
    s.auth.users = [];
  });
  assert.equal(verifyAccessToken(tokens.access_token), null);
});
