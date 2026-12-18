import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { updateOffice } from './officeLayout';

const lounge = readFileSync(new URL('./officeLounge.js', import.meta.url), 'utf8');
const example = `W([0,0],[10,0],[[.39,.89,'door'],[.68,3.22,'win',.13,2.38,3]]);
W([10,0],[10,6],[[.5,5.08,'win',.13,2.38,4]]);
W([10,6],[0,6],[[.47,4.72,'win',.15,2.38,4]]);
for(let i of [1,-1])for(let j=0;j<16;j++){
  let p=[j,i];if(j>12)continue;shrub(p,-.19,.42,1);
}
// furnishings
let desk=O(2,-3);mat(desk,0);
feet(desk,0);
screen(O(2,-3.2),D);
let laptop=O(1,-3);cup(O(3,-3),D);
let stool=O(1,-2);ball(stool);
for(let i=0;i<12;i++)leg(stool);
lamp();
paleSeat(O(5,-3),.02,1.04,D+PI/2,ink);closet();`;

test('the office requires both original furniture anchors', () => {
  for (const token of ['mat(desk', 'let stool', 'paleSeat', 'closet']) {
    assert.throws(() => updateOffice(example.replace(token, ''), lounge), /office furniture/);
  }
});

test('the office windows must share the original corner and panel counts', () => {
  for (const token of ['W([10,0]', '2.38,3', '2.38,4']) {
    assert.throws(() => updateOffice(example.replace(token, ''), lounge), /office windows/);
  }
});

test('the rear door, 80 cm wall and two windows precede the three-panel right window', () => {
  type Point = number[];
  type Opening = [number, number, string, number, number, number];
  const walls: Opening[][] = [];
  const shrubs: Point[] = [];
  const [exterior] = updateOffice(example, lounge).split('// furnishings');
  runInNewContext(exterior, {
    PI: Math.PI, hypot: Math.hypot, brass: 5, metal: 9, plaster: 1,
    fp: (p: Point[]) => p, sub: (a: Point, b: Point) => a.map((v,i) => v-b[i]),
    angle: ([x,z]: Point, [u,v]: Point) => Math.atan2(v-z, u-x),
    offset: ([x,z]: Point, u: number, v: number, a: number) =>
      [x + u*Math.cos(a) - v*Math.sin(a), z + u*Math.sin(a) + v*Math.cos(a)],
    wall(_a: Point, _b: Point, _y: number, _h: number, _d: number, ops: Opening[]) {
      walls.push(ops);
    },
    W(_a: Point, _b: Point, ops: Opening[]) { walls.push(ops); },
    shrub(p: Point) { shrubs.push(p); }, beam() {}, cyl() {},
  });
  const [[hall, door, pair], [side], [front]] = walls;
  assert.deepEqual([...hall], [.39,.89,'door']);
  assert.deepEqual([...door].slice(1), [.9,'entry',0,2.38,1]);
  const gap = 10 * (pair[0] - door[0]) - (pair[1] + door[1]) / 2;
  assert.ok(Math.abs(gap - .8) < 1e-8);
  assert.ok(Math.abs(door[1] + gap + pair[1] - 3.22) < 1e-8);
  assert.deepEqual([...pair].slice(2), ['win',1.19,2.38,2]);
  assert.deepEqual([...side], [.5,5.08,'win',1.19,2.38,3]);
  assert.deepEqual([...front], [.47,4.72,'win',.15,2.38,4]);
  assert.equal(shrubs.length, 26);
  assert.deepEqual(shrubs.flatMap(([j], i) => j === i % 13 ? [] : [i]), [4,5]);
});

test('desk and accessories rotate together opposite the window seating', () => {
  type Point = number[];
  const items = new Map<string, Point>();
  const record = (key: string) => (p: Point) => items.set(key, p);
  const local = ([x,z]: Point, a: number) => (u: number,v: number) =>
    [x + u*Math.cos(a) - v*Math.sin(a), z + u*Math.sin(a) + v*Math.cos(a)];
  const blocks: Point[] = [];
  let samples = 0, lights = 0, closets = 0;
  const spots = [['Desk',[0,0,0],[0,0,0]]];
  const context = {
    PI: Math.PI, TAU: 2*Math.PI, D: 0, cos: Math.cos, sin: Math.sin, abs: Math.abs, local,
    metal: 9, timber: 3, fabric: 4, O: local([0,0],0), V: ([x,z]: Point,y: number) => [x,y,z],
    mat: record('rug'), feet: record('desk'), screen: record('screen'), cup: record('cup'),
    lamp() { lights++; }, closet() { closets++; }, rand() { samples++; },
    sub: (a: Point, b: Point) => a.map((v,i)=>v-b[i]),
    cross: ([x,y,z]: Point,[a,b,c]: Point) => [y*c-z*b,z*a-x*c,x*b-y*a],
    unit(n: Point) { assert.ok(Math.hypot(...n)>0); return n; },
    quad() {}, pole() {}, cyl() {},
    block(a: Point, b: Point) { blocks.push(a.map((v,i)=>(v+b[i])/2)); },
    spots, R: { office:[0,0,0,0] }, viewOptions:{ office:[[0,'Desk']] },
  };
  const [, furniture] = updateOffice(example, lounge).split('// furnishings');
  runInNewContext(furniture, context);
  const desk = items.get('desk')!;
  assert.deepEqual(items.get('rug'), [2,-3]);
  assert.ok(desk[0] > 4 && items.get('screen')![0] < desk[0]);
  assert.ok(Math.abs(items.get('cup')![1]-desk[1]+1) < 1e-6);
  assert.deepEqual([lights,closets,samples],[1,1,14*8 + 6*12*9]);
  assert.equal(blocks.length,6);
  const [chair,ottoman] = blocks.slice(4);
  assert.ok(chair[0] < 1.4 && ottoman[0] > chair[0]+.8 && ottoman[0] < desk[0]-1.7);
  assert.ok(Math.abs(chair[1]-desk[1]) < .5);
  assert.equal(spots[1][0], 'Lounge chair');
  assert.equal(context.viewOptions.office[1][0], 1);
});
