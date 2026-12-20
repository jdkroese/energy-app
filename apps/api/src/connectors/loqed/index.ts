// LOQED Touch smart-lock connector (docs/55, Phase 1) — LAN-local via each lock's bridge
// (plain HTTP :80), no LOQED cloud. Read state over GET /status, signed commands over
// GET /to_lock, instant updates via signed bridge webhooks (received on the media LAN
// listener, routes/media.ts). The byte-level protocol lives in ./protocol.ts.
//
// SAFETY: this actuates the house doors.
//  - Nothing here ever unlocks on its own: the ONLY path to /to_lock is command(), called
//    from an authenticated route handler. No rules / schedules / scenes can reach it.
//  - NEVER log a secret, a bridge key, a signed command or a HASH value.
//  - Inert when unconfigured: no timers do any LAN I/O without a configured lock.

import * as store from '../../store';
import type { LoqedLockConfig } from '../../store';
import { logEvent, type TriggerSource } from '../../events';
import { lanBaseUrl, lanIpv4, setLoqedLanHandler } from '../../routes/media';
import {
  buildCommand,
  createHash,
  deleteHash,
  listHash,
  macMatches,
  normaliseBridgeKey,
  parseStatus,
  parseWebhook,
  verifyCallback,
  webhookBody,
  WEBHOOK_FLAGS_ALL,
  type BoltState,
  type LoqedAction,
  type LoqedStatus,
} from './protocol';

export type { BoltState } from './protocol';

export type LockCommand = 'lock' | 'unlock' | 'open';
export type KeyStatus = 'untested' | 'ok' | 'rejected';

export interface CommandBy {
  userId: string;
  name: string;
  role: string;
  /** Event Viewer trigger source for this command (default 'user'; the Claude connector sets its own). */
  source?: TriggerSource;
}

export interface LockPending {
  target: BoltState;
  command: LockCommand;
  byName: string;
  at: number;
  until: number;
}

/** What the API/UI sees per lock. NEVER carries a secret. */
export interface LockView {
  id: string;
  name: string;
  host: string;
  mac: string;
  /** Bridge reachable AND the lock reports online. */
  online: boolean;
  bridgeReachable: boolean;
  bolt: BoltState;
  /** Target state while the bolt is moving (from a go-to webhook or a pending command). */
  transition?: BoltState;
  battery: number | null;
  batteryType: string | null;
  wifi: number | null;
  /** -1 = the bridge has lost the lock over Bluetooth. */
  ble: number | null;
  lastChangeAt: number | null;
  lastChangeBy?: string;
  pending?: LockPending;
  /** Has keySecret + keyLocalId. */
  canCommand: boolean;
  keyStatus: KeyStatus;
  webhook: { registered: boolean; url: string; lastReceivedAt?: number };
  lastError?: string;
}

interface Runtime {
  view: LockView;
  lastPollAt: number;
  lastWebhookEnsureAt: number;
  sentAt: number[];
  seen: boolean;
}

const runtimes = new Map<string, Runtime>();

const READ_TIMEOUT_MS = 3000;
const WRITE_TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 5000;
const POLL_MS = 30_000;
const PENDING_POLL_MS = 1000;
const PENDING_TTL_MS = 20_000;
const WEBHOOK_ENSURE_MS = 30 * 60_000;
const WEBHOOK_RETRY_MS = 2 * 60_000;
const WEBHOOK_TOLERANCE_SEC = 30;
const RATE_LIMIT = 6;

export class LoqedError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---- config ------------------------------------------------------------------------

export function lockConfigs(): LoqedLockConfig[] {
  return store.get().integrations.loqed?.locks ?? [];
}
export function lockConfig(id: string): LoqedLockConfig | undefined {
  return lockConfigs().find((l) => l.id === id);
}
/** True when at least one lock has a host. */
export function isConfigured(): boolean {
  return lockConfigs().some((l) => Boolean(l.host));
}
function canCommand(c: LoqedLockConfig): boolean {
  return Boolean(c.keySecret) && typeof c.keyLocalId === 'number';
}
export function webhookUrlFor(c: LoqedLockConfig): string {
  return `${lanBaseUrl()}/lan/loqed/${c.id}`;
}

