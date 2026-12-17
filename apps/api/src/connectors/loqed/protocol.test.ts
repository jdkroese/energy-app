// LOQED protocol golden vectors (docs/55) — fake keys, reproduced from HA's loqedAPI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  boltFromAny,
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
} from './protocol';

const secretB64 = 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=';
const bridgeKeyB64 = 'ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0A=';
const bridgeKeyB64Double = 'SVNJakpDVW1KeWdwS2lzc0xTNHZNREV5TXpRMU5qYzRPVG83UEQwK1AwQT0=';
const nowSec = 1797518366;
const keyLocalId = 3;
const bridgeKey = Buffer.from(Array.from({ length: 32 }, (_, i) => 0x21 + i));

test('bridge key normalises single and double base64 to the same 32 bytes', () => {
  assert.deepEqual(normaliseBridgeKey(bridgeKeyB64), bridgeKey);
  assert.deepEqual(normaliseBridgeKey(bridgeKeyB64Double), bridgeKey);
  assert.throws(() => normaliseBridgeKey('not base64!!'));
  assert.throws(() => normaliseBridgeKey('AQIDBA=='));
});

test('command vectors: OPEN / DAY_LOCK / NIGHT_LOCK', () => {
  const open = buildCommand(1, keyLocalId, secretB64, nowSec);
  assert.equal(open.b64, 'AAAAAAAAAAACBwAAAABrI/QeYtwq35VgG7IYJh8ROu2x5D0jc4+fMr2RQ6k4IgXJ5UIDAQE=');
  assert.equal(open.quoted, 'AAAAAAAAAAACBwAAAABrI/QeYtwq35VgG7IYJh8ROu2x5D0jc4%2BfMr2RQ6k4IgXJ5UIDAQE%3D');
  const day = buildCommand(2, keyLocalId, secretB64, nowSec);
  assert.equal(day.b64, 'AAAAAAAAAAACBwAAAABrI/QeoTe4NI4ZWhjXNPi08P64RSdDWcVfXH+lGPuMIeDuCLwDAQI=');
  const night = buildCommand(3, keyLocalId, secretB64, nowSec);
  assert.equal(night.b64, 'AAAAAAAAAAACBwAAAABrI/QekKjCpUK4NJAcbtk4v3waE9/Cy7er2n00LaVey2lwFnsDAQM=');
  for (const c of [open, day, night]) assert.equal(Buffer.from(c.b64, 'base64').length, 53);
});

test('command rejects a bad key id / secret', () => {
  assert.throws(() => buildCommand(3, 255, secretB64, nowSec));
  assert.throws(() => buildCommand(3, 3, '%%%', nowSec));
});

test('webhook management hashes', () => {
  assert.equal(listHash(bridgeKey, nowSec), 'd7ea80272e30134d729de24572d2cff290977198d5036de9b1d2a6c2cd3b9f42');
  assert.equal(
    createHash('http://192.168.1.138:3019/lan/loqed/loqed-70b8f61a9a4c', 511, bridgeKey, nowSec),
    '2e9c65e35d600a9cf8c1316ad8bef52890ca91f7efc601dfc1c6000a5be20f06',
  );
  assert.equal(deleteHash(7, bridgeKey, nowSec), 'a60bfa5e04418bd7aee89acc4c2e15a09f061e36a04382f8b68e5d2ce6d0e361');
});

test('webhookBody sets all nine trigger keys for flags 511', () => {
  const b = webhookBody('http://x', 511);
  assert.equal(Object.keys(b).length, 10);
  assert.ok(Object.entries(b).filter(([k]) => k !== 'url').every(([, v]) => v === 1));
  assert.equal(webhookBody('http://x', 1).trigger_state_changed_latch, 0);
});

const cbBody = Buffer.from(
  '{"mac_wifi":"70b8f61a9a4c","requested_state":"NIGHT_LOCK","event_type":"STATE_CHANGED_NIGHT_LOCK","key_local_id":3}',
);
const cbHash = '785c9b783d91ae85b7eb3823553517223aaa67110b76baf74bad26be03e93567';

