// The signed-in viewer checks the export's exact digest before calling this.
// Both wings use one mirrored builder. Match its calls, keeping the
// actual plan coordinates in the private file and out of the web bundle.
const innerDoor = /^w\(\[\d+,\d+\],\[\d+,\d+\],\[\[\.48,\.91,'door'\]\],\.16\);$/m;
const falseFront = /^w\((\[\d+,\d+\]),(\[\d+,\d+\]),\[\],\.125\);$/m;
const oldWardrobe = /closet\(M\(\[\d+,\d+\]\),UP,[\d.]+,sign\*D\);/;
const bathWalls = /^w\((\[\d+,\d+\]),\[\d+,\d+\],\[\[\.54,\.85\]\],\.115\);\nw\(\[\d+,\d+\],(\[\d+,\d+\]),\[\],\.115\);$/m;
const sharedBath = /bath\((M\(\[\d+,\d+\]\)),UP,sign\*D\);/;

export function updateUpperFloor(source: string, cabinet: string, bathroom: string) {
  // Change the builder before it emits meshes, door trim and walk barriers.
  // Use the old front's endpoints as the datum for the recessed joinery.
  const front = falseFront.exec(source);
  const walls = bathWalls.exec(source);
  if (!source.includes('function villa(){') || !front || !innerDoor.test(source) || !oldWardrobe.test(source) ||
      !walls || !sharedBath.test(source)) {
    throw new Error('The upper floor does not match the approved model.');
  }
  const updated = source
    .replace('function villa(){', start => `${start}\n${cabinet}\n${bathroom}\n`)
    // Keep the other suite's bath and both original downlight positions.
    .replace(sharedBath, (original, light) =>
      `if (sign < 0) boBathroom(M(${walls[1]}), M(${walls[2]}), ${light}); else ${original}\n`)
    .replace(innerDoor, '').replace(falseFront, '').replace(oldWardrobe, () =>
      `\nslidingWardrobe(M(${front[1]}), M(${front[2]}), sign, UP);\n`);
  // On narrow screens the default labels sit across both wardrobes. Prefer
  // the existing below-pin position, still subject to the collision checks.
  return updated.replace('for(let [dx,dy] of offsets){',
    'if(small && level === 2 && !focusRoom) offsets.unshift([0,b+6]);\n  for(let [dx,dy] of offsets){');
}
