// Called only after checking the exact export digest. Derive the local axes
// from the approved plan, keeping the private coordinates out of the bundle.
const tvWall = /^W\(.+,\[\],\.14\);\npath\(.+\nW\(.+1\.02,'gap'.+$/m;
const glazing = /^W\((\[\d+,\d+\]),(\[\d+,\d+\]),\[\[\.57,1\.136,'slide'.+$/m;
const partitions = /^W\(.+\.9,\.76\]\],\.16\);\nW\((\[\d+,\d+\]),.+\n(?:W\(.+\n)+?W\(.+1\.01,'gap'.+\npath\(.+\.25\);$/m;
const salonFinish = /^wallPanel\(\d+,\d+,\d+,\d+,rose,0,2\.86,\.099\);$/m;
const oldTub = /^closet\(P\(.+,0,2\.84,D\);\nlet B=A\(.+\/\/ Soaking bath .+\nlet t=B\(.+$/m;
const washstand = /^let M=A\(.+?;(for\(.+wash\(M\(.+),3\*D\);$/m;
const chair = /^for\(let s of .+let t=B\(2\.584.+\nbox\(B\(.+\nsoft\(B\(.+$/m;

export function updateMainSuite(source: string, suite: string) {
  const windowWall = glazing.exec(source);
  const old = partitions.exec(source);
  const tub = oldTub.exec(source);
  const sinks = washstand.exec(source);
  const seat = chair.exec(source);
  if (!windowWall || !old || !tub || !sinks || !seat || !tvWall.test(source) ||
      !salonFinish.test(source) || tub.index >= sinks.index || sinks.index >= seat.index) {
    throw new Error('The main suite does not match the approved model.');
  }

  const anchors = `const [corner, farWall, partition] = fp([${windowWall[1]},${windowWall[2]},${old[1]}]);`;
  const art = source.slice(tub.index + tub[0].length, sinks.index);
  const accessories = source.slice(sinks.index + sinks[0].length, seat.index);
  // Turn the mirror and shelf with the basins, keeping the original
  // fixture order and the full-height window clear.
  const fixtures = accessories
    .replace('1.424,.073,.397,walnut,3,-D', '1.04,.073,.397,walnut,3,D')
    .replace('1.25,-D,2.04', '1.25,D,1.66')
    .replace('1.286,-D,1.975', '1.286,D,1.61')
    .replace('M(1.076+.125*k,-.36),.796,.04', 'M(1.21+.08*k,-.36),.796,.027')
    .replace('M(1.145+j*.16,-.489)', 'M(1.26+j*.10,-.489)')
    // Light anchors bind nearby emissive surfaces to the baked circuits.
    // Moving them with the mirror would bind the bedroom AC indicator to the bath.
    .replace('light(M(x,-.528)', 'light(at(.528,x)')
    .replace('B(1.293,-2.512)', 'at(2.40,2.50)')
    .replace('B(x,-2.514)', 'at(2.40+x-1.293,2.50)')
    .replace('archedTap(B(.625,-2.131),.616,D);', 'archedTap(B(.36,-.195),.616,-3*D);');

  const roomOrder = "return order.filter(id=>id==='upper'";
  return [
    source.slice(0, tub.index).replace(tvWall, '').replace(partitions, '')
      // Centre the TV and its mounts on the wall between both openings.
      .replace('F(2.321,4.817);screen(tv,.812,PI-D,1.91)', 'F(2.59,4.817);screen(tv,.88,PI-D,1.67)')
      .replace('F(2.32+.77*s,4.873)', 'F(2.59+.69*s,4.873)'),
    anchors, suite, art.replaceAll('B(', 'picture('), sinks[1] + ',-3*D);', fixtures, 'foldingChair();',
    source.slice(seat.index + seat[0].length).replace(salonFinish, '')
      .replace(roomOrder, "if(level===1&&viewLayer==='overview')order.push('guestwc');\n " + roomOrder),
  ].join('\n');
}
