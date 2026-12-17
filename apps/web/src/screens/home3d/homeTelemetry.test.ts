// Run with Node 22.6+ using node --experimental-strip-types --test homeTelemetry.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homeClimate, homeLights } from './homeTelemetry.ts';

const lamp = {
  id: 'a', name: ' Fixture A ', roomName: ' Beta ', room: 'Old name', online: true, power: true, brightnessPct: 60,
};
const sensor = {
  id: 'b', name: 'Thermostat', roomName: null, room: ' Gamma ', online: true, type: 'heating' as const, currentTempC: 20,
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

test('only online climate sensors with a real temperature and room are shown', () => {
  assert.deepEqual(homeClimate([
    sensor, sensor,
    { ...sensor, id: 'c', type: 'cooling', roomName: 'Beta', currentTempC: 0 },
    { ...sensor, id: 'd', type: 'irrigation' },
    { ...sensor, id: 'e', online: false },
    { ...sensor, id: 'f', currentTempC: null },
    { ...sensor, id: 'g', currentTempC: Number.NaN },
    { ...sensor, id: 'h', room: '' },
  ]), [{ room: 'Gamma', temp: 20 }, { room: 'Beta', temp: 0 }]);
});
