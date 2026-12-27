/** A root hollow, a drum and a nursery. All coordinates in a carving are
 * metres from its feet, with +Z looking out and +X along the threshold. */
import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { barkGroundBlend, groundTones } from '../terrain/barkGround'
import { barkUV, sprayUV } from '../terrain/conifers/coniferAtlasPaint'
import { largeFern } from '../terrain/redwoods/largeFern'
import { barkTint, DEFAULT_REDWOOD_LOOK } from '../terrain/redwoods/redwoodLook'
import type { BigfootHomeSite, Facing } from './bigfootHomeSite'

type V = [number, number, number]
type Point = Pick<Facing, 'x' | 'y' | 'z'>
type Hollow = NonNullable<BigfootHomeSite['hollow']>
export type HomeLevel = 'near' | 'mid' | 'far'
type Ground = (x: number, z: number) => number
const { sin, cos } = Math, tau = 2*Math.PI

const sat = (x:number) => Math.max(0,Math.min(1,x))
const blend = (a:number,b:number,t:number) => a + (b-a)*t
const grain = (s:number) => sin(3*s+cos(5*s))*.6 + sin(17*s+1.2)*.4
const plain = barkUV('pine',.61,.54)

/** Pack the whole clearing in the log's frame. The lightest mesh folds
 * its few small wooden objects into the bark draw as well. */
class Carving {
  private positions: number[] = []
  private colours: number[] = []
  private uv: number[] = []
  private leaf: number[] = []
  private faces: number[] = []
  private tint = new Color()
  constructor(readonly origin: Point, public feet: Facing, readonly level: HomeLevel) {}
  get far() { return this.level==='far' }
  get near() { return this.level==='near' }
  count(near:number,mid:number,far:number) { return this.near ? near : this.far ? far : mid }

  point([x,y,z]: V, colour: number | V, light = 1, st = plain, leaf = 0) {
    const p = this.feet, o = this.origin
    this.positions.push(p.x-o.x + p.dz*x + p.dx*z, p.y-o.y + y, p.z-o.z - p.dx*x + p.dz*z)
    const c = typeof colour==='number' ? this.tint.setHex(colour) : this.tint.fromArray(colour)
    if (this.far && st===plain) light *= 4
    this.colours.push(c.r*light,c.g*light,c.b*light)
    this.uv.push(...st)
    this.leaf.push(leaf)
    return this.positions.length/3 - 1
  }

  /** Split at atlas tile boundaries without stretching the grain across the cut. */
  grid(cols:number, rows:number, vertex:(i:number,j:number)=>number) {
    for (let j=0;j<=rows;j++) for (let i=0;i<=cols;i++) {
      const k = vertex(i,j)
      if (!i || !j) continue
      this.tri(k-cols-2,k-cols-1,k)
      this.tri(k-cols-2,k,k-1)
    }
  }

  tri(a: number,b: number,c: number) { this.faces.push(a,b,c) }

  ring(n: number, add: (a: number,i: number) => number, previous?: number[]) {
    const row = Array.from({ length:n }, (_,i) => add(tau*i/n,i))
    if (previous) for (let i=0; i<n; i++) {
      const j = (i+1)%n
      this.tri(previous[i],row[i],previous[j])
      this.tri(row[i],row[j],previous[j])
    }
    return row
  }

  cap(row: number[], middle: number, flip = false) {
    for (let i=0; i<row.length; i++) {
      const a = row[i], b = row[(i+1)%row.length]
      this.tri(middle,flip ? b : a,flip ? a : b)
    }
  }

  lump([x,y,z]: V, [rx,ry,rz]: V, colour: number, n = 7, rings = 2) {
    let row: number[] | undefined
    for (let i=1; i<=rings; i++) {
      const a = Math.PI*i/(rings+1)
      row = this.ring(n,t => this.point([x+rx*sin(a)*sin(t),y-ry*cos(a),z+rz*sin(a)*cos(t)],colour,.89-.2*cos(a)),row)
      if (i===1) this.cap(row,this.point([x,y-ry,z],colour,.57))
    }
    this.cap(row!,this.point([x,y+ry,z],colour,1.1),true)
  }

