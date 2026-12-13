// Tests for docs/54 — "Sync devices": cloud merge, LAN locate, sync orchestration, self-heal gate.
// Run from apps/api (TUYA_LOCAL_ENABLED=0 is REQUIRED or importing tuya-local binds UDP sockets):
//   TUYA_LOCAL_ENABLED=0 node --import tsx --test src/connectors/tuya-sync.test.ts
//
// No network anywhere: the LAN probe and sweep are injected, the cloud listing is injected. The
// registry is re-seeded from a scratch tuya-local.json before each test (reloadRegistry).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuya-sync-test-'));
process.env.DATA_DIR = scratchDir;
process.env.STATE_FILE = path.join(scratchDir, 'state.json');
process.env.EVENTS_LOG_FILE = path.join(scratchDir, 'events.jsonl');
process.env.TUYA_LOCAL_ENABLED = '0';

const tuyaLocal = await import('./tuya-local');
const tuya = await import('./tuya');

const KEY_A = 'aaaaaaaaaaaaaaaa';
const KEY_B = 'bbbbbbbbbbbbbbbb';
const KEY_C = 'cccccccccccccccc';

interface SeedDevice {
  id: string;
  name?: string;
  category?: string;
  localKey?: string;
  lanIp?: string;
  version?: string;
  sub?: boolean;
  productId?: string;
  dpMap?: Record<string, number>;
}

function seed(devices: SeedDevice[]): void {
  const file = path.join(scratchDir, 'tuya-local.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      devices: devices.map((d) => ({
        id: d.id,
        name: d.name ?? d.id,
        category: d.category ?? 'kg',
        ip: '203.0.113.1',
        localKey: d.localKey ?? KEY_A,
        lanIp: d.lanIp ?? '',
        version: d.version ?? '',
        sub: d.sub ?? false,
        online: true,
        productId: d.productId ?? 'p1',
        ...(d.dpMap ? { dpMap: d.dpMap } : {}),
      })),
    }),
  );
  tuyaLocal.reloadRegistry();
  for (const d of devices) tuyaLocal.__setHealthForTest(d.id, undefined);
}

const okHealth = () => ({ consecutiveFailures: 0, lastOkAt: Date.now(), lastFailAt: null, lastError: null });
const lostHealth = () => ({ consecutiveFailures: 9, lastOkAt: null, lastFailAt: Date.now(), lastError: 'x' });
const entryOf = (id: string) => tuyaLocal.listRegistry().find((e) => e.id === id)!;

// ---- mergeCloudRecord ------------------------------------------------------------------

test('mergeCloudRecord: unknown id is added with no lanIp/version/dpMap and the cloud WAN ip', () => {
  const m = tuyaLocal.mergeCloudRecord(undefined, {
    id: 'bfnew', name: 'Jacuzzi', category: 'kg', ip: '5.6.7.8', local_key: KEY_A, product_id: 'pp', online: true,
  });
  assert.equal(m.change, 'added');
  assert.equal(m.entry.lanIp, '');
  assert.equal(m.entry.version, '');
  assert.equal(m.entry.dpMap, undefined);
  assert.equal(m.entry.wanIp, '5.6.7.8');
  assert.equal(m.entry.localKey, KEY_A);
  assert.equal(m.entry.sub, false);
});

test('mergeCloudRecord: a rotated key replaces the stored one but keeps lanIp/version/dpMap', () => {
  const prev = { id: 'bf1', name: 'CB', category: 'tdq', wanIp: '1.1.1.1', lanIp: '192.168.1.183', localKey: KEY_A,
    version: '3.4', sub: false, online: true, productId: 'p1', dpMap: { switch_1: 1 } };
  const m = tuyaLocal.mergeCloudRecord(prev, { id: 'bf1', name: 'CB', category: 'tdq', ip: '1.1.1.1', local_key: KEY_B, product_id: 'p1' });
  assert.equal(m.change, 'key-rotated');
  assert.equal(m.entry.localKey, KEY_B);
  assert.equal(m.entry.lanIp, '192.168.1.183');
  assert.equal(m.entry.version, '3.4');
  assert.deepEqual(m.entry.dpMap, { switch_1: 1 });
  assert.equal(prev.localKey, KEY_A, 'input is never mutated');
});

