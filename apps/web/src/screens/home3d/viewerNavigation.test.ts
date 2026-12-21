// The renderer itself is private. Run the hand navigation against a synthetic
// camera with the same pose conventions, and check what each gesture moves.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

type Point = [number, number];

// A pinhole camera, a wall south of z = -2 and an instrumented environment.
const renderer = `
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function pose() {
  const dir = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  return { eye: mode === 'orbit' ? pivot.map((v, i) => v - dir[i] * distance) : pos, dir };
}
function project(pt) {
  const { eye, dir } = pose();
  const right = [-dir[2], 0, dir[0]].map(v => v / Math.hypot(dir[0], dir[2]));
  const up = [right[1] * dir[2] - right[2] * dir[1], right[2] * dir[0] - right[0] * dir[2],
    right[0] * dir[1] - right[1] * dir[0]];
  const d = pt.map((v, i) => v - eye[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = dot(d, dir), k = cv.clientHeight / (2 * Math.tan(fov * Math.PI / 360) * z);
  return [cv.clientWidth / 2 + k * dot(d, right), cv.clientHeight / 2 - k * dot(d, up)];
}
function rigLift(delta) { return clamp(pitch + delta, -1.544, mode === 'walk' ? 1.4 : -.03); }
function move(dx, dz) { if (pos[2] + dz < -2) return; pos = [pos[0] + dx, pos[1], pos[2] + dz]; }
function zoom(v) { log.zoom.push(v); }
function cancelCamera() { log.cancel++; rig.velocity = null; }
function runCamera() {}
function pick(x, y) { log.pick.push([x, y]); }
function chromeUI() {}
function toast(text) { log.toast.push(text); }
`;

function viewer(state: Record<string, unknown> = {}) {
  const script = readFileSync(new URL('./viewerNavigation.js', import.meta.url), 'utf8');
  const handlers: Record<string, (e: unknown) => void> = {};
  const classes = new Set<string>();
  let clock = 1000;
  const cv = {
    clientWidth: 800, clientHeight: 600, onpointerdown: null, onpointermove: null, onpointerup: null,
    setPointerCapture() {}, setAttribute() {},
    addEventListener(type: string, fn: (e: unknown) => void) { handlers[type] = fn; },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
  };
  const log = { zoom: [] as number[], cancel: 0, pick: [] as Point[], toast: [] as string[] };
  const scope: Record<string, any> = {
    cv, log, performance: { now: () => clock }, matchMedia: () => ({ matches: false }),
    mode: 'orbit', insideView: false, yaw: .3, pitch: -.6, pivot: [0, .5, 5], distance: 30, fov: 48,
    pos: [0, 1.62, 0], pressed: new Map(), drag: null, journey: {}, reduced: false,
    rig: { velocity: null }, moved: 0, dirty: false, ...state,
  };
  runInNewContext('"use strict";\n' + renderer + '\n' + script, scope);
  const event = (id: number, [x, y]: Point, extra = {}) =>
    ({ pointerId: id, clientX: x, clientY: y, button: 0, shiftKey: false, ...extra });
  const pointer = {
    down: (p: Point, id = 1, extra = {}) => scope.cv.onpointerdown(event(id, p, extra)),
    move: (p: Point, id = 1, extra = {}) => { clock += 16; scope.cv.onpointermove(event(id, p, extra)); },
    up: (p: Point, id = 1) => scope.cv.onpointerup(event(id, p)),
  };
  return { scope, pointer, log, handlers, classes, tick: (ms: number) => (clock += ms) };
}

// The point on the pivot's floor plane that appears under a canvas position.
function under(scope: Record<string, any>, [x, y]: Point) {
  const { eye, dir } = scope.pose();
  const f = 300 / Math.tan(scope.fov * Math.PI / 360);
  const right = [-dir[2], 0, dir[0]].map((v: number) => v / Math.hypot(dir[0], dir[2]));
  const up = [right[1] * dir[2] - right[2] * dir[1], right[2] * dir[0] - right[0] * dir[2],
    right[0] * dir[1] - right[1] * dir[0]];
  const ray = [0, 1, 2].map(i => dir[i] + right[i] * (x - 400) / f + up[i] * (300 - y) / f);
  const t = (scope.pivot[1] - eye[1]) / ray[1];
  return [0, 1, 2].map(i => eye[i] + ray[i] * t);
}

test('a plain drag slides the house with the hand without turning it', () => {
  const { scope, pointer, log, classes } = viewer();
  const start: Point = [420, 380], end: Point = [520, 300];
  const grabbed = under(scope, start);
  pointer.down(start);
  assert.ok(classes.has('held9'));
  assert.equal(scope.journey, null);
  for (const p of [[430, 390], [470, 350], end] as Point[]) pointer.move(p);
  const [x, y] = scope.project(grabbed);
  assert.ok(Math.hypot(x - end[0], y - end[1]) < .5, `grabbed point drifted to ${x}, ${y}`);
  assert.equal(scope.yaw, .3);
  assert.equal(scope.pitch, -.6);
  assert.equal(scope.pivot[1], .5);
  pointer.up(end);
  assert.ok(!classes.has('held9'));
  assert.deepEqual(log.pick, []);
  assert.ok(log.cancel >= 1);
});

