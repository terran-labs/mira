import * as T from 'three/webgpu'
import {
  color as pigment, float, Fn, fwidth, If, materialColor, materialNormal, materialRoughness,
  max, min, mix as blend, normalViewGeometry, smoothstep, uv, vec3, vertexColor,
} from 'three/tsl'
import type { SliceStep } from '../../../core/sliced'
import type { FreshwaterLook } from './freshwater'
import { fixed, strand, growFrom, type Link } from './skin'
import { color, joint, materials, mix, sides, smooth, Sculpt, type Coat, type Socket } from './sculpt'

const V = T.Vector3

type Drive = (clock: number, look: FreshwaterLook) => void
function link(bone: T.Object3D, at: number[], way: number[], soft: number): Link {
  return { bone, at: new V().fromArray(at), way: new V().fromArray(way), soft }
}

function span(t: number, start: number, high: number, low: number, end: number) {
  return smooth(t, start, high) * (1 - smooth(t, low, end))
}

const up: [number, number, number] = [0, 1, 0]

/** Inlay small pale marks in the feather rows. Each corner follows the three weights of
 * the triangle beneath it, including where the wrist folds. No texture or extra draw. */
function mantleChecks(surface: T.BufferGeometry, level: number) {
  const { position, normal, uv } = surface.attributes
  const marks: number[] = []
  const index = surface.index!.array
  for (let f = 0; f < index.length - 5; f += 3) {
    const a = index[f], b = index[f+1], c = index[f+2], d = index[f+5]
    if (a !== index[f+3] || c !== index[f+4] || b !== a + 1 || c !== d + 1) continue
    f += 3
    const x = (position.getX(a) + position.getX(c)) * .5
    const y = (position.getY(a) + position.getY(c)) * .5
    const z = (position.getZ(a) + position.getZ(c)) * .5
    if (x < -.299 || x > .128 || y < .096 || Math.abs(z) < .022) continue
    const slope = (normal.getY(a) + normal.getY(c)) * .5
    if (slope < -.08 || z * (normal.getZ(a) + normal.getZ(c)) < -.084) continue
    const size = .22 + .49 * smooth(x, -.278, -.05) * (1 - smooth(x, .065, .144)) * smooth(slope, -.16, .58)
    marks.push(a, b, c, d, level === 2 ? .36 * size : level ? .76 * size : size)
  }
  const add = marks.length * 4 / 5
  if (!add) return
  for (const [key, attr] of Object.entries(surface.attributes)) {
    const a = new T.BufferAttribute(key === 'skinIndex' ? new Uint16Array((attr.count + add) * attr.itemSize)
      : new Float32Array((attr.count + add) * attr.itemSize), attr.itemSize)
    a.array.set(attr.array)
    surface.setAttribute(key, a)
  }
  const v = surface.attributes, faces = Array.from(index)
  const p = new V(), n = new V(), corner = new V()
  for (let f = 0, i = position.count; f < marks.length; f += 5, i += 4) {
    const a = marks[f], c = marks[f+2], size = marks[f+4], h = (1 - size) * .5
    for (let k = 0; k < 4; k++) {
      const b = marks[f+k], j = i+k
      n.fromBufferAttribute(normal,b)
      p.fromBufferAttribute(position,b).multiplyScalar(size)
        .addScaledVector(corner.fromBufferAttribute(position,a),h)
        .addScaledVector(corner.fromBufferAttribute(position,c),h).addScaledVector(n,.00055)
      v.position.setXYZ(j,p.x,p.y,p.z)
      v.normal.setXYZ(j,n.x,n.y,n.z)
      v.uv.setXY(j,uv.getX(b),uv.getY(b))
      v.color.setXYZ(j, 1.05, 1.06, .95)
      growFrom(v.skinIndex as T.BufferAttribute, v.skinWeight as T.BufferAttribute, [a,b,c], [h,size,h], j, 1)
    }
    faces.push(i,i+1,i+2,i,i+2,i+3)
  }
  surface.setIndex(faces)
}


const coal = color(0x101920), green = color(0x143633), milk = color(0xf1efdb)

/** The black throat continues into the flanks. The turn to reach the back is shared by
 * three cervical joints before the bill tilts down to draw a feather through it. */