test('mergeCloudRecord: an empty or invalid cloud key never overwrites the stored key', () => {
  const prev = { id: 'bf1', name: 'X', category: 'kg', wanIp: '', lanIp: '1.2.3.4', localKey: KEY_A, version: '3.3',
    sub: false, online: true, productId: 'p1' };
  for (const bad of [undefined, '', 'short', 'x'.repeat(17)]) {
    const m = tuyaLocal.mergeCloudRecord(prev, { id: 'bf1', name: 'X', local_key: bad });
    assert.equal(m.entry.localKey, KEY_A);
    assert.notEqual(m.change, 'key-rotated');
  }
});

test('mergeCloudRecord: rename is an update that flags renamed; identical record is unchanged', () => {
  const prev = { id: 'bf1', name: 'Old', category: 'kg', wanIp: '9.9.9.9', lanIp: '', localKey: KEY_A, version: '',
    sub: false, online: true, productId: 'p1' };
  const r = tuyaLocal.mergeCloudRecord(prev, { id: 'bf1', name: 'New', category: 'kg', ip: '9.9.9.9', local_key: KEY_A, product_id: 'p1', online: true });
  assert.equal(r.change, 'updated');
  assert.equal(r.renamed, true);
  assert.equal(r.entry.name, 'New');
  const same = tuyaLocal.mergeCloudRecord(prev, { id: 'bf1', name: 'Old', category: 'kg', ip: '9.9.9.9', local_key: KEY_A, product_id: 'p1', online: true });
  assert.equal(same.change, 'unchanged');
  assert.equal(same.entry, prev);
});

test('mergeCloudRecord: a changed productId drops the dpMap; an empty one does not', () => {
  const prev = { id: 'bf1', name: 'X', category: 'kg', wanIp: '', lanIp: '1.2.3.4', localKey: KEY_A, version: '3.3',
    sub: false, online: true, productId: 'p1', dpMap: { switch_1: 1 } };
  const dropped = tuyaLocal.mergeCloudRecord(prev, { id: 'bf1', name: 'X', product_id: 'p2' });
  assert.equal(dropped.entry.dpMap, undefined);
  assert.equal(dropped.dpMapDropped, true);
  assert.equal(dropped.entry.lanIp, '1.2.3.4');
  const kept = tuyaLocal.mergeCloudRecord(prev, { id: 'bf1', name: 'X', product_id: '' });
  assert.deepEqual(kept.entry.dpMap, { switch_1: 1 });
});

test('mergeCloudRecord: the sub flag follows the cloud', () => {
  assert.equal(tuyaLocal.mergeCloudRecord(undefined, { id: 'bfsub', sub: true }).entry.sub, true);
  const prev = { id: 'bf1', name: 'X', category: 'kg', wanIp: '', lanIp: '', localKey: KEY_A, version: '', sub: false, online: true, productId: '' };
  assert.equal(tuyaLocal.mergeCloudRecord(prev, { id: 'bf1', sub: true }).entry.sub, true);
});

test('upsertFromCloud: adds, rotates (clearing health), reports missing, never deletes', () => {
  seed([
    { id: 'bf-keep', name: 'Keep', lanIp: '10.0.0.5', localKey: KEY_A },
    { id: 'bf-rot', name: 'Rot', lanIp: '10.0.0.6', localKey: KEY_A },
  ]);
  tuyaLocal.__setHealthForTest('bf-rot', lostHealth());
  const rep = tuyaLocal.upsertFromCloud([
    { id: 'bf-rot', name: 'Rot', category: 'kg', local_key: KEY_B, product_id: 'p1' },
    { id: 'bf-add', name: 'Added', category: 'kg', local_key: KEY_C },
  ]);
  assert.deepEqual(rep.added.map((d) => d.id), ['bf-add']);
  assert.deepEqual(rep.keyRotated.map((d) => d.id), ['bf-rot']);
  assert.deepEqual(rep.missingFromCloud.map((d) => d.id), ['bf-keep']);
  assert.ok(tuyaLocal.listRegistry().some((e) => e.id === 'bf-keep'), 'never deleted');
  assert.equal(entryOf('bf-rot').localKey, KEY_B);
  const diag = tuyaLocal.getDiagnostics().devices.find((d) => d.id === 'bf-rot')!;
  assert.equal(diag.failures, 0, 'health cleared on key rotation');
  assert.ok(!JSON.stringify(rep).includes(KEY_B), 'report never carries a key');
});

