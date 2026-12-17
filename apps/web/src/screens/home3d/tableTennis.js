// Upper terrace, parallel to the diagonal parapet. Local x is the playing direction.
{
  group('Upper | table tennis', 2);
  const centre = P(957, 676), base = UP - .05, bearing = PI / 4;
  const at = (x, z) => offset(centre, x, z, bearing);
  const part = (x, y, z, w, h, d, colour, material = metal) =>
    box(at(x, z), base + y, w, h, d, colour, material, bearing);
  const length = 2.74, width = 1.525, top = .76;
  const blue = 0x12699b, graphite = 0x253139, alloy = 0x8e9da4, tape = 0xfafbf4;

  // Two braced trestles, with rubber shoes and a recessed frame.
  for (const s of [-1, 1]) {
    part(0, .66, s * .69, 2.64, .074, .04, graphite);
    part(s * .98, .66, 0, .05, .074, 1.36, graphite);
    part(s * .98, .19, 0, .04, .045, 1.12, alloy);
    for (const t of [-1, 1]) {
      part(s * .98, 0, t * .56, .084, .036, .084, graphite);
      part(s * .98, .036, t * .56, .063, .624, .063, graphite);
      pole(V(at(s * .98, t * .56), base + .24), V(at(s * .51, t * .56), base + .69),
        .017, .017, alloy, metal);
    }
    block(at(-length / 2, s * width / 2), at(length / 2, s * width / 2), base, top, .02);
    block(at(s * length / 2, -width / 2), at(s * length / 2, width / 2), base, top, .02);
  }

  // White border and centre stripe, raised slightly to avoid depth flicker.
  part(0, .734, 0, length, .026, width, blue, 0);
  for (const s of [-1, 1]) {
    part(0, top, s * (width / 2 - .01), length, .003, .02, tape, 0);
    part(s * (length / 2 - .01), top, 0, .02, .003, width - .04, tape, 0);
    part(0, .704, s * .713, 2.61, .012, .008, alloy);
  }
  part(0, top, 0, length - .04, .003, .006, tape, 0);

  // Open mesh lets the surface show through in both rendering modes.
  const span = width + .305;
  for (const s of [-1, 1]) {
    part(0, .678, s * .798, .054, .035, .27, graphite);
    part(0, .71, s * span / 2, .029, .21, .029, graphite);
  }
  for (let i = 0; i < 7; i++) part(0, top + .006 + i * .021, 0, .004, .005, span, graphite);
  for (let i = -40; i <= 40; i++) part(0, top + .006, i * span / 82, .004, .137, .004, graphite);
  part(0, top + .14, 0, .014, .0125, span + .028, tape, 0);

  // Bats and ball. Preserve the seed used by the rest of the villa after
  // the two original plants (19 leaves, two random samples per leaf).
  for (let i = 0; i < 2 * 19 * 2; i++) rand();
  const savedSeed = seed;
  for (const s of [-1, 1]) {
    const p = at(s * 1.05, s * .35);
    cyl(p, base + top, .081, .012, oak, timber);
    cyl(p, base + top + .012, .08, .004, s > 0 ? 0xc42e29 : 0x22252b, 0);
    box(at(s * 1.154, s * .41), base + top, .124, .023, .033, oak, timber, bearing + PI / 6);
  }
  ball(at(.91, .44), base + top + .02, .02, .02, .02, tape);
  seed = savedSeed;
}
