// Unit tests for breaker power scaling + EV learned-draw guards — run with:
//   node --import tsx --test src/connectors/breaker-power.test.ts

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { breakerPowerW, readLiveValue, __resetPowerScaleMemoForTest } from './tuya-generic';
import { sanitizeLearnedDraw, nextLearnedDraw } from '../control/ev-draw';
import type { TuyaDevice, TuyaSpec } from './tuya';
import type { Capability } from './tuya-inference';

function breaker(id: string, p: unknown, v?: unknown, a?: unknown): TuyaDevice {
  const status: { code: string; value: unknown }[] = [];
  if (p !== undefined) status.push({ code: 'cur_power', value: p });
  if (v !== undefined) status.push({ code: 'cur_voltage', value: v });
  if (a !== undefined) status.push({ code: 'cur_current', value: a });
  return { id, name: 'Breaker', category: 'dlq', online: true, status } as TuyaDevice;
}

const spec1: TuyaSpec = {
  category: 'dlq',
  functions: [],
  status: [{ code: 'cur_power', type: 'Integer', values: '{"scale":1}' }],
} as unknown as TuyaSpec;

beforeEach(() => __resetPowerScaleMemoForTest());

test('spec scale 1 divides by 10', () => {
  assert.equal(breakerPowerW(breaker('a', 23791), spec1), 2379.1);
});

test('no spec: deci-watts detected from V x A', () => {
  assert.equal(breakerPowerW(breaker('a', 23791, 2162, 10984)), 2379.1);
});

test('no spec: watts device stays in watts', () => {
  assert.equal(breakerPowerW(breaker('a', 1100, 2300, 5000)), 1100);
});

test('no spec, no V/A: legacy heuristic', () => {
  assert.equal(breakerPowerW(breaker('a', 150000)), 15000);
  assert.equal(breakerPowerW(breaker('b', 23791)), 23791);
});

test('decided scale is remembered per device', () => {
  assert.equal(breakerPowerW(breaker('x', 23791, 2162, 10984)), 2379.1);
  assert.equal(breakerPowerW(breaker('x', 300, 2162, 30)), 30);
  assert.equal(breakerPowerW(breaker('y', 300, 2162, 30)), 300); // 30 mA: too little to judge
});

test('near-idle current still proves deci-watts, but never decides watts', () => {
  // Live case: an idle breaker at 66 mA, raw 72 vs V x A ~14.9 VA → 7.2 W, not 72 W.
  assert.equal(breakerPowerW(breaker('idle', 72, 2260, 66)), 7.2);
  // A low ratio at 0.1 A is not taken as "watts": no memo, legacy reading.
  assert.equal(breakerPowerW(breaker('w', 15, 2300, 100)), 15);
  assert.equal(breakerPowerW(breaker('w', 23791, 2162, 10984)), 2379.1); // first real evidence decides
});

test('a remembered scale survives one contradicting reading, flips after three', () => {
  assert.equal(breakerPowerW(breaker('z', 23791, 2162, 10984)), 2379.1); // deci decided
  // Load switching off: power already low, current still stale-high → looks like watts.
  assert.equal(breakerPowerW(breaker('z', 500, 2162, 10000)), 50);
  assert.equal(breakerPowerW(breaker('z', 23791, 2162, 10984)), 2379.1); // agreeing reading resets the count
  assert.equal(breakerPowerW(breaker('z', 500, 2162, 10000)), 50);
  assert.equal(breakerPowerW(breaker('z', 500, 2162, 10000)), 50);
  assert.equal(breakerPowerW(breaker('z', 500, 2162, 10000)), 500); // third in a row → watts
});

test('numeric strings accepted; missing or non-numeric power is null', () => {
  assert.equal(breakerPowerW(breaker('a', '23791', '2162', '10984')), 2379.1);
  assert.equal(breakerPowerW(breaker('a', undefined, 2162, 100)), null);
  assert.equal(breakerPowerW(breaker('a', 'abc')), null);
});

test('readLiveValue uses the helper for cur_power measure caps', () => {
  const cap: Capability = { dp: 'cur_power', kind: 'measure', label: 'Power', unit: 'W', readOnly: true } as Capability;
  assert.equal(readLiveValue(breaker('a', 23791, 2162, 10984), cap, null), 2379.1);
  assert.equal(readLiveValue(breaker('b', 23791), cap, spec1), 2379.1);
});

test('sanitizeLearnedDraw', () => {
  assert.deepEqual(sanitizeLearnedDraw(18828, 3700), { drawW: 3700, reset: true });
  assert.deepEqual(sanitizeLearnedDraw(2400, 3700), { drawW: 2400, reset: false });
  assert.deepEqual(sanitizeLearnedDraw(undefined, 3700), { drawW: 3700, reset: false });
  assert.deepEqual(sanitizeLearnedDraw(0, 3700), { drawW: 3700, reset: true });
  assert.deepEqual(sanitizeLearnedDraw(NaN, 3700), { drawW: 3700, reset: true });
});

test('nextLearnedDraw', () => {
  assert.equal(nextLearnedDraw(3700, 18828, true, 100), 3700);
  assert.equal(nextLearnedDraw(3700, 50, true, 100), 3700);
  assert.equal(nextLearnedDraw(3700, 2400, false, 100), 3700);
  assert.equal(nextLearnedDraw(3700, null, true, 100), 3700);
  assert.equal(nextLearnedDraw(3700, 2400, true, 100), Math.round(0.2 * 2400 + 0.8 * 3700));
});
