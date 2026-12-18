// T runs from the kitchen to the garden window, then towards the naya.
// The TV faces into the room. One glazed leaf opens out beside the pier.
const facade = local(pier, D);
wall(pier, corner, 0, 2.95, .26, [[.19, 1.04, 'door', 0, 2.42]]);
box(facade(.76, 0), 0, 1.04, .02, .32, chalk, stone, D);
const hinge = facade(1.22, .11), swing = D + 1.82, leafAt = local(hinge, swing);
for (const x of [.03, .89]) box(leafAt(x, 0), .02, .06, 2.34, .06, frame, timber, swing);
for (const h of [.02, 2.29]) box(leafAt(.46, 0), h, .92, .07, .06, frame, timber, swing);
panes.push([1, leafAt(.058, 0), leafAt(.862, 0), .088, 2.205]);
block(hinge, leafAt(.92, 0), 0, 2.36, .06);
for (const z of [-.067, .067]) {
  const pull = leafAt(.885, z);
  cyl(pull, .88, .013, .35, brass, metal);
  for (const h of [.91, 1.20]) beam(leafAt(.885, 0), pull, h, .02, .02, brass, metal);
}
box(facade(2.54, -.15), 1.27, .62, .41, .05, black, metal, D);
screen(facade(2.54, -.198), 1.043, D + PI, 1.597);

// A continuous sofa below the sill, with four separate seat and back pads.
const before = seed, facing = D + PI/2;
const sofaAt = local(T(1.59, .58), facing);
box(sofaAt(0, 0), .035, 4.29, .12, .84, walnut, timber, facing);
soft(sofaAt(0, 0), .125, 4.42, .20, .94, 0xb9a892, facing);
soft(sofaAt(0, -.38), .23, 4.42, .58, .19, 0xb9a892, facing);
for (let i = 0; i < 4; i++) {
  const x = (i - 1.5) * 1.02;
  soft(sofaAt(x, .09), .31, 1.016, .15, .78, 0xd4c4ae, facing);
  soft(sofaAt(x, -.21), .42, 1.015, .425, .195, 0xd9ccb9, facing, .34);
}
for (const side of [-1, 1]) {
  soft(sofaAt(2.126*side, 0), .18, .168, .485, .95, 0xb9a892, facing);
  soft(sofaAt(1.79*side, .033), .449, .44, .392, .192, side < 0 ? moss : clay, facing-side*.36, .54);
  soft(sofaAt(1.42*side, -.05), .447, .415, .36, .178, ivory, facing+side*.13, .52);
}
block(sofaAt(-1.74, 0), sofaAt(1.74, 0), 0, .845, .95);

// Centre the oval on the existing pendant. Leave its door end free.
const table = local(T(-.418, .197), facing);
const edge = Array.from({length: 48}, (_, i) => table(1.22*cos(i*TAU/48), .57*sin(i*TAU/48)));
slab(edge, .796, .065, 0xcca979, timber, 0xb48658, timber);
for (const x of [-.62, .62]) {
  cyl(table(x, 0), 0, .205, .732, 0xa5794d, timber, .167, 28);
}
block(table(-.65, 0), table(.65, 0), 0, .796, 1.14);
function diningChair(x, z, angle) {
  const seat = table(x, z);
  tub(seat, 0, angle, bone);
  block(offset(seat, -.035, 0, angle), offset(seat, .035, 0, angle), 0, .79, .49);
}
for (const side of [-1, 1]) {
  for (const x of [-.69, 0, .69]) {
    diningChair(x, side * (x ? .68 : .775), facing + (side > 0 ? PI : 0) - side*x*.38);
  }
}
diningChair(-1.415, 0, D);

// The old top, tub chairs, bench and throws sampled the seeded surface
// generator. Keep subsequent finishes, trees and accessories unchanged.
seed = before;
for (let i = 0; i < 24*9 + (2+6+5)*12*9; i++) rand();
cup(table(-.49, .08), .796, D);
bottle(table(-.27, .13), .796, .148, 0x826946);
stack(table(.55, -.04), .796, facing+.089, 2);
vase(table(.08, -.04), .796, .067, bone, false);
const shade = table(0, 0);
cyl(shade, 1.762, .399, .237, 0x4c473b, metal, .299, 26);
cyl(shade, 1.996, .299, .112, 0x4c473b, metal, .057);
cyl(shade, 2.075, .008, .844, black, metal);
cyl(shade, 1.761, .372, .012, bone, lamp);
light(shade, 1.692, 1.21);

// Keep the kitchen tours clear of chairs and aimed at the shortened track.
spots[8][1] = V(T(-2.01, -.77), 1.49);
spots[9] = ['Breakfast room', V(T(-2.18, -.98), 1.69), V(T(.28, 1.54), 1.05), 85, 3, 1];
spots[48][2] = V(kitchenTrack.centre, 1.18);
spots[49][2] = V(kitchenTrack.centre, 1.24);
