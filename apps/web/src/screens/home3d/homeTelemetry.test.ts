// Run with Node 22.6+ using node --experimental-strip-types --test homeTelemetry.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homeClimate, homeLights } from './homeTelemetry.ts';

const lamp = {
  id: 'a', name: ' Fixture A ', roomName: ' Beta ', room: 'Old name', online: true, power: true, brightnessPct: 60,
};
const sensor = {
  id: 'b', name: 'Thermostat', roomName: null, room: ' Gamma ', online: true, type: 'heating' as const, currentTempC: 20,
  power: true, mode: 'heat', setpointC: 21, token: 'u1',
};

test('unavailable fleets differ from a connected fleet without devices', () => {
  assert.equal(homeLights(null), null);
  assert.equal(homeClimate(null), null);
  assert.deepEqual(homeLights([]), []);
  assert.deepEqual(homeClimate([]), []);
});

test('one reading per light ID, preferring assigned rooms and keeping unassigned lights', () => {
  assert.deepEqual(homeLights([
    lamp, lamp,
    { ...lamp, id: 'b', roomName: null, room: lamp.name, online: false },
    { ...lamp, id: 'c', roomName: null, room: ' Delta ', power: false },
  ]), [
    { room: 'Beta', name: 'Fixture A', on: true, brightness: 60 },
    { room: '', name: 'Fixture A', on: null, brightness: null },
    { room: 'Delta', name: 'Fixture A', on: false, brightness: null },
  ]);
});

test('dimmer levels are bounded and never determine power', () => {
  const values = [null, 0, 110, -2, Number.NaN];
  const lights = homeLights(values.map((brightnessPct, i) => ({ ...lamp, id: String(i), brightnessPct })));
  assert.deepEqual(lights?.map(l => l.brightness), [null, 0, 100, 0, null]);
  assert.ok(lights?.every(l => l.on === true));
});

test('climate units survive missing measurements and only valid online temperatures are sent', () => {
  const units = homeClimate([
    sensor, sensor,
    { ...sensor, id: 'c', type: 'cooling', roomName: 'Beta', currentTempC: 0 },
    { ...sensor, id: 'd', type: 'irrigation' },
    { ...sensor, id: 'e', online: false },
    { ...sensor, id: 'f', currentTempC: null },
    { ...sensor, id: 'g', currentTempC: Number.NaN },
    { ...sensor, id: 'h', room: '' },
  ])!;
  assert.deepEqual(units.map(u => [u.room, u.temp]), [
    ['Gamma', 20], ['Beta', 0], ['Gamma', null], ['Gamma', null], ['Gamma', null], ['', 20],
  ]);
  assert.equal(units[0].target, 21);
  assert.equal(units[0].token, 'u1');
  assert.ok(units.every(u => !('id' in u)));
});
