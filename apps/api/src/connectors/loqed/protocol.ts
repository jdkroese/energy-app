// LOQED Touch local bridge protocol (docs/55) — PURE byte-building + parsing, no I/O.
//
// LOQED documents the endpoints but not the command signature; the byte layout below is
// ported from Home Assistant's open-source loqedAPI (github.com/mikewoudenberg/loqedAPI,
// src/loqedAPI/loqed.py, BSD-2-Clause). Everything here uses only Node `crypto`.
//
// SECRETS: nothing in this module logs. Callers must never log a signed command, a bridge
// key, or a HASH value (a signed command is replayable for ~15 s).

import { createHash as sha256Hash, createHmac, timingSafeEqual } from 'node:crypto';

export type BoltState = 'open' | 'day_lock' | 'night_lock' | 'unknown';
/** Command actions on the wire: 1 OPEN (unlock + pull latch) · 2 DAY_LOCK (unlocked) · 3 NIGHT_LOCK (locked). */
export type LoqedAction = 1 | 2 | 3;

/** Trigger flag bits for webhook registration; 511 = all nine. */
export const WEBHOOK_FLAGS_ALL = 511;
const TRIGGER_KEYS = [
  'trigger_state_changed_open',
  'trigger_state_changed_latch',
  'trigger_state_changed_night_lock',
  'trigger_state_changed_unknown',
  'trigger_state_goto_open',
  'trigger_state_goto_latch',
  'trigger_state_goto_night_lock',
  'trigger_battery',
  'trigger_online_status',
] as const;

/** The JSON body for POST /webhooks: each flag bit as its own 0|1 key. */
export function webhookBody(url: string, flags: number = WEBHOOK_FLAGS_ALL): Record<string, string | number> {
  const body: Record<string, string | number> = { url };
  TRIGGER_KEYS.forEach((k, i) => {
    body[k] = (flags >> i) & 1;
  });
  return body;
}

// ---- integer helpers -------------------------------------------------------------------

