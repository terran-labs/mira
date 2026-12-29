/** A root hollow, a drum and a nursery. All coordinates in a carving are
 * metres from its feet, with +Z looking out and +X along the threshold. */
import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { barkGroundBlend, groundTones } from '../terrain/barkGround'
import { barkUV, sprayUV } from '../terrain/conifers/coniferAtlasPaint'
import { CONIFER_VARIANTS, plantedConiferVariant } from '../terrain/conifers/coniferVariants'
import { redwoodTrunk } from '../terrain/redwoods/redwoodTree'
import { barkTint, DEFAULT_REDWOOD_LOOK } from '../terrain/redwoods/redwoodLook'
import { grains } from './bigfootPollen'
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
  readonly finds:number[] = []
  get countPoints() { return this.positions.length/3 }
  markFind() { this.finds.push(this.positions.length/3) }
  private colours: number[] = []
  private uv: number[] = []
  private leaf: number[] = []
  private faces: number[] = []
  private seams = new Map<string,number[]>()
  private tint = new Color()
  constructor(readonly origin: Point, public feet: Facing, readonly level: HomeLevel, readonly phone: boolean) {}
  get far() { return this.level==='far' }
  get near() { return this.level==='near' }
  count(near:number,mid:number,far:number,phone=near) {
    return this.near ? (this.phone ? phone : near) : this.far ? far : mid
  }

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
      if (this.leaf[k]===0 && (!i || !j || i===cols || j===rows)) {
        const p = this.positions
        const key = Math.round(p[k*3]*1e4)+','+Math.round(p[k*3+1]*1e4)+','+Math.round(p[k*3+2]*1e4)
        const join = this.seams.get(key)
        if (join) join.push(k)
        else this.seams.set(key,[k])
      }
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
    // Tile boundaries split UVs, never the underlying curve.
    const normal = g.getAttribute('normal'), sum = new Vector3(), v = new Vector3()
    for (const seam of this.seams.values()) {
      if (seam.length<2) continue
      sum.set(0,0,0)
      for (const i of seam) sum.add(v.fromBufferAttribute(normal,i))
      if (sum.lengthSq()<.01) continue
      sum.normalize()
      for (const i of seam) normal.setXYZ(i,sum.x,sum.y,sum.z)
    }
    g.computeBoundingSphere()
    return g
  }
}

const ease = (x:number) => { const t = sat(x); return t*t*(3-2*t) }
const between = (a: V,b: V,t: number): V => [blend(a[0],b[0],t),blend(a[1],b[1],t),blend(a[2],b[2],t)]

/** Extend the planted redwood's own rings. The outer courses stay at fixed
 * longitudes, so bending the scar never pulls the bark around the trunk. */
