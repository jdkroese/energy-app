// HTTP surface of the Home connector's OAuth 2.1 server (docs/56): discovery documents, dynamic
// client registration, authorize → consent (SPA) → token, revoke, plus the Settings → "iPhone
// widget" card endpoints. State logic lives in ./service.ts.
//
// Mounted BEFORE the global requireAuth: the protocol endpoints are public by design; the
// consent + settings endpoints apply the session middleware themselves (admin only).

import { limitAddress } from '../security/http';
import express, { Router } from 'express';
import type { Request, Response } from 'express';
import { config } from '../config';
import * as store from '../store';
import { logEvent } from '../events';
import { clientIp, requireAdmin } from '../auth/middleware';
import { rateLimited } from '../auth/ratelimit';
import { readCookie, SID } from '../auth/cookies';
import { validateSession } from '../auth/sessions';
import { widgetGates, widgetScene } from '../mcp/widget';
import * as loqed from '../connectors/loqed';
import {
  OAuthError,
  SCOPES,
  SCOPE_INFO,
  exchangeCode,
  getClient,
  issueCode,
  isScope,
  listConnectedApps,
  refresh,
  registerClient,
  revokeGrant,
  revokeToken,
  validateAuthorize,
  type Scope,
} from './service';

const issuer = (): string => config.oauth.issuer;
const resourceUri = (): string => `${issuer()}/api/mcp`;

