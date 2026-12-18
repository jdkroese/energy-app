// Keep the plan coordinates in the verified export. The old kitchen track
// and the short slider on the adjoining wall share the same outside corner.
const track = /^\{\n const start=(P\(\d+,\d+\)),end=P\((\d+,\d+)\),a=angle\(start,end\),L=hypot\(\.\.\.sub\(end,start\)\),H=2\.792;$/m;
const endWall = /^W\(\[(\d+,\d+)\],\[(\d+,\d+)\],\[\[\.263,2\.048,'slide',0,2\.37,2\]\],\.26\);$/m;
const furniture = /^let T=(A\(\d+,\d+\));roundTable\(T\(.+\n[\s\S]*?^screen\(T\(1\.967,.+$/m;
const proximity = /let dx=pos\[0\]-[\d.]+,dz=pos\[2\]-[\d.]+;\n +if\(abs\(dx\+dz\)<6\.29&&abs\(dx-dz\)<\.358\)/;
const result = 'return {groups,segments,walk,lights}';
const palms = 'palm(p,L(p),2.38-i*.58,1.48-i*.15,true)';
const jamb = 'const jamb=.162,edge=jamb+.048,leafWidth=(L-2*edge)/6;';

export function updateBreakfastRoom(source: string, room: string) {
  const sliders = track.exec(source), wall = endWall.exec(source), table = furniture.exec(source);
  if (!sliders || !wall || sliders[2] !== wall[1] || !table || !proximity.test(source) ||
      ![result, palms, jamb].every(anchor => source.includes(anchor))) {
    throw new Error('The breakfast room does not match the approved model.');
  }
  // Stop the moving panels at the pier. Use the same endpoints for the
  // door cameras and the check that prevents closing on a visitor.
  return source.replace(track, () => `const corner = P(${wall[1]}), pier = offset(corner, -4, 0, PI/4);
 let kitchenTrack;
 {
 const start=${sliders[1]},end=pier,a=angle(start,end),L=hypot(...sub(end,start)),H=2.792;`)
    .replace(jamb, jamb + '\n kitchenTrack = {centre: lerp(start, end, .5), half: L/2 - jamb};')
    .replace(endWall, () => `wall(corner, P(${wall[2]}), 0, 2.95, .26, [[.5, 4.46, 'win', 1, 2.76, 3]]);`)
    // Keep the fronds outside the TV wall and the new window.
    .replace(palms, 'palm(p,L(p),2.38-i*.58,s>0 ? .98 : 1.48-i*.15,true)')
    .replace(furniture, () => `{\nconst T = ${table[1]};\n${room}\n}`)
    .replace(result, 'return {groups,segments,walk,lights,kitchenTrack}')
    .replace(proximity, `const {centre:[x,z],half}=model.kitchenTrack;
   const dx=pos[0]-x,dz=pos[2]-z;
   if(abs(dx+dz)*Math.SQRT1_2<half&&abs(dx-dz)<.358)`);
}
