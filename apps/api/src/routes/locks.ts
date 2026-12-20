// LOQED smart-lock routes (docs/55). Locks are deliberately NOT part of /api/devices, rooms,
// scenes, schedules or rules — this is the only surface that can move a door.
//
// Permission model (the doors are reachable from the internet):
//  - read: any signed-in user
//  - lock: any signed-in user, INCLUDING the wall-tablet kiosk
//  - unlock / open: ADMIN ONLY and the body must carry confirm:true
//  - integration admin (discover/test/upsert/delete): admin only
// Secrets (lock key secret, bridge key) never leave the server.

import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import * as store from '../store';
import type { LoqedLockConfig } from '../store';
import { logEvent, type TriggerSource } from '../events';
import { requireAdmin, requireAuth } from '../auth/middleware';
import * as loqed from '../connectors/loqed';
import { decodeSecret, normaliseBridgeKey } from '../connectors/loqed/protocol';

type Handler = (req: Request) => Promise<unknown> | unknown;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const h =
  (fn: Handler) =>
  async (req: Request, res: Response, _next?: NextFunction): Promise<void> => {
    try {
      res.json(await fn(req));
    } catch (e) {
      const status = e instanceof HttpError || e instanceof loqed.LoqedError ? (e as { status: number }).status : 502;
      res.status(status).json({ error: (e as Error).message });
    }
  };

/**
 * The ONE guard in front of a LOQED command, shared by the HTTP route and the Claude
 * connector (docs/56): lock is open to any signed-in user; unlock/open need an ADMIN and
 * confirm:true. Denials are logged. `by` overrides the Event Viewer attribution.
 */
export async function guardedLockCommand(
  id: string,
  action: loqed.LockCommand,
  confirm: boolean,
  user: { id: string; name?: string; email: string; role: string },
  by?: { name: string; source: TriggerSource },
) {
  const cfg = loqed.lockConfig(id);
  if (!cfg) throw new HttpError(404, 'Unknown lock');
  const who = { userId: user.id, name: by?.name ?? (user.name || user.email), role: user.role, source: by?.source };
  if (action !== 'lock') {
    if (user.role !== 'admin') {
      logEvent({
        class: 'action',
        category: 'security',
        summary: `${cfg.name}: ${action} denied for ${who.name}`,
        trigger: { source: who.source ?? 'user', detail: who.name },
        device: cfg.id,
        ok: false,
        detail: `Role ${user.role} may not ${action}`,
        data: { command: action, role: user.role },
      });
      throw new HttpError(403, 'Unlocking is admin-only');
    }
    if (confirm !== true) throw new HttpError(400, 'confirm: true is required to unlock or open');
  }
  return loqed.command(id, action, who);
}

const HOST_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[A-Za-z0-9]([A-Za-z0-9.-]{0,61}[A-Za-z0-9])?$/;

/** Secret-free view of the integration config for Settings. */
function publicConfig(c: LoqedLockConfig) {
  const v = loqed.getLocksSnapshot().find((x) => x.id === c.id);
  return {
    id: c.id,
    name: c.name,
    host: c.host,
    mac: c.mac,
    hasKeySecret: Boolean(c.keySecret),
    hasBridgeKey: Boolean(c.bridgeKey),
    keyLocalId: c.keyLocalId ?? null,
    keyNames: c.keyNames ?? {},
    keyStatus: v?.keyStatus ?? 'untested',
    bridgeReachable: v?.bridgeReachable ?? false,
    online: v?.online ?? false,
    canCommand: v?.canCommand ?? false,
    webhook: v?.webhook ?? { registered: false, url: loqed.webhookUrlFor(c) },
    lastError: v?.lastError ?? null,
  };
}

function integrationBody() {
  const cfgs = loqed.lockConfigs();
  return { connected: cfgs.length > 0, locks: cfgs.map(publicConfig) };
}

function cleanKeyNames(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = Number(k);
    if (!Number.isInteger(id) || id < 0 || id > 254) continue;
    const label = String(v ?? '').trim().slice(0, 40);
    if (label) out[String(id)] = label;
  }
  return Object.keys(out).length ? out : undefined;
}

