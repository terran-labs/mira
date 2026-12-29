import { BufferGeometry, Float32BufferAttribute, Vector3, type Group, type Color } from 'three/webgpu'
import { color, joint, mix, type Coat } from '../../worldFauna/sculpt'

// A plum grey: Fire's orange day shows it as warm grey and its blue night as dark grey. A plain
// grey here goes olive by day, and more blue than this goes navy at night (#1117).
const basalt = color(0x312d2f), ash = color(0x7a7177), shale = color(0x4f494d)
const ember = color(0xec4414), gold = color(0xff9c2b)
const { sin, cos } = Math
export const shellRest = { bodyDrop: .218, shellDrop: .18, pitch: .092 } as const
type Corner = [course:number, angle:number]

// Moth combs sculpted in millimetres use large positive U values. Keep the
// shell below the other coats' range. The shader projects its grain from
// the unposed position, leaving both coordinates for the seam.
export const PLATE_U = -64

// Integrate smoothstep(.4,.8,red-blue) from the hot edge down to the
// dark lip. This is the width of an equally bright, fully lit strip in
// units of one lip. A cooler edge contributes less light, even from afar.
function litShare(rb: number) {
  if (rb <= .4) return 0
  if (rb >= .8) return 1 - .6/rb
  const t = (rb-.4)/.4
  return .4*t*t*t*(1-.5*t)/rb
}

