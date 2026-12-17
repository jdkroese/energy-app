// Window corner. All offsets are in metres from the swivel column.
{
  const facing = D - PI/2 - .23;
  const at = local(O(1.18, -2.52), facing);
  const point = (x, y, z) => V(at(x, z), y + .022);
  const hide = 0x77412a, welt = 0x4e2a1c, veneer = 0x653824, edge = 0xaf7549;
  const graphite = 0x242220, alloy = 0xb8b4ab;

  // Low black cast bases with polished upper ridges and individual glides.
  function swivel(z, count, radius, height) {
    cyl(at(0,z), .118, .031, height-.091, graphite, metal);
    cyl(at(0,z), height-.017, .05, .048, graphite, metal, .118);
    for (let i=0; i<count; i++) {
      const t = TAU*i/count + PI/count;
      const x = radius*sin(t), end = z + radius*cos(t);
      const foot = at(x,end);
      cyl(foot,.022,.023,.016,graphite,metal,.022,10);
      cyl(foot,.038,.009,.029,alloy,metal,.009,8);
      pole(point(0,.121,z),point(x,.043,end),.027,.012,graphite,metal,7);
      pole(point(0,.147,z),point(x,.055,end),.005,.004,alloy,metal,6);
    }
  }
  swivel(0,5,.336,.224);
  swivel(.955,4,.28,.238);

  // Local v runs across the depth of a seat or down the rake of a back.
  // Curve both walnut and leather around the sitter. A rolled edge, a seam
  // and a pair of recessed buttons follow the same surface on each cushion.
  function pad(cx, cy, cz, w, d, tilt, bend, thickness, tuft = true) {
    const s = sin(tilt), c = cos(tilt);
    function surface(u,v,h,k=1) {
      const x = u * w/2 * (1-.138*v**6) * k;
      const z = v * d/2 * (1-.138*u**6) * k;
      const y = h + bend*u*u;
      return point(cx+x,cy+z*s+y*c,cz+z*c-y*s);
    }
    const N = tuft ? 24 : 10;
    const steps = Array.from({length:N+1}, (_,i)=>2*i/N-1);
    function face(f,colour,material,back=false) {
      const grid = steps.map(u=>steps.map(v=>{
        const a = sub(f(u+.001,v),f(u-.001,v));
        const b = sub(f(u,v+.001),f(u,v-.001));
        return [f(u,v), unit(back ? cross(a,b) : cross(b,a))];
      }));
      for(let i=0;i<N;i++) for(let j=0;j<N;j++) {
        const [a,b,e,g] = [grid[i][j],grid[i][j+1],grid[i+1][j+1],grid[i+1][j]];
        if (back) quad(a[0],g[0],e[0],b[0],colour,material,a[1],g[1],e[1],b[1]);
        else quad(a[0],b[0],e[0],g[0],colour,material,a[1],b[1],e[1],g[1]);
      }
    }
    const puff = (u,v) => {
      const roll = (1-u**4)*(1-v**4);
      const buttons = tuft ? .031*Math.exp(-32*((abs(u)-.375)**2 + v*v)) : 0;
      return thickness*(.64+.36*roll) - buttons;
    };
    face((u,v)=>surface(u,v,-.021,1.05),veneer,timber,true);
    face((u,v)=>surface(u,v,puff(u,v),.925),hide,fabric);
    // Stacked rings describe the exposed ply, shadow line and leather piping.
    const profile = [
      [-.021,1.05,veneer,timber],[-.008,1.057,edge,timber],[0,1.056,veneer,timber],
      [.005,.95,graphite,0],[.016,.983,welt,fabric],[thickness*.37,1,hide,fabric],
      [thickness*.42,1.006,welt,fabric],[thickness*.49,1,hide,fabric],
      [thickness*.64,.925,hide,fabric],
    ];
    for (let side=0;side<4;side++) {
      const rim = (t,[h,k]) => {
        const [u,v] = [[-1,t],[t,1],[1,-t],[-t,-1]][side];
        return surface(u,v,h,k);
      };
      for(let j=1;j<profile.length;j++) {
        const low=profile[j-1], high=profile[j];
        for(let i=0;i<N;i++) {
          const a=steps[i], b=steps[i+1];
          quad(rim(a,low),rim(b,low),rim(b,high),rim(a,high),low[2],low[3]);
        }
      }
    }
    if(tuft) for(const u of [-.375,.375]) {
      const h=puff(u,0);
      pole(surface(u,0,h-.006,.925),surface(u,0,h+.009,.925),.017,.014,welt,fabric,12);
    }
  }

  // Three separate bent-ply shells with exposed back braces and padded arms.
  for(const sign of [-1,1]) {
    const x = sign*.195;
    pole(point(x,.253,-.18),point(x,.49,-.377),.018,.016,graphite,metal);
    pole(point(x,.49,-.377),point(x,.768,-.474),.016,.014,graphite,metal);
    pole(point(sign*.278,.29,-.109),point(sign*.357,.469,-.101),.039,.034,veneer,timber);
    pole(point(sign*.288,.40,-.277),point(sign*.357,.469,-.182),.021,.02,graphite,metal);
    pad(sign*.352,.466,-.054,.155,.442,.105,.004,.079,false);
  }
  pad(0,.264,.04,.649,.62,.208,.052,.143);
  pad(0,.485,-.326,.668,.289,-1.215,.063,.113);
  pad(0,.771,-.436,.677,.284,-1.246,.051,.121);
  pad(0,.27,.955,.65,.525,-.087,.044,.138);
  block(at(0,-.182),at(0,.042),0,.92,.79);
  block(at(-.072,.955),at(.072,.955),0,.45,.53);

  // The six old upholstered parts consumed this many random samples.
  for (let i=0; i<6*12*9; i++) rand();

  // Frame the relocated desk and offer a closer view of the window corner.
  const deskView = R.office[3];
  spots[deskView][2] = V(O(3.64,-2.81),.81);
  const loungeView = spots.push(['Lounge chair',V(O(2.69,-1.02),1.18),point(0,.39,.35),55,3,1])-1;
  viewOptions.office.splice(1,0,[loungeView,'Lounge chair']);
}