function u64be(n: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(Math.floor(n)));
  return b;
}
function u32be(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeB64Strict(text: string): Buffer | null {
  const t = text.trim();
  if (!t || t.length % 4 !== 0 || !B64_RE.test(t)) return null;
  return Buffer.from(t, 'base64');
}

// ---- keys ------------------------------------------------------------------------------

/** Lock key secret (base64) → HMAC key bytes. Throws when it is not base64. */
export function decodeSecret(secretB64: string): Buffer {
  const b = decodeB64Strict(secretB64);
  if (!b || b.length === 0) throw new Error('Lock key secret is not valid base64');
  return b;
}

/**
 * Bridge key → 32 bytes. LOQED's docs show it double-base64-encoded while HA decodes once:
 *  1. decode once; 32 bytes → use them
 *  2. else if the decoded bytes are ASCII base64 text, decode again and require 32 bytes
 *  3. else reject.
 */
export function normaliseBridgeKey(text: string): Buffer {
  const once = decodeB64Strict(String(text ?? ''));
  if (!once) throw new Error('Bridge key is not valid base64');
  if (once.length === 32) return once;
  const asText = once.toString('latin1').trim();
  const twice = decodeB64Strict(asText);
  if (twice && twice.length === 32) return twice;
  throw new Error('Bridge key is invalid (expected a 32-byte key)');
}

// ---- commands --------------------------------------------------------------------------

/** Build a fresh signed lock command. Valid ~15 s — build per send and NEVER log it. */
export function buildCommand(
  action: LoqedAction,
  keyLocalId: number,
  secretB64: string,
  nowSec: number,
): { b64: string; quoted: string } {
  if (!Number.isInteger(keyLocalId) || keyLocalId < 0 || keyLocalId > 254) throw new Error('key local id must be 0..254');
  const now = u64be(nowSec);
  const hmacInput = Buffer.concat([
    Buffer.from([0x02, 0x07]),
    now,
    Buffer.from([keyLocalId, 0x01, action]),
  ]);
  const digest = createHmac('sha256', decodeSecret(secretB64)).update(hmacInput).digest();
  const command = Buffer.concat([
    Buffer.alloc(8),
    Buffer.from([0x02, 0x07]),
    now,
    digest,
    Buffer.from([keyLocalId, 0x01, action]),
  ]);
  const b64 = command.toString('base64');
  // Match HA's Python quote(): only '+' and '=' are escaped, '/' is kept.
  const quoted = b64.replace(/\+/g, '%2B').replace(/=/g, '%3D');
  return { b64, quoted };
}

// ---- webhook management signing (plain SHA-256, not HMAC) -------------------------------

function sha256Hex(...parts: Buffer[]): string {
  const h = sha256Hash('sha256');
  for (const p of parts) h.update(p);
  return h.digest('hex');
}

/** GET /webhooks: sha256(now u64 ‖ bridgeKey). */
export function listHash(bridgeKey: Buffer, nowSec: number): string {
  return sha256Hex(u64be(nowSec), bridgeKey);
}
/** POST /webhooks: sha256(utf8(url) ‖ flags u32 ‖ now u64 ‖ bridgeKey). */
export function createHash(url: string, flags: number, bridgeKey: Buffer, nowSec: number): string {
  return sha256Hex(Buffer.from(url, 'utf8'), u32be(flags), u64be(nowSec), bridgeKey);
}
/** DELETE /webhooks/<id>: sha256(id u64 ‖ now u64 ‖ bridgeKey). */
export function deleteHash(id: number, bridgeKey: Buffer, nowSec: number): string {
  return sha256Hex(u64be(id), u64be(nowSec), bridgeKey);
}

export type VerifyResult = { ok: true; skewSec: number } | { ok: false; reason: 'missing-headers' | 'bad-hash' | 'stale' };

/**
 * Verify an incoming bridge webhook: hash == sha256(rawBody ‖ timestamp u64 ‖ bridgeKey),
 * hex, timing-safe compared; |now − timestamp| must be within toleranceSec.
 */
export function verifyCallback(
  rawBody: Buffer,
  tsHeader: string | undefined,
  hashHeader: string | undefined,
  bridgeKey: Buffer,
  nowSec: number,
  toleranceSec: number,
): VerifyResult {
  if (!tsHeader || !hashHeader || !/^\d{1,15}$/.test(tsHeader.trim())) return { ok: false, reason: 'missing-headers' };
  const ts = Number(tsHeader.trim());
  const expected = Buffer.from(sha256Hex(rawBody, u64be(ts), bridgeKey), 'hex');
  const given = /^[0-9a-fA-F]{64}$/.test(hashHeader.trim()) ? Buffer.from(hashHeader.trim(), 'hex') : null;
  if (!given || given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'bad-hash' };
  const skew = nowSec - ts;
  if (Math.abs(skew) > toleranceSec) return { ok: false, reason: 'stale' };
  return { ok: true, skewSec: skew };
}

/** True when the body carries no mac_wifi, or it equals the lock's MAC (case/separator-insensitive). */
export function macMatches(body: unknown, mac: string): boolean {
  const m = (body as { mac_wifi?: unknown } | null)?.mac_wifi;
  if (m === undefined || m === null || m === '') return true;
  return normaliseMac(String(m)) === normaliseMac(mac);
}

export function normaliseMac(mac: string): string {
  return mac.toLowerCase().replace(/[^0-9a-f]/g, '');
}

// ---- parsing ---------------------------------------------------------------------------

/** Map a bolt state string/number from /status or a webhook onto our union. */
export function boltFromAny(v: unknown): BoltState {
  if (typeof v === 'number') return v === 1 ? 'open' : v === 2 ? 'day_lock' : v === 3 ? 'night_lock' : 'unknown';
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'open') return 'open';
    if (s === 'day_lock' || s === 'latch') return 'day_lock';
    if (s === 'night_lock') return 'night_lock';
    if (/^\d+$/.test(s)) return boltFromAny(Number(s));
  }
  return 'unknown';
}