function runtimeFor(c: LoqedLockConfig): Runtime {
  let rt = runtimes.get(c.id);
  if (!rt) {
    rt = {
      view: {
        id: c.id,
        name: c.name,
        host: c.host,
        mac: c.mac,
        online: false,
        bridgeReachable: false,
        bolt: 'unknown',
        battery: null,
        batteryType: null,
        wifi: null,
        ble: null,
        lastChangeAt: null,
        canCommand: canCommand(c),
        keyStatus: 'untested',
        webhook: { registered: false, url: webhookUrlFor(c) },
      },
      lastPollAt: 0,
      lastWebhookEnsureAt: 0,
      sentAt: [],
      seen: false,
    };
    runtimes.set(c.id, rt);
  }
  // Keep config-derived fields fresh (rename, host change, key added).
  rt.view.name = c.name;
  rt.view.host = c.host;
  rt.view.mac = c.mac;
  rt.view.canCommand = canCommand(c);
  rt.view.webhook.url = webhookUrlFor(c);
  return rt;
}

function recomputeOnline(v: LockView, lockOnline: boolean): void {
  v.online = v.bridgeReachable && lockOnline && v.ble !== -1;
}

// ---- HTTP to a bridge (one in-flight request per bridge) ---------------------------------

const chains = new Map<string, Promise<unknown>>();
function withBridge<T>(host: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(host) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  chains.set(
    host,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

interface HttpResult {
  status: number;
  text: string;
}
async function bridgeHttp(
  host: string,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  timeoutMs: number = READ_TIMEOUT_MS,
): Promise<HttpResult> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(`http://${host}${path}`, {
      method: init.method ?? 'GET',
      headers: init.headers,
      body: init.body,
      signal: ac.signal,
    });
    return { status: r.status, text: await r.text() };
  } finally {
    clearTimeout(t);
  }
}
const serial = (host: string, path: string, init?: Parameters<typeof bridgeHttp>[2], t?: number) =>
  withBridge(host, () => bridgeHttp(host, path, init, t));

function errMsg(e: unknown): string {
  const err = e as Error;
  if (err?.name === 'AbortError') return 'timed out';
  return err?.message || 'request failed';
}

// ---- reads -------------------------------------------------------------------------

/** GET /status, parsed. Throws on network/parse errors. */
export async function probeStatus(host: string, timeoutMs: number = READ_TIMEOUT_MS): Promise<LoqedStatus> {
  const r = await serial(host, '/status', undefined, timeoutMs);
  if (r.status !== 200) throw new Error(`bridge answered HTTP ${r.status}`);
  let json: unknown;
  try {
    json = JSON.parse(r.text);
  } catch {
    throw new Error('not a LOQED bridge (response was not JSON)');
  }
  return parseStatus(json);
}

function applyStatus(c: LoqedLockConfig, rt: Runtime, st: LoqedStatus): void {
  const v = rt.view;
  const first = !rt.seen;
  rt.seen = true;
  v.bridgeReachable = true;
  v.battery = st.battery;
  v.batteryType = st.batteryType;
  v.wifi = st.wifi;
  v.ble = st.ble;
  recomputeOnline(v, st.lockOnline);
  if (v.lastError && /unreachable|timed out|status/i.test(v.lastError)) v.lastError = undefined;
  // Only trust the bolt state when the lock is online (docs/55: check lock_online first).
  if (st.lockOnline && st.bolt !== 'unknown') {
    if (first) v.bolt = st.bolt;
    else if (st.bolt !== v.bolt) recordBolt(c, rt, st.bolt, null, 'poll');
  }
  if (v.transition && v.transition === v.bolt) v.transition = undefined;
  resolvePending(c, rt);
}

