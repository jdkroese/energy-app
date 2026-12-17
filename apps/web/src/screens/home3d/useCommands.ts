import { useLayoutEffect, useReducer, useState } from 'react';
import { api } from '../../lib/api';
import type { ClimateGuardrails, ClimateLever, LightLever } from '../../lib/types';
import { canGroupLights, liveValue, validCommand, type Lever, type Unit, type Value } from './controlRules';

type Status = { error: boolean; text: string };
type Result = { id?: string; ok?: boolean; reason?: string; skipped?: boolean; to?: unknown };
interface Request {
  unit: Unit;
  key: string;
  lever: Lever;
  value: Value;
  phase: 'queued' | 'sending' | 'sent' | 'done';
  status: Status;
  expiry?: ReturnType<typeof setTimeout>;
}

const opKey = (u: Unit, lever: Lever) => JSON.stringify([u.token, lever]);
const sameRoom = (a: Unit, b: Unit) => a.room === b.room && a.device.roomId === b.device.roomId;
const matches = (a: Value, b: Value | null) => a === b ||
  (typeof a === 'object' && b !== null && typeof b === 'object' && a.h === b.h && a.s === b.s && a.v === b.v);

type Sink = {
  lights: Pick<typeof api.lights, 'command' | 'bulkCommand'>;
  devices: Pick<typeof api.devices, 'command'>;
};