export function* divingLoonSteps(ctx: Coat, root: T.Group): Generator<SliceStep, Drive> {
  const keel = joint(root, 'Breast')
  const base = joint(keel, 'Lower neck', .198,.142)
  const mid = joint(base, 'Collar', .004,.067)
  const nape = joint(mid, 'Nape', .006,.064)
  const skull = joint(nape, 'Crown', .036,.042)
  const tilt = joint(skull, 'Bill')
  const throat: Socket = {at:new V(.193,.16,0), way:new V(.38,1,0), along:.074, across:.067}
  const sockets = sides.map(s => ({at:new V(-.195,.017,s*.074), way:new V(-.48,-.82,s*.62), along:.047, across:.035}))
  const body = new Sculpt(ctx, root, 'Loon plumage', false, strand(root,keel,[
    link(base,[.193,.17,0],[.46,1,0],.057),
  ]))
  body.loft([
    [-.362,.087,0,.005,.022],[-.304,.085,0,.023,.06],[-.231,.078,0,.055,.082],
    [-.16,.076,0,.078,.103],[-.05,.075,0,.096,.117],[.048,.076,0,.098,.12],
    [.126,.08,0,.093,.115],[.184,.088,0,.084,.097],[.238,.098,0,.067,.076],
    [.273,.099,0,.048,.055],[.292,.099,0,.008,.019],
  ],(p,top) => {
    const bib = smooth(p.x + .45 * Math.abs(p.z),.16,.244)
    return mix(coal, milk, Math.max(1-smooth(top,-.63,-.12),bib))
  }, {rings:17,nearRings:20,steps:2,farRings:9,fixedUp:up,sockets:[throat,...sockets]})
  yield
  const neck = strand(root,keel,[
    link(base,[.19,.151,0],[.2,1,0],.044), link(mid,[.20,.208,0],[0,1,0],.046),
    link(nape,[.211,.264,0],[.24,1,0],.045), link(skull,[.245,.306,0],[.67,1,0],.047),
  ])
  body.over(neck)
  yield* body.limbSteps(throat,[
    [.202,.168,0,.069,.074],[.201,.19,0,.066,.068],[.2,.211,0,.063,.063],
    [.199,.232,0,.061,.061],[.201,.24,0,.06,.06],[.204,.263,0,.059,.058],
    [.207,.27,0,.06,.058],[.214,.29,0,.063,.058],[.226,.312,0,.064,.059],
    [.252,.333,0,.065,.059],[.282,.341,0,.062,.056],[.31,.342,0,.052,.05],
    [.33,.339,0,.039,.038],[.345,.335,0,.03,.029],[.353,.335,0,.016,.021],
  ],(p,top,side,t)=>{
    const throatColor=mix(coal,green,.62*smooth(t,.04,.33)*(1-smooth(t,.33,.67)))
    const white=smooth(p.x,.136,.243)*(1-smooth(t,.015,.132))
    const collar=span(t,.214,.289,.35,.425)*smooth(Math.abs(side),.04,.4)
    return mix(throatColor,milk,Math.max(white,collar*.16))
  },{rings:18,nearRings:ctx.mobile ? 22 : 27,farRings:10,steps:3})
  yield
  // Narrow, slightly slanted white bars at the sides of the neck.
  const stripes = ctx.mobile ? 10 : 13
  for(const s of sides) {
    for (let i=0; i<stripes; i++) {
      const a = -1.17+i*2.22/(stripes-1), dx = Math.sin(a), dz = Math.cos(a)*s
      const bar = (y:number, r:number, width:number) => [.203+dx*r+(y-.25)*.12,y-.004*dx,r*dz,width]
      const len=.011+.007*(1-dx)*.5
      body.loft([bar(.251-len,.06,.0027),bar(.251,.06,.0037),bar(.251+len,.059,.0026)],milk,
        {rings:5,steps:1,near:true})
    }
    yield
  }
  const face = new Sculpt(ctx, root, 'Loon eyes and bill', true, fixed(root,skull))
  for (const s of sides) {
    face.oval([.306,.349,.049*s],[.0125,.012,.005],0x721b1d,0,9)
    face.oval([.307,.349,.052*s],[.0098,.0092,.0052],0xcd392b,0,8)
    face.oval([.309,.349,.055*s],[.0064,.006,.0039],0x150c0b,0,7)
    face.oval([.311,.352,.058*s],[.0019,.0019,.0014],0xfff2d1,0,5,'only')
  }
  const bill=color(0x556675), web=color(0x657265)
  face.over(fixed(root,tilt))
  face.loft([[.313,.34,0,.035,.032],[.34,.338,0,.028,.03],[.375,.335,0,.021,.023],
    [.447,.337,0,.011,.013],[.5,.34,0,.0009,.001]],
    (_,top)=>mix(coal,bill,smooth(top,.36,.98)*.54),{rings:10,fixedUp:up,farRings:6})
  yield* face.finishSteps()
  const legs = sides.map((s,i) => {
    const leg = joint(keel,'Hock',-.191,.021,s*.073)
    const foot = joint(leg,'Paddle',-.057,-.06,s*.031)
    body.over(strand(root,keel,[
      link(leg,[-.195,.015,.078*s],[-1,-1,s],.034),link(foot,[-.251,-.04,.103*s],[-1,-1,0],.025),
    ]))
    body.limb(sockets[i],[
      [-.21,.002,s*.083,.028,.024],[-.23,-.021,s*.094,.019,.018],
      [-.251,-.041,s*.105,.013,.013],[-.274,-.055,s*.107,.01,.028],
      [-.311,-.073,s*.11,.006,.045],[-.328,-.081,s*.112,.003,.047],
    ],(p,top,side,t)=>mix(coal,web,.69*smooth(t,.18,.87)),{rings:8,steps:1,farRings:6})
    return {leg,foot,s}
  })
  yield* body.finishSteps()

  const lining = color(0xe2e3da), slateWing = color(0x324146)
  const wings = sides.map(s=>{
    const shoulder=joint(keel,'Shoulder',.113,.134,.097*s)
    const elbow=joint(shoulder,'Elbow',-.157,.012,.016*s)
    const wrist=joint(elbow,'Flight feathers',-.13,-.012,-.018*s)
    const hold=strand(root,keel,[
      link(shoulder,[.133,.142,.09*s],[-1,0,.36*s],.054),
      link(elbow,[-.044,.146,.113*s],[-1,0,.1*s],.08),
      link(wrist,[-.174,.134,.095*s],[-1,0,-.1*s],.071),
    ])
    const fan = joint(wrist, 'Primaries', -.062, -.012, -.022*s)
    return {s,shoulder,elbow,wrist,fan,hold}
  })
  for (const {s,hold,fan,elbow} of wings) {
    const wing=new Sculpt(ctx,root,'Checked mantle',false,hold)
    wing.loft([
      [-.325,.098,s*.047,.002,.012],[-.314,.106,s*.05,.008,.026],
      [-.299,.114,s*.058,.014,.041],[-.267,.12,s*.066,.019,.054],
      [-.232,.13,s*.072,.024,.065],[-.197,.133,s*.078,.028,.074],
      [-.164,.138,s*.084,.035,.079],[-.133,.14,s*.086,.041,.084],
      [-.101,.141,s*.087,.046,.086],[-.066,.142,s*.087,.049,.087],
      [-.032,.142,s*.087,.05,.086],[0,.14,s*.088,.048,.083],
      [.033,.137,s*.092,.046,.077],[.065,.132,s*.095,.044,.068],
      [.098,.128,s*.099,.038,.058],[.126,.125,s*.102,.029,.043],
      [.151,.119,s*.1,.018,.026],[.163,.116,s*.1,.004,.008],
    ],(p,top)=>{
      p.z *= .95
      p.y -= .006
      return mix(mix(coal,slateWing,.24 + top*.24),lining,1-smooth(top,-.82,-.18))
    },
    {rings:14,nearRings:20,steps:1,fixedUp:up,farRings:7})
    yield* wing.finishSteps(false,mantleChecks)
    // The vanes overlap on the back. As the wrist opens the tips spread
    // and the row on the forearm fans out from under the coverts.
    const vanes = new Sculpt(ctx,root,'Flight feathers',false,fixed(root,fan))
    const vane = (_p:T.Vector3, top:number, edge:number, u:number) =>
      mix(lining,slateWing,smooth(top,-.66,.14)).multiplyScalar(1-.37*Math.abs(edge)-.24*u)
    const tips = ctx.mobile ? 5 : 7
    for (let i=0; i<tips; i++) {
      const f=i/(tips-1), z=s*(.03+.081*f), length=.106+.048*Math.sin(2.35*f)
      vanes.loft([
        [-.227,.122,z,.006,.013],[-.27,.109,z,.005,.014],
        [-.227-length*.87,.099,z-.017*s,.003,.009],[-.227-length,.096,z-.02*s,.001,.0018],
      ],vane,{rings:5,steps:1,fixedUp:up,near:i===0||i===tips-1 ? false : i===Math.floor(tips/2) ? true : 'only'})
    }
    vanes.over(fixed(root,elbow))
    const count = ctx.mobile ? 5 : 8
    for (let i=0; i<count; i++) {
      const x=.051-.217*i/(count-1)
      vanes.loft([
        [x,.128,.075*s,.007,.021],[x-.018,.126,.033*s,.006,.021],
        [x-.035,.122,.008*s,.004,.017],[x-.041,.118,-.008*s,.001,.009],
      ],vane,{rings:5,steps:1,fixedUp:up,near:'only'})
    }
    yield* vanes.finishSteps()
  }
  return (t, look) => {
    const k = ((t % 76) + 76) % 76
    const { submerged: dive, play: peer }=look
    const preen=span(k,3,4.9,7.4,9.6)*(1-dive)
    const lift=span(k,45,46.22,47.48,48.87)*(1-dive)
    const open=span(k,45.88,46.44,47.19,47.87)*(1-dive)
    const beat=span(k,46.48,46.96,47.05,47.5)
    const rest=(1-dive)*(1-preen)*(1-peer)*(1-lift)
    const turn=rest*(.21*Math.sin(.62*t)+look.turn*(.37+.14*look.curiosity))
    const reach=preen*(.92+.08*Math.sin(7*t))
    keel.position.y=.101*lift
    keel.rotation.z=.78*lift
    base.rotation.set(.10*preen,turn*.21-.48*preen,-.42*dive-.22*peer+.29*preen-.22*lift,'YXZ')
    mid.rotation.set(.10*preen,turn*.28-.72*preen,-.47*dive-.47*peer-.26*preen-.24*lift,'YXZ')
    nape.rotation.set(0,turn*.26-.78*preen,-.28*dive-.49*peer-.06*reach-.18*lift,'YXZ')
    skull.rotation.set(0,turn*.25-.97*preen,1.17*dive-.23*peer-.15*reach-.02*lift+.04*Math.sin(1.3*t)*rest,'YXZ')
    tilt.rotation.z=-.023*reach
    for(const {s,shoulder,elbow,wrist,fan} of wings) {
      shoulder.rotation.set(-s*(.74-1.32*beat)*open,s*1.25*open,0,'XYZ')
      shoulder.scale.y=1-.61*open
      elbow.rotation.y=s*.32*open
      fan.rotation.y=-s*.27*open
      fan.scale.z=1+.62*open
      wrist.rotation.y=s*.23*open
      wrist.rotation.z=.18*open*Math.cos(6.4*(k-46.2))
    }
    for(const {s,leg,foot} of legs) {
      const cycle = 3.6*t+(s>0?0:Math.PI)
      const beat = Math.sin(cycle)*(1-dive)+s*Math.sin(7.2*t)*dive
      leg.rotation.z=-.17-.49*dive+(.31+.21*dive)*beat
      leg.rotation.y=s*(.16-.22*beat)
      foot.rotation.z=.37*Math.cos(cycle)+.24*beat
      foot.rotation.x=s*.33*Math.cos(cycle)
    }
  }
}