// Five vertebral pillows, six costals per side and ten small marginal plates.
// The two banks of each joint use the same edge. Extra rows on the inside of
// each plate control its lip independently of the distance to the next joint.
function carve(variant: number, near: boolean) {
  const xyz: number[] = [], normals: number[] = [], tint: number[] = [], uv: number[] = [], faces: number[] = []
  const vertex = (p: Vector3, n: Vector3, c: Color, inset = 0) => {
    xyz.push(p.x,p.y,p.z)
    normals.push(n.x,n.y,n.z)
    tint.push(c.r,c.g,c.b)
    uv.push(PLATE_U+inset,0)
    return xyz.length/3-1
  }
  const strip = (a: number[], b: number[]) => {
    for (let i=0;i<a.length;i++) {
      const j = (i+1)%a.length
      // A cold bevel can run out at either end of the segment.
      if (a[j] !== b[j]) faces.push(a[i],a[j],b[j])
      if (a[i] !== b[i]) faces.push(a[i],b[j],b[i])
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
    // The hottest spots are the junctions where a rib meets the spine.
    // Evaluate in shell coordinates so a shared bank never changes colour
    // when its neighbour uses fewer samples.
    const [t,y] = c
    const crown = Math.max(0,n.y)
    const junction = Math.exp(-32*(Math.abs(y)-a)**2)*Math.max(0,cos(t*Math.PI/3),cos(t*Math.PI*.4))**4
    const vein = .5+.29*cos(1.47*t+4*y+variant)+.21*sin(9*y-.67*t)
    const heat = Math.min(1,.065+crown*(.28+.56*vein+.65*junction))
    return vertex(p,n,mix(basalt,mix(ember,gold,heat**6),heat**2))
  }
  const rows = Array.from({length:31},(_,i)=>i)
  // The spine needs the cool samples between the T junctions as much as
  // the hot ones. Only the unlit skirt can skip rows between plates.
  const low = rows.filter(i=>near || i%3===0 || i%5===0)
  const outer = rows.filter(i=>i%3===0 || (near && i%3===1))
  const a = .408, b = 1.164, c = 1.61
  const end: Corner[][] = [[],[]]
  // Neighbouring plates can have different sampling rates and lip widths.
  // Both sides of a joint must give a passing pixel the same amount of
  // light. Accumulate it by length at each shared point on the shell.
  type Joint = { light: number, length: number, vertices: number[] }
  const joints = rows.map(()=>new Map<number,Joint>())
  function jointAt([t,y]: Corner) {
    let point = joints[t].get(y)
    if (!point) {
      point = { light:0, length:0, vertices:[] }
      joints[t].set(y,point)
    }
    return point
  }
  function band(left: number, right: number, width: number, across: number, lower: number[], upper: number[]) {
    const angle = (k: number) => k===across ? right : left+(right-left)*k/across
    const endStep = near ? 1 : Math.max(1,across/2)
    for (let i=0;i<across;i+=endStep) {
      end[0].push([0,angle(i)])
      end[1].unshift([30,angle(i+endStep)])
    }
    for (let start=0;start<30;start+=width) {
      const stop = start+width
      const corners: Corner[] = []
      for (let k=0;k<across;k+=start===0 ? endStep : 1) corners.push([start,angle(k)])
      for (const t of upper) if (t>=start && t<stop) corners.push([t,right])
      for (let k=across;k>0;k-=stop===30 ? endStep : 1) corners.push([stop,angle(k)])
      for (let k=lower.length-1;k>=0;k--) if (lower[k]<=stop && lower[k]>start) corners.push([lower[k],left])
      const center: Corner = [start+width/2,(left+right)/2]
      const stone = mix(shale,ash,.29+.15*sin(31*left+start*2.1+variant))
      const middle = surface(center)
      const seat = start===12 && width===6
      const rise = (.037+.009*sin(19*left+start+variant))*(width===3 ? .58 : 1)*(.42+.58*cos((center[0]-15)*.102))
      let loop = corners.map(edge)
      const lip = width===3 ? .115 : .068
      // An inset runs from the rim to the centre of the plate. Keep the
      // field going beyond the lip so adjacent pixels can see it too.
      const span = .5*Math.min(.84*.102*width,.6*(right-left))
      // Integrate each joint one fine row at a time on every model. The
      // midpoint is the colour interpolated by the near mesh, not another
      // peak of the heat function between its samples.
      const bank = corners.map(jointAt)
      const bevel = corners.map(()=>near || seat)
      for (let i=0;i<loop.length;i++) {
        const j = (i+1)%loop.length, v = 3*loop[i], w = 3*loop[j]
        const r = tint[v]-tint[v+2], s = tint[w]-tint[w+2]
        const length = Math.hypot(xyz[v]-xyz[w],xyz[v+1]-xyz[w+1],xyz[v+2]-xyz[w+2])
        const light = length*lip*span*(litShare(r)+4*litShare(.5*(r+s))+litShare(s))/6
        if (light > 0) bevel[i] = bevel[j] = true
        bank[i].vertices.push(loop[i])
        bank[i].length += length
        bank[j].length += length
        bank[i].light += light
        bank[j].light += light
      }
      // Roll each face towards its narrow hot rim. Radial normals at
      // the shoulders keep even the smaller pillows smooth on a phone.
      if (seat) {
        middle.p.set(0,1.06,0)
        middle.n.set(0,1,0)
      }
      for (const shoulder of near || seat ? [false,true] : [false]) {
        const f = shoulder ? .42 : lip
        const inside = corners.map(([t,y],i)=>{
          if (!bevel[i]) return loop[i]
          // A worn oval under both moths. The same plane at every level
          // keeps their six feet at the height used by volcanicPose.
          if (seat && shoulder) {
            const x = (t-15)/3, z = y/a, r = Math.hypot(x,z)
            return vertex(new Vector3(.193*x/r,1.06,.152*z/r),middle.n,stone,f*span)
          }
          const {p,n} = surface([t+(center[0]-t)*f,y+(center[1]-y)*f])
          const out = p.clone().sub(middle.p)
          out.addScaledVector(n,-out.dot(n)).normalize()
          p.addScaledVector(n,rise*(shoulder ? .77 : .105))
          n.addScaledVector(out,shoulder ? .22 : .51).normalize()
          return vertex(p,n,mix(basalt,stone,shoulder ? .94 : .29),f*span)
        })
        for (let i=0;i<inside.length;i++) if (bevel[i]) bank[i].vertices.push(inside[i])
        strip(loop,inside)
        loop = inside
      }
      fan(loop,vertex(middle.p.addScaledVector(middle.n,seat ? 0 : rise),middle.n,stone,span))
    }
  }
  const marginal = near ? 2 : 1
  band(-c,-b,3,marginal,outer,low)
  band(-b,-a,5,4,low,rows)
  band(-a,a,6,6,rows,rows)
  band(a,b,5,4,rows,low)
  band(b,c,3,marginal,low,outer)
  for (const row of joints) for (const point of row.values()) {
    const width = point.light/point.length
    for (const id of point.vertices) uv[2*id+1] = width
  }
  // The plastron lies level with the soles once the shell tips forward.
  // Build that plane in shell coordinates so every level rests on it.
  const { bodyDrop, shellDrop, pitch } = shellRest
  const sole = bodyDrop + shellDrop + .001
  const base = (x: number) => (sole + x*sin(pitch))/cos(pitch)
  const rim = [...end[0]]
  for (const t of outer) if (t<30) rim.push([t,c])
  rim.push(...end[1])
  for (let i=outer.length-1;i>0;i--) rim.push([outer[i],-c])
  const lip = rim.map(edge)
  const under = rim.map(corner=>{
    const {p,n} = surface(corner)
    p.set(.9*p.x,base(.9*p.x),.9*p.z)
    n.y = -1.9
    return vertex(p,n.normalize(),basalt)
  })
  strip(under,lip)
  fan(under.reverse(),vertex(new Vector3(0,base(0),0),new Vector3(sin(pitch),-cos(pitch),0),basalt))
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
  const batch = ctx.batch!
  if (batch.worn) batch.add(shell,false,[])
  else {
    const distant = carve(variant,false)
    batch.add(shell,false,[carve(variant,true),distant,distant])
  }
  return shell
}