function* hollow(m:Carving, h:Hollow, soil:Color, ground:Ground) {
  const { scale,base,hash,bark } = h.tree
  const variant = CONIFER_VARIANTS[plantedConiferVariant('redwood',scale,hash>>>20)]
  const stem = redwoodTrunk(variant.seed,false,variant.age==='giant' && (variant.seed&1)===0)
  const turn = (hash&255)*tau/255 - Math.atan2(h.dx,h.dz)
  const d = h.tree.radius+1.18, girth = bark/2
  const tint = .84+.3*((hash>>>16)&255)/255
  const sourceY = (y:number) => (y+h.y-base)/scale
  const localY = (y:number) => base-h.y+y*scale
  const station = Math.round((Math.PI/2+turn-.009*sourceY(5))*48/tau)
  const arc = m.count(12,8,4)
  const around = arc*4
  const rows = m.far ? [-1.3,.15,1.7,2.9,4.15]
    : !m.near ? [-1.3,0,.47,1.14,1.7,2.42,3.38,4.15]
    : m.phone ? [-1.3,-.18,.19,.53,1.1,1.7,2.14,2.58,3.12,3.63,4.15]
    : [-1.3,-.22,.04,.25,.55,.91,1.32,1.7,2.08,2.48,2.88,3.24,3.63,4.15]
  const sides = rows.length-1
  // Run into the next planted course below the first branches. Sink the
  // final ring a little inside the original, so the surfaces never coincide.
  const upper = [rows[sides]]
  for (const band of [3.7,4.5,5.8,7,8.5,11,16,22,30]) {
    const y = localY(band)
    if (y<upper.at(-1)!+.24) continue
    if (m.far && y<5) continue
    upper.push(y)
    if (y>5.95) break
  }
  if (upper.length===1) upper.push(6.5)
  if (m.far && upper.length>4) upper.splice(2,upper.length-4)

  // Unequal, fluted spurs. The high ridges taper gently. The last part of
  // each root runs out almost horizontally and vanishes below the slope.
  const roots = [[.81,.63,4.7,.88], [1.76,.37,3.3,.71], [2.5,.49,3.8,1.14],
    [3.66,.51,4.2,.67], [4.61,.32,2.7,1.12], [5.46,.57,4.4,.73]]
  function outside(i:number,y:number): V {
    const a = tau*i/around
    const t = Math.max(0,y), v = sourceY(y)
    const p = stem.surface(v,station*tau/48-a)
    const x = (cos(turn)*p.x+sin(turn)*p.z)*girth
    const z = (cos(turn)*p.z-sin(turn)*p.x)*girth
    const r = Math.hypot(x,z)
    const swell = 1-ease(t/5.05)
    let rib = 0
    for (const [angle,width,high,toe] of roots) {
      const twist = .11*sin(angle*4+t*.74)
      const fold = Math.exp((26+6*sin(angle*3))*(cos(a-angle-twist)-1))
      rib += fold*(width*(1-ease(t/high))+toe*Math.exp(-t*3.64))
    }
    const w = Math.max(r,2.04+.09*grain(a+.04*t))
    const front = ease((cos(a)-.03)/.67)
    const spread = blend(r,w,swell) + rib + .16*Math.exp(-t*2.1)
    const draw = (d-1.92)*front*(1-ease((t-1.6)/3.8))
    const run = y===upper.at(-1) ? -.075 : .018
    const px = (spread+run)*x/r, pz = (spread+run)*z/r+draw-d
    if (y===rows[0]) y = Math.min(y,ground(h.x+h.dz*px+h.dx*pz,h.z-h.dx*px+h.dz*pz)-h.y-.26)
    return [px,y,pz]
  }
  // Carry the unwrapped coordinates through interpolation. The material
  // wraps inside the bark tile, including on the arch and at the shoulders.
  function face(p:V, spoke:number, recess = 1) {
    const [x,y,z] = p
    const angle = Math.atan2(x,z+d)
    const a = Math.PI/2+turn-angle-tau*Math.round((spoke-angle)/tau)-.009*sourceY(y)
    const tone = barkTint(DEFAULT_REDWOOD_LOOK,a,y,sin(a+stem.phase))
    const shade = .81+.19*ease((Math.hypot(x,z+d)-bark)*2)
    const weather = .5+.5*cos(a-stem.phase)
    tone[0] *= 1-.26*weather
    tone[1] *= .98*(1+.13*weather)
    tone[2] *= .94*(1+.4*weather)
    const rise = h.y+y-ground(h.x+h.dz*x+h.dx*z,h.z-h.dx*x+h.dz*z)
    const moss = (1-ease((rise+.1*grain(a))/1.37))*barkGroundBlend.value
    tone[0] = blend(tone[0],soil.r,moss)
    tone[1] = blend(tone[1],soil.g,moss)
    tone[2] = blend(tone[2],soil.b,moss)
    return m.point(p,tone,tint*shade*recess*(.5+.5*ease((y+.4)/1.8)),[20+a*6/tau,(sourceY(y)-4.5)/4])
  }
  function course(start:number,end:number,heights:number[],lo:number,hi:number) {
    m.grid(end-start,hi-lo,(k,j)=>face(outside(start+k,heights[lo+j]),tau*(start+k)/around))
  }
  const edge = arc/2, shoulder = rows.indexOf(1.7)
  if (shoulder>0 && !m.far) course(edge,around-edge,rows,0,shoulder)
  course(edge,around-edge,rows,m.far ? 0 : Math.max(0,shoulder),sides)
  yield
  const handover = upper.indexOf(localY(8.5))
  if (handover>0 && handover<upper.length-1) {
    course(-edge,around-edge,upper,0,handover)
    course(-edge,around-edge,upper,handover,upper.length-1)
  } else course(-edge,around-edge,upper,0,upper.length-1)
  yield

  // Map the three edges of the gap onto one continuous arch. Each roll
  // follows the whole scar, even at the crown where the grain turns over.
  const span = 2*sides+arc
  function arch(j:number) {
    const side = j<sides ? -1 : 1
    const part = Math.min(j,span-j,sides)
    const f = (rows[part]-rows[0])/(rows[sides]-rows[0])
    const k = Math.min(arc,Math.max(0,j-sides))
    const angle = (k/arc-.5)*Math.PI
    const nx = sin(angle), ny = cos(angle)
    const boundary = outside(part<sides ? side*edge : k-edge,rows[part])
    const y = blend(rows[0],2.23+.11*nx,f)+1.03*ny
    const lean = -.19*ease(y/3.3)+.039*sin(2.2*y)
    const x = lean+nx*(.79+.23*(1-ease(y/2.32))+.025*cos(3.6*y+nx))
    const z = .98-.105*y-.92*ease((y-1.46)/2.12)+.046*sin(2.7*y+nx)
    const lip = (radius:number,depth:number):V => [x+nx*radius,y+ny*radius,z+depth]
    // Stand just ahead of the widest rib of the living tree, including
    // its buried flare. Neither a root nor the ground can pierce the back.
    const back = (bx:number,by:number):V => {
      const height = Math.max(0,sourceY(by))
      const width = bark*(1.19+.36*Math.exp(-.97*height))+.055
      return [bx,by,Math.max(-1.64+.15*cos(2.8*bx),Math.sqrt(Math.max(0,width*width-bx*bx))-d)]
    }
    const end = back(1.52*nx,blend(rows[0],1.89,f)+.84*ny)
    const turnIn = lip(.11,-.34)
    const cheek = between(turnIn,end,.5)
    cheek[0] += .22*nx
    cheek[1] += .14*ny
    const outer = lip(.31,-.09)
    const fold = between(boundary,outer,.6)
    fold[2] += .09*nx*nx
    return { back, end, row:[boundary,fold,outer,lip(.187,.044),lip(.085,.063),
      lip(.024,.012),lip(0,-.077),lip(.032,-.21),turnIn,cheek,between(cheek,end,.6),end] }
  }
  const cuts = Array.from({length:span+1},(_,j)=>arch(j))
  const profile = m.far ? [0,3,6,9,11] : !m.near ? [0,1,2,4,6,8,9,11]
    : [0,1,2,3,4,5,6,7,8,9,10,11]
  const lipStart = m.far ? 3 : 2, lipEnd = m.far ? 9 : 8
  const first = profile.indexOf(lipStart), last = profile.indexOf(lipEnd)
  m.grid(span,first,(i,j)=>face(cuts[span-i].row[profile[j]],0,j===first ? .36 : 1))

  // Unroll the healed lip like a strip of bark. Measure both ways on the
  // actual surface. Interpolating a trunk angle into the back wall's X
  // coordinate used to pack several whole tiles into a finger's width.
  const length = (a:V,b:V) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])
  const along = [0], across = [0]
  for (let i=1;i<=span;i++) along.push(along[i-1]+length(cuts[i-1].row[5],cuts[i].row[5]))
  const roll = cuts[sides].row
  for (let j=1;j<roll.length;j++) across.push(across[j-1]+length(roll[j-1],roll[j]))
  m.grid(span,last-first,(i,j)=>{
    const k = span-i, step = profile[first+j], p = cuts[k].row[step]
    const u = across[step]-across[lipStart], left = across[lipEnd]-across[step]
    const healed = ease(u/.2), burnt = 1-ease(left/.23)
    const rub = Math.exp(-((p[1]-1.65)**2)*2.3)*ease(u/.32)
    const tone = between([.44,.31,.24],[.92+.27*rub,.73,.64],healed)
    return m.point(p,between(tone,[.016,.025,.033],burnt),tint*(.54+.46*ease(p[1])),
      [20+.54*u,along[k]*.33])
  })
  yield

  // The short, cross-checked plates already in the atlas make the little
  // blocks of charcoal. Break only the UVs at each repeat, never the wood.
  function charred(cols:number,rows:number,position:(i:number,j:number)=>V) {
    const tile = m.count(4,3,2)
    for (let v=0;v<rows;v+=tile) for (let u=0;u<cols;u+=tile) {
      const w = Math.min(tile,cols-u), h = Math.min(tile,rows-v)
      m.grid(w,h,(i,j)=>{
        const p = position(u+i,v+j), [x,y,z] = p
        const rub = Math.exp(-5*(x-1.12)**2-9*(y-1.17)**2-4*(z+.59)**2)
        const ash = (.72+.15*grain(2*x+z+.4*y))*(.5+.5*ease(y))
        return m.point(p,[.016+.15*rub,.021+.049*rub,.026+.012*rub],ash,
          barkUV('fir',i/w,j/h))
      })
    }
  }
  charred(span,profile.length-1-last,(i,j)=>cuts[span-i].row[profile[last+j]])
  charred(arc,sides,(i,j)=>{
    const top = cuts[sides+i], f = (rows[j]-rows[0])/(rows[sides]-rows[0])
    return top.back(top.end[0],blend(rows[0],top.end[1],f))
  })
  yield
}

