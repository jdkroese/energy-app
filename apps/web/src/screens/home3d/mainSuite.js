// Coordinates in metres from the en suite corner by the bedroom glazing.
// x follows the window wall, z runs from the window towards the dressing room.
const at = (x, z) => offset(corner, x, -z, D);
const span = hypot(...sub(farWall, corner));
const divider = hypot(...sub(partition, corner));
const depth = 5.633, entry = span - 1.33;
const first = divider + .06, last = depth - .135;
const centre = (first + last) / 2, opening = 1.20;
const low = centre - opening / 2, high = centre + opening / 2;

// The bedroom has a timber-lined en suite door beside the TV and a
// separate open passage to the wardrobes. Leave both cuts clear of paint.
const door = 1.12, width = 1.0;
wall(corner, at(0, depth), 0, 2.95, .14,
  [[door / depth, width, 'door'], [centre / depth, opening, 'gap']]);
for (const [a, b, y] of [
  [.13, door - width / 2, .087], [door - width / 2, door + width / 2, 2.34],
  [door + width / 2, low, .087], [low, high, 2.34], [high, last, .087],
]) {
  beam(at(-.078, a), at(-.078, b), y, 2.91 - y, .018, moss);
}

// Close the old access to the bath. The WC occupies the hall recess
// behind a continuous return, with its own door facing the hall.
const back = divider - .56, wcDoor = entry + .76;
wall(at(0, divider), at(entry, divider), 0, 2.95, .12);
wall(at(entry, back), at(span, back), 0, 2.95, .11);
wall(at(entry, back), at(entry, depth), 0, 2.95, .14,
  [[(centre - back) / (depth - back), opening, 'gap']]);
wall(at(entry, low), at(span, low), 0, 2.95, .11,
  [[(wcDoor - entry) / (span - entry), .88, 'door']]);
wall(farWall, at(span, low), 0, 2.95, .16);
beam(at(span + .09, 0), at(span + .09, low), 0, 2.86, .022, rose);

// Face the two walnut runs inwards, leaving the full opening clear of rails.
for (const side of [1, -1]) {
  const front = side === 1 ? first + .657 : last - .657;
  wardrobeRun((x, z) => at(x, front + side * z), D, 0, .073, entry - .073);
}

// The tub stays on the short wall. Turn the vanity towards the room,
// fitting both sinks and their lights between the corner and the glazing.
const B = (x, z) => at(span - x, -z);
const M = (u, v) => at(.965 + (u - 1.41) * .74, .024 - v);
block(at(.395, .405), at(1.535, .405), 0, .85, .54);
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
  const chair = (x, z) => at(1.62 + z, 1.89 + x);
  for (const z of [-.208, .208]) {
    leg(chair(-.265, z), .007, chair(.24, z), .90, .021, walnut, timber);
    leg(chair(.255, z), .007, chair(-.227, z), .56, .021, walnut, timber);
  }
  box(chair(0, 0), .515, .47, .034, .48, 0xab8063, fabric, -D);
  soft(chair(.20, 0), .68, .067, .224, .434, 0x917059, -D);
  block(chair(-.04, 0), chair(.04, 0), 0, .90, .46);
}

// Keep the existing room IDs, tour stops and camera selection controls.
const view = (name, x, z, u, v, h, fov) =>
  [name, V(at(x, z), 1.56), V(at(u, v), h), fov, 3, 1];
spots[21] = view('Main bathroom', .33, 1.28, span - .36, 1.08, 1.09, 69);
spots[42] = view('Double vanity', .85, 2.34, .97, .20, 1.17, 74);
const dressing = spots.push(view('Walk-in closet', entry + .49, centre, -1.2, centre, 1.18, 74)) - 1;
viewOptions.master = [[R.master[3], 'Bedroom'], [dressing, 'Walk-in closet']];
const wcView = spots.push(view('Guest toilet', wcDoor, low + .18, entry + .58, back + .17, .98, 88)) - 1;
R.guestwc = ['Guest toilet', 1, V(at(entry + .66, (back + low) / 2), .82), wcView, 'water'];

// Guest WC. The pendant is decorative, with no change to the set of live
// lights. Restore the procedural seed after the curved porcelain and glass.
{
  const saved = seed;
  const wc = (x, z) => at(entry + x, back + z);
  const panel = (x, z, y, w, h, d, colour, material = timber) =>
    box(wc(x, z), y, w, h, d, colour, material, D);

  // Linear mosaic behind a floating timber washstand and oval brass mirror.
  const tileColours = [0x554539, 0xa99984, 0x85705e, 0x554e46, 0xd7c9b0, 0x302a28];
  panel(.66, .065, .08, 1.18, 2.82, .02, 0x908578, stone);
  for (let row = 0; row < 81; row++) {
    for (let col = 0; col < 4; col++) {
      panel(.218 + col * .295, .077, .09 + row * .0345, .291, .028, .009,
        tileColours[(row * 5 + col * 3 + Math.floor(row / 3)) % tileColours.length], stone);
    }
  }
  for (const x of [.22, 1.11]) {
    for (const z of [.13, .41]) panel(x, z, .01, .034, .80, .034, walnut);
  }
  for (let i = 0; i < 5; i++) panel(.665, .128 + i * .066, .24, .922, .035, .053, walnut);
  panel(.665, .26, .76, .93, .07, .35, walnut);
  panel(.665, .27, .83, .96, .068, .39, white, marble);
  ball(wc(.68, .292), .895, .237, .013, .108, 0xcac6bc, marble, D, 20, 5, .57);
  cyl(wc(.68, .292), .907, .023, .004, steel, metal);
  cyl(wc(.68, .144), .892, .016, .16, white, metal);
  beam(wc(.68, .144), wc(.68, .258), 1.026, .022, .024, white, metal);
  panel(.45, .458, .44, .175, .38, .025, 0xb19a81, fabric);
  block(wc(.38, .27), wc(.95, .27), 0, .90, .39);

  const mirror = wc(.68, .098);
  arc(mirror, 1.56, D, .293, .468, 0, 2 * PI, brass, .019, metal, 44);
  for (let i = 0; i < 44; i++) {
    const edge = n => V(wc(.68 + .29 * cos(n * PI / 22), .096), 1.56 + .464 * sin(n * PI / 22));
    tri(V(wc(.68, .096), 1.56), edge(i), edge(i + 1), 0xb9bab1, 22);
  }
  cyl(wc(.25, .21), 1.93, .007, 1.01, brass, metal);
  cyl(wc(.25, .21), 1.87, .033, .089, brass, metal);
  ball(wc(.25, .21), 1.817, .061, .082, .061, 0xffe3aa, lamp, D);

  // Wall-hung WC on the right when entering from the hall.
  const z = .92;
  panel(.08, z, .86, .022, .145, .23, steel, metal);
  for (const delta of [-.045, .045]) panel(.097, z + delta, .902, .014, .062, .067, 0xbcb9b0, metal);
  ball(wc(.31, z), .276, .251, .145, .175, white, marble, D, 20, 10, .52);
  soft(wc(.32, z), .402, .495, .046, .362, white, D);
  ball(wc(.363, z), .448, .155, .006, .128, 0xa8a69e, stone, D, 20, 6, .68);
  soft(wc(.13, z), .44, .044, .415, .36, white, D);
  block(wc(.246, z), wc(.395, z), .13, .44, .36);
  seed = saved;
}
