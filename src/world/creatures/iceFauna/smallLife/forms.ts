/** The study profiles are in centimetres. The root gives each swimmer its own length in metres. */
import * as T from 'three/webgpu'
import { drain, type SliceStep } from '../../../../core/sliced'
import { grip, strand, type Hold, type Link } from '../../worldFauna/skin'

export type Species = 'angel' | 'cod'
const { sin, cos, sqrt, abs, PI, min, max, pow } = Math
const tau = 2 * PI
const clamp = (x: number) => max(0, min(x, 1))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const sq = (x: number) => x*x
const smooth = (a: number, b: number, t: number) => {
  const x = clamp((t-a)/(b-a))
  return x*x*(3-2*x)
}

function ramp(points: number[][], t: number){
  let i=0;while(i<points.length-2&&points[i+1][0]<t)i++
  const a=points[i],b=points[i+1],lo=points[max(0,i-1)],hi=points[min(points.length-1,i+2)]
  const span=b[0]-a[0],u=clamp((t-a[0])/span)
  return a.slice(1).map((n,j)=>{
    ++j
    const m0=(b[j]-lo[j])*span/(b[0]-lo[0]),m1=(hi[j]-n)*span/(hi[0]-a[0])
    return mix(n,b[j],u*u*(3-2*u))+u*(1-u)*(m0*(1-u)-m1*u)
  })
}

function surfaceData() {
  return { pos: [] as number[], color: [] as number[], uv: [] as number[], ids: [] as number[],
    ws: [] as number[], indices: [] as number[] }
}
type Surface = ReturnType<typeof surfaceData>

function geometry(g: Surface) {
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(g.pos, 3))
  geo.setAttribute('color', new T.Float32BufferAttribute(g.color, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(g.uv, 2))
  geo.setAttribute('skinIndex', new T.Uint16BufferAttribute(g.ids, 4))
  geo.setAttribute('skinWeight', new T.Float32BufferAttribute(g.ws, 4))
  geo.setIndex(g.indices)
  geo.computeVertexNormals()
  return geo
}

// The first channel marks the angel's organ or the cod's pigmented back.
// The second sets the sheen or transparency.
// The eye ring is a row of its own even when the whole eye is eight points round.
function pigment(g: Surface, part: number, u: number, q: number, x: number, y: number) {
  const paint = (r: number, green: number, b: number, amount: number, light = 0) => {
    g.color.push(r, green, b)
    g.uv.push(light, amount)
  }
  if (part === 3) return paint(.96, .26 + .07*sin(4*x + y), .048, .51, 1)
  if (part === 4) return paint(.86, .19, .085, .59)
  if (part < 10) {
    const tip = part === 1 ? smooth(-6.6,-8,y) : 0
    const alpha = part === 5 ? .29 : part === 2 ? .12 + .14*smooth(.86,1,u) : .105
    return paint(.33 + .53*tip, .70 - .55*tip, .88 - .77*tip, alpha + .39*tip)
  }
  if (part === 15) {
    const ring = u > .06 && u < .45 ? .39 : 0
    return paint(.002+ring,.007+ring,.013+ring,.15)
  }
  if (part === 16) return paint(.85,.96,1,.11)
  if (part === 17) return paint(.007,.012,.017,.4)
  if (part === 18) return paint(.4,.52,.54,.55)
  if (part === 10 || part === 14) {
    const up = part === 10 ? cos(q*tau) : mix(-.82,.74,u)
    const back = smooth(.04,.67,up), belly = smooth(-.28,-.87,up)
    const olive = .5+.5*cos(x*.74+y*.62)
    const gill = part === 14 ? .035*(1-smooth(0,.24,q)) : 0
    const red = mix(.14,.059,back) + .127*belly
    const green = mix(.17,.042+.023*olive,back) + .075*belly
    const blue = mix(.184,.065-.036*olive,back) + .013*belly
    return paint(red-gill, green-gill, blue-gill, .26+.24*back+.16*belly, back)
  }
  const ray = .066 + .038*q + .048*sq(cos(u*PI*7))
  paint(ray*.87,ray,ray*.96,.48)
}

