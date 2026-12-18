// F is the salon's local frame. The first axis runs from the patio wall
// towards the naya, the second from the stair guard to the garden.
const [start, end] = patioWall;
const length = hypot(...sub(end, start)), rotation = angle(start, end);
const centre = 1.55, width = 1.76, height = 2.4;
const door = local(lerp(start, end, centre / length), rotation);
wall(start, end, 0, 2.95, .26, [[centre / length, width, 'gap', 0, height]]);
box(F(.124, .006), 0, .051, 2.9, .022, rose, plaster, D);
for (const [a, b] of [[-centre, -width / 2], [width / 2, length - centre]]) {
  beam(door(a, -.14), door(b, -.14), .087, height - .087, .022, rose);
}
box(door(0, 0), 0, width, .022, .31, chalk, stone, rotation);
box(door(0, 0), height - .06, width, .06, .272, frame, timber, rotation);

// Outward-opening glazed leaves. The walk barriers follow the door edges,
// leaving the threshold open and the route past the stair guard clear.
for (const side of [-1, 1]) {
  const jamb = side * (width / 2 - .03);
  box(door(jamb, 0), 0, .06, height, .272, frame, timber, rotation);
  const hinge = door(jamb - side * .03, .112);
  const turn = rotation - side * .94;
  const leaf = (x, z = 0) => offset(hinge, -side * x, z, turn);
  const span = width / 2 - .064;
  for (const x of [.03, span - .03]) box(leaf(x), .022, .06, 2.317, .062, frame, timber, turn);
  for (const y of [.022, 2.271]) box(leaf(span / 2), y, span, .068, .062, frame, timber, turn);
  panes.push([1, leaf(.058), leaf(span - .058), .088, 2.185]);
  block(hinge, leaf(span), 0, 2.34, .062);
  for (const z of [-.068, .068]) {
    const handle = leaf(span - .036, z);
    cyl(handle, .87, .012, .36, brass, metal);
    for (const h of [.9, 1.2]) beam(leaf(span - .036), handle, h, .019, .019, brass, metal);
  }
}

// Keep the two bays nearest the fireplace. The former third bay and
// both returns are solid plaster, flush with the existing pink lintel.
{
  const [a, b] = nayaWall;
  const span = hypot(...sub(b, a)), bearing = angle(a, b);
  const bay = 3.35 / 3, mid = .56 * span - bay / 2;
  const at = local(lerp(a, b, mid / span), bearing);
  wall(a, b, 0, 2.95, .27, [[mid / span, 2 * bay, 'entry', 0, 2.5, 2]]);
  for (const [lo, hi] of [[-mid, -bay], [bay, span - mid]]) {
    beam(at(lo, -.145), at(hi, -.145), .087, 2.42, .022, rose, plaster);
  }
  for (const x of [-.075, .075]) {
    for (const z of [-.086, .086]) {
      cyl(at(x, z), .87, .012, .36, brass, metal);
      for (const h of [.9, 1.2]) beam(at(x, 0), at(x, z), h, .019, .019, brass, metal);
    }
  }
}

// Turn the screen and its low walnut console together across the old hearth.
const tv = F(.82, 3.29), facing = -PI / 2;
const consoleAt = local(tv, facing);
box(consoleAt(0, .045), .029, 1.36, .12, .29, ink, metal, facing);
box(consoleAt(0, .045), .145, 1.54, .29, .36, walnut, timber, facing);
for (const x of [-.505, 0, .505]) {
  box(consoleAt(x, .23), .157, .498, .263, .013, 0x80563c, timber, facing);
}
for (const x of [-.47, .47]) {
  box(consoleAt(x, 0), .435, .028, .092, .04, ink, metal, facing);
  box(consoleAt(x, .018), .435, .107, .012, .178, ink, metal, facing);
}
screen(tv, .523, facing, 1.408);
block(consoleAt(-.59, .045), consoleAt(.59, .045), 0, 1.32, .36);

// Plaster chimney and a recessed, two-sided firebox in the opposite corner.
const fire = (x, z) => F(4.55 + x, 3.26 + z);
box(fire(0, 0), 0, .56, .46, .83, rose, plaster, D);
box(fire(0, 0), .46, .58, .053, .85, ink, stone, D);
box(fire(.247, .002), .513, .062, .476, .824, 0x211e1d, metal, D);
box(fire(-.031, .384), .513, .494, .476, .062, 0x211e1d, metal, D);
box(fire(0, 0), .989, .56, 1.94, .83, rose, plaster, D);
for (let i = 0; i < 5; i++) {
  const z = -.29 + i * .133, x = -.19 + (i % 2) * .058;
  leg(fire(x, z), .569, fire(.18, z + .018), .572, .056, 0x392920, timber);
  ball(fire(x, z), .569, .009, .049, .049, 0x966843, timber, D, 7, 5, .7);
}
leg(fire(-.094, -.307), .658, fire(.071, .267), .658, .056, 0x503320, timber);
leg(fire(.067, -.24), .662, fire(-.126, .274), .752, .053, 0x442d22, timber);
panes.push([1, fire(-.28, -.41), fire(-.28, .409), .514, .475],
  [1, fire(-.28, -.41), fire(.27, -.41), .514, .475]);
block(fire(0, -.14), fire(0, .14), 0, 2.93, .56);

// Aim both sofas at the same screen centre. Keep the throw cushions
// attached to the long sofa as it turns away from the stair opening.
function seat(x, z, w) {
  const p = F(x, z), a = angle(p, tv) - PI / 2;
  const at = local(p, a);
  paleSeat(p, 0, w, a);
  block(at(.51 - w / 2, 0), at(w / 2 - .51, 0), 0, .8, 1.02);
  return { at, a };
}
const mainSeat = seat(3.32, .04, 1.851);
seat(4.06, 1.88, 1.24);
const coffee = F(2.69, 1.88), sideTable = F(4.46, -.27);
cyl(coffee, 0, .314, .344, 0x614436, timber, .214);
cyl(coffee, .342, .556, .071, 0x9e7957, timber, .556, 32);
stack(coffee, .415, D, 2);
cyl(sideTable, 0, .207, .413, 0x291f1b, timber, .097);
cyl(sideTable, .414, .268, .041, walnut, timber, .266, 22);
vase(sideTable, .455, .083, 0x7b4e33, false);
cup(offset(coffee, .164, -.191, D), .414, D);
for (const x of [.068, .49]) {
  soft(mainSeat.at(x, -.124), .401, .396, .314, .215, 0xdbcbba, mainSeat.a + .353, .596);
}

// Preserve the existing tour, seating and AC camera IDs.
spots[6] = ['Living room', V(F(3.92, -1.47), 1.64), V(F(1.35, 1.975), 1.2), 73, 3, 1];
spots[34] = ['Fireplace side', V(F(.87, 1.41), 1.54), V(F(4.12, 1.84), 1.06), 78, 3, 1];
spots[52] = ['TV area AC', V(F(2.42, -1.02), 1.62), V(F(.23, -.82), 2.35), 53, 3, 1];
