import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { updateMainSuite } from './suiteLayout';

const suite = readFileSync(new URL('./mainSuite.js', import.meta.url), 'utf8');
const cabinet = readFileSync(new URL('./slidingWardrobe.js', import.meta.url), 'utf8');

// Synthetic plan in decimetres. Only the original glazing, painting,
// basins and light should survive as calls to the old builders.
const plan = `
W([0,0],[1,1],[],.14);
path([[1,1],[1,2]]);
W([1,2],[2,2],[[.4,1.02,'gap']],.125);
W([0,0],[40,0],[[.57,1.136,'slide',0,2,2]],.22);
W([40,0],[40,40],[[.9,.76]],.16);
W([0,27],[20,27],[],.12);
W([20,27],[40,27],[],.12);
W([4,4],[4,6],[[.5,1.01,'gap']],.14);
path([[3,5],[4,6]],0,3,.25);
closet(P(1,1),0,2.84,D);
let B=A(0,0,D); // Soaking bath fixture
let t=B(0,0);
fillPanel(B(.16,-1.32));
let M=A(4,0,-D);for(let x of [.7,2])wash(M(x,-.38),0,3*D);
fillPanel(M(1.409,-.155),1.286,-D,1.975,.635,0x95aaa8,21);
for(let x of [.7,2])light(M(x,-.528),1.913,.454);
for(let s of [-1,1]){let t=B(2.584+s,-1)}
box(B(2,-1));
soft(B(2,-1));
wallPanel(0,0,4,0,rose,0,2.86,.099);`;

test('rejects missing suite anchors instead of leaving partial walls or furnishings', () => {
  for (const token of ['slide', 'Soaking bath', 'wash', 'wallPanel', '1.01']) {
    assert.throws(() => updateMainSuite(plan.replace(token, ''), suite), /main suite/);
  }
});

test('the bedroom opens into the bath and the hall opens only into a separate WC', () => {
  type Point = [number, number];
  const gaps: number[] = [], cabinets: number[] = [], art: Point[] = [], sinks: Point[] = [];
  const doors: Point[] = [], mirrors: Point[] = [], lights: Point[] = [];
  const solid: [Point, Point][] = [];
  const rooms: Record<string, (string | number)[]> = { master: [0, 0, 0, 10] };
  const spots: [string, Point, Point][] = [], viewOptions: Record<string, [number, string][]> = {};
  const code = updateMainSuite(plan, suite);
  assert.equal(code.match(/^W\(/gm)?.length, 1);
  assert.ok(code.includes("'slide'") && code.includes('1.286,D,1.61'));
  runInNewContext(cabinet + '\n' + code, {
    spots, viewOptions, R: rooms, seed: 1, PI: Math.PI, sin: Math.sin, cos: Math.cos,
    lamp: 12, brass: 7, arc() {}, ball() {}, tri() {},
    D: 0, timber: 3, stone: 2, metal: 9, fabric: 4, marble: 16,
    ink: 1, white: 2, steel: 3, rose: 4, moss: 5, walnut: 6,
    fp: (p: Point[]) => p.map(([x, z]) => [x / 10, z / 10]), hypot: Math.hypot, V: (p: Point) => p,
    sub: ([x, y]: Point, [u, v]: Point) => [x - u, y - v],
    offset: ([x, y]: Point, u: number, v: number) => [x + u, y - v],
    W() {}, beam() {}, box() {}, soft() {}, cyl() {}, leg() {}, light(p: Point) { lights.push(p); },
    wall(a: Point, b: Point, _y: number, _h: number, _d: number, ops: [number, number, string][]) {
      if (!ops?.length) solid.push([a, b]);
      for (const [t, width, kind] of ops || []) {
        const x = a[0] + t * (b[0] - a[0]);
        const z = a[1] + t * (b[1] - a[1]);
        if (kind === 'door') doors.push([x, z]);
        if (kind === 'gap') {
          assert.equal(width, 1.2);
          gaps.push(z);
        }
      }
    },
    block(a: Point, b: Point, _y: number, height: number, width: number) {
      if (height > 2) cabinets.push(a[1]);
      if (width === .85) assert.ok(a[0] > 3 && b[0] > 3);
    },
    fillPanel(p: Point, _h: number, _r: number, _w: number, _d: number, _c: number, m: number) {
      (m === 21 ? mirrors : art).push(p);
    },
    wash(p: Point) { sinks.push(p); },
  });
  assert.equal(gaps.length, 2);
  assert.ok(Math.abs(gaps[0] - gaps[1]) < 1e-6);
  assert.equal(cabinets.length, 2);
  assert.ok(cabinets[0] < gaps[0] - .9 && cabinets[1] > gaps[0] + .9);
  assert.equal(art[0][0], 3.84);
  assert.equal(doors.length, 2);
  assert.ok(doors[0][0] === 0 && doors[0][1] > .8 && doors[0][1] < 1.5);
  assert.ok(doors[1][0] > 3 && doors[1][1] > 3 && doors[1][1] < gaps[0]);
  assert.ok(solid.some(([a, b]) => a[0] < 3 && b[0] === 4 && a[1] === b[1] && a[1] < 3));
  assert.equal(sinks.length, 2);
  assert.ok(sinks[0][0] < mirrors[0][0] && sinks[1][0] > mirrors[0][0]);
  assert.ok(mirrors[0][1] < .20 && sinks.every(p => p[1] < .45));
  assert.deepEqual(lights.map(p => [...p]), [[.528, .7], [.528, 2]]);
  assert.equal(spots[Number(rooms.guestwc[3])][0], 'Guest toilet');
  const [, eye, target] = spots[viewOptions.master[1][0]];
  assert.ok(eye[0] > 2 && target[0] < 0 && eye[1] === gaps[0]);
  assert.ok(spots[21][2][0] > 3 && spots[42][2][1] < .5);
});