  /** Taper along a bent sapling without twisting its cross section. */
  branch(path: V[], r: number, tip: number, colour: number, n = 5) {
    const tangent = new Vector3(), across = new Vector3(1,0,0), up = new Vector3(), end = new Vector3()
    let row: number[] | undefined
    for (let i=0; i<path.length; i++) {
      tangent.fromArray(path[Math.min(path.length-1,i+1)]).sub(end.fromArray(path[Math.max(0,i-1)])).normalize()
      if (Math.abs(tangent.dot(across)) > .99) across.set(0,1,0)
      up.crossVectors(across,tangent).normalize()
      across.crossVectors(tangent,up)
      const [x,y,z] = path[i], radius = r+(tip-r)*i/(path.length-1)
      row = this.ring(n,a => {
        const u = radius*cos(a), v = radius*sin(a)
        return this.point([x+across.x*u+up.x*v,y+across.y*u+up.y*v,z+across.z*u+up.z*v],colour,.88+.16*cos(a))
      },row)
    }
    this.cap(row!,this.point(path.at(-1)!,colour,1.35),true)
  }

  geometry() {
    const g = new BufferGeometry()
    g.setAttribute('position',new Float32BufferAttribute(this.positions,3))
    g.setAttribute('color',new Float32BufferAttribute(this.colours,3))
    g.setAttribute('uv',new Float32BufferAttribute(this.uv,2))
    g.setAttribute('leaf',new Float32BufferAttribute(this.leaf,1))
    g.setIndex(this.faces)
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }
}

/** A fire scar between two living ribs. The outside turns around the
 * planted stem. The last course sinks inside it, below the first boughs. */
