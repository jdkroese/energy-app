// Inserted inside the digest-pinned villa builder, where the model's dimensions
// and mesh primitives are available. All lengths are in metres.
{
  // Work in the roof plane. The two diagonal roofs share a bearing, but the
  // office roof has a steeper pitch and belongs to the upper-floor cutaway.
  function array(name, level, origin, bearing, pitch, height, rows, anchor, portrait) {
    group(name, level);
    const scale = 1 / hypot(1, pitch);
    const width = portrait ? 1.12 : 2.01;
    const length = portrait ? 1.76 : 1.09;
    const gap = .04;
    // Centre the two portrait arrays. Align the flared landscape array to its eave.
    const run = rows.length * (length + gap) - gap;
    const first = anchor / scale + length / 2 - run * (portrait ? .5 : 1);
    const point = (u, v) => offset(origin, u, v * scale, bearing);
    const top = ([x, z]) => height((z - origin[1]) * cos(bearing) - (x - origin[0]) * sin(bearing));
    rows.forEach((count, row) => {
      const centre = first + row * (length + gap);
      const span = count * (width + gap) - gap;
      function plate(u, v, w, d, y, depth, colour, side = colour) {
        const corners = [[-1,-1], [1,-1], [1,1], [-1,1]].map(([i,j]) =>
          point(u + i * w / 2, centre + v + j * d / 2));
        slab(corners, p => top(p) + y, depth, colour, metal, side, metal);
      }
      for (const sign of [-1, 1]) {
        plate(0, sign * length * .31, span - .12, .05, .135, .12, 0x454947);
      }
      for (let col = 0; col < count; col++) {
        const u = (col - (count - 1) / 2) * (width + gap);
        // Aluminium rim, dark backing and two banks of cells under glass.
        plate(u, 0, width, length, .176, .042, 0xacb4b8, 0x333e47);
        plate(u, 0, width - .046, length - .046, .179, 0, 0x30475d);
        const cols = portrait ? 6 : 12, lines = portrait ? 10 : 6;
        const w = (width - .06) / cols, d = (length - .06) / lines;
        for (let i = 0; i < cols; i++) {
          for (let j = 0; j < lines; j++) {
            const x = (i + .5 - cols / 2) * w, z = (j + .5 - lines / 2) * d;
            const seam = portrait ? lines / 2 === j : cols / 2 === i;
            plate(u + x, z, w - .005 - (seam && !portrait ? .018 : 0),
              d - .005 - (seam && portrait ? .018 : 0), .182, 0,
              (i + 3 * j) % 4 === 0 ? 0x1f364e : 0x1b3249);
          }
        }
      }
    });
  }

  // The original array follows the narrow centre roof out towards the pool.
  const centreRows = [1, 1, 1, 1, 1, 1, 3, 4, 5, 6];
  const eave = P(817, 865)[1];
  array('Solar | pool roof', 3, [0, 0], 0, -.30, z => 3.015 + .30 * (eave - z),
    centreRows, eave - .20, false);
  const wing = offset(P(1001, 381), 3, 0, PI / 4);
  array('Solar | upper wing', 3, wing, PI / 4, .30, v => 5.94 + .30 * (v - 42 * S / 30.25),
    [4, 4], 3.04, true);
  array('Solar | office', 2, wing, PI / 4, .417, officeSurface,
    [4, 4], -2.39, true);

  // The short utility wall faces -X. Move the plain cabinet around the corner
  // beside the tanks, clear of the doorway and the three battery enclosures.
  group('Utility | equipment', 0);
  box(B(-19.03, 3.97), Y + .33, .891, 1.436, .401, white, metal);
  const wallX = util[1][0] - .079;
  const graphite = 0x262d31;
  function battery(v, sonnen) {
    const width = sonnen ? .64 : .61, height = sonnen ? 1.67 : 1.10;
    const depth = sonnen ? .275 : .195, base = Y + (sonnen ? .09 : .39);
    const at = (out, right = 0) => B(wallX - out, v - right);
    const front = (right, up, out) => V(at(out, right), base + up);
    // Filleted vertical face and moulded return, with a narrow shadow gap.
    function shell(back, face, w, h, radius, colour) {
      const outline = [];
      for (let k = 0; k < 4; k++) {
        const u = (k === 0 || k === 3 ? 1 : -1) * (w / 2 - radius);
        const y = height / 2 + (k < 2 ? 1 : -1) * (h / 2 - radius);
        for (let i = 0; i <= 5; i++) {
          const a = (k + i / 5) * PI / 2;
          outline.push([u + radius * cos(a), y + radius * sin(a)]);
        }
      }
      const mid = front(0, height / 2, face);
      outline.forEach(([u, y], i) => {
        const [x, z] = outline[(i + 1) % outline.length];
        const a = front(u, y, face), b = front(x, z, face);
        tri(mid, a, b, colour, metal);
        quad(a, front(u, y, back), front(x, z, back), b, colour, metal);
      });
    }
    shell(0, depth - .025, width - .012, height - .01, .034, sonnen ? 0xb7bdbe : graphite);
    shell(depth - .025, depth, width, height, .037, 0xf9faf8);
    if (sonnen) {
      box(at(depth / 2), Y, depth - .045, .09, width - .055, graphite, metal);
      box(at(depth), base + .95, .004, .005, width, 0x909a9d, metal);
      for (const [out, radius, colour] of [[.003,.094,0x89969f], [.007,.082,0x194462],
        [.010,.063,0x6ab6cb], [.013,.051,0x193046]]) {
        pole(front(0, 1.33, depth), front(0, 1.33, depth + out), radius, radius, colour, metal, 36);
      }
    } else {
      // The five spaced, inset strokes on the glass Powerwall cover.
      const letters = ['0020 1013', '0020 0121 0323', '200001212303', '000323', '031023 0121'];
      letters.forEach((letter, i) => {
        const mark = (x, y) => front((i - 2) * .052 + (Number(x) - 1) * .016, .852 - Number(y) * .010, depth + .002);
        for (const path of letter.split(' ')) {
          for (let j = 2; j < path.length; j += 2) {
            pole(mark(path[j-2], path[j-1]), mark(path[j], path[j+1]), .0026, .0026, graphite, metal, 5);
          }
        }
      });
      for (let i = -8; i <= 8; i++) {
        box(at(.09, i * .025), base + height - .009, .083, .003, .008, 0x0e1216, metal);
      }
    }
  }
  // Keep the taller sonnen case clear of the service bulkhead above the tanks.
  battery(5.43, true);
  battery(4.75, false);
  battery(4.09, false);
}