export function locksRouter(): Router {
  const r = Router();

  r.get(
    '/api/locks',
    requireAuth,
    h(async () => {
      if (!loqed.isConfigured()) return { connected: false, context: { deviceCount: 0 }, locks: [] };
      const locks = await loqed.getLocks();
      return { connected: true, context: { deviceCount: locks.length }, locks };
    }),
  );

  r.get(
    '/api/locks/:id',
    requireAuth,
    h(async (req) => {
      const v = await loqed.getLock(String(req.params.id));
      if (!v) throw new HttpError(404, 'Unknown lock');
      return v;
    }),
  );

  r.post(
    '/api/locks/:id/command',
    requireAuth,
    h(async (req) => {
      const id = String(req.params.id);
      const b = (req.body ?? {}) as { action?: unknown; confirm?: unknown };
      const action = b.action;
      if (action !== 'lock' && action !== 'unlock' && action !== 'open') {
        throw new HttpError(400, "action must be 'lock', 'unlock' or 'open'");
      }
      const user = req.user;
      if (!user) throw new HttpError(401, 'unauthorized');
      return guardedLockCommand(id, action, b.confirm === true, user);
    }),
  );

  // ---- integration admin ----------------------------------------------------------

  r.get('/api/integrations/loqed', requireAuth, h(() => integrationBody()));

  r.post(
    '/api/integrations/loqed/discover',
    requireAdmin,
    h(async () => ({ bridges: await loqed.discover() })),
  );

  r.post(
    '/api/integrations/loqed/test',
    requireAdmin,
    h(async (req) => {
      const b = (req.body ?? {}) as { host?: unknown; bridgeKey?: unknown };
      const host = String(b.host ?? '').trim();
      if (!host || !HOST_RE.test(host)) throw new HttpError(400, 'Enter a valid bridge IP');
      const key = typeof b.bridgeKey === 'string' && b.bridgeKey.trim() ? b.bridgeKey.trim() : undefined;
      return loqed.testBridge(host, key);
    }),
  );

  r.put(
    '/api/integrations/loqed/locks/:id',
    requireAdmin,
    h(async (req) => {
      const b = (req.body ?? {}) as {
        name?: unknown;
        host?: unknown;
        keySecret?: unknown;
        keyLocalId?: unknown;
        bridgeKey?: unknown;
        keyNames?: unknown;
      };
      const urlId = String(req.params.id);
      const host = String(b.host ?? '').trim();
      if (!host || !HOST_RE.test(host)) throw new HttpError(400, 'Enter a valid bridge IP');
      const name = String(b.name ?? '').trim().slice(0, 40);
      if (!name) throw new HttpError(400, 'Give the lock a name (e.g. Front door)');

      // Probe BEFORE persisting: the id comes from the bridge's MAC.
      let st;
      try {
        st = await loqed.probeStatus(host);
      } catch (e) {
        throw new HttpError(502, `Couldn't reach a LOQED bridge at ${host}: ${(e as Error).message}`);
      }
      const id = `loqed-${st.mac}`;
      const existing = loqed.lockConfig(id);
      if (urlId !== 'new' && urlId !== id && loqed.lockConfig(urlId)) {
        throw new HttpError(400, 'That address belongs to a different bridge than the lock you are editing');
      }

      const next: LoqedLockConfig = { id, name, host, mac: st.mac };
      const secretIn = typeof b.keySecret === 'string' ? b.keySecret.trim() : '';
      const secret = secretIn || existing?.keySecret || '';
      if (secret) {
        try {
          decodeSecret(secret);
        } catch {
          throw new HttpError(400, 'Lock key secret is not valid base64');
        }
        next.keySecret = secret;
      }
      const hasId = b.keyLocalId !== undefined && b.keyLocalId !== null && b.keyLocalId !== '';
      const keyLocalId = hasId ? Number(b.keyLocalId) : existing?.keyLocalId;
      if (keyLocalId !== undefined) {
        if (!Number.isInteger(keyLocalId) || keyLocalId < 0 || keyLocalId > 254) {
          throw new HttpError(400, 'Key local id must be a whole number from 0 to 254');
        }
        next.keyLocalId = keyLocalId;
      }
      const bridgeIn = typeof b.bridgeKey === 'string' ? b.bridgeKey.trim() : '';
      const bridgeKey = bridgeIn || existing?.bridgeKey || '';
      if (bridgeKey) {
        try {
          normaliseBridgeKey(bridgeKey);
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        next.bridgeKey = bridgeKey;
      }
      const keyNames = b.keyNames === undefined ? existing?.keyNames : cleanKeyNames(b.keyNames);
      if (keyNames) next.keyNames = keyNames;

      // A changed secret/key id resets the "key accepted" status.
      store.update((s) => {
        s.integrations = s.integrations ?? { intesis: null };
        const locks = s.integrations.loqed?.locks ?? [];
        const i = locks.findIndex((l) => l.id === id);
        if (i >= 0) locks[i] = next;
        else locks.push(next);
        s.integrations.loqed = { locks };
      });
      await loqed.afterSave(next);
      return { ok: true, lock: publicConfig(next) };
    }),
  );

  r.delete(
    '/api/integrations/loqed/locks/:id',
    requireAdmin,
    h(async (req) => {
      const id = String(req.params.id);
      const cfg = loqed.lockConfig(id);
      if (!cfg) throw new HttpError(404, 'Unknown lock');
      await loqed.removeWebhook(cfg);
      store.update((s) => {
        if (s.integrations?.loqed) {
          s.integrations.loqed = { locks: s.integrations.loqed.locks.filter((l) => l.id !== id) };
        }
      });
      loqed.forgetLock(id);
      return { ok: true };
    }),
  );

  return r;
}