/** One rig per animal, built in short slices so the fine moulds stay under 4 ms (#1512). */
export function* polarFormSteps(kind: Species, level?: number): Generator<SliceStep, {
  root: T.Group
  bones: T.Bone[]
  pose: (phase: number, turn: number) => void
  parts: T.BufferGeometry[]
}> {
  const root = new T.Group(), bones: T.Bone[] = []
  const dry = surfaceData(), wet = surfaceData()
  const l = level ?? 2
  const D = (a: number, b: number, c = 0) => l === 0 ? a : l === 1 ? b : c
  const v = (x: number, y: number, z: number) => new T.Vector3(x,y,z)
  const joint = (parent: T.Object3D, name: string, x = 0, y = 0, z = 0) => {
    const b = new T.Bone()
    b.name = name
    b.position.set(x,y,z)
    parent.add(b)
    bones.push(b)
    return b
  }
  const link = (bone: T.Bone, at: T.Vector3Tuple, way: T.Vector3Tuple, soft: number): Link =>
    ({bone, at:v(...at), way:v(...way), soft})
  function* finish(pose: (phase: number, turn: number) => void) {
    root.updateMatrixWorld(true)
    const parts: T.BufferGeometry[] = []
    for (const g of [dry,wet]) if (g.pos.length) {
      if (level !== undefined) yield
      parts.push(geometry(g))
    }
    return { root, bones, pose, parts }
  }
  function* surface(g: Surface, hold: Hold, id: number, rings: number, sides: number,
    point: (u: number, t: number) => number[], open = false, flip = false): Generator<SliceStep, void> {
    if (level === undefined) return
    const width = sides + (open ? 1 : 0), off = g.pos.length / 3
    const at = new T.Vector3(), shares = new Map<T.Object3D, number>()
    // Body rings climb the vertical axis. Wing rings travel sideways.
    if (id !== 2 && id < 10) flip = !flip
    for (let i = 0; i <= rings; i++) {
      for (let j = 0; j < width; j++) {
        const u = i / rings, q = j / sides
        const p = point(u, open ? q : q*tau)
        g.pos.push(...p)
        pigment(g,id,u,q,p[0],p[1])
        shares.clear()
        hold.weigh(at.fromArray(p), 1, shares)
        grip(shares,bones,g.ids,g.ws)
        if (i && j < sides) {
          const a = off+(i-1)*width+j, b = off+(i-1)*width+(j+1)%width, c = a+width, d = b+width
          if (flip) g.indices.push(a,c,b,b,c,d)
          else g.indices.push(a,b,c,b,d,c)
        }
      }
      if (l === 0 && i > 0 && i % 6 === 0) yield
    }
    if (rings >= 8) yield
  }
  function* oval(g: Surface, h: Hold, id: number, x: number, y: number, z: number,
    rx: number, ry: number, rz: number, n: number, s: number): Generator<SliceStep, void> {
    yield* surface(g,h,id,n,s,(u,t) => {
      const a = PI*(u-.5), k = max(.012,cos(a))
      return [x+k*rx*cos(t), y+ry*sin(a), z+k*rz*sin(t)]
    },false,true)
  }
  function* tube(g: Surface, h: Hold, id: number, points: (u: number) => number[], n: number, s: number, r: number): Generator<SliceStep, void> {
    yield* surface(g,h,id,n,s,(u,t) => {
      const centre = new T.Vector3().fromArray(points(u))
      const along = new T.Vector3().fromArray(points(min(1,u+.002))).sub(new T.Vector3().fromArray(points(max(0,u-.002)))).normalize()
      const X = v(0,0,1).cross(along).normalize(), Y = X.clone().cross(along)
      const rad = r*(.07+.93*pow(sin(PI*u),.45))
      return centre.addScaledVector(X,rad*cos(t)).addScaledVector(Y,rad*sin(t)).toArray()
    })
  }

  const base=joint(root,'Mantle')
  if(kind==='angel'){
    const head=joint(base,'Head',0,3.6,0),abd=joint(base,'Trunk',0,-.45,0),tip=joint(abd,'Keel',0,-3.9,0)
    const skin=strand(root,head,[link(base,[0,3.6,0],[0,-1,0],1.25),link(abd,[0,-.45,0],[0,-1,0],2),link(tip,[0,-4.35,0],[0,-1,0],2.25)])
    const line=[[-8.4,.017,.018,-.50],[-7.6,.41,.25,-.34],[-6.1,1.09,.46,-.28],[-4.1,1.72,.87,-.14],[-1.4,2.06,1.23,0],[.15,2.12,1.47,.08],[1.8,1.92,1.54,.02],[3.45,1.39,1.15,.12],[4.24,1.39,1.1,.24],[5.35,1.78,1.53,.27],[6.46,1.58,1.32,.22],[7.04,.98,.84,.2],[7.28,.02,.015,.15]]
    yield* surface(wet,skin,1,D(34,19,13),D(20,11,8),(u,a)=>{
      const y=mix(-8.4,7.28,sin(u*1.57)),[rx,rz,z]=ramp(line,y)
      const rib=.019*cos(8*a)*smooth(3,-1,y)
      return [cos(a)*rx*(1+rib),y,z+sin(a)*rz*(1+rib)]
    })
    // Peach buccal tissue and one small amber visceral mass. Only the latter emits.
    yield* surface(dry,skin,3,D(13,7,5),D(13,8,6),(u,a)=>{
      const h=sin(PI*(u-.5)),r=max(.01,cos(PI*(u-.5)))*(.87-.16*h)*(1+.07*cos(3*a+h))
      return [.13*sin(4*h)+r*1.09*cos(a),1.54+1.61*h+.15*sin(a*2+.1)*r,.17+.075*cos(3*a)*r+.80*r*sin(a)]
    })
    yield* surface(dry,skin,4,D(14,7,5),D(12,8,5),(u,t)=>{
      const r=max(.02,pow(sin(PI*u),.50))*(.16+.95*smooth(.45,.78,u))
      return [r*cos(t)+.18*sin(6.2*u),2.34+4.37*u,.16+.77*r*sin(t)]
    })
    const wings: {s:number;arm:T.Bone;blade:T.Bone;edge:T.Bone}[]=[]
    for(const s of [-1,1]){
      yield* surface(wet,skin,5,D(8,4,3),D(10,6,5),(u,t)=>{
        const r=(.48-.27*u)*sqrt(1-pow(u,4))+.018
        return [s*(.87+.35*u+.07*sin(PI*u))+r*cos(t),6.45+1.97*u,.46+.27*u+r*sin(t)]
      })
      const arm=joint(base,'Wing root',s*1.27,2.72,0)
      const blade=joint(arm,'Wing blade',s*2.43,.22,0)
      const edge=joint(blade,'Wing margin',s*2.35,.1,0)
      const wing=strand(root,skin,[link(arm,[s*1.62,0,0],[s,0,0],.79),link(blade,[s*3.70,0,0],[s,0,0],1.34),link(edge,[s*6.05,0,0],[s,0,0],1.48)])
      wings.push({s,arm,blade,edge})
      yield* surface(wet,wing,2,D(20,10,7),D(14,8,5),(f,t)=>{
        const u=sin(f*1.568)
        const end=sqrt(max(.0001,1-pow(u,5))),span=(1.06+1.34*sin(PI*.82*u))*end
        const chord=cos(t),x=1.18+6.56*u-.46*chord*end*sin(PI*u)
        const y=2.6+1.36*u-1.35*u*u+span*chord
        const z=.47*sin(u*PI*1.3)+sin(t)*(.44-.35*u)*end+.25*chord*chord*end+.11*chord*u*end+.028*sin(4*t)*u*end
        return [s*x,y,z]
      },false,s<0)
      if(l!==2) yield* surface(wet,skin,6,D(8,4),D(8,5),(u,t)=>[s*(1.5+.77*sin(u*2.46))+.25*cos(t)*sin(PI*u),2.25-3*u,.16+.57*sin(t)*sin(u*PI)])
    }
    return yield* finish(p=>{
      head.rotation.set(.09*sin(p-.65),.08*cos(p),.07*sin(p))
      abd.rotation.set(.10*sin(p-.8),0,.075*cos(p-1))
      tip.rotation.set(.21*sin(p-1.4),.03,.14*cos(p-1.4))
      for(const {s,arm,blade,edge} of wings){
        arm.rotation.set(.25*cos(p-.38),-s*.82*sin(p),s*.18*cos(p))
        blade.rotation.set(.22*cos(p-.8),-s*.45*sin(p-.62),s*.17*cos(p-.65))
        edge.rotation.set(.18*cos(p-1.1),-s*.42*sin(p-1.13),s*.15*cos(p-.99))
      }
    })
  } else {
    base.name='Shoulder'
    const head=joint(base,'Skull',7.55,0,0), spine=joint(base,'Spine',2.6,0,0),waist=joint(spine,'Waist',-5.55,0,0)
    const tail=joint(waist,'Peduncle',-4.65,.18,0),fork=joint(tail,'Tail rays',-2.36,0,0)
    const skin=strand(root,head,[link(base,[7.55,0,0],[-1,0,0],1.8),link(spine,[2.6,0,0],[-1,0,0],3.1),link(waist,[-2.95,0,0],[-1,0,0],2.65),link(tail,[-7.6,0,0],[-1,0,0],2.27),link(fork,[-9.96,0,0],[-1,0,0],1.24)])
    const line=[[-10.91,.035,.012,.05],[-10.2,.59,.20,.09],[-8.85,.64,.29,.09],[-6.8,.94,.45,.08],[-4.6,1.24,.74,.11],[-1.1,1.80,1.08,.08],[2.9,2.34,1.48,.03],[6.3,2.46,1.65,0],[8.56,2.36,1.5,.03],[10.33,2,1.3,.025],[11.9,1.54,1.03,-.06],[13.06,.94,.73,-.08],[13.71,.47,.44,-.22],[13.89,.08,.05,-.3]]
    const shape=(x:number,c:number,h:number)=>{const [a,b,m]=ramp(line,x);return [x,m+c*a,h*b*(1-.1*c)]}
    yield* surface(dry,skin,10,D(32,17,12),D(18,11,8),(u,t)=>shape(-10.91+24.8*(1-cos(PI*u))/2,cos(t),sin(t)))
    // Three dorsal and two ventral sails. Arc along the back, softer at the trailing rays.
    for(const [x0,x1,H,sgn] of [[5.65,2.01,1.98,1],[1.02,-2.37,1.49,1],[-3.78,-7.12,1.12,1],[.92,-2.65,1.10,-1],[-4.13,-7.04,.92,-1]]){
      yield* surface(dry,skin,11,D(9,5,4),D(3,2,1),(u,q)=>{
        const x=mix(x0,x1,u)-(.46+.38*u)*q*H*.74,[a,b,y]=ramp(line,x)
        const arc=pow(max(.02,sin(PI*u)),.60)*(1.33-.78*u)
        return [x,y+sgn*(a-.24+(.105+arc*H)*q),.097*sin(q*PI)*sin(PI*u)]
      },true)
    }
    yield* surface(dry,skin,12,D(18,10,6),D(4,2,2),(u,q)=>{
      const b=sin(PI*(u-.5))
      return [-9.75-q*(2.78+1.52*pow(abs(b),1.88)-.52*pow(abs(b),20)),.07+b*(.43+2.24*q-.36*pow(abs(b),18)*q),.18*(1-b*b)*q]
    },true)
    const fins: {b:T.Bone;s:number}[]=[]
    for(const s of [-1,1]){
      const b=joint(base,'Pectoral',6.56,-.37,s*1.33)
      fins.push({b,s})
      const fin=strand(root,skin,[link(b,[6.43,-.37,s*1.33],[-.5,.03,s],.87)])
      yield* surface(dry,fin,13,D(10,5,3),D(4,2,2),(u,q)=>{
        const reach=pow(max(.001,sin(PI*u)),.57)
        return [6.92-q*(.77+reach*2.76),-.71+u*1.02-q*(1.52-1.68*u),s*(1.17+q*(.68+reach*1.11)+.34*sin(PI*q))]
      },true)
      yield* surface(dry,skin,13,D(6,4,3),D(3,2,1),(u,q)=>[8.05-q*(1.48+1.56*sin(PI*u)),-1.54-q*(.88+.48*u),s*(.52+.3*u+.61*q)],true)
      // The gill cover rolls into a shallow arc beside the eye.
      if(l<2) yield* surface(dry,skin,14,D(15,7),D(4,2),(u,q)=>{
        const x=7.44+1.9*sq(2*u-1)+1.78*q+.33*(u-.5)
        const c=mix(-.82,.74,u)
        const a=shape(x,c,s*sqrt(1-c*c))
        a[2]+=s*(.115*(1-q)*sin(PI*u)-.035*q)
        return a
      },true)
      const R=l===2?.64:.61
      // A convex cornea with the iris and pupil cut as concentric rings.
      yield* surface(dry,skin,15,D(7,4,3),D(20,12,8),(u,t)=>{
        const r=R*(1-.992*u)
        return [10.73+cos(t)*r,.53+sin(t)*r,s*(1.17+.24*(1-sq(r/R))-.26*cos(t)*r-.15*sin(t)*r)]
      })
      if(l<2){
        yield* oval(dry,skin,16,10.90,.72,s*1.335,.105,.094,.073,D(4,3),D(7,4))
        yield* tube(dry,skin,17,u=>{
          const x=13.89-2.13*u, [a,b,m]=ramp(line,x), y=-.31-.18*sin(PI*.83*u)+.18*u
          return [x,y,s*(b*sqrt(clamp(1-sq((y-m)/a)))+.037)*smooth(-.05,.03,u)]
        },D(13,5),D(5,3),.038)
      }
    }
    if(l<2) yield* tube(dry,skin,17,u=>[13.90-.034*sq(2*u-1),-.305,.31*(2*u-1)],D(7,4),D(5,3),.043)
    if(l<2) yield* tube(dry,skin,18,u=>[12.47-.48*u*u,-1.18-.98*u,.06*sin(4*u)],D(7,4),D(6,4),.069)
    return yield* finish((p,turn=0)=>{
      head.rotation.y=-.058*sin(p+.5)-.16*turn
      spine.rotation.y=.112*sin(p-.3)+turn*.24
      waist.rotation.y=.189*sin(p-1.25)+turn*.34
      tail.rotation.y=.273*sin(p-2.01)+turn*.4
      fork.rotation.y=.33*sin(p-2.89)+turn*.1
      for(const {b,s} of fins){b.rotation.y=s*.19*cos(p);b.rotation.x=s*.27*sin(p+.64)}
    })
  }
}

/** One rig per animal. Only the three moulds of each species need vertices. */
export function polarForm(kind: Species, level?: number) {
  return drain(polarFormSteps(kind, level))
}

export type PolarRig = ReturnType<typeof polarForm>
