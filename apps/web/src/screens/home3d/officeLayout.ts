// These walls meet at the reading lamp. Keep their plan coordinates in
// the digest-checked export, including the hall end of the rear wall.
const windows = /^W\((\[\d+,\d+\]),(\[\d+,\d+\]),\[\[\.39,\.89,'door'\],\[\.68,3\.22,'win',\.13,2\.38,3\]\]\);\nW\(\2,(\[\d+,\d+\]),\[\[\.5,5\.08,'win',\.13,2\.38,4\]\]\);$/m;

const shrubs = 'if(j>12)continue;shrub(p,-.19,.42,';

function updateOpenings(source: string) {
  if (!windows.test(source) || !source.includes(shrubs)) throw new Error('The office windows do not match the approved model.');
  return source.replace(windows, (_, start, corner, end) => `{
    const [hall, rear, front] = fp([${start},${corner},${end}]);
    const length = hypot(...sub(rear, hall)), side = hypot(...sub(front, rear));
    const head = 2.38, sill = head / 2, door = .90, pier = .80, width = 5.08;
    // Divide the original bay from left to right, retaining both outer jambs.
    const bay = 3.22, left = .68 * length - bay / 2;
    const right = left + door + pier, pair = bay - door - pier;
    wall(hall, rear, 0, 2.95, .27, [
      [.39, .89, 'door'],
      [(left + door / 2) / length, door, 'entry', 0, head, 1],
      [(right + pair / 2) / length, pair, 'win', sill, head, 2],
    ]);
    wall(rear, front, 0, 2.95, .27, [[.5, width, 'win', sill, head, 3]]);

    // Continue the dark interior plaster up to the stone sills and over the pier.
    const back = (u, v = .148) => offset(hall, u, v, angle(hall, rear));
    const along = u => offset(rear, side / 2 + u, .148, angle(rear, front));
    const base = .016, below = sill - .05 - base;
    beam(back(left + door), back(right), base, head - base, .026, 0x483a35, plaster);
    beam(back(right), back(right + pair + .005), base, below, .026, 0x483a35, plaster);
    beam(along(-width / 2), along(width / 2), base, below, .026, 0x362e2c, plaster);

    // A brass pull on each face distinguishes the glazed door from the windows.
    const latch = left + door - .085;
    for (const z of [-.085, .085]) {
      cyl(back(latch, z), .85, .016, .42, brass, metal);
      for (const y of [.89, 1.21]) beam(back(latch, 0), back(latch, z), y, .02, .02, brass, metal);
    }
  }`).replace(shrubs, `if(j>12)continue;
    // Move the two shrubs across the doorstep beneath the windows, keeping the seed sequence.
    if(i===1 && (j===4 || j===5)) p=offset(p,1.65,-.65,-PI/4);
    shrub(p,-.19,.42,`);
}

// The original desk is built in the room's coordinate system. Rebase that
// builder around its top so every accessory and all three seats turn with it.
const workstation = /^let desk=O\(([\d.]+),(-[\d.]+)\);(mat\(desk,.+;)\n(feet\(desk,[\s\S]*?^let laptop=O\(.+;)\nlet stool=O\(.+\nfor\(let i=0;i<12;i\+\+\).+$/m;
const armchair = /^paleSeat\(O\([^)]+\),\.02,1\.04,D\+PI\/2,ink\);(?=closet\()/m;

export function updateOffice(source: string, lounge: string) {
  const match = workstation.exec(source);
  if (!match || !armchair.test(source)) throw new Error('The office furniture does not match the approved model.');
  const [, x, z, rug, setup] = match;
  return updateOpenings(source).replace(workstation, () => `{
    let desk = O(${x},${z});
    ${rug}
    desk = O(4.10,-2.79);
    const bearing = D - PI/2;
    const at = local(desk, bearing);
    ((O, D) => {
      ${setup}
    })((u, v) => at(u - ${x}, v - (${z})), bearing);
    block(at(-.76, 0), at(.76, 0), 0, .83, .91);
    for (const [u, v] of [[-.81,-.95],[.845,-.95],[.02,.819]]) {
      block(at(u, v-.045), at(u, v+.045), 0, 1.07, .54);
    }
    // Preserve the seeded finishes downstream of the removed pouf.
    for (let i=0; i<14*8; i++) rand();
  }`).replace(armchair, () => lounge + '\n');
}