// ---- Pure selection helpers ------------------------------------------------------------

test('selectLocateTargets: missing ip, lost, forced; skips sub, gateway, keyless; lostOnly narrows', () => {
  const mk = (o: Partial<ReturnType<typeof entryOf>> & { id: string }) => ({
    name: o.id, category: 'kg', wanIp: '', lanIp: '1.1.1.1', localKey: KEY_A, version: '', sub: false, online: true, productId: '', ...o,
  });
  const entries = [
    mk({ id: 'noip', lanIp: '' }),
    mk({ id: 'lost' }),
    mk({ id: 'fine' }),
    mk({ id: 'sub', lanIp: '', sub: true }),
    mk({ id: 'gw', lanIp: '', category: 'wg2' }),
    mk({ id: 'nokey', lanIp: '', localKey: '' }),
    mk({ id: 'forced' }),
  ];
  const h = (id: string) => (id === 'lost' ? lostHealth() : id === 'fine' ? okHealth() : undefined);
  const all = tuyaLocal.selectLocateTargets(entries, h, { forceIds: ['forced'] });
  assert.deepEqual(all.map((t) => `${t.entry.id}:${t.reason}`).sort(), ['forced:forced', 'lost:lost', 'noip:no-lan-ip']);
  const lostOnly = tuyaLocal.selectLocateTargets(entries, h, { lostOnly: true });
  assert.deepEqual(lostOnly.map((t) => t.entry.id), ['lost']);
});

test('unclaimedIps / candidateIps: sightings + sweep minus healthy-claimed; own ip first', () => {
  const e = (id: string, lanIp: string) => ({ id, name: id, category: 'kg', wanIp: '', lanIp, localKey: KEY_A, version: '', sub: false, online: true, productId: '' });
  const entries = [e('healthy', '10.0.0.1'), e('lost', '10.0.0.2'), e('cold', '10.0.0.3')];
  const h = (id: string) => (id === 'healthy' ? okHealth() : id === 'lost' ? lostHealth() : undefined);
  const un = tuyaLocal.unclaimedIps(entries, h, ['10.0.0.1', '10.0.0.9'], ['10.0.0.9', '10.0.0.2', '10.0.0.7']);
  assert.deepEqual(un.sort(), ['10.0.0.2', '10.0.0.7', '10.0.0.9']);
  assert.deepEqual(tuyaLocal.candidateIps(e('t', '10.0.0.2'), un.sort()), ['10.0.0.2', '10.0.0.7', '10.0.0.9']);
  assert.deepEqual(tuyaLocal.candidateIps(e('t', ''), ['a', 'b']), ['a', 'b']);
});

test('probeVersions: known; same-productId sibling first; v3.5 sighting; else 3.4/3.3/3.5', () => {
  const e = { id: 'x', name: 'x', category: 'kg', wanIp: '', lanIp: '', localKey: KEY_A, version: '', sub: false, online: true, productId: '' };
  const sightings = new Set(['10.0.0.8']);
  assert.deepEqual(tuyaLocal.probeVersions({ ...e, version: '3.4' }, '10.0.0.8', sightings), ['3.4']);
  assert.deepEqual(tuyaLocal.probeVersions(e, '10.0.0.8', sightings), ['3.5']);
  assert.deepEqual(tuyaLocal.probeVersions(e, '10.0.0.9', sightings), ['3.4', '3.3', '3.5']);
  assert.deepEqual(tuyaLocal.probeVersions({ ...e, version: '3.1' }, '10.0.0.9', sightings), ['3.4', '3.3', '3.5']);
  const sib = { ...e, id: 'sib', productId: 'pSY1', version: '3.5' };
  const me = { ...e, productId: 'pSY1' };
  assert.deepEqual(tuyaLocal.probeVersions(me, '10.0.0.9', sightings, [sib, me]), ['3.5', '3.4', '3.3']);
  assert.deepEqual(
    tuyaLocal.probeVersions(me, '10.0.0.9', sightings, [{ ...sib, version: '3.3' }]),
    ['3.3', '3.4', '3.5'],
  );
  assert.deepEqual(tuyaLocal.probeVersions(me, '10.0.0.9', sightings, [{ ...sib, productId: 'other' }]), ['3.4', '3.3', '3.5']);
  assert.deepEqual(tuyaLocal.probeVersions(e, '10.0.0.9', sightings, [{ ...sib, productId: '' }]), ['3.4', '3.3', '3.5'], 'empty productId never matches');
});