async function refresh(c: LoqedLockConfig): Promise<void> {
  const rt = runtimeFor(c);
  rt.lastPollAt = Date.now();
  try {
    applyStatus(c, rt, await probeStatus(c.host));
  } catch (e) {
    const v = rt.view;
    v.bridgeReachable = false;
    v.online = false;
    v.lastError = `Bridge unreachable: ${errMsg(e)}`;
  }
}

/** Cached lock views; refreshes (in parallel) when older than ~5 s and on cold start. */
export async function getLocks(): Promise<LockView[]> {
  const cfgs = lockConfigs();
  pruneRuntimes(cfgs);
  const stale = cfgs.filter((c) => Date.now() - runtimeFor(c).lastPollAt > CACHE_TTL_MS);
  if (stale.length) await Promise.all(stale.map((c) => refresh(c)));
  return cfgs.map((c) => cloneView(runtimeFor(c).view));
}

export async function getLock(id: string): Promise<LockView | null> {
  const c = lockConfig(id);
  if (!c) return null;
  const rt = runtimeFor(c);
  if (Date.now() - rt.lastPollAt > CACHE_TTL_MS) await refresh(c);
  return cloneView(rt.view);
}

/** Sync snapshot of the cache with NO I/O (alerts, status board). */
export function getLocksSnapshot(): LockView[] {
  return lockConfigs().map((c) => cloneView(runtimeFor(c).view));
}

function cloneView(v: LockView): LockView {
  return { ...v, webhook: { ...v.webhook }, ...(v.pending ? { pending: { ...v.pending } } : {}) };
}
function pruneRuntimes(cfgs: LoqedLockConfig[]): void {
  const ids = new Set(cfgs.map((c) => c.id));
  for (const id of [...runtimes.keys()]) if (!ids.has(id)) runtimes.delete(id);
}

// ---- state changes, attribution, events ---------------------------------------------

const STATE_WORD: Record<BoltState, string> = {
  open: 'opened',
  day_lock: 'unlocked',
  night_lock: 'locked',
  unknown: 'changed to an unknown state',
};

function attribution(
  c: LoqedLockConfig,
  rt: Runtime,
  next: BoltState,
  keyId: number | null | undefined,
  fromWebhook: boolean,
): string {
  // Credit the app only when the new state is what its pending command asked for — someone
  // turning the lock by hand during the 20 s pending window must not be logged as "via app".
  const p = rt.view.pending;
  if (p && pendingSatisfied(p, { ...rt.view, bolt: next }, pendingFrom.get(c.id))) return `via app (${p.byName})`;
  if (keyId !== null && keyId !== undefined && c.keyNames?.[String(keyId)]) return c.keyNames[String(keyId)];
  if (keyId !== null && keyId !== undefined && keyId === c.keyLocalId) return 'Home app';
  if (keyId === null || keyId === undefined) return fromWebhook ? 'at the door' : 'source unknown';
  return `key #${keyId}`;
}

function recordBolt(
  c: LoqedLockConfig,
  rt: Runtime,
  next: BoltState,
  keyId: number | null,
  via: 'poll' | 'webhook',
): void {
  const v = rt.view;
  const prev = v.bolt;
  const by = attribution(c, rt, next, keyId, via === 'webhook');
  v.bolt = next;
  v.lastChangeAt = Date.now();
  v.lastChangeBy = by;
  if (v.transition === next) v.transition = undefined;
  logEvent({
    class: 'observation',
    category: 'security',
    severity: 'low',
    noNotify: true,
    summary: `${v.name} ${STATE_WORD[next]}: ${by}`,
    trigger: { source: 'coordinator', detail: `LOQED ${via}` },
    device: c.id,
    change: { from: prev, to: next },
    data: { via, keyLocalId: keyId },
  });
  resolvePending(c, rt);
}

function pendingSatisfied(p: LockPending, v: LockView, from: BoltState | undefined): boolean {
  if (v.bolt === p.target) return true;
  // An OPEN from night-lock often settles back to day-lock before a 1 s poll can see "open".
  if (p.target === 'open' && from === 'night_lock' && v.bolt === 'day_lock') return true;
  return false;
}
const pendingFrom = new Map<string, BoltState>();

