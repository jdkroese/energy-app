import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('the upper terrace table sits on the tiles with a centred net and walk barriers', () => {
  const script = readFileSync(new URL('./tableTennis.js', import.meta.url), 'utf8');
  const blocks: number[][] = [], boxes: number[][] = [];
  const context = {
    UP: 3.15, PI: Math.PI, metal: 9, timber: 3, oak: 1, seed: 0,
    group(_name: string, level: number) { assert.equal(level, 2); },
    P: () => [0, 0],
    offset(_centre: number[], x: number, z: number, angle: number) {
      assert.equal(angle, Math.PI / 4);
      return [x, z];
    },
    box([x, z]: number[], y: number, w: number, h: number, d: number) {
      boxes.push([x, z, y, w, h, d]);
    },
    block(a: number[], b: number[], y: number, h: number) { blocks.push([...a, ...b, y, h]); },
    rand() { context.seed++; },
    ball() { context.seed++; },
    V() {}, pole() {}, cyl() {},
  };
  runInNewContext(script, context);
  const floor = context.UP - .05;
  assert.equal(boxes.filter(([, , y]) => y === floor).length, 4);
  const surface = boxes.find(([, , , w, , d]) => w === 2.74 && d === 1.525);
  assert.ok(surface && Math.abs(surface[2] + surface[4] - floor - .76) < 1e-6);
  assert.ok(boxes.some(([x, z, y, , h, d]) =>
    x === 0 && z === 0 && d > 1.83 && Math.abs(y + h - floor - .9125) < 1e-6));
  assert.equal(blocks.length, 4);
  for (const [x, z, u, v, y, h] of blocks) {
    assert.deepEqual([Math.abs(x), Math.abs(z), Math.abs(u), Math.abs(v), y, h],
      [1.37, .7625, 1.37, .7625, floor, .76]);
  }
  assert.equal(context.seed, 76, 'subsequent seeded geometry stays unchanged');
});
