import { Tissue, v, voice, type Floor } from './tidalShapes'

const { sin, cos, PI } = Math

/** Depth of a short runnel is measured from the same terrain the buggy
 * drives on. Work back from the tide so no lip pours uphill. */
export function springCourse(ground: Floor, sea: number) {
  const path = [[7,-9,1.65],[7.5,-7,1.12],[8,-4,.63],[8.5,0,.18],[8,3,.12],[6.5,6,.07],[4,9,-.22],[2,12,sea]]
  const points = path.map(([x,z,min])=>v(x,Math.max(min,ground(x,z)+.077),z))
  // Reserve headroom over both banks as well as the centre of the sheet.
  // Coarse heightfield diagonals can put the highest point between pools.
  for (let i=points.length-1;i>0;i--) {
    const a=points[i-1], b=points[i]
    const axis=b.clone().sub(a).setY(0).normalize()
    for (let j=15;j>=0;j--) {
      const u=j/16, f=i<4 ? Math.max(0,(u-.34)/.66)**2 : u
      const q=a.clone().lerp(b,u)
      for (const w of [-.55,0,.55]) {
        const y=ground(q.x-axis.z*w,q.z+axis.x*w)+.077
        if (y<=sea) continue
        // Do not lift the ocean to clear a steep bank at the outlet.
        const gap=y-(a.y+(b.y-a.y)*f)
        if (gap<=0) continue
        a.y+=gap
        if (i<points.length-1) b.y+=gap
      }
    }
  }
  for (let i=points.length-2;i>=0;i--) points[i].y = Math.max(points[i].y,points[i+1].y+.026)
  return points
}

export function* spring(out: Tissue, glass: Tissue, ground: Floor, sea: number) {
  const path = springCourse(ground,sea)
  for (const [i,p] of path.entries()) {
    if (i<3) {
      // A travertine basin, its rolled rim lowest at the downstream lip.
      const h = p.y-ground(p.x,p.z)+.28
      out.rings(out.sample(40,20),7,(j,a) => {
        const spill = Math.max(0,sin(a+.18))**8
        const w = (1+.051*cos(3*a+i)+.026*sin(7*a))*[.95,1.09,1,.92,.8,.68,.002][j]
        const rise = [-h,-.18,.042,.094,.063,-.11,-.17][j]-.18*spill
        out.vertex(v(p.x+1.34*w*cos(a),p.y+rise,p.z+1.23*w*sin(a)),
          j<2 ? 0x807560 : j===3 ? 0xf5d995 : 0x9aa572,j===4 ? .38 : .10,voice.moss)
      })
      glass.rings(out.sample(40,20),6,(j,a) => {
        const d = [1,.9,.75,.56,.4,.001][j]
        glass.vertex(v(p.x+1.31*d*cos(a),p.y-(j===0?.12:0),p.z+1.18*d*sin(a)),
          j===2 ? 0x62f7ef : 0x197e94,j===2 ? .65 : .11,voice.water,0,.68)
      })
    }
    const prev = path[i-1]
    if (!prev) continue
    // Neighbouring segments share one cross section at each bend.
    const first=path[i].clone().sub(path[Math.max(i-2,0)]).setY(0).normalize()
    const last=path[Math.min(i+1,path.length-1)].clone().sub(prev).setY(0).normalize()
    const axis=first.clone()
    const width = i<4 ? .41 : .54
    const n = out.sample(15,8)
    // The upper pools hold flat water, then a thin sheet turns over the rim.
    // Below them follow the run of the rock to the ocean.
    glass.rings(out.sample(18,10),n+1,(j,a) => {
      const u=j/n, fall=i<4 ? Math.max(0,(u-.34)/.66)**2 : u
      const q = prev.clone().lerp(p,u)
      axis.lerpVectors(first,last,u).normalize()
      const w = (i===4 ? .41+u*.13 : width)*cos(a)*(1+.08*sin(2*PI*u))
      // The translucent sheet ends at the tide. Below this line only the
      // opaque ribbons continue, seen through the real refracting surface.
      q.y = Math.max(sea+.008,prev.y+(p.y-prev.y)*fall + .042*sin(a)-.043)
      const glint = (.5+.5*cos(22*w+sin(q.z*5)+i))**5
      glass.vertex(q.add(v(-axis.z*w,0,axis.x*w)),0x38d5dc,.14+.78*glint,voice.water,0,.61)
    })
    if (i<4) for (let k=0;k<15;k++) {
      const d=(k/14-.5)*.88
      out.pearl(v(p.x+d,p.y,p.z-.06*cos(k*9)),.03+.022*sin(k*5),0xb7fff9,.52,voice.water)
    }
    yield
  }
  // Fine meanders lie just beneath the real sea. Its ordinary refraction,
  // absorption and water motion act on them like the rest of the seabed.
  for (let k=0;k<7;k++) {
    const thread = []
    for (let j=0;j<=48;j++) {
      const z=10+j*.49
      const x=2+.23*(z-10)+(k-3)*.53+sin(.69*z+k*.45)*.77+.12*sin(z*2.6-k)
      thread.push(v(x,sea-.07-.046*cos(k*7+z),z))
    }
    out.stem(thread,.016+.012*(1+cos(k*4)),0x3ce0c8,0x4ef8f5,.86,voice.water,0,1,.51)
    yield
  }
}
