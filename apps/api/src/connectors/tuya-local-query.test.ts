// Regression: dimmers showed "offline" for ~20s after every command. A v3.4 device answers one
// command with TWO packets (ack + status push), so its sequence counter runs ahead of tuyapi's and
// tuyapi drops every later read reply on that connection. These tests drive the REAL tuyapi packet
// handler with the packet order captured from a live dimmer; no socket is opened.
//   node --import tsx --test src/connectors/tuya-local-query.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import TuyaDevice from 'tuyapi';

const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuya-query-test-'));
process.env.DATA_DIR = scratchDir;
process.env.STATE_FILE = path.join(scratchDir, 'state.json');
process.env.TUYA_LOCAL_ENABLED = '0';
const { queryStatus } = await import('./tuya-local');
type Queryable = Parameters<typeof queryStatus>[0];

const FULL = { dps: { '1': false, '2': 1000, '4': 'LED', '6': 0 } };

interface Packet {
  commandByte: number;
  payload: unknown;
}
interface Internals {
  _currentSequenceN: number;
  _resolvers: Record<string, unknown>;
  _packetHandler(p: Packet & { sequenceN: number }): void;
  connect(): Promise<boolean>;
  client: { write(b: Buffer): void };
  listenerCount(e: string): number;
}

/** A real tuyapi device whose "wire" is a fake v3.4 device with its OWN sequence counter. */
function fakeWire(answer: (cmd: number) => Packet[]) {
  const dev = new TuyaDevice({
    id: 'bf-dimmer-test', key: 'abcdef0123456789', ip: '192.0.2.1', version: '3.4', issueGetOnConnect: false,
  });
  const x = dev as unknown as Internals;
  let deviceSeq = 100;
  x._currentSequenceN = 100;
  x.connect = () => Promise.resolve(true);
  const push = (packets: Packet[]) => {
    for (const p of packets) x._packetHandler({ ...p, sequenceN: ++deviceSeq });
  };
  x.client = { write: (b) => void setTimeout(() => push(answer(b.readUInt32BE(8))), 5) };
  return { dev, x, push };
}

const likeADimmer = (cmd: number): Packet[] =>
  cmd === 13
    ? [{ commandByte: 13, payload: false }, { commandByte: 8, payload: { dps: { '1': false } } }]
    : [{ commandByte: 16, payload: FULL }];

test('a read right after a command succeeds even though the device counter is ahead', async () => {
  const { dev, x } = fakeWire(likeADimmer);
  assert.deepEqual(await queryStatus(dev as unknown as Queryable, 500), FULL);
  await dev.set({ multiple: true, data: { '1': false } });
  for (let i = 0; i < 3; i++) assert.deepEqual(await queryStatus(dev as unknown as Queryable, 500), FULL);
  assert.equal(x.listenerCount('data'), 0, 'listeners are cleaned up');
  assert.equal(Object.keys(x._resolvers).length, 0, 'unmatched resolvers do not pile up');
});

test('an unsolicited push (wall switch) does not break later reads', async () => {
  const { dev, push } = fakeWire(likeADimmer);
  push([{ commandByte: 8, payload: { dps: { '1': true } } }]);
  assert.deepEqual(await queryStatus(dev as unknown as Queryable, 500), FULL);
});

test('two overlapping reads both resolve after a command', async () => {
  const { dev } = fakeWire(likeADimmer);
  await dev.set({ multiple: true, data: { '1': false } });
  const q = dev as unknown as Queryable;
  assert.deepEqual(await Promise.all([queryStatus(q, 500), queryStatus(q, 500)]), [FULL, FULL]);
});

test('a silent device still times out, without leaking a listener', async () => {
  const { dev, x } = fakeWire(() => []);
  await assert.rejects(queryStatus(dev as unknown as Queryable, 50), /read timeout/);
  assert.equal(x.listenerCount('data'), 0);
});
