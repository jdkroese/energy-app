// The renderer itself is private. Exercise the adapter against a synthetic
// renderer scope so CI can check the first frame and navigation-only boundary.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

function viewer() {
  const script = readFileSync(new URL('./viewerBridge.js', import.meta.url), 'utf8');
  const posts: unknown[] = [];
  const parent = { postMessage: (msg: unknown) => posts.push(JSON.parse(JSON.stringify(msg))) };
  const actions: string[] = [];
  const cards = Array.from({ length: 5 }, () => ({
    disabled: false, removed: [] as string[],
    removeAttribute(key: string) { this.removed.push(key); },
  }));
  const status = { textContent: '' };
  let message: (event: unknown) => void = () => assert.fail('listener not installed');
  const scope = {
    parent,
    window: { addEventListener: (type: string, handler: typeof message) => {
      if (type === 'message') message = handler;
    } },
    document: { documentElement: { dataset: {} } },
    names: ['alpha', 'beta'], R: { alpha: ['Alpha One', 1], beta: ['Beta', 0] },
    level: 3, viewLayer: 'overview', layerRooms: (): string[] => ['alpha'],
    page: '', pinsOn: true, pinList: [] as unknown[], positionPins() {}, current: (_id: string) => '',
    cv: { clientWidth: 304, clientHeight: 420 }, mobile: () => true,
    project: (p: number[]) => p, clamp: (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)),
    tab: 'climate', tabs: () => '', head: (name: string) => name,
    ic: () => '', floorWord: String, onCount: () => 0, match: () => [],
    muted: (s: string) => s, btn: (cmd: string, label: string) => cmd + ' ' + label,
    block: (s: string) => s, note: (s: string) => s, line: (a: string, b: string) => a + b,
    byName: (id: string) => id === 'alpha' ? 'Alpha One' : 'Beta',
    lightSeed: [['alpha', 'Fixture A'], ['beta', 'Fixture B']],
    climateSeed: [['beta', 'Example', 99]],
    S: { lights: [82, 77], hvac: [{ on: true }, { on: true }, { on: true }] },
    topModes: [1, 2, 3, 4], fixturePoint: (i: number) => i,
    action: (name: string) => { actions.push(name); },
    updateScenes9() {}, chromeUI() {}, makePins() {}, refresh() {},
    roomDetail() {}, roomIndex9: (): string[] => [], prefs9() {}, panel() {},
    $: (name: string) => name === 'save9' ? status : null,
    all: (selector: string) => selector === '.scene9' ? cards : [],
    lightMode: false, dirty: false,
  };
  runInNewContext('"use strict";\n' + script, scope);
  const send = (data: unknown, source = parent) =>
    message({ source, data: { type: 'home3d:state', data, theme: 'light' } });
  const init = () => message({ source: parent, data: { type: 'home3d:init' } });
  return { scope, send, actions, cards, status, posts, init };
}

test('scene previews are disabled and only model navigation is dispatched', () => {
  const { scope, actions, cards, status } = viewer();
  scope.updateScenes9();
  assert.ok(cards.every(c => c.disabled && c.removed.includes('data-do')));
  assert.equal(status.textContent, 'Preview');
  for (const command of ['scene:0', 'apply:1', 'save9', 'recall9', 'stored9', 'light:0', 'set9:alpha:1',
    'page:music', 'hvac:0', 'roomLight:alpha', 'tour:play', 'level:2']) {
    scope.action(command);
  }
  assert.deepEqual(actions, ['room:alpha', 'tour:play', 'level:2']);
});

test('no simulated state on startup or stale readings, and AC geometry keeps its indices', () => {
  const { scope, send } = viewer();
  const data = {
    lights: [
      { room: 'Alpha One', name: 'Fixture A', on: true, brightness: 36 },
      { room: 'Beta', name: 'Fixture B', on: null, brightness: null },
      { room: '', name: '<img>', on: true, brightness: null },
    ],
    climate: [{ room: 'Alpha', temp: 20 }, { room: 'Alpha One', temp: 23 }],
  };
  send(data, {});
  assert.deepEqual([...scope.S.lights], [0, 0]);
  assert.equal(scope.climateSeed.length, 0);
  send(data);
  assert.deepEqual([...scope.S.lights], [36, 0, 100]);
  assert.equal(scope.lightSeed[1][3], 'offline');
  assert.equal(scope.lightSeed[2][1], '&lt;img&gt;');
  assert.equal(scope.climateSeed[0][2], 21.5);
  assert.equal(scope.lightMode, true);
  send({ lights: null, climate: null });
  assert.deepEqual([...scope.S.lights], [0, 0]);
  assert.equal(scope.climateSeed.length, 0);
  assert.equal(scope.S.hvac.length, 3);
  assert.ok(scope.S.hvac.every(unit => !unit.on));
});