/** A broken burl that runs all the way into the right wall. Only the top
 * has been planed smooth. Growth rings, a stone, a moulted feather and
 * a dented hubcap catch the light just inside the split. */
function shelf(wood:Carving,m:Carving) {
  // A rounded swelling through the side wall, with a broad level break
  // across its crown. The top and bark share the same irregular outline.
  const n = m.count(26,16,8,20)
  const levels = [[.29,.23],[.41,.34],[.53,.49],[.63,.66],[.76,.83],[.87,.94],
    [.97,.995],[1.046,1.01],[1.097,.994],[1.127,.978],[1.14,.953]]
  const profile = m.far ? [0,6,10] : m.near ? [0,1,2,3,4,5,6,7,8,9,10] : [0,3,5,6,8,10]
  const knot = (a:number,k:number,f=1):V=>{
    const [y,width] = levels[k]
    const r = f*width*(1+.052*grain(a+.53*y)+.061*cos(3*a-.3)+.022*sin(6*a+3*y))
    const x = .928+.89*(1-width)+.966*r*sin(a)
    return [x,y+Math.min(.069,1.14-y)*grain(a+.7),-.48+.61*r*cos(a)]
  }
  for (let half=0;half<2;half++) {
    wood.grid(n/2,profile.length-1,(i,j)=>{
      const a = (half+i*2/n)*Math.PI, p = knot(a,profile[j])
      return wood.point(p,[1.37,.88,.72],(.49+.45*p[1])*(.83+.18*grain(a)),barkUV('redwood',i*2/n,.68+.31*j/(profile.length-1)))
    })
  }
  let burl: number[] | undefined
  for (const [f,c] of [[1,0x57331c],[.966,0xc9884e],[.87,0xb2763e],[.848,0x975b28],[.78,0xc0834c],[.53,0xde9f63]]) {
    if (!m.near && f!==1 && (m.far || f!==.78)) continue
    burl = m.ring(n,a=>m.point(knot(a,10,f),c,.97+.07*grain(a)),burl)
  }
  m.cap(burl!,m.point([.96,1.14,-.48],0xcd9555))
  m.markFind()
  if (m.far) {
    m.lump([.29,1.25,-.26],[.19,.12,.13],0xaba298,5,1)
    m.markFind()
    m.tri(m.point([.5,1.14,-.19],0xe2c395),m.point([.54,1.48,-.2],0xddab69),m.point([.76,1.76,-.3],0xfae6c8))
    m.markFind()
    const rim = m.ring(8,t=>m.point([1.05+.3*sin(t),1.44+.3*cos(t),-.35],0x81abc4))
    m.cap(rim,m.point([1.05,1.44,-.28],0xf4e0b7))
    m.markFind()
    m.lump([.29,1.24,-.26],[.13,.1,.1],0xb97e4c,4,1)
    m.markFind()
    return
  }
  // Round a tilted cobble through the quartz seam instead of joining
  // two flat cones. The lower pole beds a few millimetres into the grain.
  const cobble = m.count(18,10,5,14)
  const rings = [-1.32,-1.07,-.79,-.53,-.23,-.145,.016,.098,.38,.67,.93,1.16,1.37]
  const profileStone = m.near ? rings : [-1.07,-.53,-.145,.016,.098,.67,1.16]
  let stone: number[] | undefined
  for (const a of profileStone) {
    const quartz = a>=-.145 && a<=.016
    stone = m.ring(cobble,t=>{
      const r = cos(a)*(1+.032*cos(3*t+a))
      const x = r*sin(t), z = r*cos(t)
      return m.point([.29+.192*x,1.26+.115*sin(a)+.045*x-.009*z,-.26+.128*z],
        quartz ? 0xffefcf : 0x868486,.95+.21*sin(a)+.058*cos(t+3*a))
    },stone)
    if (a===profileStone[0]) m.cap(stone,m.point([.29,1.145,-.26],0x595458))
  }
  m.cap(stone!,m.point([.29,1.375,-.26],0xa3a19e),true)
  m.markFind()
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
  m.markFind()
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
  m.markFind()
  m.lump([.29,1.24,-.26],[.13,.1,.1],0xb97e4c,m.near?9:6,3)
  m.markFind()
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

/** Lay overlapping sword ferns lengthwise around the rim. They share the
 * forest's folded blade and leaflet mask. The needles in the centre are
 * pressed nearly to the ground. */
function nest(wood:Carving, finds:Carving, ground:Ground) {
  const h = wood.feet
  const bed = (a:number,r:number,lift:number):V => {
    const x = -.39+.94*r*sin(a), z = -.09+.62*r*cos(a)
    const y = ground(h.x+x*h.dz+z*h.dx,h.z-x*h.dx+z*h.dz)-h.y
    const rim = ease((r-.29)/.56)*(1-ease((r-.92)/.28))
    return [x,y+.042+lift+rim*(.175+.029*grain(a)),z]
  }
  if (!wood.far) {
    const leaves = wood.count(31,16,0,23), cuts = wood.count(6,4,0,5)
    for (let i=0;i<leaves;i++) {
      const start = i*2.4, radius = .66+.26*sin(i*4.2), curl = .93+.31*grain(i)
      finds.grid(2,cuts,(j,k)=>{
        const t = k/cuts, s = j-1
        const width = (.045+.147*Math.sqrt(sat(sin(Math.PI*t))))*s
        const r = radius+width+.13*cos(3.6*t+i)
        const lift = .035+.027*sin(t*Math.PI)-.017*Math.abs(s)+.022*grain(i)
        return finds.point(bed(start+curl*t,r,lift),i%5===0 ? 0x85873a : i%3 ? 0x80633b : 0x685026,
          .65+.35*t,[t,s],1)
      })
    }
  }
  const count = wood.count(52,25,10,39)
  for (let i=0;i<count;i++) {
    const a = 2.4*i, r = .54+.51*sin(i*5.67)
    const span = wood.far ? .52 : .23+.12*cos(i)
    spray(wood,bed(a,r,.018+.014*sin(4*i)),a+1.21,span,.091,.061,-.096,
      r>.6 ? [2.43,1.31,.51] : [2.98,1.13,.56],.13*sin(i))
  }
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

/** The bole, cut faces and bore all use the same two broken outlines.
 * Grain runs down the bole and across the annual rings at each break. */
function drum(wood:Carving,m:Carving,ground:Ground) {
  const p = m.feet
  const centre = (x:number) => ground(p.x+p.dz*x,p.z-p.dx*x)-p.y+.401
  const n = m.count(32,22,12,26)
  const split = (end:number) => end*1.36
  const radius = (a:number,end:number) => .516-.018*end+.006*cos(3*a)+.005*sin(5*a+1)
  const cut = (x:number,r:number,a:number):V => [x,centre(x)+r*cos(a),r*sin(a)]
  const count = m.count(5,3,2,4)
  for (let j=0;j<2;j++) {
    wood.grid(n/2,count,(i,k)=>{
      const u = i*2/n, v = k/count, a = Math.PI*(j+u)
      const x = blend(split(-1),split(1),v)
      const tint = barkTint(DEFAULT_REDWOOD_LOOK,a,.92+.36*grain(x),cos(3*x+a))
      const r = radius(a,2*v-1)+.012*sin(Math.PI*v)*cos(a+x)
      return wood.point(cut(x,r,a),tint,.84+.15*cos(a),barkUV('redwood',u,v))
    })
  }

  // The end grain has a broken outer bark collar, a band of sapwood and
  // the darker heart. Keep both walls thick even on the lightest model.
  const rings = [[0,0x4e2b19],[.028,0x784523],[.041,0xe3b477],[.068,0xe5b377],
    [.077,0x9f653b],[.086,0xe0a563],[.123,0xce8e53],[.131,0x975b38],[.143,0xd6955c],[.178,0xa96e43]]
  const bands = m.near ? rings : m.far ? [rings[0],rings[2],rings[9]]
    : [rings[0],rings[2],rings[3],rings[4],rings[6],rings[9]]
  for (const end of [-1,1]) {
    let row:number[] | undefined
    for (const [r,colour] of bands) {
      row = m.ring(n,t=>{
        const a = t*end
        return m.point(cut(split(end),radius(a,end)-r,a),colour,.93+.13*grain(a))
      },row)
    }
  }
  const bore = m.far ? [-1,0,1] : [-1,-.87,-.52,.52,.87,1]
  m.grid(n,bore.length-1,(i,k)=>{
    const a = -tau*i/n, t = bore[k]
    const r = radius(a,t)-.178-.033*(1-t*t)
    return m.point(cut(blend(split(-1),split(1),(t+1)/2),r,a),
      Math.abs(t)===1 ? 0x694024 : Math.abs(t)>.8 ? 0x311a12 : 0x100c0b,.82+.13*grain(a))
  })
  if (m.far) return
  // A handful of longitudinal fibre bundles torn apart together. Their
  // broken tips have real thickness, even when seen along the log.
  for (const [a,length,width] of [[-.86,.17,.031],[-.68,.22,.026],[1.52,.14,.028]]) {
    const x = split(1), r = radius(a,1)-.065
    const path = (t:number) => cut(x+t*length,r+.036*t*t,a+.022*t)
    m.branch([path(-.25),path(.48),path(1)],width,width*.46,0xb97a45,m.near?6:4)
    if (m.near) m.branch([path(.23),cut(x+length*.72,r+.041,a+.06),cut(x+length*1.16,r+.069,a+.068)],
      width*.38,.006,0xddad78,4)
  }

  // Worn through to the sapwood on the side that faces his hand.
  const worn = (a:number,r:number) => {
    const x = .18+.28*r*sin(a), angle = -.66+.32*r*cos(a)
    return cut(x,radius(angle,x/1.36)+.019-.022*r**6,angle)
  }
  let patch:number[] | undefined
  for (const [r,tone] of [[1.04,0x92522b],[.93,0xc28546],[.74,0xdca864]]) {
    patch = m.ring(m.near?13:8,a=>m.point(worn(a,r+.067*grain(a)),tone,.91+.08*cos(4*a)),patch)
  }
  m.cap(patch!,m.point(worn(0,0),0xe5bd81))
}

export function* carveHome(site:BigfootHomeSite,ground:Ground,level:HomeLevel,look:number,phone=false) {
  const { hollow:h, log, plants } = site
  const wood = new Carving(log,h ?? log,level,phone)
  const m = wood.far ? wood : new Carving(log,h ?? log,level,phone)
  if (h) {
    yield* hollow(wood,h,groundTones(look).soil,ground)
    shelf(wood,m)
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
  const pollen=m.countPoints
  if (site.shore && !m.far) {
    m.feet=log
    const {x,y,z}=site.shore
    const water:V=[(x-log.x)*log.dz-(z-log.z)*log.dx,y-log.y,(x-log.x)*log.dx+(z-log.z)*log.dz]
    for(let i=0;i<grains;i++) {
      const c=i%3 ? 0xffda57 : 0xffee9c
      m.tri(m.point(water,c,1.7),m.point(water,c,1.45),m.point(water,c,1.15))
    }
  }
  const body = wood.geometry()
  yield
  const finds=wood.far ? undefined : m.geometry()
  if (finds && site.shore) {
    const normal=finds.getAttribute('normal')
    for(let i=pollen;i<normal.count;i++) normal.setXYZ(i,0,1,0)
  }
  return { body,pollen, ranges:m.finds, finds }
}