function resolvePending(c: LoqedLockConfig, rt: Runtime): void {
  const v = rt.view;
  const p = v.pending;
  if (!p) return;
  const from = pendingFrom.get(c.id);
  if (pendingSatisfied(p, v, from)) {
    v.pending = undefined;
    v.transition = undefined;
    v.lastError = undefined;
    pendingFrom.delete(c.id);
    logEvent({
      class: 'action',
      category: 'security',
      summary: `${v.name}: ${p.command} confirmed`,
      trigger: { source: 'user', detail: p.byName },
      device: c.id,
      ok: true,
      change: { from: from ?? null, to: v.bolt },
      data: { command: p.command, confirmedInMs: Date.now() - p.at },
    });
  } else if (Date.now() > p.until) {
    v.pending = undefined;
    v.transition = undefined;
    pendingFrom.delete(c.id);
    v.lastError = 'Lock did not confirm';
    logEvent({
      class: 'action',
      category: 'security',
      summary: `${v.name}: ${p.command} not confirmed`,
      trigger: { source: 'user', detail: p.byName },
      device: c.id,
      ok: false,
      detail: 'Lock did not confirm',
      data: { command: p.command },
    });
  }
}

// ---- commands ----------------------------------------------------------------------

const ACTION_OF: Record<LockCommand, { wire: LoqedAction; target: BoltState }> = {
  lock: { wire: 3, target: 'night_lock' },
  unlock: { wire: 2, target: 'day_lock' },
  open: { wire: 1, target: 'open' },
};

/** Send ONE signed command. The caller (route) has already enforced role + confirm. */
export async function command(id: string, cmd: LockCommand, by: CommandBy): Promise<{ accepted: true; pending: LockPending }> {
  const c = lockConfig(id);
  if (!c) throw new LoqedError(404, 'Unknown lock');
  const rt = runtimeFor(c);
  const v = rt.view;
  const logFail = (summary: string, detail: string) =>
    logEvent({
      class: 'action',
      category: 'security',
      summary,
      trigger: { source: by.source ?? 'user', detail: by.name },
      device: c.id,
      ok: false,
      detail,
      data: { command: cmd, role: by.role },
    });
  if (!canCommand(c)) {
    logFail(`${v.name}: ${cmd} rejected`, 'No lock key configured');
    throw new LoqedError(400, 'No lock key is configured for this door (read-only)');
  }
  const now = Date.now();
  rt.sentAt = rt.sentAt.filter((t) => now - t < 60_000);
  if (rt.sentAt.length >= RATE_LIMIT) {
    logFail(`${v.name}: ${cmd} rate-limited`, `More than ${RATE_LIMIT} commands in a minute`);
    throw new LoqedError(429, `Too many commands for ${v.name}; wait a minute`);
  }
  rt.sentAt.push(now);

  const { wire, target } = ACTION_OF[cmd];
  logEvent({
    class: 'action',
    category: 'security',
    summary: `${v.name}: ${cmd} requested by ${by.name}`,
    trigger: { source: by.source ?? 'user', detail: by.name },
    device: c.id,
    ok: true,
    data: { command: cmd, role: by.role },
  });

  let res: HttpResult;
  try {
    // Fresh signature per send (valid ~15 s). Never logged.
    const signed = buildCommand(wire, c.keyLocalId as number, c.keySecret as string, Math.floor(Date.now() / 1000));
    res = await serial(c.host, `/to_lock?command_signed_base64=${signed.quoted}`, undefined, WRITE_TIMEOUT_MS);
  } catch (e) {
    const msg = `Couldn't reach the bridge: ${errMsg(e)}`;
    v.lastError = msg;
    logFail(`${v.name}: ${cmd} failed`, msg);
    throw new LoqedError(502, msg);
  }
  if (res.status === 401) {
    rt.view.keyStatus = 'rejected';
    const msg = 'Lock key rejected: check the API key in Settings';
    v.lastError = msg;
    logFail(`${v.name}: ${cmd} rejected by the bridge`, msg);
    throw new LoqedError(401, msg);
  }
  if (res.status !== 200) {
    const msg = `Bridge answered HTTP ${res.status}`;
    v.lastError = msg;
    logFail(`${v.name}: ${cmd} failed`, msg);
    throw new LoqedError(502, msg);
  }
  v.keyStatus = 'ok';
  v.lastError = undefined;
  const pending: LockPending = { target, command: cmd, byName: by.name, at: now, until: now + PENDING_TTL_MS };
  v.pending = pending;
  v.transition = target;
  pendingFrom.set(c.id, v.bolt);
  return { accepted: true, pending: { ...pending } };
}