// The queue owns only the current route's state. Its sink can be replaced
// with inert command recorders in tests without patching React or networking.
export function createCommandQueue(sink: Sink, render: () => void) {
  const ops = new Map<string, Request>();
  const chains = new Map<string, Promise<void>>();
  const delays = new Map<string, ReturnType<typeof setTimeout>>();
  let poll: ReturnType<typeof setTimeout> | undefined;
  let latest: { units: Unit[]; admin: boolean; limits: ClimateGuardrails | null; refresh: () => void } | null = null;

  function current(op: Request) {
    return latest !== null && ops.get(op.key) === op;
  }
  function lookup(op: Request) {
    if (!latest) return undefined;
    const { units, admin } = latest;
    const u = units.find(x => x.token === op.unit.token && x.kind === op.unit.kind && x.device.id === op.unit.device.id);
    return admin && u?.device.online && sameRoom(u, op.unit) ? u : undefined;
  }
  function forget(op: Request) {
    clearTimeout(op.expiry);
    clearTimeout(delays.get(op.key));
    delays.delete(op.key);
    ops.delete(op.key);
  }
  function finish(op: Request, text: string, error = false) {
    if (!current(op)) return;
    clearTimeout(op.expiry);
    op.phase = 'done';
    op.status = { text, error };
    op.expiry = setTimeout(() => {
      if (current(op)) { forget(op); render(); }
    }, error ? 8000 : 3500);
    render();
  }

  function stop() {
    latest = null;
    for (const op of ops.values()) forget(op);
    chains.clear();
    clearTimeout(poll);
    poll = undefined;
  }
  function update(units: Unit[], admin: boolean, limits: ClimateGuardrails | null, refresh: () => void) {
    latest = { units, admin, limits, refresh };
    for (const op of ops.values()) {
      const u = lookup(op);
      if (!u) { forget(op); render(); }
      else if (op.phase === 'sent' && matches(op.value, liveValue(u, op.lever))) finish(op, op.status.text);
    }
  }

  function accept(op: Request, result?: Result) {
    if (!current(op) || op.phase !== 'sending') return;
    if (result?.ok !== true) return finish(op, result?.reason || 'Command rejected', true);
    if (result.skipped) {
      const unchanged = result.reason === 'unchanged';
      return finish(op, unchanged ? 'Already set' : result.reason || 'Command skipped', !unchanged);
    }
    const clamped = op.lever === 'setpoint' && typeof result.to === 'number' && result.to !== op.value;
    if (clamped) op.value = result.to as number;
    // AC fan and vane reports can trail a successful write by a cache
    // refresh and two polls. Count the readback window from acceptance.
    clearTimeout(op.expiry);
    const slow = ['fan', 'vaneUpDown', 'vaneLeftRight'].includes(op.lever);
    op.expiry = setTimeout(() => finish(op, 'No confirmation received', true), slow ? 75_000 : 45_000);
    op.phase = 'sent';
    op.status = { text: clamped ? 'Limited to ' + op.value + '°C' : 'Sent', error: false };
    render();
  }

  async function dispatch(batch: Request[], bulk: boolean) {
    const valid = batch.filter(op => {
      if (!current(op) || op.phase !== 'queued') return false;
      const unit = lookup(op);
      if (unit && latest && validCommand(unit, op.lever, op.value, latest.limits)) return true;
      finish(op, 'Control no longer available', true);
      return false;
    });
    if (!valid.length) return;
    for (const op of valid) op.phase = 'sending';
    const { unit, lever, value } = valid[0];
    try {
      if (bulk) {
        const ids = valid.map(op => op.unit.device.id);
        const { results } = await sink.lights.bulkCommand(ids, 'power', value as boolean);
        const byId = new Map((results as Result[]).map(r => [r.id, r]));
        for (const op of valid) accept(op, byId.get(op.unit.device.id));
      } else if (unit.kind === 'light' && typeof value !== 'string') {
        accept(valid[0], await sink.lights.command(unit.device.id, lever as LightLever, value));
      } else if (unit.kind === 'climate' && typeof value !== 'object') {
        const res = await sink.devices.command(unit.device.id, lever as ClimateLever, value);
        accept(valid[0], res.result as Result);
      } else finish(valid[0], 'Unsupported command', true);
    } catch (e) {
      for (const op of valid) finish(op, e instanceof Error ? e.message : 'Command failed', true);
    } finally {
      if (latest && !poll) {
        poll = setTimeout(() => {
          poll = undefined;
          latest?.refresh();
        }, 1200);
      }
    }
  }

  // Serialise overlapping writes to the same hardware. New slider positions
  // supersede queued writes by identity. Neither errors nor timeouts retry.
  function enqueue(batch: Request[], bulk: boolean) {
    const ids = batch.map(op => op.unit.token);
    const previous = ids.map(id => chains.get(id));
    const task = Promise.all(previous).then(() => dispatch(batch, bulk)).finally(() => {
      for (const id of ids) if (chains.get(id) === task) chains.delete(id);
    });
    for (const id of ids) chains.set(id, task);
  }
  function begin(unit: Unit, lever: Lever, value: Value): Request | undefined {
    if (!latest) return;
    const key = opKey(unit, lever);
    const op: Request = { unit, key, lever, value, phase: 'queued', status: { error: false, text: 'Sending…' } };
    const u = lookup(op);
    if (!u || !validCommand(u, lever, value, latest.limits)) return;
    const previous = ops.get(key);
    if (previous) forget(previous);
    // A white adjustment and an HSV adjustment switch the same lamp
    // between modes. The last choice supersedes opposite-mode sliders.
    for (const other of ops.values()) {
      if (other.unit.token !== unit.token) continue;
      if (lever === 'power' && !value && other.phase === 'queued') forget(other);
      if (unit.kind !== 'light') continue;
      const white = (l: Lever) => l === 'brightness' || l === 'colorTemp';
      if ((lever === 'color' && white(other.lever)) || (white(lever) && other.lever === 'color')) forget(other);
    }
    ops.set(key, op);
    op.expiry = setTimeout(() => finish(op, 'No confirmation received', true), 45_000);
    render();
    return op;
  }
  function send(unit: Unit, lever: Lever, value: Value, delay = 0) {
    const op = begin(unit, lever, value);
    if (!op) return;
    if (!delay) return enqueue([op], false);
    delays.set(op.key, setTimeout(() => {
      delays.delete(op.key);
      if (current(op) && op.phase === 'queued') enqueue([op], false);
    }, delay));
  }
  function roomPower(lights: Unit[], on: boolean) {
    if (!canGroupLights(lights)) return;
    const batch: Request[] = [];
    for (const u of new Map(lights.map(u => [u.device.id, u])).values()) {
      const op = begin(u, 'power', on);
      if (op) batch.push(op);
    }
    if (batch.length) enqueue(batch, true);
  }
  function pending(unit: Unit, lever: Lever) {
    const op = ops.get(opKey(unit, lever));
    return op && op.phase !== 'done' && sameRoom(unit, op.unit) ? op.value : undefined;
  }
  function status(unit: Unit) {
    const list = [...ops.values()].filter(op => op.unit.token === unit.token && sameRoom(unit, op.unit));
    return (list.find(op => op.status.error) ?? list.find(op => op.phase !== 'done') ?? list.at(-1))?.status;
  }
  return { update, stop, send, roomPower, pending, status };
}

export function useCommands(units: Unit[], admin: boolean, limits: ClimateGuardrails | null, refresh: () => void) {
  const [, render] = useReducer(n => n + 1, 0);
  const [queue] = useState(() => createCommandQueue(api, render));
  useLayoutEffect(() => queue.stop, [queue]);
  useLayoutEffect(() => queue.update(units, admin, limits, refresh), [queue, units, admin, limits, refresh]);
  const { send, roomPower, pending, status } = queue;
  return { send, roomPower, pending, status };
}