function* hollow(m:Carving, h:Hollow, soil:Color) {
  const d = h.tree.radius+1.18
  const levels = m.far ? [-1,0,1.6,2.7,3.55,5.8,8.5]
    : m.near ? [-1.35,0,.28,.68,1.12,1.6,2.06,2.54,2.85,3.12,3.37,3.55,4.5,5.8,7,8.5]
      : [-1.35,0,.68,1.6,2.54,3.12,3.55,4.5,5.8,8.5]
  const tip = levels.indexOf(3.55)
  const sectors = 6, steps = m.count(8,5,2)
  function outside(t:number, y:number): V {
    const height = Math.max(y,0), u = sat(height/3.55)
    const swell = sat(1-(height/8.5)**2)
    const crown = h.tree.bark*.79
    const width = blend(crown,2.42,swell)+.12*Math.exp(-height)
    const depth = blend(crown,d,swell)+.09*Math.exp(-height)
    const split = (1.37-.46*u+.052*sin(4*y))*Math.sqrt(sat(1-u**5))
    const lean = (-.32*u+.064*sin(2.2*y))*swell
    const edge = Math.asin(Math.min(.93,split/width))
    const a = edge+(tau-2*edge)*t
    // Seven buttresses fork and run out under the litter. Their high
    // crests die away before the bark meets that of the parent tree.
    const ridge = .5+.5*cos(7*a+.34*sin(3*a+.85*y)-.09*y)
    const rib = Math.pow(ridge,4)*(.24*swell+.77*Math.exp(-height*2.25))
    const seam = sat(Math.min(t,1-t)*14)
    const relief = seam*(rib+.072*swell*grain(a+.036*y))
    const z = -d + swell*(1+.39*(1-seam)) + (depth+relief)*cos(a)
    return [lean+(width+relief)*sin(a),y,z]
  }

  const bands = m.far ? [0,tip,levels.length-1] : [0,levels.indexOf(1.6),levels.indexOf(4.5),levels.length-1]
  for (let band=1;band<bands.length;band++) {
    const start = bands[band-1], end = bands[band]
    for (let s=0;s<sectors;s++) {
      m.grid(steps,end-start,(i,j)=>{
        const t = (s+i/steps)/sectors, y = levels[start+j]
        const a = tau*t, p = outside(t,y)
        const tone = barkTint(DEFAULT_REDWOOD_LOOK,a,y,cos(a+.71))
        // Let the soil show gradually through the low velvet in the grooves.
        const moss = sat((1.21-y+.43*grain(a))*barkGroundBlend.value)
        tone[0] *= 1-moss*(1-soil.r)
        tone[1] += moss*(.45+soil.g)
        tone[2] *= 1-moss*.57
        const shade = (.51+.49*sat(y+.25))*(.87+.12*grain(a+.02*y))
        return m.point(p,tone,shade,barkUV('redwood',i/steps,(y-levels[start])/(levels[end]-levels[start])))
      })
    }
    yield
  }

  // Turn both lips inward, round the shoulders and return around a
  // charred recess. The roof of the recess closes at the very same seam.
  const outline = (side:number,y:number): V[] => {
    const [x,,z] = outside(side===1?0:1,y), top = sat((3.55-y)/.92)
    const q = sat((3.55-y)/.53), pinch = .30*q
    const cheek = x-side*pinch
    const wall = (f:number,back:number): V =>
      [blend(x,side*f,top),y,z+(back-z)*top]
    const shoulder = .07*sin(y*3+side)
    const back = wall(0,-1.12)
    back[0] = (outside(0,y)[0]+outside(1,y)[0])*.5*(1-top)
    return [
      [x,y,z],[x-side*pinch*.43,y,z+.12*q],
      [cheek,y,z+.07*q],[cheek-side*.017*q,y,z-.09*q],
      [cheek+side*.06*q,y,z-.23*q],
      wall(1.29+shoulder,.015),wall(1.56,-.31),wall(1.58,-.8),
      wall(1.44,-1.37),wall(1.23,-1.64),wall(.99,-1.54),
      wall(.68,-1.27),wall(.36,-1.13),back,
    ]
  }
  const indices = m.far ? [0,2,4,6,8,11,13] : m.near
    ? Array.from({length:14},(_,i)=>i) : [0,1,2,3,4,6,8,9,11,13]
  const half = indices.length-1
  for (const side of [-1,1]) {
    const rows = levels.slice(0,tip+1).map(y=>outline(side,y))
    for (let start=0;start<half;) {
      const end = Math.min(half,start+Math.ceil(half/3))
      m.grid(end-start,tip,(i,j)=>{
        const at = side<0 ? start+i : end-i, k = indices[at]
        const y = levels[j], p = rows[j][k]
        const rub = Math.exp(-((y-1.7)**2)*2.2)*sat(1-Math.abs(k-4)/3)
        const char = sat((k-2)/4)
        const tint = barkTint(DEFAULT_REDWOOD_LOOK,side*.37*k,y,.45)
        tint[0] *= 1-.93*char+.64*rub
        tint[1] *= 1-.86*char+.46*rub
        tint[2] *= 1-.77*char+.19*rub
        return m.point(p,tint,(.82+.16*cos(k*2.9))*(.62+.38*sat(y+.15)),
          barkUV('redwood',i/(end-start),(y-levels[0])/(3.55-levels[0])))
      })
      start = end
    }
  }
  // Short, broken mats hang in the sheltered furrows. Each spray lies
  // almost against the wood, with just the ends curling away.
  for (let i=0;i<m.count(52,16,0);i++) {
    const side = i%2 ? 1 : -1
    const y = .21+.52*(1+sin(i*4.17))+.56*(i%7===0?1:0)
    const t = .032+.021*grain(i)+.056*(i%5===0?1:0)
    const edge = Math.floor(t*steps*sectors), j = levels.findIndex(h=>h>=y)
    const anchor = (s:number) => outside(side===1?s:1-s,levels[j])
    const a = anchor(edge/(steps*sectors)), b = anchor((edge+1)/(steps*sectors))
    const f = t*steps*sectors-edge
    spray(m,[blend(a[0],b[0],f),a[1],blend(a[2],b[2],f)],side*.56,.068,.081,-.22-.08*grain(i),.051,[1.5,1.63,.63])
  }
  yield
}

/** A broken burl that runs all the way into the right wall. Only the top
 * has been planed smooth. Growth rings, a stone, a moulted feather and
 * a dented hubcap catch the light just inside the split. */