export function authServerMetadata() {
  const i = issuer();
  return {
    issuer: i,
    authorization_endpoint: `${i}/api/oauth/authorize`,
    token_endpoint: `${i}/api/oauth/token`,
    registration_endpoint: `${i}/api/oauth/register`,
    revocation_endpoint: `${i}/api/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...SCOPES],
  };
}

export function protectedResourceMetadata() {
  return {
    resource: resourceUri(),
    authorization_servers: [issuer()],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Home',
  };
}

function oauthJson(res: Response, status: number, body: unknown): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.status(status).json(body);
}

function sendError(res: Response, e: unknown): void {
  if (e instanceof OAuthError) {
    oauthJson(res, e.status, { error: e.code, error_description: e.message });
    return;
  }
  console.error('[oauth] unexpected:', (e as Error).message);
  oauthJson(res, 500, { error: 'server_error' });
}

/** The consent screen URL carrying the (already validated) authorize query. */
function consentPath(q: Record<string, unknown>): string {
  const keep = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'scope', 'state', 'resource'];
  const p = new URLSearchParams();
  for (const k of keep) if (typeof q[k] === 'string') p.set(k, q[k] as string);
  return `/oauth/consent?${p.toString()}`;
}

function redirectWith(redirectUri: string, params: Record<string, string | null>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  return u.toString();
}

export function oauthRouter(): Router {
  const r = Router();

  // ---- discovery ----
  const cors = (res: Response) => res.setHeader('Access-Control-Allow-Origin', '*');
  for (const base of ['/.well-known', '/api/.well-known']) {
    r.get([`${base}/oauth-authorization-server`, `${base}/oauth-authorization-server/api/mcp`], (_req, res) => {
      cors(res);
      res.json(authServerMetadata());
    });
    r.get([`${base}/oauth-protected-resource`, `${base}/oauth-protected-resource/api/mcp`], (_req, res) => {
      cors(res);
      res.json(protectedResourceMetadata());
    });
  }

  // ---- dynamic client registration (redirect-URI allowlist) ----
  r.post('/api/oauth/register', (req: Request, res: Response) => {
    if (rateLimited(`oauth-register:${limitAddress(clientIp(req))}`, 10, 60 * 60 * 1000)) {
      return oauthJson(res, 429, { error: 'temporarily_unavailable', error_description: 'Too many registrations' });
    }
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const c = registerClient(body);
      oauthJson(res, 201, {
        client_id: c.id,
        client_name: c.name,
        redirect_uris: c.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        client_id_issued_at: Math.floor(c.createdAt / 1000),
      });
    } catch (e) {
      sendError(res, e);
    }
  });

  // ---- authorize: validate, then login → consent screen ----
  r.get('/api/oauth/authorize', (req: Request, res: Response) => {
    const q = req.query as Record<string, unknown>;
    let ok;
    try {
      ok = validateAuthorize(q, resourceUri());
    } catch (e) {
      // Once client + redirect_uri are trusted, protocol errors go back to the client.
      const c = getClient(q.client_id);
      const ru = typeof q.redirect_uri === 'string' ? q.redirect_uri : '';
      if (e instanceof OAuthError && c && c.redirectUris.includes(ru) && e.code !== 'invalid_client') {
        return res.redirect(302, redirectWith(ru, { error: e.code, error_description: e.message, state: typeof q.state === 'string' ? q.state : null }));
      }
      return sendError(res, e);
    }
    void ok;
    const target = consentPath(q);
    const signedIn = validateSession(readCookie(req, SID));
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, signedIn ? target : `/login?next=${encodeURIComponent(target)}`);
  });

  // ---- consent screen data + decision (admin session) ----
  r.get('/api/oauth/consent', requireAdmin, (req: Request, res: Response) => {
    try {
      const { client, params } = validateAuthorize(req.query as Record<string, unknown>, resourceUri());
      oauthJson(res, 200, {
        client: { name: client.name, redirectHost: new URL(params.redirectUri).host },
        scopes: params.scopes.map((id) => ({ id, ...SCOPE_INFO[id], optional: id === 'door:write' })),
        user: { name: req.user?.name ?? '', email: req.user?.email ?? '' },
      });
    } catch (e) {
      sendError(res, e);
    }
  });

  r.post('/api/oauth/consent', requireAdmin, (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { client, params } = validateAuthorize(body, resourceUri());
      const user = req.user!;
      if (body.approve !== true) {
        logEvent({
          class: 'action',
          category: 'security',
          summary: `Claude connector "${client.name}" denied`,
          trigger: { source: 'user', detail: user.name || user.email },
          ok: true,
        });
        return oauthJson(res, 200, { redirect: redirectWith(params.redirectUri, { error: 'access_denied', state: params.state }) });
      }
      // home:read + lights:write are required for the connector to work; the door is optional.
      const picked = Array.isArray(body.scopes) ? (body.scopes as unknown[]).filter((s): s is Scope => typeof s === 'string' && isScope(s)) : [...SCOPES];
      const granted = params.scopes.filter((s) => s !== 'door:write' || picked.includes(s));
      const code = issueCode(params, user.id, granted);
      logEvent({
        class: 'action',
        category: 'security',
        summary: `Claude connector "${client.name}" connected`,
        trigger: { source: 'user', detail: user.name || user.email },
        ok: true,
        data: { scopes: granted },
      });
      oauthJson(res, 200, { redirect: redirectWith(params.redirectUri, { code, state: params.state }) });
    } catch (e) {
      sendError(res, e);
    }
  });

  // ---- token + revoke ----
  const form = express.urlencoded({ extended: false, limit: '16kb' });
  r.post('/api/oauth/token', form, (req: Request, res: Response) => {
    if (rateLimited(`oauth-token:${limitAddress(clientIp(req))}`, 30, 60_000)) {
      return oauthJson(res, 429, { error: 'temporarily_unavailable', error_description: 'Too many token requests' });
    }
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (b.grant_type === 'authorization_code') {
        return oauthJson(res, 200, exchangeCode({ code: b.code, clientId: b.client_id, redirectUri: b.redirect_uri, verifier: b.code_verifier }));
      }
      if (b.grant_type === 'refresh_token') {
        return oauthJson(res, 200, refresh({ refreshToken: b.refresh_token, clientId: b.client_id }));
      }
      throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
    } catch (e) {
      sendError(res, e);
    }
  });

  r.post('/api/oauth/revoke', form, (req: Request, res: Response) => {
    if (rateLimited(`oauth-revoke:${limitAddress(clientIp(req))}`, 30, 60_000)) return oauthJson(res, 429, { error: 'temporarily_unavailable' });
    revokeToken((req.body ?? {}).token);
    oauthJson(res, 200, {});
  });

  // ---- Settings → iPhone widget (admin) ----
  const widgetBody = () => {
    const w = store.get().auth.oauth.widget;
    const eff = widgetScene();
    const door = loqed.lockConfigs().find((c) => /front/i.test(c.name)) ?? null;
    return {
      sceneId: eff?.id ?? null,
      scenes: store.get().lightScenes.map((s) => ({ id: s.id, name: s.name, favorite: s.favorite === true })),
      doorEnabled: w.doorEnabled,
      doorLock: door ? { name: door.name } : null,
      gates: widgetGates().map((g) => ({ name: g.name })),
      endpoint: resourceUri(),
      apps: listConnectedApps(),
    };
  };
  r.get('/api/settings/iphone-widget', requireAdmin, (_req, res) => res.json(widgetBody()));
  r.put('/api/settings/iphone-widget', requireAdmin, (req: Request, res: Response) => {
    const b = (req.body ?? {}) as { sceneId?: unknown; doorEnabled?: unknown };
    if (b.sceneId !== undefined && b.sceneId !== null) {
      if (typeof b.sceneId !== 'string' || !store.get().lightScenes.some((s) => s.id === b.sceneId)) {
        return void res.status(400).json({ error: 'Unknown lights scene' });
      }
    }
    if (b.doorEnabled !== undefined && typeof b.doorEnabled !== 'boolean') {
      return void res.status(400).json({ error: 'doorEnabled must be true or false' });
    }
    store.update((s) => {
      const w = s.auth.oauth.widget;
      if (b.sceneId !== undefined) w.sceneId = b.sceneId as string | null;
      if (typeof b.doorEnabled === 'boolean') w.doorEnabled = b.doorEnabled;
    });
    if (typeof b.doorEnabled === 'boolean') {
      logEvent({
        class: 'action',
        category: 'security',
        summary: `Doors and gates from Claude switched ${b.doorEnabled ? 'on' : 'off'}`,
        trigger: { source: 'user', detail: req.user?.name || req.user?.email },
        ok: true,
      });
    }
    res.json(widgetBody());
  });
  r.delete('/api/settings/iphone-widget/apps/:id', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id);
    const app = listConnectedApps().find((a) => a.id === id);
    if (!revokeGrant(id)) return void res.status(404).json({ error: 'Unknown connection' });
    logEvent({
      class: 'action',
      category: 'security',
      summary: `Claude connector "${app?.clientName ?? 'Claude'}" revoked`,
      trigger: { source: 'user', detail: req.user?.name || req.user?.email },
      ok: true,
    });
    res.json(widgetBody());
  });

  return r;
}
