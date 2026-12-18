// In plan with the bedroom at the top, x runs towards the window and z to the left.
// The door wall starts on the exterior wall axis. The other anchor is the
// end of the partition behind the vanity, just short of the window.
function boBathroom(corner, partitionEnd, lightPoint) {
  const [dx, dz] = sub(partitionEnd, corner);
  const [run, span] = offset([0, 0], dx, dz, D);
  const partition = .115 / 2, exterior = .25 / 2;
  const length = run - partition, width = span - exterior - partition;
  const at = (x, z) => offset(corner, x + partition, z + exterior, -D);
  const part = (x, z, y, w, h, d, colour, material) =>
    box(at(x, z), UP + y, w, h, d, colour, material, -D);

  // Fit the double vanity to the far end of the left wall, clear of the door.
  const top = 1.30, depth = .50, centre = length - .02 - top / 2;
  const middle = width - depth / 2, reach = (top - depth) / 2;
  part(centre, width - .237, .215, 1.26, .609, .474, wood, timber);
  part(centre, middle, .824, top, .063, depth, white, marble);
  part(centre, width - .0155, 1.09, 1.27, 1.08, .031, 0x8a9b97, metal);
  for (const x of [centre - .32, centre + .32]) {
    const bowl = at(x, width - .28);
    ball(bowl, UP + .884, .238, .078, .147, white, stone, -D);
    ball(bowl, UP + .923, .193, .046, .128, 0xc2b8a8, stone, -D);
    cyl(at(x, width - .075), UP + .88, .019, .19, brass, metal);
    part(x, width - .145, 1.043, .025, .025, .14, brass, metal);
  }
  block(at(centre - reach, middle), at(centre + reach, middle), UP + .215, .672, depth);
  down(lightPoint, UP + 2.88);

  // Shower in the right entry corner. Return the glass along the tray edge.
  const tray = .85, axis = tray / 2, screen = tray - .006;
  part(axis, axis, 0, tray, .042, tray, 0xbba78f, stone);
  part(axis, .105, .042, .42, .003, .035, steel, metal);
  cyl(at(axis, .055), UP + .65, .014, 1.38, brass, metal);
  for (const h of [.72, 1.94]) part(axis, .028, h, .03, .03, .056, brass, metal);
  part(axis, .185, 2.005, .026, .024, .26, brass, metal);
  cyl(at(axis, .315), UP + 1.99, .119, .024, brass, metal);
  const a = at(screen, 0), b = at(screen, .78);
  panes.push([level, a, b, UP + .042, 2.038]);
  block(a, b, UP + .042, 2.038, .012);

  // Keep the cistern against the same wall, beyond the glass.
  const wc = (tray + length) / 2;
  ball(at(wc, .35), UP + .232, .202, .233, .333, white, stone, -D, 12, 6, .51);
  part(wc, .073, .40, .39, .39, .146, white, stone);
  block(at(wc, .20), at(wc, .48), UP, .79, .40);
}