test('candidateIps: own address is skipped when another healthy device now holds it', () => {
  const t = { id: 't', name: 't', category: 'kg', wanIp: '', lanIp: '10.0.0.2', localKey: KEY_A, version: '', sub: false, online: true, productId: '' };
  const claimed = new Set(['10.0.0.2', '10.0.0.3']);
  assert.deepEqual(tuyaLocal.candidateIps(t, ['10.0.0.3', '10.0.0.4'], claimed), ['10.0.0.4']);
  const other = { ...t, id: 'o' };
  const h = (id: string) => (id === 'o' ? okHealth() : undefined);
  assert.deepEqual([...tuyaLocal.claimedIps([t, other], h)], ['10.0.0.2']);
  assert.deepEqual([...tuyaLocal.claimedIps([t, other], h, 'o')], [], 'the target itself is excluded');
});

test('locateOnLan: never probes the own address of a target when a healthy device holds it; sweep gets the skip set', async () => {
  seed([
    { id: 'bf-t', name: 'T', lanIp: '10.0.0.77', version: '3.4', localKey: KEY_A },
    { id: 'bf-h', name: 'H', lanIp: '10.0.0.77', version: '3.4', localKey: KEY_B },
  ]);
  tuyaLocal.__setHealthForTest('bf-t', lostHealth());
  tuyaLocal.__setHealthForTest('bf-h', okHealth());
  const probed: string[] = [];
  let skipSeen: string[] = [];
  await tuyaLocal.locateOnLan({
    sweep: true,
    sweepFn: async (skip) => {
      skipSeen = [...skip];
      return ['10.0.0.78'];
    },
    probe: async (_e, ip) => (probed.push(ip), false),
  });
  assert.deepEqual(skipSeen, ['10.0.0.77']);
  assert.deepEqual(probed, ['10.0.0.78']);
});

test('cloud-only categories (wsdcg, sfkzq): never located, no no-key entry, state cloud-only', async () => {
  seed([
    { id: 'bf-th', name: 'Temp sensor', category: 'wsdcg', localKey: KEY_A },
    { id: 'bf-wt', name: 'Water timer', category: 'sfkzq', localKey: '' },
  ]);
  let n = 0;
  const rep = await tuyaLocal.locateOnLan({ sweep: true, sweepFn: async () => ['10.0.4.1'], probe: async () => (n++, false) });
  assert.equal(n, 0);
  assert.deepEqual(rep.unresolved, []);
  assert.equal(tuyaLocal.getDiagnostics().devices.find((d) => d.id === 'bf-th')!.state, 'cloud-only');
  assert.equal(tuyaLocal.getDiagnostics().devices.find((d) => d.id === 'bf-wt')!.state, 'cloud-only');
});

test('lanSubnetBase: first private non-internal IPv4 /24 only', () => {
  const ifaces = {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    pub: [{ address: '8.8.8.8', family: 'IPv4', internal: false }],
    eth0: [{ address: '192.168.1.42', family: 'IPv4', internal: false }],
  } as unknown as NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  assert.equal(tuyaLocal.lanSubnetBase(ifaces), '192.168.1');
  assert.equal(tuyaLocal.lanSubnetBase({}), null);
});

// ---- locateOnLan -----------------------------------------------------------------------

