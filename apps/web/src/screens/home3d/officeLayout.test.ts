import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { updateOffice } from './officeLayout';

const lounge = readFileSync(new URL('./officeLounge.js', import.meta.url), 'utf8');
const example = `let desk=O(2,-3);mat(desk,0);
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
  runInNewContext(updateOffice(example, lounge), context);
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