const olive = color(0x293a32), amber = color(0xfac851), slate = color(0x202f28)
const rim = color(0xd95124), moss = color(0x526149)

// The eye draw disappears at middle distance. Keep horn and skin on the same
// draw at every distance, using the texture coordinates the turtle doesn't need.
// A negative U outside the lofts' seam allowance marks a smooth surface.
export const TURTLE_U = -8
const domeU = TURTLE_U - 4
const horn = .39
const lengthRadius = .168, widthRadius = .128, centreX = -.009

// Coordinates on the carapace in fractions of the two radii. The fine
// seams used to be separate lofts that cut into the dome and went missing
// entirely at the next level of detail.
function shellSurface(surface: T.BufferGeometry) {
  const { position, uv } = surface.attributes
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, domeU + (position.getX(i) - centreX) / lengthRadius, position.getZ(i) / widthRadius)
  }
}

function smoothSurface(roughness: number) {
  return (surface: T.BufferGeometry) => {
    const st = surface.attributes.uv
    for (let i = 0; i < st.count; i++) st.setXY(i, TURTLE_U, roughness)
  }
}

// Fold the original five central plates into one quadrant. The side of the
// ridge runs from .22 at each cross seam to .342 at the widest point, then
// tapers to the outer ring. Three fan seams on either side meet that ring.
function plateSeams(st: T.Node<'vec2'>, pixel: T.Node<'float'>) {
  const x = st.x.sub(domeU).abs(), z = st.y.abs()
  const ring = x.mul(x).add(z.mul(z)).sqrt().sub(.89)
  const cross = min(x.sub(.18).abs(), x.sub(.54).abs())
  const ridge = x.lessThan(.54).select(cross.mul(.122 / .18).add(.22),
    min(x.sub(.54).mul(.025 / .175).add(.22), float(.89).sub(x).mul(.245 / .175)))
  const fanEnd = Math.sqrt(.89 ** 2 - (.36 * 1.24) ** 2)
  const fan = min(x, x.sub(.36).sub(z.sub(.342).mul(.36 * .24 / (fanEnd - .342))).abs())
  const inside = min(z.sub(ridge).abs(), min(max(cross, z.sub(.22)), max(fan, float(.342).sub(z))))
  const distance = min(ring.abs(), max(ring, inside))
  // Thin lines cover only a fraction of a distant pixel.
  const radius = .009
  return smoothstep(float(radius).sub(pixel), pixel.add(radius), distance).oneMinus().mul(min(1, float(radius).div(pixel)))
}