test('locateOnLan: finds a new device (no lanIp) via the sweep and persists lanIp + version', async () => {
  seed([{ id: 'bf-new', name: 'New', localKey: KEY_A }]);
  const calls: string[] = [];
  const rep = await tuyaLocal.locateOnLan({
    sweepFn: async () => ['10.0.0.20', '10.0.0.21'],
    sweep: true,
    probe: async (_e, ip, v) => {
      calls.push(`${ip}@${v}`);
      return ip === '10.0.0.21' && v === '3.4';
    },
  });
  assert.equal(rep.located.length, 1);
  assert.deepEqual(
    { ip: rep.located[0].lanIp, v: rep.located[0].version, how: rep.located[0].how, prev: rep.located[0].previousIp },
    { ip: '10.0.0.21', v: '3.4', how: 'new', prev: '' },
  );
  assert.equal(entryOf('bf-new').lanIp, '10.0.0.21');
  assert.equal(entryOf('bf-new').version, '3.4');
  assert.deepEqual(rep.unresolved, []);
  assert.ok(!JSON.stringify(rep).includes(KEY_A));
});

test('locateOnLan: a lost v3.5 device that moved is found at the new address (how: moved)', async () => {
  seed([
    { id: 'bf-fan', name: 'Naya Ceiling Fan', lanIp: '10.0.0.117', version: '3.5', localKey: KEY_A },
    { id: 'bf-ok', name: 'Healthy', lanIp: '10.0.0.50', version: '3.4', localKey: KEY_B },
  ]);
  tuyaLocal.__setHealthForTest('bf-fan', lostHealth());
  tuyaLocal.__setHealthForTest('bf-ok', okHealth());
  const probed: string[] = [];
  const rep = await tuyaLocal.locateOnLan({
    sweep: true,
    sweepFn: async () => ['10.0.0.50', '10.0.0.117', '10.0.0.121'],
    probe: async (_e, ip) => {
      probed.push(ip);
      return ip === '10.0.0.121';
    },
  });
  assert.equal(probed[0], '10.0.0.117', 'own address is tried first');
  assert.ok(!probed.includes('10.0.0.50'), 'an address held by a healthy device is never probed');
  assert.equal(rep.located[0].how, 'moved');
  assert.equal(rep.located[0].previousIp, '10.0.0.117');
  assert.equal(entryOf('bf-fan').lanIp, '10.0.0.121');
  assert.equal(tuyaLocal.getDiagnostics().devices.find((d) => d.id === 'bf-fan')!.failures, 0, 'health marked OK');
});

test('locateOnLan: a re-keyed device answering at its own address is new-key', async () => {
  seed([{ id: 'bf-cb', name: 'CB car charger', lanIp: '10.0.0.183', version: '3.4', localKey: KEY_B }]);
  const rep = await tuyaLocal.locateOnLan({
    forceIds: ['bf-cb'],
    probe: async (_e, ip) => ip === '10.0.0.183',
  });
  assert.equal(rep.located[0].how, 'new-key');
  assert.equal(rep.located[0].lanIp, '10.0.0.183');
});

test('locateOnLan: not-found and no-key are reported; never throws', async () => {
  seed([
    { id: 'bf-gone', name: 'Gone', localKey: KEY_A },
    { id: 'bf-nokey', name: 'No key', localKey: '' },
  ]);
  const rep = await tuyaLocal.locateOnLan({ sweep: true, sweepFn: async () => ['10.0.0.30'], probe: async () => false });
  assert.deepEqual(rep.located, []);
  assert.deepEqual(
    rep.unresolved.map((u) => `${u.id}:${u.reason}`).sort(),
    ['bf-gone:not-found', 'bf-nokey:no-key'],
  );
  assert.equal(rep.scanned, 1);
});

test('locateOnLan: never probes one address concurrently; stops a target once found', async () => {
  seed([
    { id: 'bf-a', name: 'A', localKey: KEY_A },
    { id: 'bf-b', name: 'B', localKey: KEY_B },
    { id: 'bf-c', name: 'C', localKey: KEY_C },
  ]);
  const active = new Map<string, number>();
  let maxPerIp = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const rep = await tuyaLocal.locateOnLan({
    sweep: true,
    sweepFn: async () => ['10.0.1.1', '10.0.1.2', '10.0.1.3', '10.0.1.4', '10.0.1.5', '10.0.1.6'],
    concurrency: 4,
    probe: async (e, ip, v) => {
      active.set(ip, (active.get(ip) ?? 0) + 1);
      inFlight++;
      maxPerIp = Math.max(maxPerIp, active.get(ip)!);
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      active.set(ip, active.get(ip)! - 1);
      inFlight--;
      return e.id === 'bf-a' && ip === '10.0.1.2' && v === '3.5';
    },
  });
  assert.equal(maxPerIp, 1);
  assert.ok(maxInFlight <= 4);
  assert.deepEqual(rep.located.map((l) => l.id), ['bf-a']);
  assert.deepEqual(rep.unresolved.map((u) => u.id).sort(), ['bf-b', 'bf-c']);
});

