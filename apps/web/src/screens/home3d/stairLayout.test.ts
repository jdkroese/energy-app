import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { updateBasementStairs } from './stairLayout';

// Use a synthetic origin and a 5 m gym wall, independent of the private plan.
const fixture = `
const {abs,hypot}=Math, D=Math.PI/4, S=Math.SQRT1_2;
const local=([x,z])=>(u,v)=>[x+(u+v)*S,z+(v-u)*S];
const sub=(a,b)=>a.map((x,i)=>x-b[i]), clamp=(x,a,b)=>Math.max(a,Math.min(x,b));
const G2=[0,0],G3=[3,4],H=2,wood=1,ivory=2;
function villa(){
let a=[0,0],t=p=>(p[0]-a[0]-p[1]+a[1])*S,v=p=>(p[0]-a[0]+p[1]-a[1])*S;
const clip=[p=>.902-v(p),p=>.902+v(p)];
const stBase=[0,0],stAt=local(stBase,-D),stLen=3.73;
const gym=[.827,1.757,'gap',0,H];
const stairBottom=[stAt(0,-.902),stAt(0,.902)];
const widths=[1.8,0x353433,1.795,wood,1.805,0xc0936a,1.806,ivory];
const walls=[-1,1].map(s=>stAt(0,s*.942)),guard=stAt(0,.91);
const light=p=>p,centre=light(stAt(.49,0));
return {clip,gym,stairBottom,widths,walls,guard,centre};
}
function ramp(x,z){
let along=(x-z)*S,across=(x+z)*S;
return abs(across)<.902&&along>0&&along<3.73;
}
function travel(u){
 let pos;
 pos=[u*S,1.62-2.8*(1-clamp(u/3.73,0,1)),-u*S];
 return pos;
}
const R={stairs:[0,0,[0,1,0]]},spots=Array.from({length:33},()=>[0,[0,1,0],[0,2,0]]);
let perspective=null,journey=null;
({ ...villa(), ramp, travel, R, spots });`;

test('only the guard side moves 30 cm, with the slab, walls, steps and walk route aligned', () => {
  const m = runInNewContext(updateBasementStairs(fixture));
  const across = ([x, z]: number[]) => +((x + z) * Math.SQRT1_2).toFixed(4);
  const at = (v: number) => [(1 + v) * Math.SQRT1_2, (v - 1) * Math.SQRT1_2];
  assert.deepEqual(Array.from(m.stairBottom, across), [-.902, .602]);
  assert.deepEqual(Array.from(m.walls, across), [-.942, .642]);
  assert.equal(across(m.guard), .61);
  assert.deepEqual([0, 2, 4, 6].map(i => +m.widths[i].toFixed(3)), [1.5, 1.495, 1.505, 1.506]);
  for (const v of [-.903, -.901, .601, .603, .8]) {
    const inside = v > -.902 && v < .602;
    assert.equal(m.clip.every((f: (p: number[]) => number) => f(at(v)) > 0), inside);
    assert.equal(m.ramp(...at(v)), inside);
  }
  assert.equal(+(m.gym[0] * 5 + m.gym[1] / 2).toFixed(4), .827 * 5 + 1.757 / 2);
  assert.equal(+m.gym[1].toFixed(3), 1.457);
  assert.equal(across(m.centre), -.15);
  for (const [x, , z] of [m.travel(1.2), m.R.stairs[2], m.spots[28][1], m.spots[32][2]]) {
    assert.equal(across([x, z]), -.15);
  }
  assert.equal(m.spots[27][1][0], 0);
});

test('rejects missing slab, flight, gym or camera anchors', () => {
  for (const key of ['let a=', 'const stBase=', 'stairBottom=', '1.757', 'journey=null']) {
    assert.throws(() => updateBasementStairs(fixture.replace(key, '')), /basement stairs/);
  }
});
