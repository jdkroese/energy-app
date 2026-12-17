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
  // Retain the original art, vanity, mat and lights. Keep the towel stand
  // on the solid part of the partition, clear of the relocated doorway.
  const fixtures = accessories
    .replace('B(1.293,-2.512)', 'at(1.24,2.50)')
    .replace('B(x,-2.514)', 'at(1.24+x-1.293,2.50)')
    .replace('archedTap(B(.625,-2.131),.616,D);', 'archedTap(B(.36,-.195),.616,-3*D);');

  return [
    source.slice(0, tub.index).replace(tvWall, '').replace(partitions, ''),
    anchors, suite, art.replaceAll('B(', 'picture('), sinks[1] + ',-D);', fixtures, 'foldingChair();',
    source.slice(seat.index + seat[0].length).replace(salonFinish, ''),
  ].join('\n');
}