test('locateOnLan: respects the attempt cap and the wall-time cap', async () => {
  seed([{ id: 'bf-x', name: 'X', localKey: KEY_A }]);
  const ips = Array.from({ length: 40 }, (_, i) => `10.0.2.${i + 1}`);
  let n = 0;
  await tuyaLocal.locateOnLan({ sweep: true, sweepFn: async () => ips, maxAttempts: 5, probe: async () => (n++, false) });
  assert.equal(n, 5);

  n = 0;
  const t0 = Date.now();
  const rep = await tuyaLocal.locateOnLan({
    sweep: true,
    sweepFn: async () => ips,
    maxMs: 80,
    concurrency: 1,
    probe: async () => {
      n++;
      await new Promise((r) => setTimeout(r, 30));
      return false;
    },
  });
  assert.ok(n >= 1 && n <= 5, `stopped on time, probes=${n}`);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(rep.unresolved[0].reason, 'not-found');
});

test('locateOnLan: a second concurrent call shares the first run', async () => {
  seed([{ id: 'bf-s', name: 'S', localKey: KEY_A }]);
  let n = 0;
  const opts = {
    sweep: true,
    sweepFn: async () => ['10.0.3.1'],
    probe: async () => {
      n++;
      await new Promise((r) => setTimeout(r, 20));
      return false;
    },
  };
  const p1 = tuyaLocal.locateOnLan(opts);
  const p2 = tuyaLocal.locateOnLan(opts);
  assert.equal(p1, p2);
  await p1;
  assert.equal(n, 3, 'one run only (3 versions on one address)');
  const p3 = tuyaLocal.locateOnLan(opts);
  assert.notEqual(p3, p1, 'a finished run is not reused');
  await p3;
});

// ---- Sync orchestration ----------------------------------------------------------------

test('syncDevices: cloud failure (28841002) -> friendly error, LAN step still ran, dpMaps null', async () => {
  seed([{ id: 'bf-lan', name: 'Lan', localKey: KEY_A }]);
  let located = 0;
  const rep = await tuya.syncDevices({
    configured: true,
    listRaw: async () => {
      throw new Error('Tuya /v1.0/iot-01/associated-users/devices failed: IoT Core service subscription has expired (code 28841002)');
    },
    locate: async (o) => {
      located++;
      assert.equal(o.sweep, true);
      return { located: [{ id: 'bf-lan', name: 'Lan', lanIp: '10.0.0.9', version: '3.4', previousIp: '', how: 'new' }], unresolved: [], scanned: 3, ms: 5 };
    },
  });
  assert.equal(rep.cloud.ok, false);
  if (!rep.cloud.ok) assert.match(rep.cloud.error, /subscription expired — extend the IoT Core trial/);
  assert.equal(located, 1);
  assert.equal(rep.lan.located.length, 1);
  assert.equal(rep.dpMaps, null);
});

