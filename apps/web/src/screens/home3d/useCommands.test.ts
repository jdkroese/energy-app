// Run from apps/api with node --import tsx --test ../web/src/screens/home3d/useCommands.test.ts
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { DeviceView, LightUnit } from '../../lib/types';
import type { Unit } from './controlRules';
import { createCommandQueue } from './useCommands';

const lamp = (id: string, room = 'alpha'): Unit => ({
  kind: 'light', token: 'l' + id, room, inferred: false,
  device: { id, roomId: room, online: true, power: false, dimmable: true } as LightUnit,
});
const a = lamp('a'), b = lamp('b'), c = lamp('c');
const ac: Unit = {
  kind: 'climate', token: 'ac', room: 'alpha', inferred: false,
  device: { id: 'a', online: true, type: 'cooling', setpointC: 20 } as DeviceView,
};
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: unknown[][] = [];
  const refresh = t.mock.fn();
  const queue = createCommandQueue({
    lights: {
      command: async (...args) => { calls.push(args); return { ts: '', ok: true }; },
      bulkCommand: async (...args) => {
        calls.push(args);
        return { ts: '', results: [{ id: 'b', ok: false, reason: 'Rejected' }, { id: 'a', ok: true }] };
      },
    },
    devices: {
      command: async (...args) => {
        calls.push(args);
        if (args[1] === 'fan') throw new Error('Offline');
        const result = args[1] === 'power' ? { ok: false, reason: 'Power limit' }
          : args[1] === 'mode' ? { ok: true, skipped: true, reason: 'unchanged' }
          : { ok: true, to: 22 };
        return { ts: '', result };
      },
    },
  }, () => {});
  t.after(queue.stop);
  queue.update([a, b, c, ac], true, null, refresh);
  return { queue, calls, refresh };
}

test('debounced setpoints use the last input, respect a clamp, and settle on readback', async t => {
  const { queue, calls, refresh } = setup(t);
  queue.send(ac, 'setpoint', 22.5, 500);
  queue.send(ac, 'setpoint', 23, 500);
  t.mock.timers.tick(499);
  await flush();
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(calls, [['a', 'setpoint', 23]]);
  assert.equal(queue.pending(ac, 'setpoint'), 22);
  assert.match(queue.status(ac)!.text, /Limited/);
  queue.update([{ ...ac, device: { ...ac.device, setpointC: 22 } } as Unit], true, null, refresh);
  assert.equal(queue.pending(ac, 'setpoint'), undefined);
  t.mock.timers.tick(1200);
  assert.equal(refresh.mock.callCount(), 1);
});

test('room power isolates online lights, deduplicates IDs and reconciles each response by ID', async t => {
  const { queue, calls } = setup(t);
  queue.roomPower([a, ac], true);
  queue.roomPower([a, lamp('b', 'beta')], true);
  const conflict = lamp('b');
  conflict.device.roomId = 'distinct-room';
  queue.update([a, conflict], true, null, () => {});
  queue.roomPower([a, conflict], true);
  await flush();
  assert.deepEqual(calls, []);
  const other = lamp('x', 'unplaced');
  const offline = lamp('d');
  offline.device.online = false;
  queue.update([a, b, c, other, offline], true, null, () => {});
  queue.roomPower([other], true);
  queue.roomPower([a, b, a, c, offline], true);
  await flush();
  assert.deepEqual(calls, [[['a', 'b', 'c'], 'power', true]]);
  assert.equal(queue.pending(a, 'power'), true);
  assert.equal(queue.pending(b, 'power'), undefined);
  assert.equal(queue.status(b)?.text, 'Rejected');
  assert.equal(queue.status(c)?.error, true); // missing result
  t.mock.timers.tick(45_000);
  assert.equal(queue.pending(a, 'power'), undefined);
  assert.equal(queue.status(a)?.error, true);
});

test('HTTP success with rejection, connector failure, and skipped commands settle individually', async t => {
  const { queue } = setup(t);
  queue.send(ac, 'power', true);
  await flush();
  assert.equal(queue.pending(ac, 'power'), undefined);
  assert.equal(queue.status(ac)?.text, 'Power limit');
  assert.equal(queue.status(a), undefined); // same raw ID, separate fleet
  t.mock.timers.tick(8000);
  queue.send(ac, 'fan', 3);
  await flush();
  assert.equal(queue.pending(ac, 'fan'), undefined);
  assert.equal(queue.status(ac)?.text, 'Offline');
  t.mock.timers.tick(8000);
  queue.send(ac, 'mode', 'auto');
  await flush();
  assert.equal(queue.status(ac)?.text, 'Already set');
});

test('queued changes stop on room changes, permission loss, tighter limits or unmount', async t => {
  const { queue, calls, refresh } = setup(t);
  queue.send(a, 'brightness', 40, 150);
  queue.update([lamp('a', 'beta'), ac], true, null, refresh);
  queue.send(ac, 'power', true);
  queue.update([a, ac], false, null, refresh);
  queue.send(a, 'power', true);
  queue.update([a, ac], true, null, refresh);
  queue.send(ac, 'setpoint', 25, 500);
  queue.update([a, ac], true, { setpointMinC: 16, setpointMaxC: 23, gridImportCapKw: 10, minCycleMin: 5 }, refresh);
  t.mock.timers.tick(500);
  await flush();
  assert.equal(queue.status(ac)?.error, true);
  queue.send(a, 'brightness', 30, 150);
  queue.stop();
  t.mock.timers.tick(60_000);
  await flush();
  assert.deepEqual(calls, []);
  assert.equal(refresh.mock.callCount(), 0);
});

test('changing light mode supersedes debounced commands and stale previews in both directions', async t => {
  const { queue, calls, refresh } = setup(t);
  const lampA = { ...a, device: { ...a.device, colorable: true, tunable: true } } as Unit;
  const hsv = { h: 12, s: 50, v: 50 };
  queue.update([lampA], true, null, refresh);
  queue.send(lampA, 'color', hsv, 180);
  queue.send(lampA, 'colorTemp', 20);
  t.mock.timers.tick(200);
  await flush();
  assert.equal(queue.pending(lampA, 'color'), undefined);
  queue.send(lampA, 'brightness', 40, 180);
  queue.send(lampA, 'color', hsv);
  t.mock.timers.tick(200);
  await flush();
  assert.equal(queue.pending(lampA, 'colorTemp'), undefined);
  assert.equal(queue.pending(lampA, 'brightness'), undefined);
  assert.deepEqual(calls, [['a', 'colorTemp', 20], ['a', 'color', hsv]]);
});

test('delayed vane readback can settle after three climate polls', async t => {
  const { queue, refresh } = setup(t);
  queue.send(ac, 'vaneUpDown', 10);
  await flush();
  t.mock.timers.tick(60_000);
  assert.equal(queue.pending(ac, 'vaneUpDown'), 10);
  queue.update([{ ...ac, device: { ...ac.device, vaneUpDown: 10 } } as Unit], true, null, refresh);
  assert.equal(queue.pending(ac, 'vaneUpDown'), undefined);
  assert.equal(queue.status(ac)?.error, false);
});