test('whole-house climate includes all floors, independent of light coverage or temperature availability', () => {
  const { scope, send } = viewer();
  const ac = { room: 'alpha', name: 'Air', type: 'cooling', online: true, power: false, temp: 20 };
  const floor = { room: 'Alpha One', name: 'Zone', type: 'heating', online: true, power: true, temp: 22 };
  const offline = { ...ac, room: 'beta', online: false, temp: null };
  send({ admin: true, lights: null, climate: [ac, floor, { ...ac, temp: null }, offline] });
  assert.deepEqual([...scope.layerRooms()], ['alpha']);
  scope.viewLayer = 'temp';
  assert.deepEqual([...scope.layerRooms()], ['alpha', 'beta']);
  assert.deepEqual(scope.climateSeed.map(row => row[2]), [21, null]);
  assert.equal(scope.current('alpha'), '21.0°');
  assert.equal(scope.current('beta'), '');
  const list = scope.roomIndex9()[2];
  assert.match(list, /AC ×2 · Floor heat/);
  assert.match(list, /Offline · AC/);
  assert.match(list, /controls:beta:climate/);
  assert.doesNotMatch(list, /lights|NaN|undefined/i);
  scope.level = 0;
  assert.deepEqual([...scope.layerRooms()], ['beta']);
  scope.level = 1;
  assert.deepEqual([...scope.layerRooms()], ['alpha']);
  scope.level = 2;
  assert.deepEqual([...scope.layerRooms()], []);
  scope.level = 3;
  send({ climate: [{ ...floor, temp: null }, { ...ac, room: 'unplaced', name: '<Unit>' }] });
  assert.deepEqual([...scope.layerRooms()], ['alpha']);
  assert.deepEqual(scope.climateSeed.map(row => row[2]), [null]);
  assert.match(scope.roomIndex9()[2], /— · Floor heat/);
  assert.match(scope.roomIndex9()[2], /Other devices.*&lt;Unit&gt;/);
  send({ climate: null });
  assert.deepEqual([...scope.layerRooms()], []);
  assert.match(scope.roomIndex9()[2], /Climate unavailable/);
  scope.viewLayer = 'light';
  assert.deepEqual([...scope.layerRooms()], ['alpha']);
});

test('climate stays selected through navigation and dense phone layouts keep all on-camera labels', () => {
  const { scope, actions } = viewer();
  scope.action('tab:climate');
  scope.action('page:rooms');
  scope.page = 'rooms';
  scope.action('page:rooms');
  assert.equal(scope.viewLayer, 'temp');
  assert.deepEqual(actions, ['tab:climate', 'page:rooms:climate', 'page:rooms']);
  const pins = Array.from({ length: 10 }, (_, i) => ({
    p: [i === 9 ? -1 : 120 + 6 * i, 180 + i, 1], stem: 11,
    e: { offsetHeight: 61, offsetWidth: 146, style: {
      visibility: 'hidden', values: new Map<string, number>(),
      setProperty(key: string, value: string) { this.values.set(key, parseFloat(value)); },
    } },
  }));
  scope.pinList = pins;
  scope.positionPins();
  const visible = pins.filter(pin => pin.e.style.visibility === 'visible');
  assert.equal(visible.length, 9);
  assert.equal(pins[9].e.style.visibility, 'hidden');
  const labels = visible.map(({ p, e }) => [
    p[0] + e.style.values.get('--caption-x')!, p[1] + e.style.values.get('--caption-y')!,
  ]);
  for (const [i, [x, y]] of labels.entries()) {
    assert.ok(x >= 73 && x <= 304 - 73 && y >= 61 && y <= 420);
    for (const [a, b] of labels.slice(i + 1)) assert.ok(Math.abs(a - x) >= 146 || Math.abs(b - y) >= 46);
  }
});

test('only admins can open controls and the private model can only request navigation', () => {
  const { scope, send, actions, posts, init } = viewer();
  init();
  assert.deepEqual(posts.shift(), { type: 'home3d:catalog', rooms: [
    { id: 'alpha', name: 'Alpha One', lights: ['Fixture A'] },
    { id: 'beta', name: 'Beta', lights: ['Fixture B'] },
  ] });
  const lights = [{ room: 'alpha', name: 'Fixture A', on: true, token: 'u2' }];
  send({ lights, admin: false });
  scope.action('controls:alpha:all');
  scope.action('light:0');
  assert.equal(posts.length, 0);
  send({ lights, admin: true });
  for (const cmd of ['scene:1', 'hvac:0', 'set9:alpha:0', 'roomLight:alpha', 'light:0', 'controls:beta:climate:u4']) {
    scope.action(cmd);
  }
  assert.deepEqual(actions, []);
  assert.deepEqual(posts, [
    { type: 'home3d:open', room: 'alpha', section: 'light' },
    { type: 'home3d:open', room: 'alpha', section: 'light', token: 'u2' },
    { type: 'home3d:open', room: 'beta', section: 'climate', token: 'u4' },
  ]);
  assert.equal(scope.S.lights[0], 100);
});