// ---- incoming webhook ----------------------------------------------------------------

/** Handle a signed bridge callback. Registered with the media LAN listener. */
export function handleWebhook(
  lockId: string,
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
): { status: number; body: string } {
  const c = lockConfig(lockId);
  if (!c || !c.bridgeKey) return { status: 404, body: 'not found' };
  const h = (k: string): string | undefined => {
    const x = headers[k];
    return Array.isArray(x) ? x[0] : x;
  };
  let key: Buffer;
  try {
    key = normaliseBridgeKey(c.bridgeKey);
  } catch {
    return { status: 401, body: 'unauthorized' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const v = verifyCallback(rawBody, h('timestamp'), h('hash'), key, nowSec, WEBHOOK_TOLERANCE_SEC);
  if (!v.ok) {
    return v.reason === 'missing-headers' ? { status: 400, body: 'bad request' } : { status: 401, body: 'unauthorized' };
  }
  if (Math.abs(v.skewSec) > 10) console.warn(`[loqed] ${c.id} webhook clock skew ${v.skewSec}s`);
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: 'bad request' };
  }
  if (!macMatches(json, c.mac)) return { status: 401, body: 'unauthorized' };

  const rt = runtimeFor(c);
  const ev = parseWebhook(json);
  const view = rt.view;
  view.bridgeReachable = true;
  view.webhook.lastReceivedAt = Date.now();
  if (ev.wifi !== null) view.wifi = ev.wifi;
  if (ev.ble !== null) view.ble = ev.ble;
  if (ev.battery !== null || ev.kind === 'battery' || ev.kind === 'online') view.battery = ev.battery;
  if (ev.batteryType) view.batteryType = ev.batteryType;
  if (ev.kind === 'reached' && ev.state !== 'unknown') {
    rt.seen = true;
    if (ev.state !== view.bolt) recordBolt(c, rt, ev.state, ev.keyLocalId, 'webhook');
    else resolvePending(c, rt);
    recomputeOnline(view, true);
  } else if (ev.kind === 'transition' && ev.state !== 'unknown') {
    view.transition = ev.state;
  } else if (ev.kind === 'online') {
    recomputeOnline(view, ev.online !== false);
  }
  return { status: 200, body: 'ok' };
}

// ---- webhook registration ---------------------------------------------------------------

interface BridgeWebhook {
  id: number;
  url: string;
}

function signedHeaders(hash: string, nowSec: number, json = false): Record<string, string> {
  return { TIMESTAMP: String(nowSec), HASH: hash, ...(json ? { 'Content-Type': 'application/json' } : {}) };
}

async function listBridgeWebhooks(host: string, key: Buffer): Promise<BridgeWebhook[]> {
  const now = Math.floor(Date.now() / 1000);
  const r = await serial(host, '/webhooks', { headers: signedHeaders(listHash(key, now), now) });
  if (r.status === 401) throw new LoqedError(401, 'Bridge key rejected (or clock skew)');
  if (r.status !== 200) throw new LoqedError(502, `Bridge answered HTTP ${r.status}`);
  const arr = JSON.parse(r.text) as unknown;
  if (!Array.isArray(arr)) return [];
  return arr
    .map((w) => w as { id?: unknown; url?: unknown })
    .filter((w) => typeof w.id === 'number' && typeof w.url === 'string')
    .map((w) => ({ id: w.id as number, url: w.url as string }));
}

