// OAuth 2.1 authorization server for the Claude "Home connector" (docs/56).
//
// Pure state logic over the persisted store (auth.oauth): dynamic client registration limited
// to the Claude redirect-URI allowlist, PKCE S256, single-use 60 s codes, 1 h access / 60 d
// rotating refresh tokens with reuse detection. Raw secrets are only ever returned to the
// caller; the store holds sha256 hashes (same rule as auth/tokens.ts). HTTP lives in routes.ts.

import { createHash, randomUUID } from 'node:crypto';
import * as store from '../store';
import type { OAuthClient, OAuthGrant } from '../store';
import { generateToken, safeEqualHex, sha256 } from '../auth/tokens';

export const SCOPES = ['home:read', 'lights:write', 'door:write'] as const;
export type Scope = (typeof SCOPES)[number];

/** Plain-words scope descriptions for the consent screen. */
export const SCOPE_INFO: Record<Scope, { label: string; description: string }> = {
  'home:read': { label: 'See your home', description: 'Solar, home use, battery, car charging, door and gate activity, and lights scene.' },
  'lights:write': { label: 'Switch the widget lights', description: 'Turn the one saved lights scene on or off.' },
  'door:write': { label: 'Open the front door, gates and garage', description: 'Lock or open the front door, and open or close the gates and garage. You can untick this.' },
};

/** Redirect URIs a client may register. Exact match only. */
export const REDIRECT_ALLOWLIST: readonly string[] = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];

export const CODE_TTL_MS = 60_000;
export const ACCESS_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000;
export const MAX_CLIENTS = 20;
const UNUSED_CLIENT_TTL_MS = 24 * 60 * 60 * 1000;
const UNUSED_CLIENT_GRACE_MS = 10 * 60 * 1000;
const MAX_USED_REFRESH = 5;

export class OAuthError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const oauth = () => store.get().auth.oauth;

export function isScope(s: string): s is Scope {
  return (SCOPES as readonly string[]).includes(s);
}

/** Parse a space-separated scope string; unknown scopes are dropped; empty = every scope. */
export function parseScopes(raw: unknown): Scope[] {
  const list = typeof raw === 'string' ? raw.split(/\s+/).filter(Boolean) : [];
  const known = [...new Set(list.filter(isScope))];
  return known.length ? known : [...SCOPES];
}

// ---- Dynamic client registration ------------------------------------------------------------

export function registerClient(meta: { client_name?: unknown; redirect_uris?: unknown }): OAuthClient {
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 5 || !uris.every((u) => typeof u === 'string')) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be a non-empty array of strings');
  }
  for (const u of uris as string[]) {
    if (!REDIRECT_ALLOWLIST.includes(u)) throw new OAuthError('invalid_redirect_uri', 'redirect_uri is not allowed');
  }
  const name =
    typeof meta.client_name === 'string' && meta.client_name.trim()
      ? meta.client_name.trim().replace(/[\u0000-\u001f]/g, '').slice(0, 60)
      : 'Claude';
  return store.update((s) => {
    const o = s.auth.oauth;
    const now = Date.now();
    // Prune registrations that never completed a consent.
    const used = new Set(o.grants.map((g) => g.clientId));
    o.clients = o.clients.filter((c) => used.has(c.id) || now - c.createdAt < UNUSED_CLIENT_TTL_MS);
    // Full: make room by dropping the oldest registration nobody approved (sign-in takes minutes).
    const spare = o.clients.length >= MAX_CLIENTS ? o.clients.findIndex((c) => !used.has(c.id) && now - c.createdAt > UNUSED_CLIENT_GRACE_MS) : -1;
    if (spare >= 0) o.clients.splice(spare, 1);
    if (o.clients.length >= MAX_CLIENTS) {
      throw new OAuthError('invalid_client_metadata', 'too many registered clients', 429);
    }
    const c: OAuthClient = { id: randomUUID(), name, redirectUris: [...(uris as string[])], createdAt: now };
    o.clients.push(c);
    return c;
  });
}

export function getClient(id: unknown): OAuthClient | null {
  if (typeof id !== 'string') return null;
  return oauth().clients.find((c) => c.id === id) ?? null;
}

// ---- Authorization request validation -------------------------------------------------------

export interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: Scope[];
  state: string | null;
  resource: string | null;
}

