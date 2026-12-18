import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { updateUpperFloor } from './upperFloor';

// Use artificial coordinates and the same builder calls as the pinned export.
const fixture = `
function villa(){
for (let sign of [-1, 1]) {
w([1,1],[2,2],[[.48,.91,'door']],.16);
w([3,3],[4,4],[[.5,.95]],.155);
w([2,4],[4,2],[],.125);
w([0,0],[2,2],[[.54,.85]],.115);
w([1,3],[3,0],[],.115);
const M = ([x,z]) => [-sign*x,z];
bath(M([2,1]),UP,sign*D);
closet(M([2,2]),UP,2.1,sign*D);
}
closet([5,6],0,1.2,D);
}
villa();`;
const cabinet = readFileSync(new URL('./slidingWardrobe.js', import.meta.url), 'utf8');
const bathroom = readFileSync(new URL('./boBathroom.js', import.meta.url), 'utf8');

test('preserves the suite partitions and requires both bathroom anchors', () => {
  const script = updateUpperFloor(fixture, cabinet, bathroom);
  assert.ok(!script.includes('w([1,1]') && !script.includes('w([2,4]') && !script.includes('closet(M('));
  assert.ok(script.includes('w([3,3]') && script.includes('w([1,3]') && script.includes('closet([5,6]'));
  for (const token of ['door', '.54,.85', 'bath(M(']) {
    assert.throws(() => updateUpperFloor(fixture.replace(token, ''), cabinet, bathroom), /upper floor/);
  }
});

test('only Bo’s bathroom puts the vanity against the partition and the shower and WC opposite', () => {
  type Point = [number, number];
  const parts: { x: number; z: number; w: number; h: number; d: number }[] = [];
  const panes: [number, Point, Point][] = [], lights: Point[] = [], original: Point[] = [];
  const offset = ([x, z]: Point, u: number, v: number, r: number): Point =>
    [x + u * Math.cos(r) - v * Math.sin(r), z + u * Math.sin(r) + v * Math.cos(r)];
  const local = ([x, z]: Point) => offset([0, 0], x, z, Math.PI / 4);
  runInNewContext(updateUpperFloor(fixture, '', bathroom), {
    w() {}, closet() {}, slidingWardrobe() {}, UP: 3, D: Math.PI / 4, level: 2,
    timber: 3, stone: 2, metal: 9, marble: 16, wood: 1, white: 2, steel: 3, brass: 4,
    panes, offset, sub: ([x, z]: Point, [u, v]: Point) => [x - u, z - v],
    bath(p: Point) { original.push([...p]); }, down(p: Point) { lights.push([...p]); },
    cyl() {}, ball() {}, block() {},
    box(p: Point, _y: number, w: number, h: number, d: number) {
      const [x, z] = local(p);
      parts.push({ x, z, w, h, d });
    },
  });
  assert.deepEqual(original, [[-2, 1]]);
  assert.deepEqual(lights, [[2, 1]]);
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6);
  const left = 3 * Math.SQRT1_2 - .115 / 2, right = .25 / 2;
  const vanity = parts.filter(p => p.w > 1);
  assert.equal(vanity.length, 3);
  for (const p of vanity) {
    close(p.z + p.d / 2, left);
    assert.ok(p.x - p.w / 2 > .55, 'leave the doorway clear');
  }
  const tray = parts.find(p => p.h === .042)!, wc = parts.find(p => p.h === .39)!;
  close(tray.x - tray.w / 2, .115 / 2);
  for (const p of [tray, wc]) close(p.z - p.d / 2, right);
  const [, a, b] = panes[0];
  close(local(a)[1], right);
  close(local(a)[0], local(b)[0]);
  close(local(a)[0] + .006, tray.x + tray.w / 2);
  assert.ok(wc.x - wc.w / 2 > local(b)[0]);
});

test('both cabinets face their aisles, with mirrored collisions and accessible camera angles', () => {
  type Point = [number, number];
  const barriers: Point[][] = [], panels: Point[] = [];
  const spots: [string, Point, Point][] = [];
  const viewOptions: Record<string, [number, string][]> = {};
  runInNewContext(updateUpperFloor(fixture, cabinet, ''), {
    boBathroom() {}, bath() {},
    w() {}, closet() {}, UP: 3, D: Math.PI / 4, timber: 3, stone: 2, metal: 9,
    names: ['a', 'b'], R: { a: [0, 0, 0, 14], b: [0, 0, 0, 15] }, spots, viewOptions,
    hypot: Math.hypot, V: (p: Point) => p,
    sub: ([x, z]: Point, [u, v]: Point) => [x - u, z - v],
    angle: ([x, z]: Point, [u, v]: Point) => Math.atan2(v - z, u - x),
    offset: ([x, z]: Point, u: number, v: number, r: number) =>
      [x + u * Math.cos(r) - v * Math.sin(r), z + u * Math.sin(r) + v * Math.cos(r)],
    block(a: Point, b: Point) { barriers.push([a, b]); },
    box(p: Point, _y: number, width: number, height: number, depth: number) {
      if (width > 1 && height > 2 && depth < .05) panels.push(p);
    },
  });
  assert.equal(barriers.length, 2);
  assert.equal(panels.length, 4);
  assert.equal(spots.length, 2);
  assert.equal(viewOptions.a[1][0], 0);
  assert.equal(viewOptions.b[1][0], 1);
  const mirrored = ([x, z]: Point, [otherX, otherZ]: Point) =>
    assert.ok(Math.abs(x + otherX) < 1e-6 && Math.abs(z - otherZ) < 1e-6);
  mirrored(barriers[0][0], barriers[1][0]);
  mirrored(barriers[0][1], barriers[1][1]);
  mirrored(panels[0], panels[2]);
  mirrored(panels[1], panels[3]);
  mirrored(spots[0][1], spots[1][1]);
  for (const [, [x, z]] of spots) assert.ok(Math.abs(x) + z > 6, 'camera should be in front of the doors');
});
