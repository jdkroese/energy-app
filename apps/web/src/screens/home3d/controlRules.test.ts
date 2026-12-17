import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClimateGuardrails, DeviceView, LightUnit } from '../../lib/types';
import { isCatalog, linkDevices, OTHER, temperatureBounds, validCommand, liveValue } from './controlRules';

const rooms = [
  { id: 'study', name: "Alex's office", lights: ['Reading lamp', 'Main'] },
  { id: 'den', name: 'Family room', lights: ['Sconce', 'Main'] },
];
const light = (id: string, name: string, roomName?: string) =>
  ({ id, name, roomName, room: name, online: true } as LightUnit);
const climate = (id: string, type = 'cooling', roomName = 'Family room') =>
  ({ id, name: 'Unit', type, roomName, online: true } as DeviceView);
const token = (key: string) => key;

test('names locate unassigned devices, ambiguous or unknown assignments stay separate', () => {
  assert.ok(isCatalog(rooms));
  assert.ok(!isCatalog([rooms[0], rooms[0]]));
  assert.ok(!isCatalog([{ ...rooms[0], id: 'bad:id' }]));
  const list = linkDevices(rooms, [
    light('1', 'Generic', 'Office Alex'), light('2', 'Reading lamp'), light('3', 'Main'),
    light('4', 'Sconce', 'Annex'), light('5', 'Den main'), light('1', 'Duplicate'),
  ], [{ ...climate('6', 'heating', ''), name: 'Heating - Study' }], token);
  assert.deepEqual(list.map(u => u.room), ['study', 'study', OTHER, OTHER, 'den', 'study']);
  assert.deepEqual(list.map(u => u.inferred), [false, true, true, false, true, true]);
});

test('same-room ACs and a light with the same id each keep distinct destinations', () => {
  const lamps = [light('1', 'Sconce')];
  const air = [climate('1'), climate('2'), climate('3', 'heating'), climate('4', 'circuit')];
  const list = linkDevices(rooms, lamps, air, token);
  assert.deepEqual(list.map(u => u.token), ['light:1', 'climate:1', 'climate:2', 'climate:3']);
  assert.ok(list.every(u => u.room === 'den'));
  for (const u of list) {
    assert.equal(validCommand(u, 'power', true, null), true);
    assert.equal(validCommand(u, 'fan', 4, null), u.kind === 'climate' && u.device.type === 'cooling');
    assert.equal(validCommand(u, 'mode', 'dry', null), u.kind === 'climate' && u.device.type === 'cooling');
    assert.equal(validCommand(u, 'vaneUpDown', 9, null), false);
    assert.equal(validCommand(u, 'power', 1, null), false);
  }
});

test('villa climate zones link to their rooms without moving lights or overriding explicit assignments', () => {
  const catalog = [
    ['living', 'Living room'], ['kitchen', 'Kitchen'], ['bo', 'Bo’s room'], ['naoyo', 'Naoyo’s office'],
    ['master', 'Main bedroom'], ['office', 'Joris’ office'], ['guest', 'Guest room'], ['gym', 'Gym'], ['cinema', 'Cinema'],
  ].map(([id, name]) => ({ id, name, lights: [] }));
  const air = ['Living TV', 'Living dining', 'Kitchen_1', 'Kitchen 2', 'Bo', 'Guest up',
    'MBR', 'Office', 'Guest down', 'Gym', 'Cinema'].map((name, i) => climate('a' + i, 'cooling', name));
  const floor = ['Living room', 'Kitchen', 'Master bed', 'Office', 'Guest down', 'Bo'].map((name, i) =>
    ({ ...climate('h' + i, 'heating', ''), name: 'Heating – ' + name }));
  const list = linkDevices(catalog, [light('l', 'Dining')], [...air, ...floor,
    { ...climate('x', 'cooling', 'Annex'), name: 'AC Unit - Kitchen 2' },
    { ...climate('y', 'cooling', ''), name: 'AC Unit - Guest up', zone: 'Guest down' },
    { ...climate('z', 'cooling', ''), name: 'Bedroom AC' },
    { ...climate('w', 'cooling', ''), name: 'Kitchen AC 1' },
    climate('up', 'heating', 'GBR up'),
  ], token);
  assert.deepEqual(list.map(u => u.room), [
    OTHER, 'living', 'living', 'kitchen', 'kitchen', 'bo', 'naoyo', 'master', 'office', 'guest', 'gym', 'cinema',
    'living', 'kitchen', 'master', 'office', 'guest', 'bo', OTHER, OTHER, OTHER, 'kitchen', 'naoyo',
  ]);
});

test('temperature range intersects device, global and per-device comfort settings', () => {
  const d = { ...climate('1'), comfortFloorC: 19.3, maxSetpointC: 28 };
  const limits = { setpointMinC: 17, setpointMaxC: 25.8 } as ClimateGuardrails;
  const [u] = linkDevices(rooms, [], [d], token);
  assert.deepEqual(temperatureBounds(d, limits), [19.5, 25.5]);
  for (const value of [19, 20.25, 26, NaN, Infinity]) assert.ok(!validCommand(u, 'setpoint', value, limits));
  assert.ok(validCommand(u, 'setpoint', 22.5, limits));
  d.online = false;
  assert.ok(!validCommand(u, 'power', true, limits));
});

test('light controls enforce capabilities, colour ranges and active readback mode', () => {
  const d = { ...light('1', 'Sconce'), colorable: true, workMode: 'colour', color: { h: 30, s: 80, v: 50 } };
  const [u] = linkDevices(rooms, [d], [], token);
  assert.ok(!validCommand(u, 'brightness', 40, null));
  assert.ok(!validCommand(u, 'colorTemp', 20, null));
  assert.ok(!validCommand(u, 'color', { ...d.color, s: 101 }, null));
  assert.ok(validCommand(u, 'color', d.color, null));
  assert.deepEqual(liveValue(u, 'color'), d.color);
  assert.equal(liveValue(u, 'brightness'), null);
});
