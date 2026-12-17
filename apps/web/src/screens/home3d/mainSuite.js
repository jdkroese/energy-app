// Coordinates in metres from the en suite corner by the bedroom glazing.
// x follows the window wall, z runs from the window towards the dressing room.
const at = (x, z) => offset(corner, x, -z, D);
const span = hypot(...sub(farWall, corner));
const divider = hypot(...sub(partition, corner));
const depth = 5.633, entry = span - 1.33;
const first = divider + .06, last = depth - .135;
const centre = (first + last) / 2, opening = 1.20;
const low = centre - opening / 2, high = centre + opening / 2;

// Two aligned, frameless openings. Build them as wall gaps so the renderer
// generates the jambs, lintels, skirting and walk boundaries together.
function passage(x, from) {
  wall(at(x, from), at(x, depth), 0, 2.95, .14,
    [[(centre - from) / (depth - from), opening, 'gap', 0, 2.34]]);
}
passage(0, 0);
passage(entry, divider);
wall(at(0, divider), at(span, divider), 0, 2.95, .12,
  [[(entry + span) / (2 * span), 1.05, 'door']]);
wall(farWall, at(span, low), 0, 2.95, .16);
beam(at(span + .09, 0), at(span + .09, low), 0, 2.86, .022, rose);

// Continue the bedroom finish around the opening without spanning the aisle.
for (const [a, b, y] of [[.13, low, .087], [low, high, 2.34], [high, last, .087]]) {
  beam(at(-.078, a), at(-.078, b), y, 2.91 - y, .018, moss);
}

// Face the two walnut runs inwards, leaving the full opening clear of rails.
for (const side of [1, -1]) {
  const front = side === 1 ? first + .657 : last - .657;
  wardrobeRun((x, z) => at(x, front + side * z), D, 0, .073, entry - .073);
}

// Reflect the original bath and vanity reference frames across the room.
// Keep the original lights in their circuit order.
const B = (x, z) => at(span - x, -z);
const M = (z, x) => at(-x, z);
const picture = (x, z) => B(x, z + .25);
{
  // Recess the white bowl below a fine black rim with a tiled apron.
  const tub = (x, z) => B(.51 + x, -1.07 + z);
  const piece = (x, z, y, w, h, d, colour, material) =>
    box(tub(x, z), y, w, h, d, colour, material, D);
  piece(0, 0, 0, .85, .139, 1.88, 0xd7c9b6, stone);
  soft(tub(0, 0), .137, .80, .045, 1.82, white, D);
  for (const sign of [-1, 1]) {
    piece(sign * .395, 0, .139, .06, .46, 1.88, 0xd7c9b6, stone);
    piece(0, sign * .9, .139, .73, .46, .08, white, marble);
    piece(sign * .397, 0, .599, .066, .017, 1.89, ink, metal);
    piece(0, sign * .902, .599, .728, .017, .086, ink, metal);
    piece(sign * .364, 0, .16, .006, .438, 1.72, white, marble);
  }
  // Fold a hand towel over the front edge.
  piece(.442, 0, .365, .017, .26, .53, 0x726374, fabric);
  piece(.386, 0, .617, .122, .012, .53, 0x726374, fabric);
  piece(.33, 0, .47, .014, .15, .53, 0x726374, fabric);
  cyl(tub(0, .61), .181, .042, .004, steel, metal);
  block(tub(0, -.515), tub(0, .515), 0, .616, .85);
}

// The chair faces the basins. Each crossed pair of legs belongs on
// one side of the seat, with its longer rail supporting the backrest.
function foldingChair() {
  const chair = (x, z) => at(1.60 + x, .72 + z);
  for (const z of [-.208, .208]) {
    leg(chair(-.265, z), .007, chair(.24, z), .90, .021, walnut, timber);
    leg(chair(.255, z), .007, chair(-.227, z), .56, .021, walnut, timber);
  }
  box(chair(0, 0), .515, .47, .034, .48, 0xab8063, fabric, D);
  soft(chair(.20, 0), .68, .067, .224, .434, 0x917059, D);
  block(chair(-.04, 0), chair(.04, 0), 0, .90, .46);
}

// Keep the existing room IDs, tour stops and camera selection controls.
const view = (name, x, z, u, v, h, fov) =>
  [name, V(at(x, z), 1.56), V(at(u, v), h), fov, 3, 1];
spots[21] = view('Main bathroom', .97, 1.62, span - .36, 1.09, 1.10, 76);
spots[42] = view('Double vanity', span - 1.14, 1.16, .26, 1.40, 1.20, 72);
const dressing = spots.push(view('Walk-in closet', entry + .49, centre, -1.2, centre, 1.18, 74)) - 1;
viewOptions.master = [[R.master[3], 'Bedroom'], [dressing, 'Walk-in closet']];