test('the house cannot be dragged off the plot', () => {
  const { scope, pointer } = viewer({ pitch: -1.4 });
  pointer.down([400, 590]);
  for (let y = 560; y >= 20; y -= 30) pointer.move([400, y]);
  for (let i = 0; i < 40; i++) {
    pointer.move([400, 590]);
    pointer.move([400, 20]);
  }
  assert.ok(scope.pivot[0] >= -25 && scope.pivot[0] <= 25);
  assert.ok(scope.pivot[2] >= -19 && scope.pivot[2] <= 28);
});

test('right-drag, middle-drag and Shift+drag rotate instead of moving', () => {
  for (const extra of [{ button: 2 }, { button: 1 }, { shiftKey: true }]) {
    const { scope, pointer, handlers } = viewer();
    pointer.down([400, 300], 1, extra);
    pointer.move([440, 320], 1, extra);
    assert.deepEqual([...scope.pivot], [0, .5, 5]);
    assert.ok(Math.abs(scope.yaw - (.3 - 40 * .005)) < 1e-9);
    assert.ok(scope.pitch > -.6);
    pointer.up([440, 320]);
    let blocked = false;
    handlers.contextmenu({ preventDefault: () => { blocked = true; } });
    assert.ok(blocked);
  }
});

test('a click without movement still selects a room', () => {
  const { scope, pointer, log } = viewer();
  pointer.down([100, 120]);
  pointer.move([102, 121]);
  pointer.up([102, 121]);
  assert.deepEqual(log.pick.map(p => [...p]), [[102, 121]]);
  assert.deepEqual([...scope.pivot], [0, .5, 5]);
});

test('inside a room, dragging up walks forward, sideways turns, and walls stop the walker', () => {
  const { scope, pointer } = viewer({ mode: 'walk', insideView: true, yaw: 0, pitch: 0 });
  pointer.down([400, 500]);
  pointer.move([400, 450]);
  pointer.move([400, 400]);
  assert.ok(Math.abs(scope.pos[2] + 100 * 7 / 600) < 1e-9, `walked to ${scope.pos[2]}`);
  assert.equal(scope.pos[0], 0);
  assert.equal(scope.pos[1], 1.62);
  pointer.move([400, 100]);
  assert.ok(scope.pos[2] >= -2 && scope.pos[2] < -1.9, 'the wall stops the walker');
  pointer.move([450, 100]);
  assert.ok(Math.abs(scope.yaw - .2) < 1e-9);
  assert.equal(scope.pitch, 0);
  // Blocked ahead, a diagonal heading slides along the wall.
  const x = scope.pos[0];
  pointer.move([450, 0]);
  assert.ok(scope.pos[0] > x + .1);
  assert.ok(scope.pos[2] >= -2);
  pointer.up([450, 0]);
});

test('two fingers pinch to zoom, twist to rotate and slide to tilt', () => {
  const pinch = viewer();
  pinch.pointer.down([300, 300], 1);
  pinch.pointer.down([500, 300], 2);
  pinch.pointer.move([600, 300], 2);
  assert.ok(Math.abs(pinch.log.zoom[0] - Math.log(1.5)) < 1e-9);
  assert.equal(pinch.scope.yaw, .3);
  pinch.pointer.up([600, 300], 2);
  pinch.pointer.up([300, 300], 1);
  assert.deepEqual(pinch.log.pick, []);

  const twist = viewer();
  twist.pointer.down([300, 300], 1);
  twist.pointer.down([500, 300], 2);
  twist.pointer.move([300 + 200 * Math.cos(.3), 300 + 200 * Math.sin(.3)], 2);
  assert.ok(Math.abs(twist.scope.yaw - 0) < 1e-9);
  assert.deepEqual([...twist.scope.pivot], [0, .5, 5]);

  const tilt = viewer();
  tilt.pointer.down([300, 300], 1);
  tilt.pointer.down([500, 300], 2);
  for (let y = 308; y <= 340; y += 8) {
    tilt.pointer.move([300, y], 1);
    tilt.pointer.move([500, y], 2);
  }
  assert.ok(tilt.scope.pitch > -.6);
  assert.equal(tilt.scope.yaw, .3);
  assert.ok(tilt.log.zoom.every(v => Math.abs(v) < .01));
});

test('a fling glides on, and any new camera command stops it', () => {
  const { scope, pointer } = viewer();
  pointer.down([400, 300]);
  for (let x = 420; x <= 520; x += 20) pointer.move([x, 300]);
  pointer.up([520, 300]);
  const released = [...scope.pivot];
  scope.runCamera(scope.performance.now() + 16);
  assert.ok(Math.hypot(scope.pivot[0] - released[0], scope.pivot[2] - released[2]) > .01);
  scope.cancelCamera();
  const stopped = [...scope.pivot];
  scope.runCamera(scope.performance.now() + 32);
  assert.deepEqual([...scope.pivot], stopped);
});

test('the walking hint appears once, on the first room visit', () => {
  const { scope, log } = viewer();
  scope.chromeUI();
  assert.deepEqual(log.toast, []);
  scope.insideView = true;
  scope.chromeUI();
  scope.chromeUI();
  assert.equal(log.toast.length, 1);
  assert.match(log.toast[0], /Drag to walk/);
});
