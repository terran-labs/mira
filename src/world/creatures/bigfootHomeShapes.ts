/** A root hollow, a drum and a nursery. All coordinates in a carving are
 * metres from its feet, with +Z looking out and +X along the threshold. */
import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import type { BigfootHomeSite, Facing } from './bigfootHomeSite'

type V = [number, number, number]
type Point = Pick<Facing, 'x' | 'y' | 'z'>
type Ground = (x: number, z: number) => number
const { sin, cos } = Math, tau = 2*Math.PI

/** Pack the whole clearing relative to the log. Only the water needs
 * another surface up close. Ring seams share vertices and normals. */
class Carving {
  private positions: number[] = []
  private colours: number[] = []
  private faces: number[] = []
  private tint = new Color()
  constructor(readonly origin: Point, public feet: Facing, readonly far: boolean) {}

  point([x,y,z]: V, colour: number, light = 1) {
    const p = this.feet, o = this.origin
    this.positions.push(p.x-o.x + p.dz*x + p.dx*z, p.y-o.y + y, p.z-o.z - p.dx*x + p.dz*z)
    const c = this.tint.setHex(colour)
    this.colours.push(c.r*light,c.g*light,c.b*light)
    return this.positions.length/3 - 1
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
    g.setIndex(this.faces)
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }
}

function hollow(m: Carving, h: NonNullable<BigfootHomeSite['hollow']>) {
  const d = h.tree.radius+1.18, n = m.far ? 12 : 32
  // Follow a split from deep in the old stem over a lip of live bark,
  // round the worn edge and into the darker, fire-hollowed heartwood.
  let row: number[] | undefined
  const rib = (width: number, top: number, z: number, colour: number, bottom = -.95) => {
    row = m.ring(n,(t,i) => {
      const grain = sin(9*t+.16*z)*.42 + .44*sin(13*t) + .14*cos(6*t)
      const v = (cos(t)+1)/2
      const y = bottom+(top-bottom)*v + .08*sin(3*t)
      const x = width*sin(t)*(1.04-.17*cos(t)+.035*grain) + .12*sin(y*1.4)
      return m.point([x,y,z + .07*grain + .06*sin(3*t)],colour,.86+.34*grain+.1*(i%2)-.24*(1-v))
    },row)
  }
  rib(h.tree.bark*.81,6.5,-d,0x643320)
  if (!m.far) rib(1.6,4.95,-1.55,0x84412b)
  rib(1.84,3.95,-.24,0x8e452d)
  if (!m.far) rib(1.77,3.48,.32,0xb55a35)
  rib(1.57,3.18,.55,0xc37547,-.73)
  rib(1.43,2.92,.5,0x915237,-.66)
  if (!m.far) rib(1.43,2.94,.25,0x79422b,-.7)
  rib(1.5,2.96,-.65,0x542a1b,-.78)
  rib(1.21,2.6,-.96,0x3b2118,-.56)
  m.cap(row!,m.point([0,1.2,-1.08],0x281513))
  const floor = m.ring(n,t => m.point([1.76*sin(t),.02,.77*cos(t)-.09],0x794830))
  m.ring(n,t => m.point([1.84*sin(t),-1.28,.81*cos(t)-.09],0x59301f),floor)
  m.cap(floor,m.point([0,.025,0],0x8d5530))
  // The middle has been slept in. The raised edge holds the moss.
  let bed: number[] | undefined
  for (const [width,y,tint] of [[1,.01,0x393920],[1,.23,0x68772e],[.83,.35,0xaab94c],[.58,.2,0x798736]]) {
    bed = m.ring(m.far?7:18,t => m.point([-.55+width*1.02*sin(t),y+.046*cos(t*4),-.12+width*.57*cos(t)],
      tint,.91+.22*sin(7*t)+.12*cos(3*t)),bed)
  }
  m.cap(bed!,m.point([-.54,.17,-.1],0x778434))
  if (m.far) return
  m.lump([-1.16,.36,-.27],[.35,.17,.32],0x97a942,9,3)
  for (let i=0;i<28;i++) {
    const a = tau*i/28, x = -.55+.93*sin(a), z = -.12+.54*cos(a)
    const y = .27+.046*cos(a*4)
    m.tri(m.point([x-.05,y,z],0x6b842d),m.point([x+.05,y,z],0x86933a),m.point([x+.06*sin(i),y+.14+.04*cos(i),z+.065*cos(a)],0xc6ce55))
  }
}