export interface LoqedStatus {
  bolt: BoltState;
  lockOnline: boolean;
  /** null while the lock is offline (the bridge reports -1). */
  battery: number | null;
  batteryType: string | null;
  batteryVoltage: number | null;
  mac: string;
  macBle: string | null;
  wifi: number | null;
  ble: number | null;
  webhooks: number;
  ip: string | null;
  upTimestamp: number | null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

/** Parse `GET /status` defensively (unknown extra fields are ignored). Throws when it is not a LOQED status. */
export function parseStatus(json: unknown): LoqedStatus {
  const o = (json ?? {}) as Record<string, unknown>;
  if (typeof o !== 'object' || typeof o.bridge_mac_wifi !== 'string' || !o.bridge_mac_wifi) {
    throw new Error('Not a LOQED bridge status response');
  }
  const bat = num(o.battery_percentage);
  return {
    bolt: o.bolt_state !== undefined ? boltFromAny(o.bolt_state) : boltFromAny(o.bolt_state_numeric),
    lockOnline: o.lock_online === 1 || o.lock_online === true,
    battery: bat === null || bat < 0 ? null : bat,
    batteryType: strOrNull(o.battery_type),
    batteryVoltage: num(o.battery_voltage),
    mac: normaliseMac(o.bridge_mac_wifi),
    macBle: typeof o.bridge_mac_ble === 'string' ? normaliseMac(o.bridge_mac_ble) : null,
    wifi: num(o.wifi_strength),
    ble: num(o.ble_strength),
    webhooks: num(o.webhooks_number) ?? 0,
    ip: strOrNull(o.ip_address),
    upTimestamp: num(o.up_timestamp),
  };
}

export type WebhookKind = 'reached' | 'transition' | 'battery' | 'online';

export interface LoqedWebhookEvent {
  kind: WebhookKind;
  /** The state reached ('reached') or being moved to ('transition'); 'unknown' otherwise. */
  state: BoltState;
  /** The key that operated the lock; null when 255 (unknown) or absent. */
  keyLocalId: number | null;
  battery: number | null;
  batteryType: string | null;
  wifi: number | null;
  /** -1 from the bridge means it has lost the lock over BLE (kept as -1 here). */
  ble: number | null;
  /** For 'online' events: whether the lock is reachable (false when BLE is -1). */
  online: boolean | null;
  mac: string | null;
}

/** Normalise a bridge webhook body. event_type is matched case-insensitively. */
export function parseWebhook(json: unknown): LoqedWebhookEvent {
  const o = (json ?? {}) as Record<string, unknown>;
  const et = typeof o.event_type === 'string' ? o.event_type.trim().toLowerCase() : '';
  const requested =
    o.requested_state !== undefined && o.requested_state !== null && o.requested_state !== ''
      ? boltFromAny(o.requested_state)
      : o.requested_state_numeric !== undefined
        ? boltFromAny(o.requested_state_numeric)
        : et
          ? boltFromAny(et.replace(/^(state_changed_|go_?to_state_|goto_)/, ''))
          : 'unknown';
  let kind: WebhookKind;
  if (et.startsWith('state_changed')) kind = 'reached';
  else if (et.startsWith('go_to') || et.startsWith('goto')) kind = 'transition';
  else if (et.includes('battery')) kind = 'battery';
  else if (et.includes('online')) kind = 'online';
  else kind = requested !== 'unknown' ? 'reached' : 'battery';
  const key = num(o.key_local_id);
  const bat = num(o.battery_percentage);
  const ble = num(o.ble_strength);
  return {
    kind,
    state: requested,
    keyLocalId: key === null || key === 255 ? null : key,
    battery: bat === null || bat < 0 ? null : bat,
    batteryType: strOrNull(o.battery_type),
    wifi: num(o.wifi_strength),
    ble,
    online: kind === 'online' ? ble !== -1 : null,
    mac: typeof o.mac_wifi === 'string' ? normaliseMac(o.mac_wifi) : null,
  };
}
