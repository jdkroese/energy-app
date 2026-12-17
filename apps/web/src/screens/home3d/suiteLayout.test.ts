import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { updateMainSuite } from './suiteLayout';

const suite = readFileSync(new URL('./mainSuite.js', import.meta.url), 'utf8');
const cabinet = readFileSync(new URL('./slidingWardrobe.js', import.meta.url), 'utf8');

// Synthetic plan in local coordinates. Only the original glazing, painting,
// basins and light should survive as calls to the old builders.
const plan = `
W([0,0],[1,1],[],.14);
path([[1,1],[1,2]]);
W([1,2],[2,2],[[.4,1.02,'gap']],.125);
W([0,0],[4,0],[[.57,1.136,'slide',0,2,2]],.22);
W([4,0],[4,4],[[.9,.76]],.16);
W([0,2],[2,3],[],.12);
W([2,3],[4,3],[],.12);
W([4,4],[4,6],[[.5,1.01,'gap']],.14);
path([[3,5],[4,6]],0,3,.25);
closet(P(1,1),0,2.84,D);
let B=A(0,0,D); // Soaking bath fixture
let t=B(0,0);
fillPanel(B(.16,-1.32));
let M=A(4,0,-D);for(let x of [.7,2])wash(M(x,-.38),0,3*D);
light(M(1,-.5));
for(let s of [-1,1]){let t=B(2.584+s,-1)}
box(B(2,-1));
soft(B(2,-1));
wallPanel(0,0,4,0,rose,0,2.86,.099);`;

test('rejects missing suite anchors instead of leaving partial walls or furnishings', () => {
  for (const token of ['slide', 'Soaking bath', 'wash', 'wallPanel', '1.01']) {
    assert.throws(() => updateMainSuite(plan.replace(token, ''), suite), /main suite/);
  }
});

test('openings align between two facing cabinets and the bath faces the vanity', () => {
  type Point = [number, number];
  const gaps: number[] = [], cabinets: number[] = [], art: Point[] = [], sinks: Point[] = [];
  const spots: [string, Point, Point][] = [], viewOptions: Record<string, [number, string][]> = {};
  const code = updateMainSuite(plan, suite);
  assert.equal(code.match(/^W\(/gm)?.length, 1);
  assert.ok(code.includes("'slide'") && code.includes('light(M(1,-.5))'));
  runInNewContext(cabinet + '\n' + code, {
    spots, viewOptions, R: { master: [0, 0, 0, 10] },
    D: 0, timber: 3, stone: 2, metal: 9, fabric: 4, marble: 16,
    ink: 1, white: 2, steel: 3, rose: 4, moss: 5, walnut: 6,
    fp: (p: Point[]) => p, hypot: Math.hypot, V: (p: Point) => p,
    sub: ([x, y]: Point, [u, v]: Point) => [x - u, y - v],
    offset: ([x, y]: Point, u: number, v: number) => [x + u, y - v],
    W() {}, beam() {}, box() {}, soft() {}, cyl() {}, leg() {}, light() {},
    wall(a: Point, b: Point, _y: number, _h: number, _d: number, ops: [number, number, string][]) {
      if (ops?.[0][2] === 'gap') {
        assert.equal(ops[0][1], 1.2);
        gaps.push(a[1] + ops[0][0] * (b[1] - a[1]));
      }
    },
    block(a: Point, b: Point, _y: number, height: number, width: number) {
      if (height > 2) cabinets.push(a[1]);
      if (width === .85) assert.ok(a[0] > 3 && b[0] > 3);
    },
    fillPanel(p: Point) { art.push(p); },
    wash(p: Point) { sinks.push(p); },
  });
  assert.equal(gaps.length, 2);
  assert.ok(Math.abs(gaps[0] - gaps[1]) < 1e-6);
  assert.equal(cabinets.length, 2);
  assert.ok(cabinets[0] < gaps[0] - .9 && cabinets[1] > gaps[0] + .9);
  assert.equal(art[0][0], 3.84);
  assert.deepEqual(sinks.map(p => p[0]), [.38, .38]);
  const [, eye, target] = spots[viewOptions.master[1][0]];
  assert.ok(eye[0] > 2 && target[0] < 0 && eye[1] === gaps[0]);
  assert.ok(spots[21][2][0] > 3 && spots[42][2][0] < .5);
});
