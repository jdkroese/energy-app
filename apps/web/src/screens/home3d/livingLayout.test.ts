import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { updateLivingRoom } from './livingLayout';

const room = readFileSync(new URL('./livingRoom.js', import.meta.url), 'utf8');
const fixture = `
W([0,0],[0,42],[[.613,1.271,'win',.15,2.3,2]],.26);
W([0,0],[50,0],[[.56,3.35,'slide',0,2.5,3]],.27);
paleSeat(F(3.099,1.192),0,1.851,D);
oldTV();
for(let x of [3.167,3.589]){pillow(x)}
 // High AC bulkhead above the passage.
 group('TV lounge | high bulkhead',3);
 box(F(1.015,.017),2.182,1.832,.743,.158,rose,1,D);
split(2,F(1.015,.097),2.364,D,.93,3);
const outlets={2:'TV lounge - above the stair opening'};
const onStairs=(along,across,y)=>abs(across)<.902&&along>-.62&&along<3.87;
onStairs`;

test('rejects incomplete living room geometry', () => {
  for (const token of ['win', 'slide', '3.589', 'bulkhead', 'split', 'above the stair opening', 'along<3.87']) {
    assert.throws(() => updateLivingRoom(fixture.replace(token, ''), room), /living room/);
  }
});

test('the patio opens between the stair guard and the diagonal TV, with both sofas facing it', () => {
  type Point = [number, number];
  const offset = ([x, z]: Point, u: number, v: number, a: number): Point =>
    [x + u * Math.cos(a) - v * Math.sin(a), z + u * Math.sin(a) + v * Math.cos(a)];
  const seats: [Point, number][] = [], doors: [Point, Point][] = [], spots: unknown[] = [];
  const returns: [number, number][] = [];
  let nayaLeaves = 0;
  let tv: Point = [0, 0], unit: Point = [0, 0], hearth: Point = [0, 0];
  const source = updateLivingRoom(fixture, room);
  const onStairs = runInNewContext(source, {
    PI: Math.PI, D: 0, abs: Math.abs, hypot: Math.hypot, V: (p: Point) => p, offset, spots,
    local: (p: Point, a: number) => (x: number, z: number) => offset(p, x, z, a),
    fp: (ps: Point[]) => ps.map(([x, z]) => [x / 10, z / 10]), F: (x: number, z: number) => [x, z],
    angle: ([x, z]: Point, [u, v]: Point) => Math.atan2(v - z, u - x),
    lerp: ([x, z]: Point, [u, v]: Point, t: number) => [x + t * (u - x), z + t * (v - z)],
    sub: ([x, z]: Point, [u, v]: Point) => [x - u, z - v],
    rose: 1, frame: 2, ink: 3, timber: 4, brass: 5, metal: 6, walnut: 7, plaster: 8, chalk: 9, stone: 10,
    panes: [], box() {}, cyl() {}, leg() {}, ball() {}, stack() {}, cup() {}, vase() {}, soft() {},
    beam(a: Point, b: Point, y: number, h: number, d: number, colour: number) {
      if (a[1] === -.145 && colour === 1 && d === .022 && y === .087 && h === 2.42) returns.push([a[0], b[0]]);
    },
    wall(_p: Point, q: Point, _y: number, _h: number, _d: number, [[mid, w, kind, , h, count]]: [number, number, string, number, number, number][]) {
      if (q[0] === 5) {
        assert.equal(kind, 'entry');
        assert.equal(h, 2.5);
        assert.ok(Math.abs(mid * 5 - w / 2 - (.56 * 5 - 3.35 / 2)) < 1e-8);
        assert.ok(Math.abs(w - 2 * 3.35 / 3) < 1e-8);
        nayaLeaves += count;
        return;
      }
      assert.equal(kind, 'gap');
      assert.ok(mid * 4.2 - w / 2 > .58 && mid * 4.2 + w / 2 < 2.6);
    },
    block(a: Point, b: Point, _y: number, h: number, w: number) {
      if (h > 2 && w < .1) doors.push([a, b]);
      if (h > 2 && w > .4) hearth = a;
    },
    screen(p: Point, _y: number, a: number) { tv = p; assert.equal(a, -Math.PI / 2); },
    paleSeat(p: Point, _y: number, _w: number, a: number) { seats.push([p, a]); },
    split(id: number, p: Point, _y: number, _a: number, _w: number, floor: number) {
      unit = p;
      assert.equal(id, 2);
      assert.equal(floor, 1);
    },
  });
  assert.equal(doors.length, 2);
  assert.equal(nayaLeaves, 2);
  assert.deepEqual(returns.map(span => span.map(x => +x.toFixed(3))), [[0, 1.125], [3.358, 5]]);
  assert.ok(doors.every(([a, b]) => b[0] < a[0]) && doors[1][1][1] - doors[0][1][1] > .6);
  assert.ok(unit[0] < .11 && unit[1] < -.5);
  assert.ok(hearth[0] > 4 && hearth[1] > 3 && tv[0] < 1 && tv[1] > 3);
  assert.equal(seats.length, 2);
  for (const [[x, z], a] of seats) {
    const dx = tv[0] - x, dz = tv[1] - z;
    assert.ok(-dx * Math.sin(a) + dz * Math.cos(a) > 3.3);
    assert.ok(Math.abs(dx * Math.cos(a) + dz * Math.sin(a)) < 1e-6);
  }
  assert.ok(spots[6] && spots[34] && spots[52]);
  assert.equal(onStairs(-.35, 0, 0), false);
  assert.equal(onStairs(-.35, 0, -2.8), true);
  assert.equal(onStairs(.05, 0, 0), true);
});