function shelf(m: Carving) {
  let burl: number[] | undefined
  const rings = [[.39,.26,0x281b16],[.72,.58,0x503322],[.91,.81,0x68412c],[1.05,1,0x83522e],
    [1.14,.97,0xc68448],[1.14,.87,0x92522e],[1.14,.77,0xbb7941],[1.14,.5,0xd39659]]
  for (const [i,[y,f,c]] of rings.entries()) {
    if (!m.near && ![0,3,4].includes(i)) continue
    burl = m.ring(m.count(17,10,7),a=>{
      const r = f*(1+.046*grain(a))
      return m.point([1.75-f*(.91+.92*sin(a)),y+Math.min(.065,1.14-y)*grain(a+.7),
        -.63+f*(.2+.56*cos(a))],c,.83+.12*grain(a))
    },burl)
  }
  m.cap(burl!,m.point([1,1.14,-.45],0xb07a48),true)
  if (m.far) {
    m.lump([.29,1.25,-.26],[.19,.12,.13],0xaba298,5,1)
    m.tri(m.point([.5,1.14,-.19],0xe2c395),m.point([.54,1.48,-.2],0xddab69),m.point([.76,1.76,-.3],0xfae6c8))
    const rim = m.ring(8,t=>m.point([1.05+.3*sin(t),1.44+.3*cos(t),-.35],0x81abc4))
    m.cap(rim,m.point([1.05,1.44,-.28],0xf4e0b7))
    return
  }
  // A river stone split by a tilted vein of quartz.
  let stone: number[] | undefined
  for (const [y,r,c] of [[-.109,.48,0x575457],[-.023,1,0x737073],[-.017,1.03,0xefdfb8],[.002,1.03,0xf8eccb],[.012,1,0x858082],[.085,.74,0x979497]]) {
    stone = m.ring(m.near?11:6,t => m.point([.29+.19*r*sin(t),1.247+y+.047*r*sin(t),-.26+.127*r*cos(t)],c),stone)
  }
  m.cap(stone!,m.point([.29,1.383,-.26],0xa3a09b))
  // A barred feather, one vane wider than the other.
  const quill = (f:number): V => [.515+.19*f+.042*f*f,1.14+.61*f,-.185-.115*f]
  m.branch([quill(0),quill(.54),quill(1)],.011,.004,0xffdfac,4)
  for (const side of [-1,1]) for (let j=0;j<12;j++) {
    const vane = (u:number,edge:boolean) => {
      const f = .15+.85*u, [x,y,z] = quill(f)
      const w = edge ? Math.sqrt(Math.max(0,sin(u*Math.PI))) : 0
      return m.point([x+side*w*(side<0 ? .104 : .068), y+w*(.053-side*.03),z+.02*w],
        j<2?0xe8d6b8:j%3===0?0x62381c:0xcf8b4d,edge?1:1.16)
    }
    const a = vane(j/12,false), b = vane(j/12,true), c = vane((j+1)/12,true), d = vane((j+1)/12,false)
    m.tri(a,b,c)
    m.tri(a,c,d)
  }
  // Weathered blue enamel rim, dish, six raised ribs and a polished boss.
  const wheel = (t:number,r:number,z:number): V => [1.055+r*sin(t)*(1-.086*Math.exp(28*(cos(t-1.2)-1))),1.44+r*cos(t),-.385+z-.25*r*cos(t)]
  let cap: number[] | undefined
  for (const [r,z,c] of [[.304,0,0x254557],[.307,.053,0x558db0],[.282,.065,0x85afc7],[.264,.056,0xceb691],[.248,.01,0x807165],[.08,.033,0xaf9f85]]) {
    cap = m.ring(m.near?18:10,t => m.point(wheel(t,r,z),sin(7*t+z)>.87 && r>.28?0x93472c:c,1+.18*sin(3*t)),cap)
  }
  for (let i=0;i<6;i++) {
    const t = i*tau/6+.23
    const a = m.point(wheel(t-.29,.078,.04),0x9a7451), b = m.point(wheel(t-.1,.264,.06),0xdebc8f)
    const c = m.point(wheel(t+.1,.264,.065),0xf1d9ac), d = m.point(wheel(t+.29,.078,.08),0xe9d9b7)
    m.tri(a,b,c)
    m.tri(a,c,d)
  }
  m.lump([1.055,1.44,-.33],[.099,.099,.073],0xe0cfaf,10,3)
}

/** Paired needles from the same atlas card as a redwood bough. */
function spray(m:Carving, [x,y,z]:V, angle:number, span:number, width:number,
  rise:number, curl:number, tint:V, tilt=0) {
  const dx = sin(angle), dz = cos(angle), n = m.near && span>.105 ? 2 : 1
  m.grid(1,n,(i,j)=>{
    const s = j/n, side = (1-i*2)*width
    return m.point([x+dx*span*s+dz*side,y+rise*s+curl*s*s+tilt*side,z+dz*span*s-dx*side],
      tint,.69+.4*s,sprayUV('pine',s,i),1)
  })
}