/**
 * Validate an authorize request. Errors thrown BEFORE a client + redirect_uri are trusted
 * must be shown to the user, never redirected (OAuthError.status 400 with no redirect).
 */
export function validateAuthorize(q: Record<string, unknown>, resourceUri: string): { client: OAuthClient; params: AuthorizeParams } {
  const client = getClient(q.client_id);
  if (!client) throw new OAuthError('invalid_client', 'Unknown client');
  const redirectUri = typeof q.redirect_uri === 'string' ? q.redirect_uri : '';
  if (!client.redirectUris.includes(redirectUri)) throw new OAuthError('invalid_request', 'redirect_uri does not match the registration');
  if (q.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'response_type must be code');
  const challenge = typeof q.code_challenge === 'string' ? q.code_challenge : '';
  if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    throw new OAuthError('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  }
  const resource = typeof q.resource === 'string' && q.resource ? q.resource : null;
  if (resource && resource !== resourceUri) throw new OAuthError('invalid_target', 'Unknown resource');
  const state = typeof q.state === 'string' ? q.state.slice(0, 512) : null;
  return {
    client,
    params: { clientId: client.id, redirectUri, codeChallenge: challenge, scopes: parseScopes(q.scope), state, resource },
  };
}

// ---- Codes ----------------------------------------------------------------------------------

/** Issue a single-use code; returns the RAW code. `scopes` is what the admin actually granted. */
export function issueCode(p: AuthorizeParams, userId: string, scopes: Scope[]): string {
  const raw = generateToken();
  const now = Date.now();
  store.update((s) => {
    const o = s.auth.oauth;
    o.codes = o.codes.filter((c) => c.expiresAt > now);
    o.grants = o.grants.filter((g) => g.refreshExpiresAt > now); // drop fully-expired grants
    o.codes.push({
      hash: sha256(raw),
      clientId: p.clientId,
      userId,
      redirectUri: p.redirectUri,
      codeChallenge: p.codeChallenge,
      scopes,
      expiresAt: now + CODE_TTL_MS,
    });
  });
  return raw;
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = createHash('sha256').update(verifier).digest('base64url');
  return safeEqualHex(Buffer.from(computed).toString('hex'), Buffer.from(challenge).toString('hex'));
}

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

function respond(access: string, refresh: string, scopes: string[]): TokenResponse {
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: scopes.join(' ') };
}