test('syncDevices: success path adds, rotates, locates (forcing rotated ids) and captures maps', async () => {
  seed([{ id: 'bf-rot', name: 'CB', lanIp: '10.0.0.183', version: '3.4', localKey: KEY_A, dpMap: { switch_1: 1 } }]);
  let forced: string[] = [];
  const mapped: string[] = [];
  const rep = await tuya.syncDevices({
    configured: true,
    listRaw: async () => [
      { id: 'bf-rot', name: 'CB', category: 'kg', local_key: KEY_B, product_id: 'p1' },
      { id: 'bf-add', name: 'Mushroom', category: 'kg', local_key: KEY_C, product_id: 'p9' },
    ],
    locate: async (o) => {
      forced = o.forceIds ?? [];
      return { located: [], unresolved: [{ id: 'bf-add', name: 'Mushroom', reason: 'not-found' }], scanned: 2, ms: 1 };
    },
    dpMaps: async (id) => {
      mapped.push(id);
      tuyaLocal.setDpMap(id, new Map([['switch_1', 1]]));
    },
  });
  assert.ok(rep.cloud.ok);
  if (rep.cloud.ok) {
    assert.equal(rep.cloud.devices, 2);
    assert.deepEqual(rep.cloud.added.map((d) => d.name), ['Mushroom']);
    assert.deepEqual(rep.cloud.keyRotated.map((d) => d.name), ['CB']);
  }
  assert.deepEqual(forced, ['bf-rot']);
  assert.deepEqual(mapped, ['bf-add'], 'only devices lacking a control map are fetched');
  assert.deepEqual(rep.dpMaps?.captured.map((d) => d.id), ['bf-add']);
  assert.deepEqual(rep.dpMaps?.failed, []);
  assert.equal(entryOf('bf-rot').localKey, KEY_B);
  assert.ok(!JSON.stringify(rep).includes(KEY_B) && !JSON.stringify(rep).includes(KEY_C), 'no key in the report');
});

test('friendlyCloudError: maps the two known codes, passes anything else through', () => {
  assert.match(tuya.friendlyCloudError(new Error('x (code 28841002)')), /subscription expired/);
  assert.match(tuya.friendlyCloudError(new Error('x (code 28841004)')), /quota exhausted/);
  assert.equal(tuya.friendlyCloudError(new Error('boom')), 'boom');
});

// ---- Self-heal gate + diagnostics state -------------------------------------------------

test('selfHealShouldRun: needs a lost device AND an unclaimed candidate address', () => {
  const e = (id: string, lanIp: string) => ({ id, name: id, category: 'kg', wanIp: '', lanIp, localKey: KEY_A, version: '', sub: false, online: true, productId: '' });
  const lost = (id: string) => (id === 'lost' ? lostHealth() : okHealth());
  assert.equal(tuyaLocal.selfHealShouldRun([e('fine', '10.0.0.1')], () => okHealth(), ['10.0.0.9']), false, 'nothing lost');
  assert.equal(tuyaLocal.selfHealShouldRun([e('lost', '10.0.0.2')], lost, []), false, 'no candidate address');
  assert.equal(tuyaLocal.selfHealShouldRun([e('lost', '10.0.0.2'), e('fine', '10.0.0.1')], lost, ['10.0.0.1']), false, 'only candidate is held by a healthy device');
  assert.equal(tuyaLocal.selfHealShouldRun([e('lost', '10.0.0.2')], lost, ['10.0.0.9']), true);
});

test('selfHealTick: gated off (no run) when local control is disabled', async () => {
  seed([{ id: 'bf-l', lanIp: '10.0.0.2', localKey: KEY_A }]);
  tuyaLocal.__setHealthForTest('bf-l', lostHealth());
  assert.equal(await tuyaLocal.selfHealTick({ probe: async () => assert.fail('must not probe') }), null);
});

test('computeDeviceState: derives a plain state per device', () => {
  const e = { id: 'x', name: 'x', category: 'kg', wanIp: '', lanIp: '10.0.0.1', localKey: KEY_A, version: '3.4', sub: false, online: true, productId: '', dpMap: { a: 1 } };
  assert.equal(tuyaLocal.computeDeviceState(e, okHealth()), 'ok');
  assert.equal(tuyaLocal.computeDeviceState({ ...e, sub: true }, undefined), 'sub');
  assert.equal(tuyaLocal.computeDeviceState({ ...e, category: 'wsdcg' }, undefined), 'cloud-only');
  assert.equal(tuyaLocal.computeDeviceState({ ...e, localKey: '' }, undefined), 'no-key');
  assert.equal(tuyaLocal.computeDeviceState({ ...e, lanIp: '' }, undefined), 'no-lan-ip');
  assert.equal(tuyaLocal.computeDeviceState({ ...e, version: '9.9' }, undefined), 'unsupported-version');
  assert.equal(tuyaLocal.computeDeviceState(e, lostHealth()), 'not-answering');
  assert.equal(tuyaLocal.computeDeviceState({ ...e, dpMap: undefined }, okHealth()), 'no-dp-map');
});
