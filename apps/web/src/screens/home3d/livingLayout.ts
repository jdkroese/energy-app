// Match only the digest-checked renderer. The original window endpoints
// locate the patio wall exactly, including its slight skew to the room.
const windowWall = /^W\((\[\d+,\d+\]),(\[\d+,\d+\]),\[\[\.613,1\.271,'win',\.15,2\.3,2\]\],\.26\);$/m;
const nayaWall = /^W\((\[\d+,\d+\]),(\[\d+,\d+\]),\[\[\.56,3\.35,'slide',0,2\.5,3\]\],\.27\);$/m;
const seats = /^paleSeat\(F\(3\.099,1\.192\)[^\n]*\n[\s\S]*?^for\(let x of \[3\.167,3\.589\]\).+$/m;
const bulkhead = /^ \/\/ High AC bulkhead .+\n group\('TV lounge \| high bulkhead',3\);\n box\(F\(1\.015,\.017\).+$/m;
const split = 'split(2,F(1.015,.097),2.364,D,.93,3);';
const location = /2:'TV lounge [^']+above the stair opening'/;
const landing = 'abs(across)<.902&&along>-.62&&along<3.87';

export function updateLivingRoom(source: string, room: string) {
  const wall = windowWall.exec(source);
  const naya = nayaWall.exec(source);
  if (!wall || !naya || !seats.test(source) || !bulkhead.test(source) || !source.includes(split) ||
      !location.test(source) || !source.includes(landing)) {
    throw new Error('The living room does not match the approved model.');
  }
  // Replace both openings before the wall builder creates glass and collisions.
  // Keep the original split ID for every live operating state.
  return source.replace(windowWall, '').replace(nayaWall, '').replace(seats, () =>
    `{
const patioWall = fp([${wall[1]},${wall[2]}]);
const nayaWall = fp([${naya[1]},${naya[2]}]);
${room}
}`)
    .replace(bulkhead, '')
    .replace(split, 'split(2,F(.096,-.82),2.364,-D,.93,1);')
    .replace(location, "2:'TV lounge back wall beside the stairs'")
    // The basement landing extends under the route to the patio. On the
    // ground floor the stair opening ends at the glass, 2 cm past step one.
    .replace(landing, 'abs(across)<.902&&along>(y<-.49?-.62:-.02)&&along<3.87');
}
