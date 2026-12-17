// The renderer lives on the home server. Record its drawing calls against
// synthetic roof datums to verify counts and floor visibility without the asset.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('40 modules follow their roof slopes and all three batteries are in the basement', () => {
  const script = readFileSync(new URL('./viewerEquipment.js', import.meta.url), 'utf8');
  const { cos, sin, hypot, PI, SQRT1_2: S } = Math;
  const groups: { name: string; level: number; frames: number }[] = [];
  const faces = new Set<number>();
  const current = () => groups[groups.length - 1];
  runInNewContext('"use strict";\n' + script, {
    PI, cos, sin, hypot, S, metal: 9, white: 1, Y: 0,
    P: (x: number, z: number) => [x / 30.25, z / 30.25],
    offset: ([x, z]: number[], u: number, v: number, a: number) =>
      [x + cos(a) * u - sin(a) * v, z + sin(a) * u + cos(a) * v],
    officeSurface: (v: number) => 4 + .417 * v,
    group(name: string, level: number) { groups.push({ name, level, frames: 0 }); },
    slab(points: number[][], top: (p: number[]) => number, depth: number) {
      if (depth !== .042) return;
      const group = current();
      group.frames++;
      const [a, b, c] = points;
      const slope = (top(c) - top(b)) / hypot(c[0] - b[0], c[1] - b[1]);
      const pitch = group.name.endsWith('office') ? .417 : group.name.endsWith('pool roof') ? -.3 : .3;
      assert.ok(Math.abs(slope - pitch) < 1e-8);
      assert.ok(Math.abs(top(a) - top(b)) < 1e-8);
    },
    util: [[], [0, 0]],
    B: (x: number, y: number) => [x, y],
    V: ([x, z]: number[], y: number) => [x, y, z],
    tri(center: number[], a: number[], b: number[], colour: number) {
      if (colour === 0xf9faf8) {
        assert.equal(current().level, 0);
        faces.add(center[2]);
      }
    },
    box() {}, quad() {}, pole() {},
  });
  assert.deepEqual(groups.map(g => [g.level, g.frames]), [[3, 24], [3, 8], [2, 8], [0, 0]]);
  assert.equal(faces.size, 3);
});