/** Make sure the bridge posts its events to US. Never touches foreign webhooks (e.g. Home Assistant). */
export async function ensureWebhooks(c: LoqedLockConfig): Promise<void> {
  const rt = runtimeFor(c);
  rt.lastWebhookEnsureAt = Date.now();
  if (!c.bridgeKey) {
    rt.view.webhook.registered = false;
    return;
  }
  try {
    const key = normaliseBridgeKey(c.bridgeKey);
    const ours = webhookUrlFor(c);
    let list = await listBridgeWebhooks(c.host, key);
    for (const w of list) {
      if (w.url !== ours && w.url.includes('/lan/loqed/')) {
        const now = Math.floor(Date.now() / 1000);
        await serial(c.host, `/webhooks/${w.id}`, { method: 'DELETE', headers: signedHeaders(deleteHash(w.id, key, now), now) }, WRITE_TIMEOUT_MS);
      }
    }
    list = list.filter((w) => w.url === ours || !w.url.includes('/lan/loqed/'));
    if (!list.some((w) => w.url === ours)) {
      if (list.length >= 10) {
        rt.view.webhook.registered = false;
        rt.view.lastError = 'Bridge webhook slots are full (10); free one to enable instant updates';
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const r = await serial(
        c.host,
        '/webhooks',
        {
          method: 'POST',
          headers: signedHeaders(createHash(ours, WEBHOOK_FLAGS_ALL, key, now), now, true),
          body: JSON.stringify(webhookBody(ours, WEBHOOK_FLAGS_ALL)),
        },
        WRITE_TIMEOUT_MS,
      );
      if (r.status === 401) throw new LoqedError(401, 'Bridge key rejected (or clock skew)');
      if (r.status !== 200) throw new LoqedError(502, `Bridge refused the webhook (HTTP ${r.status})`);
      list = await listBridgeWebhooks(c.host, key);
    }
    rt.view.webhook.registered = list.some((w) => w.url === ours);
    if (rt.view.webhook.registered && rt.view.lastError && /webhook|Bridge key/i.test(rt.view.lastError)) {
      rt.view.lastError = undefined;
    }
  } catch (e) {
    rt.view.webhook.registered = false;
    rt.view.lastError = `Webhook setup failed: ${errMsg(e)}`;
    // Retry in ~2 min rather than waiting out the full 30 min re-ensure interval.
    rt.lastWebhookEnsureAt = Date.now() - WEBHOOK_ENSURE_MS + WEBHOOK_RETRY_MS;
  }
}

/** Best effort: delete OUR webhook from the bridge (used when a lock is removed). */
export async function removeWebhook(c: LoqedLockConfig): Promise<void> {
  if (!c.bridgeKey) return;
  try {
    const key = normaliseBridgeKey(c.bridgeKey);
    const ours = webhookUrlFor(c);
    for (const w of await listBridgeWebhooks(c.host, key)) {
      if (w.url === ours) {
        const now = Math.floor(Date.now() / 1000);
        await serial(c.host, `/webhooks/${w.id}`, { method: 'DELETE', headers: signedHeaders(deleteHash(w.id, key, now), now) }, WRITE_TIMEOUT_MS);
      }
    }
  } catch {
    /* best effort */
  }
}

/** Settings "Test": reachability + MAC, and (with a bridge key) a signed GET /webhooks. */
export async function testBridge(
  host: string,
  bridgeKey?: string,
): Promise<{ reachable: boolean; mac?: string; bolt?: BoltState; lockOnline?: boolean; battery?: number | null; bridgeKey?: 'ok' | 'rejected' | 'invalid'; error?: string }> {
  let st: LoqedStatus;
  try {
    st = await probeStatus(host);
  } catch (e) {
    return { reachable: false, error: errMsg(e) };
  }
  const out: Awaited<ReturnType<typeof testBridge>> = {
    reachable: true,
    mac: st.mac,
    bolt: st.bolt,
    lockOnline: st.lockOnline,
    battery: st.battery,
  };
  if (bridgeKey) {
    try {
      await listBridgeWebhooks(host, normaliseBridgeKey(bridgeKey));
      out.bridgeKey = 'ok';
    } catch (e) {
      out.bridgeKey = e instanceof LoqedError && e.status === 401 ? 'rejected' : /invalid|base64/i.test(errMsg(e)) ? 'invalid' : 'rejected';
      out.error = e instanceof LoqedError && e.status === 401 ? 'Bridge key rejected' : errMsg(e);
    }
  }
  return out;
}

// ---- discovery ---------------------------------------------------------------------------

export interface DiscoveredBridge {
  host: string;
  mac: string;
  bolt: BoltState;
  lockOnline: boolean;
  battery: number | null;
  configured: boolean;
}

/** Scan the mini's own /24 with GET /status (1.5 s timeout, concurrency 32). */
export async function discover(): Promise<DiscoveredBridge[]> {
  const ip = lanIpv4();
  if (!ip) return [];
  const prefix = ip.split('.').slice(0, 3).join('.');
  const known = new Set(lockConfigs().map((l) => l.mac));
  const hosts = Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`).filter((h) => h !== ip);
  const found: DiscoveredBridge[] = [];
  let next = 0;
  const worker = async () => {
    while (next < hosts.length) {
      const host = hosts[next++];
      try {
        const r = await bridgeHttp(host, '/status', undefined, 1500);
        if (r.status !== 200) continue;
        const st = parseStatus(JSON.parse(r.text));
        found.push({ host, mac: st.mac, bolt: st.bolt, lockOnline: st.lockOnline, battery: st.battery, configured: known.has(st.mac) });
      } catch {
        /* not a bridge */
      }
    }
  };
  await Promise.all(Array.from({ length: 32 }, worker));
  return found.sort((a, b) => a.host.localeCompare(b.host, undefined, { numeric: true }));
}

// ---- coordinator -------------------------------------------------------------------------

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const cfgs = lockConfigs();
    pruneRuntimes(cfgs);
    const now = Date.now();
    await Promise.all(
      cfgs.map(async (c) => {
        const rt = runtimeFor(c);
        const due = rt.view.pending ? PENDING_POLL_MS : POLL_MS;
        if (now - rt.lastPollAt >= due) await refresh(c);
        else resolvePending(c, rt); // expire a pending command even between polls
        if (c.bridgeKey && rt.view.bridgeReachable && now - rt.lastWebhookEnsureAt >= WEBHOOK_ENSURE_MS) await ensureWebhooks(c);
      }),
    );
  } catch (e) {
    console.error('[loqed] tick failed:', errMsg(e));
  } finally {
    ticking = false;
  }
}

/** Register the LAN callback handler + start the poll loop. Inert (no LAN I/O) with no locks. */
export function startLoqedCoordinator(): void {
  if (timer) return;
  setLoqedLanHandler((lockId, raw, headers) => handleWebhook(lockId, raw, headers));
  timer = setInterval(() => void tick(), 1000);
  timer.unref?.();
  // Boot: first webhook registration ~10 s after start (waits for the LAN listener + first poll).
  setTimeout(() => {
    for (const c of lockConfigs()) void ensureWebhooks(c);
  }, 10_000).unref?.();
}

export function stopLoqedCoordinator(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** After an integration save: refresh now and (re)register webhooks. */
export async function afterSave(c: LoqedLockConfig): Promise<void> {
  await refresh(c);
  await ensureWebhooks(c);
}

export function forgetLock(id: string): void {
  runtimes.delete(id);
  pendingFrom.delete(id);
}

export function webhookInfo(id: string): LockView['webhook'] | null {
  const c = lockConfig(id);
  return c ? { ...runtimeFor(c).view.webhook } : null;
}
export function keyStatusOf(id: string): KeyStatus {
  const c = lockConfig(id);
  return c ? runtimeFor(c).view.keyStatus : 'untested';
}