/** Two bent saplings hold the woven fern screen to one side of the door. */
function doorway(m: Carving) {
  const curve = (a: number): V => [1.43*sin(a)+.09*sin(4*a),1.01+1.84*cos(a),.56+.038*sin(5*a)]
  for (const sign of [-1,1]) {
    const path = Array.from({length:10},(_,i)=>curve(sign*(2.17-i*.254)))
    m.branch(path,.066,.026,0xd09a56)
  }
  for (let k=0; k<9; k++) {
    const [x,y,z] = curve(k<7 ? -1.56+.23*k : .37+.43*(k-7))
    const reach = .38+.28*(.5+.5*cos(k*2)), lean = .23*cos(k*2.3)
    const stem = (f:number): V => [x+lean*f+.09*sin(f*3),y-reach*f,z+.06+.09*sin(f*3)]
    m.branch([stem(0),stem(.5),stem(1)],.014,.003,0xacb54e,3)
    for (let i=0;i<6;i++) for (const side of [-1,1]) {
      const v = i/6, a = stem(v), b = stem(v+.19)
      const tip: V = [a[0]+side*(.15-.09*v),a[1]-.16+.045*v,a[2]+.04*sin(i*3)]
      m.tri(m.point(a,0x526322),m.point(b,0x637c29),m.point(tip,i%2?0xb9ce51:0x95ae41))
    }
  }
}

