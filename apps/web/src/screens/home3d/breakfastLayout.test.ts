import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { updateBreakfastRoom } from './breakfastLayout';

const room = readFileSync(new URL('./breakfastRoom.js', import.meta.url), 'utf8');
const fixture = `function villa(){
{
 const start=P(1,1),end=P(2,2),a=angle(start,end),L=hypot(...sub(end,start)),H=2.792;
 const jamb=.162,edge=jamb+.048,leafWidth=(L-2*edge)/6;
}
W([2,2],[3,3],[[.263,2.048,'slide',0,2.37,2]],.26);
palm(p,L(p),2.38-i*.58,1.48-i*.15,true);
let T=A(0,0);roundTable(T(0,0),0,1.861,D);
oldBench();
screen(T(1.967,-.529),1.043,3*D,1.597);
return {groups,segments,walk,lights}}
const model=villa();
pos=>{
  let dx=pos[0]-0,dz=pos[2]-0;
  if(abs(dx+dz)<6.29&&abs(dx-dz)<.358)return true;
  return false
}`;

test('requires a common corner, table, slider geometry and closing check', () => {
  for (const token of ['W([2,2]', 'roundTable', 'leafWidth', 'dx+dz', 'segments', 'palm']) {
    assert.throws(() => updateBreakfastRoom(fixture.replace(token, 'other'), room), /breakfast room/);
  }
});

test('the raised garden window, sofa, TV and single door share the breakfast room axes', () => {
  type Point = number[];
  const D = Math.PI/4, {sin, cos, abs, hypot} = Math;
  const offset = ([x,z]: Point, u: number, v: number, a: number) =>
    [x + u*cos(a) - v*sin(a), z + u*sin(a) + v*cos(a)];
  const local = (p: Point, a: number) => (x: number, z: number) => offset(p, x, z, a);
  const at = local([0,0], D);
  const project = ([x,z]: Point) => offset([0,0], x, z, -D);
  const seats: Point[] = [], outline: Point[] = [], sofas: Point[] = [], screens: Point[] = [];
  const walls: [Point, Point, number, number, string, number][] = [];
  const spots = Array.from({length: 50}, () => []);
  const nearSlider = runInNewContext(updateBreakfastRoom(fixture, room), {
    D, PI: Math.PI, TAU: 2*Math.PI, sin, cos, abs, hypot, offset, local, spots,
    P: (id: number) => [[], at(-7, 3.015), at(2.22, 3.015), at(2.22, -1.85)][id],
    A: () => at, V: ([x,z]: Point, y: number) => [x,y,z], angle: () => D,
    sub: ([x,z]: Point, [u,v]: Point) => [x-u, z-v],
    lerp: ([x,z]: Point, [u,v]: Point, t: number) => [x+t*(u-x), z+t*(v-z)],
    chalk: 1, stone: 2, frame: 3, timber: 4, brass: 5, metal: 6, black: 7, walnut: 8,
    ivory: 9, clay: 10, moss: 11, bone: 12, lamp: 13, p: [], L: () => 0, s: 1, i: 0, seed: 1,
    panes: [], groups: [], segments: [], walk: [], lights: [],
    palm() {}, rand() {}, box() {}, block() {}, cyl() {}, beam() {}, stack() {}, vase() {},
    cup() {}, bottle() {}, light() {},
    wall(a: Point, b: Point, _y: number, _h: number, _d: number, ops: [number, number, string, number][]) {
      for (const [frac, width, kind, sill] of ops) walls.push([project(a), project(b), frac, width, kind, sill]);
    },
    screen(p: Point, _y: number, a: number, w: number) { screens.push([...project(p), a, w]); },
    soft(p: Point, _y: number, w: number, h: number) { if (w > 4 && h > .4) sofas.push(project(p)); },
    slab(points: Point[]) { outline.push(...points.map(project)); },
    tub(p: Point) { seats.push(project(p)); },
  });
  assert.deepEqual(walls.map(w => w[4]), ['win', 'door']);
  const [[start, end, , glass, , sill], [pier, corner, frac, width]] = walls;
  assert.ok(glass > 4.4 && sill >= .9 && abs(start[0]-end[0]) < 1e-6);
  assert.equal(sofas.length, 1);
  assert.ok(sofas[0][0] < start[0] && abs(sofas[0][1]-(start[1]+end[1])/2) < .02);
  assert.equal(screens.length, 1);
  const [[x,z,a,w]] = screens;
  assert.ok(abs(z-corner[1]) < .25 && cos(a-D) < -.99);
  assert.ok(pier[0] + frac*(corner[0]-pier[0]) + width/2 < x-w/2);
  const position = (u: number) => { const [x,z] = at(u, 3.015); return [x,1.62,z]; };
  assert.equal(nearSlider(position(-4.4)), true);
  assert.equal(nearSlider(position(-1)), false);
  assert.ok(outline.length >= 32);
  for (const [u,v] of outline) assert.ok(abs(hypot((u+.418)/.57, (v-.197)/1.22)-1) < 1e-6);
  assert.equal(seats.length, 7);
  assert.equal(seats.filter(([,v]) => v < -1).length, 1);
  assert.equal(seats.filter(([u]) => u > 0).length, 3);
  assert.equal(seats.filter(([u]) => u < -1).length, 3);
});