/** Set up the Alpine coat before the stand-in draws, even on a return visit
 * that reuses the fitted skins and never calls the turtle builder. */
export function alpineMaterials(mobile: boolean) {
  const palette = materials(mobile)
  const { fur } = palette
  const st = uv(), turtle = float(st.x.lessThan(TURTLE_U + .5))
  // Preserve the average tint of the old coat under the painted stripes and
  // seams. Three multiplies this by the vertex paint after the colour node.
  const shell = st.x.lessThan(domeU + 2)
  fur.colorNode = Fn(() => {
    const tint = blend(materialColor.rgb, vec3(.68, .69, .715), turtle).toVar()
    const pixel = fwidth(st).length().mul(.45).max(.0001).toVar()
    If(shell, () => {
      const seam = pigment(0x98956a).mul(.92).div(vertexColor().rgb.max(.001))
      tint.assign(blend(tint, seam, plateSeams(st, pixel)))
    })
    return tint
  })()
  fur.roughnessNode = blend(materialRoughness, shell.select(float(horn), st.y), turtle)
  if (fur.bumpMap) fur.normalNode = blend(materialNormal, normalViewGeometry, turtle)
  return palette
}

/** The painted turtle has a rigid carapace and plastron. Its long S-shaped neck,
 * limbs and tail are a single pliable skin inside that bridge. */