/** authorization_code grant. The code is consumed (deleted) on the FIRST attempt, valid or not. */
export function exchangeCode(a: { code: unknown; clientId: unknown; redirectUri: unknown; verifier: unknown }): TokenResponse {
  const client = getClient(a.clientId);
  if (!client) throw new OAuthError('invalid_client', 'Unknown client', 401);
  if (typeof a.code !== 'string' || !a.code) throw new OAuthError('invalid_request', 'code is required');
  const hash = sha256(a.code);
  const now = Date.now();
  const rec = store.update((s) => {
    const o = s.auth.oauth;
    const i = o.codes.findIndex((c) => safeEqualHex(c.hash, hash));
    if (i < 0) return null;
    return o.codes.splice(i, 1)[0];
  });
  if (!rec || rec.expiresAt <= now || rec.clientId !== client.id) throw new OAuthError('invalid_grant', 'Invalid or expired code');
  if (rec.redirectUri !== a.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri mismatch');
  if (typeof a.verifier !== 'string' || !pkceMatches(a.verifier, rec.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed');

  const access = generateToken();
  const refresh = generateToken();
  store.update((s) => {
    s.auth.oauth.grants.push({
      id: randomUUID(),
      clientId: client.id,
      userId: rec.userId,
      scopes: rec.scopes,
      createdAt: now,
      lastUsedAt: null,
      accessHash: sha256(access),
      accessExpiresAt: now + ACCESS_TTL_MS,
      refreshHash: sha256(refresh),
      refreshExpiresAt: now + REFRESH_TTL_MS,
      usedRefreshHashes: [],
    });
  });
  return respond(access, refresh, rec.scopes);
}

/** refresh_token grant: rotates the refresh token; reuse of an old one revokes the grant. */
export function refresh(a: { refreshToken: unknown; clientId: unknown }): TokenResponse {
  const client = getClient(a.clientId);
  if (!client) throw new OAuthError('invalid_client', 'Unknown client', 401);
  if (typeof a.refreshToken !== 'string' || !a.refreshToken) throw new OAuthError('invalid_request', 'refresh_token is required');
  const hash = sha256(a.refreshToken);
  const now = Date.now();
  const nextAccess = generateToken();
  const nextRefresh = generateToken();
  const out = store.update((s) => {
    const o = s.auth.oauth;
    const reused = o.grants.find((g) => g.usedRefreshHashes.some((h) => safeEqualHex(h, hash)));
    if (reused) {
      o.grants = o.grants.filter((g) => g.id !== reused.id); // reuse detected → kill the family
      return 'reuse' as const;
    }
    const g = o.grants.find((x) => safeEqualHex(x.refreshHash, hash));
    if (!g || g.clientId !== client.id || g.refreshExpiresAt <= now) return null;
    g.usedRefreshHashes = [g.refreshHash, ...g.usedRefreshHashes].slice(0, MAX_USED_REFRESH);
    g.accessHash = sha256(nextAccess);
    g.accessExpiresAt = now + ACCESS_TTL_MS;
    g.refreshHash = sha256(nextRefresh);
    g.refreshExpiresAt = now + REFRESH_TTL_MS;
    return g.scopes;
  });
  if (out === 'reuse') throw new OAuthError('invalid_grant', 'Refresh token was already used; the grant has been revoked');
  if (!out) throw new OAuthError('invalid_grant', 'Invalid or expired refresh token');
  return respond(nextAccess, nextRefresh, out);
}

// ---- Verification, revocation ---------------------------------------------------------------

export interface TokenInfo {
  grantId: string;
  clientId: string;
  clientName: string;
  userId: string;
  scopes: Scope[];
}

/** Resolve a bearer access token; null when unknown/expired. Stamps lastUsedAt (≤ 1 write/min). */
export function verifyAccessToken(raw: string | undefined): TokenInfo | null {
  if (!raw) return null;
  const hash = sha256(raw);
  const now = Date.now();
  const o = oauth();
  const g = o.grants.find((x) => x.accessExpiresAt > now && safeEqualHex(x.accessHash, hash));
  if (!g) return null;
  // A grant is only as good as the admin who gave it: once that user is removed or no longer an
  // admin, every token they granted stops working (only an admin can consent, docs/56).
  const owner = store.get().auth.users.find((u) => u.id === g.userId);
  if (!owner || owner.role !== 'admin') return null;
  if (!g.lastUsedAt || now - g.lastUsedAt > 60_000) {
    store.update((s) => {
      const live = s.auth.oauth.grants.find((x) => x.id === g.id);
      if (live) live.lastUsedAt = now;
    });
  }
  const client = o.clients.find((c) => c.id === g.clientId);
  return { grantId: g.id, clientId: g.clientId, clientName: client?.name ?? 'Claude', userId: g.userId, scopes: g.scopes.filter(isScope) };
}

/** RFC 7009: revoke the grant that owns this access OR refresh token. Always silent. */
export function revokeToken(raw: unknown): void {
  if (typeof raw !== 'string' || !raw) return;
  const hash = sha256(raw);
  store.update((s) => {
    const o = s.auth.oauth;
    o.grants = o.grants.filter(
      (g) => !(safeEqualHex(g.accessHash, hash) || safeEqualHex(g.refreshHash, hash) || g.usedRefreshHashes.some((h) => safeEqualHex(h, hash))),
    );
  });
}

export function revokeGrant(id: string): boolean {
  return store.update((s) => {
    const o = s.auth.oauth;
    const n = o.grants.length;
    o.grants = o.grants.filter((g) => g.id !== id);
    return o.grants.length < n;
  });
}

/** Connected apps for Settings (no secrets, no hashes). */
export function listConnectedApps(): { id: string; clientName: string; connectedAt: number; lastUsedAt: number | null; scopes: string[] }[] {
  const o = oauth();
  return o.grants.map((g: OAuthGrant) => ({
    id: g.id,
    clientName: o.clients.find((c) => c.id === g.clientId)?.name ?? 'Claude',
    connectedAt: g.createdAt,
    lastUsedAt: g.lastUsedAt,
    scopes: g.scopes,
  }));
}
