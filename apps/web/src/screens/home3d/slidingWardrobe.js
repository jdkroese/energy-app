// Shared by the main dressing room and the two mirrored upstairs rooms.
// The local positive depth axis points out of the cabinet into the aisle.
function wardrobeRun(at, rotation, base, left, right) {
  const width = right - left, middle = (right + left) / 2;
  const height = 2.91, depth = .657, stile = .046;
  const walnut = 0x583524, veneer = 0x704733, aluminium = 0xcac6b9;
  const part = (x, y, z, w, h, d, colour, material = timber) =>
    box(at(x, z), base + y, w, h, d, colour, material, rotation);

  // Recessed stone plinth, carcass, side frames and track housing.
  part(middle, 0, -.355, width - .03, .082, .598, 0xd8cebc, stone);
  part(middle, .082, -(depth + .075) / 2, width, height - .082, depth - .075, walnut);
  for (const x of [left + stile / 2, right - stile / 2]) {
    part(x, .082, -.022, stile, height - .082, .106, walnut);
  }
  part(middle, height - .088, -.022, width - 2 * stile, .088, .106, walnut);
  for (const y of [.082, height - .112]) {
    part(middle, y, -.022, width - 2 * stile, .024, .106, aluminium, metal);
  }

  // Two overlapping leaves in separate tracks, each with two flush inlays.
  const overlap = .044, leaf = (width - 2 * stile + overlap) / 2;
  const bottom = .106, rise = height - .112 - bottom;
  for (const i of [-1, 1]) {
    const x = middle + i * (leaf - overlap) / 2, z = -.024 + i * .021;
    part(x, bottom, z, leaf, rise, .032, veneer);
    for (const edge of [-1, 1]) {
      part(x + edge * (leaf / 2 - .011), bottom, z + .017, .022, rise, .014, aluminium, metal);
    }
    for (const fraction of [1 / 3, 2 / 3]) {
      part(x, bottom + rise * fraction - .009, z + .017, leaf - .044, .018, .004, aluminium, metal);
    }
  }
  // Use the same footprint for walkthrough collision on both sides.
  const radius = depth / 2;
  block(at(left + radius, -radius), at(right - radius, -radius), base, height, depth);
}

// The upper rooms use the original plan endpoints to size the joinery.
function slidingWardrobe(start, end, side, base) {
  const rotation = angle(start, end);
  const at = (u, v) => offset(start, u, -side * v, rotation);
  // Clear the jamb and fill the short return to the outside wall.
  const left = .043, right = hypot(...sub(end, start)) + .255;
  wardrobeRun(at, rotation, base, left, right);

  // The export's existing bedroom cameras look away from the joinery.
  // Reuse the room's angle selector, looking down the aisle from the entry.
  const roomView = side < 0 ? 14 : 15;
  const id = names.find(key => R[key][3] === roomView);
  const eye = V(at(right - .33, .87), base + 1.62);
  const target = V(at(left - .16, .12), base + 1.4);
  const index = spots.push(['Walk-in closet', eye, target, 86, 3, 1]) - 1;
  viewOptions[id] = [[roomView, 'Room'], [index, 'Walk-in closet']];
}