test('callback verification: ok', () => {
  const r = verifyCallback(cbBody, String(nowSec), cbHash, bridgeKey, nowSec + 2, 30);
  assert.deepEqual(r, { ok: true, skewSec: 2 });
});
test('callback verification: bad hash, tampered body, missing headers, stale', () => {
  const bad = cbHash.replace(/^7/, '8');
  assert.deepEqual(verifyCallback(cbBody, String(nowSec), bad, bridgeKey, nowSec, 30), { ok: false, reason: 'bad-hash' });
  const tampered = Buffer.from(cbBody.toString().replace('NIGHT_LOCK', 'OPEN'));
  assert.deepEqual(verifyCallback(tampered, String(nowSec), cbHash, bridgeKey, nowSec, 30), { ok: false, reason: 'bad-hash' });
  assert.deepEqual(verifyCallback(cbBody, undefined, cbHash, bridgeKey, nowSec, 30), { ok: false, reason: 'missing-headers' });
  assert.deepEqual(verifyCallback(cbBody, String(nowSec), undefined, bridgeKey, nowSec, 30), { ok: false, reason: 'missing-headers' });
  assert.deepEqual(verifyCallback(cbBody, String(nowSec), cbHash, bridgeKey, nowSec + 31, 30), { ok: false, reason: 'stale' });
});
test('callback MAC check', () => {
  const body = JSON.parse(cbBody.toString());
  assert.equal(macMatches(body, '70b8f61a9a4c'), true);
  assert.equal(macMatches(body, 'e831cd1a1bd0'), false);
  assert.equal(macMatches({ requested_state: 'OPEN' }, 'e831cd1a1bd0'), true);
});

const status1 =
  '{"battery_percentage":72,"battery_type":"NICKEL_METAL_HYDRIDE","battery_type_numeric":1,"battery_voltage":10.243,"bolt_state":"night_lock","bolt_state_numeric":3,"bridge_mac_wifi":"70b8f61a9a4c","bridge_mac_ble":"70b8f61a9a4e","lock_online":1,"webhooks_number":0,"ip_address":"192.168.1.122","up_timestamp":1797518366,"wifi_strength":91,"ble_strength":88}';
const status2 =
  '{"battery_percentage":100,"battery_type":"NICKEL_METAL_HYDRIDE","battery_type_numeric":1,"battery_voltage":10.835,"bolt_state":"open","bolt_state_numeric":1,"bridge_mac_wifi":"e831cd1a1bd0","bridge_mac_ble":"e831cd1a1bd2","lock_online":1,"webhooks_number":0,"ip_address":"192.168.1.196","up_timestamp":1797518464,"wifi_strength":51,"ble_strength":20}';

test('parseStatus on both real fixtures', () => {
  const a = parseStatus(JSON.parse(status1));
  assert.equal(a.bolt, 'night_lock');
  assert.equal(a.mac, '70b8f61a9a4c');
  assert.equal(a.battery, 72);
  assert.equal(a.lockOnline, true);
  assert.equal(a.wifi, 91);
  assert.equal(a.ble, 88);
  assert.equal(a.ip, '192.168.1.122');
  assert.equal(a.webhooks, 0);
  const b = parseStatus(JSON.parse(status2));
  assert.equal(b.bolt, 'open');
  assert.equal(b.mac, 'e831cd1a1bd0');
  assert.equal(b.battery, 100);
  assert.equal(b.ble, 20);
});
test('parseStatus: offline battery -1 is null, extras ignored, garbage throws', () => {
  const s = parseStatus({ ...JSON.parse(status1), battery_percentage: -1, lock_online: 0, extra: 1 });
  assert.equal(s.battery, null);
  assert.equal(s.lockOnline, false);
  assert.throws(() => parseStatus({}));
  assert.throws(() => parseStatus(null));
});

test('boltFromAny', () => {
  assert.equal(boltFromAny('NIGHT_LOCK'), 'night_lock');
  assert.equal(boltFromAny(2), 'day_lock');
  assert.equal(boltFromAny(1), 'open');
  assert.equal(boltFromAny(0), 'unknown');
  assert.equal(boltFromAny('nonsense'), 'unknown');
  assert.equal(boltFromAny(undefined), 'unknown');
});

test('parseWebhook: reached, transition, battery, online', () => {
  const reached = parseWebhook(JSON.parse(cbBody.toString()));
  assert.equal(reached.kind, 'reached');
  assert.equal(reached.state, 'night_lock');
  assert.equal(reached.keyLocalId, 3);
  assert.equal(reached.mac, '70b8f61a9a4c');
  const tr = parseWebhook({ requested_state: 'OPEN', event_type: 'GO_TO_STATE_OPEN', key_local_id: 255 });
  assert.equal(tr.kind, 'transition');
  assert.equal(tr.state, 'open');
  assert.equal(tr.keyLocalId, null);
  const bat = parseWebhook({ event_type: 'BATTERY_LEVEL', battery_percentage: 18, battery_type: 'ALKALINE' });
  assert.equal(bat.kind, 'battery');
  assert.equal(bat.battery, 18);
  const off = parseWebhook({ event_type: 'ONLINE_STATUS', ble_strength: -1, battery_percentage: -1 });
  assert.equal(off.kind, 'online');
  assert.equal(off.online, false);
  assert.equal(off.battery, null);
  assert.equal(parseWebhook({ event_type: 'ONLINE_STATUS', ble_strength: 70 }).online, true);
  assert.equal(parseWebhook({ event_type: 'state_changed_latch' }).state, 'day_lock');
});
