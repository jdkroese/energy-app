// The original desk is built in the room's coordinate system. Rebase that
// builder around its top so every accessory and all three seats turn with it.
const workstation = /^let desk=O\(([\d.]+),(-[\d.]+)\);(mat\(desk,.+;)\n(feet\(desk,[\s\S]*?^let laptop=O\(.+;)\nlet stool=O\(.+\nfor\(let i=0;i<12;i\+\+\).+$/m;
const armchair = /^paleSeat\(O\([^)]+\),\.02,1\.04,D\+PI\/2,ink\);(?=closet\()/m;

export function updateOffice(source: string, lounge: string) {
  const match = workstation.exec(source);
  if (!match || !armchair.test(source)) throw new Error('The office furniture does not match the approved model.');
  const [, x, z, rug, setup] = match;
  return source.replace(workstation, () => `{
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
