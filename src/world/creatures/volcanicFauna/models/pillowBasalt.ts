import { BufferGeometry, Float32BufferAttribute, Vector3, type Group, type Color } from 'three/webgpu'
import { color, joint, mix, type Coat } from '../../worldFauna/sculpt'

const basalt = color(0x302c38), ash = color(0x767182), shale = color(0x4e4859)
const ember = color(0xff5215), gold = color(0xffa033)
const { sin, cos } = Math
type Corner = [course:number, angle:number]

// Five vertebral pillows, six costals per side and ten small marginal plates.
// The two banks of each joint use the same edge. Extra rows on the inside of
// each plate control its lip independently of the distance to the next joint.
function carve(variant: number, level: number) {
  const xyz: number[] = [], normals: number[] = [], tint: number[] = [], uv: number[] = [], faces: number[] = []
  const near = level === 0, far = level === 2
  const vertex = (p: Vector3, n: Vector3, c: Color) => {
    xyz.push(p.x,p.y,p.z)
    normals.push(n.x,n.y,n.z)
    tint.push(c.r,c.g,c.b)
    uv.push(1.3*p.x+.7*p.y,1.5*p.z-.63*p.y)
    return xyz.length/3-1
  }
  const strip = (a: number[], b: number[]) => {
    for (let i=0;i<a.length;i++) {
      const j = (i+1)%a.length
      faces.push(a[i],a[j],b[j], a[i],b[j],b[i])
    }
  }
  const fan = (ring: number[], center: number) => {
    for (let i=0;i<ring.length;i++) faces.push(ring[i],ring[(i+1)%ring.length],center)
  }
  // The crown carries the moths over the middle plate. Raise the forward
  // edge for the neck, with a slightly deeper skirt at the tail.
  function surface([t,a]: Corner) {
    const u = (t-15)*.102
    const x = u+.031*cos(5*a+variant*.17)*cos(u)
    const b = a+.055*sin(9*u+variant*.66)*sin(2*a)
    const l = sin(x), w = cos(x)
    const n = new Vector3(l/.84,w*cos(b)/.54,w*sin(b)/.63).normalize()
    const p = new Vector3(.84*l,.504+.543*w*cos(b)+.092*l**5,.63*w*sin(b))
    return {p,n}
  }
  const edge = (c: Corner) => {
    const {p,n} = surface(c)
    return vertex(p,n,mix(ember,gold,.41+.29*cos(c[1]*4+c[0]*.56+variant)))
  }
  const rows = Array.from({length:31},(_,i)=>i)
  // The union of the rows to either side includes every T junction.
  const high = rows.filter(i=>near || i%6===0 || i%5===0 || (!far && i%3===0))
  const low = rows.filter(i=>near || i%3===0 || i%5===0)
  const outer = rows.filter(i=>near || i%3===0)
  const a = .408, b = 1.164, c = 1.61
  const end: Corner[][] = [[],[]]
  function band(left: number, right: number, width: number, across: number, lower: number[], upper: number[]) {
    const angle = (k: number) => left+(right-left)*k/across
    for (let i=0;i<across;i++) {
      end[0].push([0,angle(i)])
      end[1].unshift([30,angle(i+1)])
    }
    for (let start=0;start<30;start+=width) {
      const stop = start+width
      const corners: Corner[] = []
      for (let k=0;k<across;k++) corners.push([start,angle(k)])
      for (const t of upper) if (t>=start && t<stop) corners.push([t,right])
      for (let k=across;k>0;k--) corners.push([stop,angle(k)])
      for (let k=lower.length-1;k>=0;k--) if (lower[k]<=stop && lower[k]>start) corners.push([lower[k],left])
      const center: Corner = [start+width/2,(left+right)/2]
      const stone = mix(shale,ash,.29+.15*sin(31*left+start*2.1+variant))
      const middle = surface(center)
      let loop = corners.map(edge)
      // Roll each face towards its narrow hot rim. Radial normals at
      // the shoulders keep even the smaller pillows smooth on a phone.
      for (const shoulder of near ? [false,true] : [false]) {
        const f = shoulder ? .37 : width===3 ? .095 : .055
        const inside = corners.map(([t,y])=>{
          const {p,n} = surface([t+(center[0]-t)*f,y+(center[1]-y)*f])
          const out = p.clone().sub(middle.p)
          out.addScaledVector(n,-out.dot(n)).normalize()
          p.addScaledVector(n,shoulder ? .014 : .003)
          n.addScaledVector(out,shoulder ? .11 : .29).normalize()
          return vertex(p,n,mix(basalt,stone,shoulder ? .88 : .28))
        })
        strip(loop,inside)
        loop = inside
      }
      fan(loop,vertex(middle.p.addScaledVector(middle.n,.019),middle.n,stone))
    }
  }
  const marginal = far ? 1 : 2, costal = near ? 4 : far ? 2 : 3
  band(-c,-b,3,marginal,outer,low)
  band(-b,-a,5,costal,low,high)
  band(-a,a,6,near ? 6 : far ? 2 : 4,high,high)
  band(a,b,5,costal,high,low)
  band(b,c,3,marginal,low,outer)
  // Follow the entire scalloped outline back under the lip. The edge of
  // the last course meets the same orange vein as the top of the skirt.
  const rim = [...end[0]]
  for (const t of outer) if (t<30) rim.push([t,c])
  rim.push(...end[1])
  for (let i=outer.length-1;i>0;i--) rim.push([outer[i],-c])
  let loop = rim.map(edge)
  for (const under of [false,true]) {
    const inner = rim.map(corner=>{
      const {p,n} = surface(corner)
      const extent = under ? .89 : 1
      p.set(p.x*extent,p.y-(under ? .079 : .012),p.z*extent)
      n.y = under ? -1.9 : -.23
      return vertex(p,n.normalize(),under ? basalt : shale)
    })
    strip(inner,loop)
    loop = inner
  }
  fan(loop.reverse(),vertex(new Vector3(0,.246,0),new Vector3(0,-1,0),basalt))
  const g = new BufferGeometry()
  g.setAttribute('position',new Float32BufferAttribute(xyz,3))
  g.setAttribute('color',new Float32BufferAttribute(tint,3))
  g.setAttribute('normal',new Float32BufferAttribute(normals,3))
  g.setAttribute('uv',new Float32BufferAttribute(uv,2))
  g.setIndex(faces)
  return g
}

export function pillowBasalt(ctx: Coat, torso: Group, variant: number) {
  const shell = joint(torso,'Pillow basalt')
  ctx.batch!.add(shell,false,[0,1,2].map(level=>carve(variant,level)))
  return shell
}