export function* pondTurtleSteps(ctx: Coat, root: T.Group, scale = 1): Generator<SliceStep,Drive> {
  root.scale.setScalar(scale)
  const trunk = joint(root,'Shell')
  const rootNeck = joint(trunk,'Throat',.127,.022)
  const neck = joint(rootNeck,'Neck',.045,.003)
  const head = joint(neck,'Head',.04,.011)
  const tail = joint(trunk,'Tail',-.127,.025)
  // Each ring lies on the same elliptical dome. Measure the seams on it in
  // fractions of the two radii so the plates follow the shell, even on the smaller turtle.
  const sheath = new Sculpt(ctx,root,'Painted shell',false,fixed(root,trunk))
  const dome = (r: number) => .056 + .05*Math.sqrt(Math.max(0,1-r*r))
  const section = (r: number, height = dome(r)) => [centreX,height,0,lengthRadius*r,widthRadius*r]
  const scales = ctx.mobile ? [.992,.91,.84,.72,.57,.39,.2,.02] : [.992,.965,.91,.84,.72,.57,.39,.2,.02]
  sheath.loft([section(.96,.044),section(1,.048),section(1.02,.053),
    section(1,.056),...scales.map(r=>section(r))],(p,top,side)=>{
    const a=Math.atan2(side,top), bars=Math.cos(22*a)
    if(p.y < .063) return mix(slate,rim,.31+.69*smooth(bars,-.8,.61))
    if(p.y < .077) return mix(olive,moss,.14+.85*smooth(-bars,.3,.96))
    const back=Math.abs(p.z)<.037
    const plate=Math.floor((p.x+.157)*(back?17:13.5))
    return mix(olive,moss,.38+.19*Math.cos(plate*2.7)+.24*(p.y-.07)/.036)
  },{rings:36,nearRings:63,farRings:16,steps:1})
  yield* sheath.finishSteps(false, shellSurface)
  yield
  const belly = new Sculpt(ctx,root,'Plastron',false,fixed(root,trunk))
  belly.loft([[0,.001,0,.06,.045],[0,.006,0,.112,.079],[0,.019,0,.132,.09],[0,.044,0,.141,.098]],
    (p,top)=>mix(color(0x77432a),color(0xe9a747),.5+.35*Math.abs(top)),{rings:15,nearRings:20,farRings:10,steps:1})
  yield* belly.finishSteps(false, smoothSurface(horn))

  const sockets = [1,-1].flatMap(end=>sides.map(s=>({
    at:new V(.084*end,.022,.072*s),way:new V(.28*end,-.23,s),
    along:.035,across:.024,end,s,
  })))
  const hold=strand(root,tail,[
    link(trunk,[-.133,.027,0],[1,0,0],.032),
    link(rootNeck,[.133,.024,0],[1,0,0],.025),
    link(neck,[.172,.026,0],[1,.1,0],.028),
    link(head,[.212,.038,0],[1,.15,0],.025),
  ])
  const flesh = new Sculpt(ctx,root,'Striped neck and feet',false,hold)
  flesh.loft([
    [-.206,.022,0,.001],[-.163,.025,0,.009,.012],[-.133,.027,0,.02,.034],
    [-.105,.029,0,.026,.06],[-.083,.032,0,.026,.074],[-.056,.034,0,.027,.077],
    [0,.034,0,.03,.079],[.053,.032,0,.027,.078],[.083,.032,0,.026,.074],
    [.107,.026,0,.021,.047],[.128,.022,0,.018,.028],[.14,.022,0,.017,.022],
    [.155,.023,0,.016,.021],[.177,.025,0,.019,.02],[.198,.032,0,.021,.022],
    [.216,0.036,0,.026,.028],[.23,0.039,0,.028,.03],[.245,0.040,0,.027,.028],
    [.259,0.038,0,.022,.023],[.27,0.037,0,.016,.015],[.277,0.036,0,.006,.006],
  ],(p,top)=>{
    const jaw = 1-smooth(top,-.84,-.52)
    const light = smooth(p.x,.086,.155)
    const bands = Math.cos(8*Math.acos(T.MathUtils.clamp(top,-1,1))+.52*Math.sin(75*p.x))
    const streak = smooth(bands,-.06,.93)*(1-smooth(p.x,.247,.271))
    return mix(olive,amber,light*Math.max(.76*jaw,.92*streak))
  },{rings:20,nearRings:25,steps:2,farRings:9,fixedUp:up,sockets})
  yield
  const face=new Sculpt(ctx,root,'Turtle eyes',true,fixed(root,head))
  for(const s of sides){
    face.oval([.25,.046,.024*s],[.009,.009,.005],0x523718,0,8)
    face.oval([.251,.046,.026*s],[.0073,.0076,.005],0xe9b947,0,8)
    face.oval([.252,.046,.029*s],[.0056,.0056,.004],0x161c18,0,7)
    face.oval([.254,.048,.032*s],[.0016,.0016,.0013],0xf9fcfb,0,5,'only')
    face.oval([.271,.045,.008*s],[.002,.002,.002],0x18201e,0,5,'only')
    flesh.over(fixed(root,head))
    flesh.loft([[.216,.035,.028*s,.0016],[.232,.035,.03*s,.0032],[.249,.035,.027*s,.0026],[.267,.034,.018*s,.0013]],amber,{rings:5,steps:1,near:'only'})
  }
  yield* face.finishSteps(false, smoothSurface(ctx.palette.polished.roughness))
  const claw = color(0xf4ce73)
  const limbs: { s: number; fore: boolean; shoulder: T.Group; elbow: T.Group; wrist: T.Group }[] = []
  for(const socket of sockets){
    const {s,end}=socket, fore=end>0
    const shoulder=joint(trunk,fore?'Shoulder':'Hip',end*.079,.022,.064*s)
    const elbow=joint(shoulder,fore?'Elbow':'Knee',end*.038,-.003,.064*s)
    const wrist=joint(elbow,fore?'Wrist':'Ankle',end*.033,-.019,.015*s)
    const grip=strand(root,trunk,[
      link(shoulder,[end*.082,.032,.07*s],[end*.32,0,s],.024),
      link(elbow,[end*.117,.029,.128*s],[end,-.35,s],.025),
      link(wrist,[end*.15,.01,.143*s],[end,-.24,0],.019),
    ])
    flesh.over(grip)
    flesh.limb(socket,[
      [end*.093,.022,.093*s,.015,.022],[end*.106,.024,.112*s,.015,.019],
      [end*.116,.028,.129*s,.016,.018],[end*.124,.024,.139*s,.017,.016],
      [end*.14,.015,.145*s,.014,.014],[end*.155,.01,.143*s,.009,.014],
      [end*.165,.008,.142*s,.007,fore?.018:.023],[end*.182,.005,.141*s,.004,fore?.02:.026],
      [end*.188,.004,.141*s,.002,.017],
    ],(_p,top,_side,t)=>{
      const stripe=smooth(Math.cos(4*Math.acos(T.MathUtils.clamp(top,-1,1))+.71*t),.19,.92)
      return mix(olive,amber,stripe*(.15+.37*top*top))
    },{rings:14,nearRings:12,farRings:6,steps:2,fixedUp:up})
    for(let j=-2;j<=2;j++){
      const x=.202-.004*Math.abs(j), w=j*(fore?.008:.011), z=.141
      const toe = [[end*.186,.006,(z+w)*s,.0036],[end*(x-.003),.004,(z+w*1.18)*s,.0022],
        [end*x,.001,(z+w*1.25)*s,.0003]]
      // The toe is buried in the web up to the last knuckle.
      if (!ctx.mobile) toe.unshift([end*.17,.007,(z+.74*w)*s,.0033])
      flesh.loft(toe,(_p,_top,_side,t)=>mix(olive,claw,.85*smooth(t,.32,.91)),{rings:5,steps:1,near:'only'})
    }
    limbs.push({s,fore,shoulder,elbow,wrist})
    yield
  }
  yield* flesh.finishSteps(false, smoothSurface(.56))
  return (t,look)=>{
    const rest=look.rest, paddle=1-rest
    const stretch=span(((t%52)+52)%52,6,10,17,21)*rest
    const lift=rest*(.46+.24*stretch)+.08*Math.sin(.8*t)
    const gaze=.16*rest*Math.sin(.65*t)+look.turn*(.41+.16*look.curiosity)
    rootNeck.rotation.set(0,.3*gaze,.22*lift,'YXZ')
    neck.rotation.set(0,.38*gaze,.98*lift,'YXZ')
    head.rotation.set(0,.32*gaze,-.35*lift+.1*stretch+.04*Math.cos(1.1*t),'YXZ')
    tail.rotation.y=.17*Math.sin(3.1*t)*paddle
    for(const {fore,s,shoulder,elbow,wrist} of limbs) {
      const phase=3.3*t+(fore?0:Math.PI*.78)
      const stroke=s*paddle*Math.sin(phase), feather=s*paddle*Math.cos(phase)
      shoulder.rotation.y=s*((fore?.18:-.28)*rest+.57*stroke)
      shoulder.rotation.x=-s*(.16*feather+(fore?0:.067*stretch))
      elbow.rotation.z=fore?-.11*feather:-.38*stretch-.15*feather
      elbow.rotation.y=s*((fore?-.22:.22)*rest+.38*feather-.2*stroke)
      wrist.rotation.y=s*(.34*feather-.13*stroke)
      wrist.rotation.z=.13*feather+(fore?0:-.18*stretch)
      wrist.rotation.x=s*.41*stroke
    }
  }
}