/** The same arched, folded fronds as the floor of the grove, flattened
 * in the middle. Pack their stalks in dry needles, curl the tips up. */
function nest(m:Carving, finds:Carving, ground:Ground) {
  const h = m.feet
  const floor = (x:number,z:number) => ground(h.x+x*h.dz+z*h.dx,h.z-x*h.dx+z*h.dz)-h.y
  const height = (x:number,z:number) => {
    const r = Math.hypot((x+.39)/1.02,(z+.24)/.64)
    return floor(x,z)+.045+.15*sat((r-.42)*2.03)
  }
  const n = m.count(44,23,10)
  for (let i=0;i<n;i++) {
    const a = 2.4*i, r = .65+.25*sin(i*5.67)
    const x = -.39+.95*r*sin(a), z = -.24+.61*r*cos(a)
    spray(m,[x,height(x,z)-.026,z],a+1.74,.42,.12,-.14,.085,
      i%4===0 ? [2.1,1.73,.62] : [3.76,1.05,.54],.15*sin(i))
  }
  if (m.far) return
  const bed = largeFern(7,m.near?'mid':'far')
  const uv = bed.getAttribute('uv'), pos = bed.getAttribute('position'), colour = bed.getAttribute('color')
  for (let i=0;i<pos.count;i++) {
    const x = -.39+pos.getX(i)*.67, z = -.24+pos.getZ(i)*.44
    const y = height(x,z)+.12*pos.getY(i)
    const k = finds.point([x,y,z],[colour.getX(i)*1.75,colour.getY(i)*1.27,colour.getZ(i)*.9],
      1,[uv.getX(i),uv.getY(i)],1)
    if (i%3===2) finds.tri(k-2,k-1,k)
  }
  bed.dispose()
}

function sapling(wood:Carving, m:Carving, height:number, ground:Ground) {
  const stem = (f: number): V => [.052*f*f,.01+height*f,.021*sin(f*4)]
  const tiers = m.count(7,5,3), whorl = m.count(5,4,3)
  m.branch([stem(-.14),stem(.43),stem(1)],height*.022,.004,0x935f36,m.far?3:5)
  for (let i=0;i<tiers*whorl;i++) {
    const f = .16+.8*i/(tiers*whorl)
    const a = i*2.4+.21*sin(i), span = height*(.31-.21*f)*(1+.17*grain(i))
    spray(wood,stem(f),a,span,span*.38,span*(f*.68-.32),span*.51,
      [1.16+.37*grain(i),1.15+.54*f,.83+f*.35],.63*cos(i))
  }
  // Stagger the two sides of the leader, which grows almost vertically.
  for (const a of [1,3.1])
    spray(wood,stem(.82),a,.044*height,.038*height,.21*height,.029,[1.75,1.89,.92])
  const h = .48+.26*height, tie = .21+.27*height
  const fork:V = [-.206,h-.12,.08]
  m.branch([[-.225,-.18,.11],[-.184,tie,.08],fork,[-.18,h,.07]],.033,.017,0x945b32,m.far?3:5)
  if (!m.far) m.branch([fork,[-.28,h-.013,.104]],.019,.009,0xb97945,4)
  const loops = m.count(2,1,1)
  for (let k=0;k<loops;k++) {
    const loop:V[] = [], sides = m.far?5:10
    for (let i=0;i<=sides;i++) {
      const a = tau*i/sides
      loop.push([-.085+.129*cos(a),tie+.018*k+.023*sin(2*a+k),.048+.096*sin(a)])
    }
    m.branch(loop,.012,.01,0xd7a965,3)
  }
  if (m.far) return
  m.branch([[-.16,tie,-.024],[-.195,tie-.08,-.11],[-.16,tie-.13,-.11]],.014,.006,0xe3bc79,3)
  // Fallen redwood sprays follow the slope around the foot of the stake.
  const p = m.feet
  for (let i=0;i<m.count(14,7,0);i++) {
    const a = i*2.4, x = .19*cos(a), z = .17*sin(a)
    const y = ground(p.x+p.dz*x+p.dx*z,p.z-p.dx*x+p.dz*z)-p.y
    spray(wood,[x,y+.024,z],a+.8,.2,.057,.025,-.051,[4.1,1.33,.58])
  }
}

