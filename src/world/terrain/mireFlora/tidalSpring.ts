import { CatmullRomCurve3, type Vector3 } from 'three/webgpu'
import { type Tissue, v, voice, type Floor, type Surface } from './tidalShapes'
import { bank, basin, springMouth, type Section } from './tidalTravertine'

const { sin, cos, PI, max, min } = Math

/** Depth of a short runnel is measured from the same terrain the buggy
 * drives on. Work back from the tide so no lip pours uphill. */
export function springCourse(ground: Floor, sea: number) {
  // Follow the back wall. Even the broadest travertine lip stays on the shelf.
  const path = [[6,-12,1.22],[8.4,-10.65,.86],[10.5,-8.63,.57],[12.1,-6,.28],[13.2,-3,.22],[13.35,-1,.1],[12.65,.1,.07],[12.03,.4,sea]]
  const points = path.map(([x,z,height],i)=>v(x,i===path.length-1 ? sea : max(height,ground(x,z)+.077),z))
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

/** One skin per reach. The broad, nearly flat top rounds into a narrow
 * underside. Shared ribs carry the normals through every bend. */
function sheet(glass: Tissue, rows: Section[], sea: number, falling: boolean) {
  glass.rings(2*glass.sample(7,4),rows.length,(j,a)=>{
    const {p,across,width} = rows[j]
    const q = p.clone().addScaledVector(across,-width*cos(a))
    const depth = falling ? .037 : .09
    const ripple = .006*sin(q.z*4+q.x*13)+.005*cos(q.x*8-q.y*9)
    q.y = max(sea+.009,q.y+depth*(sin(a)-1)+ripple)
    const edge = cos(a)**4
    const tint = falling ? 0x83ebec : 0x2bb9bd
    const alpha = falling ? min(1,j*.5) : min(1,j*.5,(rows.length-1-j)*.34)
    glass.vertex(q,tint,.19+.16*edge+.055*sin(q.z*2.7+q.x*5),voice.water,0,.7*alpha)
  })
}

// Broken curls of aerated water spread away from the foot of each fall.
function foam(glass: Tissue, p: Vector3, sea: number) {
  const n = glass.sample(6,4)
  for (let k=0;k<glass.sample(5,3);k++) {
    const path = []
    const a = k*2.4+p.z, r = .12+.073*k
    for (let j=0;j<=n;j++) {
      const u=j/n, angle=a+u*(1.6+.65*cos(k))
      path.push(v(p.x+1.19*r*cos(angle),max(sea+.08,p.y+.019+.022*sin(5*u+k)),p.z+.78*r*sin(angle)))
    }
    glass.stem(path,.032-.002*k,0x85e5dd,0xe5fff5,.92,voice.water,.048,.86)
  }
}

/** Flow out over the notch before gravity takes over. The source sheet
 * starts inside the wall. Its separate little jets meet the same pool. */
function* waterfall(glass: Tissue, start: Vector3, end: Vector3, lip: number, sea: number) {
  const across = v(end.z-start.z,0,start.x-end.x)
  const distance = across.length()
  across.normalize()
  const rows: Section[] = []
  const n = glass.sample(12,8)
  const at = (u: number)=>{
    const q = start.clone().lerp(end,u)
    const t = max(0,(distance*u-lip)/max(.01,distance-lip))
    q.y = start.y+(end.y-start.y-.065)*t*t
    return q
  }
  for (let j=0;j<=n;j++) {
    const u = j/n
    const width = (lip ? .38 : .32)*(1-.28*sin(u*PI)+.07*sin(u*8+start.z))
    rows.push({p:at(u),across,width})
  }
  sheet(glass,rows,sea,true)
  yield
  for (let k=0;k<glass.sample(3,2);k++) {
    const path = []
    const fringe = k<2
    const offset = fringe ? (k ? 1.22 : -1.38) : .77*sin(k*4)
    for (let j=0;j<=n;j++) {
      const u = j/n
      const {p,width} = rows[j]
      const q = p.clone().addScaledVector(across,width*offset+.021*sin(k+u*7))
      q.y = max(sea+.055,p.y+(fringe ? .036 : .012)*sin(PI*u))
      path.push(q)
    }
    glass.stem(path,fringe ? .039 : .014,0x73dedc,0xe0fff5,.76,voice.water,.021,.79,.58)
  }
  foam(glass,end,sea)
  yield
}

function* runnel(out: Tissue, glass: Tissue, ground: Floor, sea: number, path: Vector3[]) {
  const curve = new CatmullRomCurve3(path)
  const n = out.sample(48,24)
  const rows: Section[] = []
  for (let j=0;j<=n;j++) {
    const u=j/n, f=u*(path.length-1), i=min(path.length-2,Math.floor(f)), t=f-i
    const p=curve.getPoint(u)
    // Keep the grade monotone even on the last steep descent into the sea.
    p.y=path[i].y+(path[i+1].y-path[i].y)*t*t*(3-2*t)
    const axis=curve.getTangent(u)
    const across=v(axis.z,0,-axis.x).normalize()
    const width=.55+.094*sin(p.z*1.5)+.038*cos(3.1*p.z)+.19*max(0,p.z-9)
    rows.push({p,across,width:width*min(1,.54+j*.25)})
  }
  sheet(glass,rows,sea,false)
  yield
  for (const side of [-1,1]) {
    bank(out,ground,rows,side,sea)
    yield
  }
  // Short threads wander across the same cross sections as the current.
  for (let k=0;k<glass.sample(10,4);k++) {
    const start = Math.floor((k*.618%1)*(n-9))
    const thread = []
    for (let j=start;j<=start+glass.sample(7,5);j++) {
      const {p,across,width} = rows[j]
      const d = .61*sin(k*9)+.15*sin(2*p.z+k)
      const q = p.clone().addScaledVector(across,d*width)
      q.y = max(sea+.035,p.y+.014-.046*d*d)
      thread.push(q)
    }
    glass.stem(thread,.009+.004*cos(4*k),0x55deda,0xa3f7ec,.67,voice.water,.025,.67)
  }
  yield
}

export function* spring(out: Tissue, glass: Tissue, ground: Floor, sea: number, source?: Surface) {
  const path = springCourse(ground,sea)
  const head = path[0]
  if (source && source.point.y>head.y && source.point.z<head.z) {
    springMouth(out,source)
    const start = source.point.clone().addScaledVector(source.normal,-.23)
    yield* waterfall(glass,start,head,0,sea)
  } else {
    // With no wall hit, let a small upwelling break the top pool instead.
    for (let k=0;k<glass.sample(5,3);k++) {
      const jet = [v(head.x,max(sea+.1,ground(head.x,head.z)-.05),head.z)]
      for (let j=0;j<=6;j++) {
        const u=j/6
        jet.push(v(head.x+.31*u*cos(2.4*k),head.y+(.68+.2*sin(k))*u*(1-u),head.z+.31*u*sin(2.4*k)))
      }
      glass.stem(jet,.058,0x379d98,0xc1fff0,.61,voice.water,.023,.78,.42)
    }
    foam(glass,head,sea)
    yield
  }
  const tail = path.slice(3)
  for (let i=0;i<3;i++) {
    const p = path[i], next = path[i+1]
    const axis = next.clone().sub(p).setY(0).normalize()
    const reach = [1.02,1.36,1.52][i]
    yield* basin(out,glass,ground,p,axis,i,reach)
    const start = p.clone().addScaledVector(axis,reach*.68)
    const end = next.clone().addScaledVector(axis,i===2 ? -1.43 : -.17)
    if (i===2) tail.unshift(end.clone().addScaledVector(axis,-.4))
    yield* waterfall(glass,start,end,reach*.32,sea)
  }
  yield* runnel(out,glass,ground,sea,tail)
  // Fine meanders lie just beneath the real sea. Its ordinary refraction,
  // absorption and water motion act on them like the rest of the seabed.
  const n = out.sample(32,17)
  const count = out.sample(5,3)
  for (let k=0;k<count;k++) {
    const thread = []
    for (let j=0;j<=n;j++) {
      const z=10+j*23.52/n
      const x=2+.23*(z-10)+(k/(count-1)-.5)*3.18+sin(.69*z+k*.45)*.77+.12*sin(z*2.6-k)
      thread.push(v(x,sea-.07-.046*cos(k*7+z),z))
    }
    out.stem(thread,.016+.012*(1+cos(k*4)),0x3ce0c8,0x4ef8f5,.86,voice.water,0,1,.51)
    yield
  }
}