function shelf(m: Carving) {
  // A shelf cut on the curve of the wall. Two roots bear its weight.
  for (const x of [.34,1.19]) m.branch([[x,.5,-.73],[x-.06,.91,-.6],[x,1.07,-.12]],.11,.075,0x8f4a29)
  let plank: number[] | undefined
  for (const [y,c] of [[.99,0x63371d],[1.09,0x9f5933],[1.14,0xe39d56]]) {
    plank = m.ring(14,a => m.point([.74+.85*sin(a),y+.018*cos(3*a),-.36+.42*cos(a)],c),plank)
  }
  m.cap(plank!,m.point([.74,1.14,-.36],0xc1844a),true)
  // A river stone split by a tilted vein of quartz.
  let stone: number[] | undefined
  for (const [y,r,c] of [[-.109,.48,0x575457],[-.023,1,0x737073],[-.017,1.03,0xefdfb8],[.002,1.03,0xf8eccb],[.012,1,0x858082],[.085,.74,0x979497]]) {
    stone = m.ring(11,t => m.point([.29+.19*r*sin(t),1.258+y+.047*r*sin(t),-.26+.127*r*cos(t)],c),stone)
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
  const wheel = (t:number,r:number,z:number): V => [1.055+r*sin(t),1.455+r*cos(t),-.385+z-.25*r*cos(t)]
  let cap: number[] | undefined
  for (const [r,z,c] of [[.304,0,0x254557],[.307,.053,0x558db0],[.282,.065,0x85afc7],[.264,.056,0xceb691],[.248,.01,0x807165],[.08,.033,0xaf9f85]]) {
    cap = m.ring(18,t => m.point(wheel(t,r,z),c,1+.18*sin(3*t)),cap)
  }
  for (let i=0;i<6;i++) {
    const t = i*tau/6+.23
    const a = m.point(wheel(t-.29,.078,.04),0x9a7451), b = m.point(wheel(t-.1,.264,.06),0xdebc8f)
    const c = m.point(wheel(t+.1,.264,.065),0xf1d9ac), d = m.point(wheel(t+.29,.078,.08),0xe9d9b7)
    m.tri(a,b,c)
    m.tri(a,c,d)
  }
  m.lump([1.055,1.455,-.33],[.099,.099,.073],0xe0cfaf,10,3)
}

/** A little redwood carries its foliage in sprays, each a row of paired needles. */
function sapling(m: Carving, [x,y,z]: V, height: number, staked: boolean) {
  const small = m.far || !staked
  m.lump([x,y,z],[.32,.14,.31],0x67402d,small?5:9,small?1:2)
  const stem = (f: number): V => [x+.05*f*f,y+.1+height*f,z+.024*sin(f*4)]
  m.branch([stem(0),stem(1)],height*.035,.009,0xb27642,small?3:5)
  const tiers = small ? 3 : 5
  for (let j=0;j<tiers;j++) {
    const f = .23+.72*j/tiers, spread = (.42-.29*f)*height
    const [cx,cy,cz] = stem(f)
    for (let b=0;b<4;b++) {
      const a = j*1.27+b*tau/4, dx = sin(a), dz = cos(a)
      const leaf = (s: number, w: number, tint: number) => m.point(
        [cx+spread*(s*dx+w*dz),cy+height*(s*s*.116-.077*s+.052*f*s),cz+spread*(s*dz-w*dx)],tint)
      const base = leaf(0,0,0x48662b), tip = leaf(1,0,0xc5d966)
      const width = small ? .35 : .14
      m.tri(base,leaf(.44,width,0x799d3a),tip)
      if (!small) {
        m.tri(base,tip,leaf(.5,-width,0x97bf49))
        for (const side of [-1,1]) for (const s of [.21,.48,.67]) {
          m.tri(leaf(s,0,0x589335),leaf(s+.22,0,0x759637),leaf(s+.28,side*.24,0xb8d966))
        }
      }
    }
  }
  if (!staked) return
  // Each one tied by hand to a forked hazel stick.
  const h = .63+.24*height
  m.branch([[-.22,-.17,.11],[-.19,h,.08]],.043,.026,0xb97942,m.far?3:6)
  if (m.far) return
  m.branch([[-.2,h-.14,.08],[-.28,h-.035,.08]],.026,.015,0xd39454,4)
  const tie = .2+.27*height
  const loop: V[] = []
  for (let j=0;j<=10;j++) loop.push([-.094+.158*cos(tau*j/10),tie+.025*sin(tau*j/5),.048+.088*sin(tau*j/10)])
  m.branch(loop,.017,.015,0xebba68,3)
  m.branch([[-.16,tie,-.024],[-.195,tie-.08,-.11],[-.16,tie-.155,-.11]],.02,.011,0xffcf73,3)
}

/** The rotten core is open at both ends. It is one continuous shell,
 * from the dark bore, over both torn rims and along the ridged bark. */
function drum(m: Carving, ground: Ground) {
  const n = m.far ? 9 : 23
  const p = m.feet
  const slope = (x:number) => ground(p.x+p.dz*x,p.z-p.dx*x)-p.y
  let row: number[] | undefined
  const end = (x: number,r: number,c: number, split=0) => {
    const y = slope(x)+.4
    row = m.ring(n,(a,i) => {
      const grain = .5*cos(5*a)+.5*sin(11*a)
      const width = r*(1+.043*grain+.023*cos(3*a+x))
      return m.point([x+split*(grain+.33*sin(7*a)),y+width*cos(a),width*sin(a)],c,.84+.27*grain+.11*(i%2))
    },row)
  }
  end(-1.5,.31,0x593220)
  end(-1.57,.36,0xa66635,-.08)
  end(-1.57,.51,0xd79453,-.08)
  end(-1.31,.54,0x73412b)
  if (!m.far) {
    end(-.68,.515,0x904f2c)
    end(.13,.52,0xb4763c)
    end(.76,.5,0x93502b)
  }
  end(1.34,.52,0x753a22)
  end(1.59,.51,0xde975b,.09)
  end(1.59,.355,0xb47038,.09)
  end(1.5,.31,0x583221)
  end(0,.295,0x241815)
  end(-1.5,.31,0x593220)
  if (m.far) return
  m.branch([[-.79,slope(-.79)+.68,.21],[-.91,slope(-.91)+1.08,.29]],.16,.092,0x70402a,7)
  for (let j=0;j<7;j++) {
    const x = j<4 ? -1.32+j*.2 : .13+j*.18
    m.lump([x,slope(x)+.82,.23+.042*sin(3*j)],[.2,.1,.16],j%2 ? 0x7f9a36 : 0x61772c,6)
  }
}

function shore(m: Carving, water: Carving, r: number, ground: Ground) {
  const p = m.feet, n = m.far ? 16 : 44
  const rim = (t: number) => r+.049*cos(5*t)+.056*sin(3*t+.2)
  let row: number[] | undefined
  for (const [extra,y,tint] of [[-.07,-.1,0x574130],[.065,.083,0x777038],[.28,.13,0x889443],[.64,0,0x55412e]]) {
    row = m.ring(n,(t,i) => {
      const d = rim(t)+extra, x = d*sin(t), z = d*cos(t)
      const height = extra>.5 ? ground(x+p.x,z+p.z)-p.y-.16 : y+.035*sin(11*t)
      return m.point([x,height,z],tint,.84+.16*sin(t*5)+.12*(i%3))
    },row)
  }
  // A level surface even over sloping ground. The lighter gravel shows
  // along the shoal, with a dark centre reflecting the redwoods.
  let edge: number[] | undefined
  for (const f of m.far ? [1] : [1,.84,.48]) {
    edge = water.ring(n,t => {
      const d = f*rim(-t)
      return water.point([-d*sin(t),0,d*cos(t)], f===1 ? 0x819a78 : f>.6 ? 0x347b71 : 0x1c5156,1+.16*sin(6*t))
    },edge)
  }
  water.cap(edge!,water.point([0,0,0],0x173e48),true)
  if (m.far) return
  for (let i=0;i<16;i++) {
    const a = i*2.4+sin(i)*.07, d = rim(a)+.16
    const size = .17+.066*sin(i*4)
    m.lump([d*sin(a),.11,d*cos(a)],[size,.68*size,size*1.18],i%3 ? 0x787466 : 0xa39a80,6)
  }
}

export function* carveHome(site: BigfootHomeSite, ground: Ground, far: boolean) {
  const { hollow:h, log, plants, pond } = site
  const m = new Carving(log,h ?? log,far)
  if (h) {
    hollow(m,h)
    yield
    if (!far) {
      doorway(m)
      yield
      shelf(m)
      yield
      for (let i=0;i<3;i++) sapling(m,[.55+.283*i,.114,.23-.092*i],.28+i*.069,false)
      yield
    }
  }
  m.feet = log
  drum(m,ground)
  yield
  for (const [stage,p] of plants.entries()) {
    m.feet = p
    sapling(m,[0,.01,0],.48+.36*stage,true)
    yield
  }
  let surface: Carving | undefined
  if (pond) {
    m.feet = { ...pond, dx:0, dz:1 }
    if (!far) surface = new Carving(log,m.feet,false)
    shore(m,surface ?? m,pond.radius,ground)
    yield
  }
  const body = m.geometry()
  return { body, water:surface?.geometry() }
}
