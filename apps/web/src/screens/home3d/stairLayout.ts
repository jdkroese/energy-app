// Only the basement flight changes. Keep its private plan coordinates in
// the approved export and use the same local axes for the mesh and walk.
const slab = /^let a=(\[-?[\d.]+,-?[\d.]+\]),t=p=>/m;
const flight = /^const stBase=\[[^\]]+\],stAt=local\(stBase,-D\),stLen=3\.73;$/m;
const bounds = 'p=>.902-v(p),p=>.902+v(p)';
const gym = "[.827,1.757,'gap',0,H]";
const across = /^let along=.+,across=.+;$/m;
const trip = /^ +pos=\[[^,]+,1\.62-2\.8\*\(1-clamp\(u\/3\.73,0,1\)\),[^,]+\];$/m;
const views = 'let perspective=null,journey=null;';

export function updateBasementStairs(source: string) {
  const origin = slab.exec(source);
  const start = source.indexOf('const stairBottom=');
  const end = source.indexOf('light(stAt(', start);
  if (!origin || start < 0 || end <= start || !flight.test(source) || !across.test(source) || !trip.test(source) ||
      ![bounds, gym, views, 'function villa(){', 'abs(across)<.902'].every(s => source.includes(s))) {
    throw new Error('The basement stairs do not match the approved model.');
  }

  // The shared bathroom wall stays fixed. Moving the centreline by half
  // the reduction puts all 30 cm of new floor on the glass-guard side.
  const axes = `
const stairInset = .30, stairHalf = .902 - stairInset / 2;
const stairShift = stairInset / 2 * Math.SQRT1_2;
const stairOrigin = ${origin[1]}.map(v => v - stairShift);
`;
  // Preserve the small offsets of each finish from the clear opening.
  const stairs = source.slice(start, end)
    .replaceAll('.902', 'stairHalf')
    .replace('1.8,0x353433', '1.8-stairInset,0x353433')
    .replace('1.795,wood', '1.795-stairInset,wood')
    .replace('1.805,0xc0936a', '1.805-stairInset,0xc0936a')
    .replaceAll('s*.942', 's*(stairHalf+.04)')
    .replaceAll(',.91)', ',stairHalf+.008)')
    .replace('1.806,ivory', '1.806-stairInset,ivory');

  return (source.slice(0, start) + stairs + source.slice(end))
    .replace('function villa(){', axes + 'function villa(){')
    .replace(slab, 'let a=stairOrigin,t=p=>')
    .replace(bounds, 'p=>stairHalf-v(p),p=>stairHalf+v(p)')
    .replace(flight, 'const stAt=local(stairOrigin,-D),stLen=3.73;')
    .replace(gym, "[.827+stairInset/(2*hypot(...sub(G2,G3))),1.757-stairInset,'gap',0,H]")
    .replace(across, `const dx=x-stairOrigin[0], dz=z-stairOrigin[1];
let along=(dx-dz)*Math.SQRT1_2,across=(dx+dz)*Math.SQRT1_2;`)
    .replace('abs(across)<.902', 'abs(across)<stairHalf')
    .replace(trip, '  pos=[stairOrigin[0]+u*Math.SQRT1_2,1.62-2.8*(1-clamp(u/3.73,0,1)),stairOrigin[1]-u*Math.SQRT1_2];')
    .replace(views, `${views}
for (const p of [R.stairs[2], spots[28][1], spots[28][2], spots[32][1], spots[32][2]]) {
  p[0] -= stairShift;
  p[2] -= stairShift;
}`);
}