/** Follow the grain along the length of the fallen limb. Each tooth
 * breaks at a different station, with pale wood inside the bark. */
function drum(wood:Carving,m:Carving,ground:Ground) {
  const p = m.feet
  const y = (x:number) => ground(p.x+p.dz*x,p.z-p.dx*x)-p.y+.407
  const n = m.count(24,16,8)
  const split = (a:number,sign:number) => sign*(1.39+.09*cos(3*a)+
    (sign>0 ? .19*grain(a)+.055*sin(11*a) : .09*sin(5*a)))
  const cut = (x:number,r:number,a:number):V => {
    const width = r*(1+.054*grain(a)+.04*cos(3*a+x))
    return [x,y(x)+width*cos(a),width*sin(a)]
  }
  const count = m.count(6,4,2)
  for (let j=0;j<2;j++) {
    wood.grid(n/2,count,(i,k)=>{
      const u = i*2/n, v = k/count, a = Math.PI*(j+u)
      const x = blend(split(a,-1),split(a,1),v)
      const tint = barkTint(DEFAULT_REDWOOD_LOOK,a,.92+.4*grain(x),cos(3*x+a))
      return wood.point(cut(x,.54-.05*v,a),tint,.82+.16*cos(a),barkUV('redwood',u,v))
    })
  }

  // Even on the lightest model one can look right through the bore.
  let row:number[] | undefined
  const rim = (end:number,r:number,colour:number) => {
    row = m.ring(n,a=>m.point(cut(end ? split(a,end) : 0,r,a),colour,.83+.21*grain(a)),row)
  }
  rim(-1,.54,0x4c3224)
  if (!m.far) rim(-1,.48,0xc59665)
  rim(-1,.33,0x724224)
  rim(0,.29,0x130e0d)
  rim(1,.32,0x5c321b)
  if (!m.far) rim(1,.446,0xc88845)
  rim(1,.49,0x523021)
  if (m.far) return
  for (let i=0;i<n;i++) {
    const a = tau*i/n, x = split(a,1)
    if (cos(a)<-.6) continue
    const foot = cut(x,.434,a)
    const end = m.point([x+.13+.1*grain(i),foot[1]+.052*cos(a),foot[2]+.04*sin(a)],0xca945b)
    const left = m.point(cut(x-.115,.47,a-.11),0x743718)
    const right = m.point(cut(x-.055,.47,a+.095),0xa76232)
    const root = m.point(cut(x-.077,.36,a),0x64331b)
    m.tri(left,end,right)
    m.tri(root,end,left)
    m.tri(right,end,root)
  }

  // Worn through to the sapwood on the side that faces his hand.
  const worn = (a:number,r:number) => {
    const x = .18+.28*r*sin(a), angle = -.66+.32*r*cos(a)
    return cut(x,.526-.032*r**5,angle)
  }
  let patch:number[] | undefined
  for (const [r,tone] of [[1.04,0x92522b],[.93,0xc28546],[.74,0xdca864]]) {
    patch = m.ring(m.near?13:8,a=>m.point(worn(a,r+.067*grain(a)),tone,.91+.08*cos(4*a)),patch)
  }
  m.cap(patch!,m.point(worn(0,0),0xe5bd81))
  for (let i=0;i<m.count(21,10,0);i++) {
    const x = -.88+.39*cos(i*2.4)
    spray(wood,cut(x,.533,.12+.29*sin(i)),1.5+i*1.8,.098,.054,.052,-.091,[1.58,1.67,.65])
  }
}

export function* carveHome(site:BigfootHomeSite,ground:Ground,level:HomeLevel,look:number) {
  const { hollow:h, log, plants } = site
  const wood = new Carving(log,h ?? log,level)
  const m = wood.far ? wood : new Carving(log,h ?? log,level)
  if (h) {
    yield* hollow(wood,h,groundTones(look).soil)
    shelf(m)
    yield
    nest(wood,m,ground)
    yield
  }
  wood.feet = m.feet = log
  drum(wood,m,ground)
  yield
  for (const [stage,p] of plants.entries()) {
    wood.feet = m.feet = p
    sapling(wood,m,.49+.35*stage,ground)
    yield
  }
  return { body:wood.geometry(), finds:wood.far ? undefined : m.geometry() }
}
