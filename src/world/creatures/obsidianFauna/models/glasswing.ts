import * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../../../core/sliced'
import { trimSockets } from '../../drylandFauna/models/skeleton'
import { Sculpt, color, joint, mix, sides, type Coat } from '../../worldFauna/sculpt'
import { fixed, grip, restOf, strand, type Hold, type Shares } from '../../worldFauna/skin'
import type { GlasswingBuilder, GlasswingPose } from './types'

const { lerp } = THREE.MathUtils
const V = THREE.Vector3
const wine = color(0xe0409a), pink = color(0xff65b2)
const shadow = color(0x342e3c), dusk = color(0x3a3440), pearl = color(0x5a5262)
const down = color(0x68636a), ink = color(0x201d29), throat = color(0xd3bba6)
const obsidian = color(0x242335), slate = color(0x655979), ash = color(0x9895ab)

// The short upper arm, forearm and long fourth finger carry one sail.
// The radius of each strut continues through the next joint.
const span = [.052,.392,.755,1.6]
const spar = [.139,.026,.174,-.168]
const hem = [-.46,-.457,-.357,-.193]
const amber = color(0xff9a29), rose = color(0xd72e70), violet = color(0x6750a3)
const gold = color(0xffda93)
const radius = [.043,.028,.019,.003]
function section(panel: number, t: number) {
  const at = (a: number[]) => lerp(a[panel],a[panel+1],t)
  const arc = Math.sin(t*Math.PI)
  return { z:at(span), front:at(spar)+(panel===2 ? .065 : .01)*arc, back:at(hem)+.03*arc,
    radius:at(radius) }
}

// A single sheet with one front and one back. The spar, dark veins and
// translucent windows all use the same rest frame as the shoulder.
function membrane(hold: Hold, side: number, level: number, variant: number) {
  const n = [5,2,1][level], width = [.027,.046,.077][level]
  const strips = [5,2,1][level]
  const xyz: number[] = [], rgb: number[] = [], uv: number[] = [], indices: number[] = []
  const slots: number[] = [], weights: number[] = [], shares: Shares = new Map()
  const p = new V(), columns = 3*n+4
  // Walk from left tip to right tip. At each station the two faces
  // stay together when the order is reversed for the opposite view.
  for (let row=0;row<=4*strips;row++) {
    const k = side<0 ? 4*strips-row : row
    const panel = Math.min(2,Math.floor(k/strips))
    const t = (k/strips-panel)/(panel===2 ? 2 : 1)
    const { z,front,back } = section(panel,t)
    const sweep = .062*Math.sin(Math.PI*z/1.6)
    const hue = mix(mix(amber,rose,THREE.MathUtils.smoothstep(z,.16,.81)),violet,
      THREE.MathUtils.smoothstep(z,.78,1.46))
    for (const face of sides) for (let col=0;col<columns;col++) {
      const lane = (col-2)/3, offset = (col+1)%3-1
      const ray = (Math.floor(lane)+.5)/n
      const u = col===0 ? 0 : col===1 ? .043 : col===columns-1 ? 1 : col===columns-2 ? .943 :
        .063+.86*ray+sweep*(ray-.5)+width*offset
      const rim = col===columns-1
      const vein = !rim && offset===0
      const arch = Math.sin(Math.PI*u)
      const scallop = Math.min(.008,.1*(front-back))*Math.sin((z-.052)*41)*u**4
      p.set(lerp(front,back,u)+scallop,.015+.115*(front-back)*arch,side*z)
      const i = xyz.length/3
      xyz.push(p.x,p.y,p.z)
      shares.clear()
      hold.weigh(p,1,shares)
      grip(shares,hold.bones,slots,weights)
      const c = rim ? gold : vein ? ink : mix(hue,violet,.19*u*u)
      const light = .92+.08*Math.cos(variant+z*4+u*6)
      rgb.push(c.r*light,c.g*light,c.b*light)
      // Both faces have the same chord coordinate and lead lines. All
      // membrane vertices keep negative V for the draw order.
      uv.push(u,vein ? -.1 : -1)
      if (row && col) {
        const a = i-2*columns
        if (face>0) indices.push(a-1,a,i,a-1,i,i-1)
        else indices.push(a-1,i,a,a-1,i-1,i)
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3))
  g.setAttribute('color',new THREE.Float32BufferAttribute(rgb,3))
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(slots,4))
  g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

/** Body first, then far wing, then near wing. Change the index order
 * only when the camera crosses the glider's plane of symmetry. */
export function glasswingOrder(geometry: THREE.BufferGeometry) {
  const index = geometry.index!, a = index.array, v = geometry.attributes.uv
  let first = 0, fromLeft = false
  while (first<a.length && v.getY(a[first])>=0) first+=3
  return (left: boolean) => {
    if (left===fromLeft) return
    fromLeft = left
    for (let i=first,j=a.length-3;i<j;i+=3,j-=3) {
      for (let k=0;k<3;k++) {
        const t = a[i+k]
        a[i+k] = a[j+k]
        a[j+k] = t
      }
    }
    index.needsUpdate = true
  }
}

function wing(root: THREE.Group, trunk: THREE.Group, side: number, skin: Sculpt) {
  const bones = ['Upper wing','Forewing','Flight finger'].map((name,i) => {
    const panel = joint(trunk,name,0,.015,side*span[i])
    panel.matrixAutoUpdate = false
    return panel
  })
  const hold = strand(root,trunk,bones.map((bone,i) => ({
    bone, at:bone.position, way:new V(0,0,side), soft:[.041,.104,.133][i],
  })))
  const edge: number[][] = []
  for (let k=0;k<=12;k++) {
    const panel = Math.min(2,Math.floor(k/3))
    const { front,z,radius } = section(panel,(k/3-panel)/(panel===2 ? 2 : 1))
    edge.push([front-.004,.015,side*z,radius])
  }
  skin.over(hold).loft(edge,(_,h) => mix(shadow,down,.37+.48*h),
    { rings:8,nearRings:10,steps:1,axis:[-side,0,0],near:true })
  for (let i=-1;i<=1;i++) {
    skin.loft([[.153,.015,side*.755,.009],[.199,.022,side*(.755+i*.021),.008],
      [.227-.014*Math.abs(i),.005,side*(.755+i*.033),.003]],pearl,{ rings:6,steps:1,near:'only' })
  }

  // Keep a common chord axis through all three panels. Only the span axis
  // bends and sweeps, so the entire trailing edge meets at each hinge.
  const foldedY = [.015,.134,-.296,.126], foldedZ = [.052,.14,.155,.093]
  const cloakY = [.015,-.116,.085,-.042], cloakZ = [.052,.153,.156,.064]
  const sweep = [0,-.078,-.188,-.032], foldedX = [0,.024,-.025,-.245]
  function pose(p: GlasswingPose) {
    const open = p.spread*(1-p.hang)
    // At the bank the elbow rises and the trailing edge hangs down.
    // Pitch each chord together so the three panels still meet.
    const pitch = open*(.15+.69*p.grip)
    const cos = Math.cos(pitch), sin = Math.sin(pitch)
    let x = 0, y = .015, z = span[0]
    for (let i = 0; i < 3; i++) {
      const j = i+1, length = span[j]-span[i]
      const angle = p.dihedral + p.flap*(.89-i*.23) + p.billow*(.19-.17*i)
      const dx = lerp(lerp(foldedX[j],i === 2 ? .42 : .012,p.hang),sweep[j]*p.flex,open)-x
      const dy = lerp(lerp(foldedY[j],cloakY[j],p.hang)-y,length*Math.sin(angle),open)
      const dz = lerp(lerp(foldedZ[j],cloakZ[j],p.hang)-z,length*Math.cos(angle),open)
      const inv = 1/Math.max(.001,Math.hypot(dy,dz))
      const rise = .66+.64*p.billow
      bones[i].matrix.set(
        cos, -sin*dz*inv*rise, side*dx/length, x,
        sin, cos*dz*inv*rise, side*dy/length, y,
        0, -side*dy*inv*rise, dz/length, side*z,
        0,0,0,1)
      bones[i].matrixWorldNeedsUpdate = true
      x += dx
      y += dy
      z += dz
    }
  }
  return { hold,side,pose }
}

// Legs pivot about the hip. When hanging, turn the whole body about the
// captured ankle midpoint rather than swinging the feet through the perch.
const hip = -.145, limb = Math.hypot(.065,.31)
export const glasswing: GlasswingBuilder = (ctx, root, variant) =>
  drain(glasswingSteps(ctx, root, variant))

/** `glasswing`, a piece at a time so deferred Fire builds stay within a 4 ms slice (#1512). */
export function* glasswingSteps(
  ctx: Parameters<GlasswingBuilder>[0],
  root: Parameters<GlasswingBuilder>[1],
  variant: Parameters<GlasswingBuilder>[2],
): Generator<SliceStep, ReturnType<GlasswingBuilder>> {
  const body = joint(root,'Glasswing')
  const neck = joint(body,'Ruff',.126,.018)
  const head = joint(neck,'Head',.248,.03)
  const eyes = joint(head,'Eyes',.032,.011)
  const nose = joint(head,'Beak tip',.412,-.019)
  const jaw = joint(head,'Mandible',.042,-.026)
  const tail = joint(body,'Tail',-.176)
  const perch = new THREE.Vector3(-.21,-.31,0)
  const spine = strand(root,body,[
    { bone:neck, at:new V(.155,0,0), way:new V(1,0,0), soft:.087 },
    { bone:head, at:new V(.323,0,0), way:new V(1,0,0), soft:.055 },
  ])
  // Share the skin across each hip. The thigh leaves the side of
  // the rump, then turns back along the trailing edge in flight.
  const sockets = sides.map(s => ({
    at:new V(hip,-.011,s*.062),way:new V(-.57,-.24,s*.79),along:.052,across:.04,
  }))
  const skin = new Sculpt(ctx,root,'Breast and nape',false,spine)
  skin.loft([[-.227,.004,0,.018],[-.169,.005,0,.057,.061],[-.124,.006,0,.069,.075],
    [-.077,.006,0,.081,.089],[-.023,.003,0,.093,.101],
    [.036,-.007,0,.106,.107],[.091,-.013,0,.117,.102],
    [.12,-.009,0,.111,.094],[.151,.001,0,.089,.081],
    [.189,.017,0,.066,.063],[.246,.031,0,.05,.049],[.305,.044,0,.05,.054],
    [.353,.05,0,.076,.067],[.393,.044,0,.079,.071],[.445,.043,0,.055,.055],
    [.494,.045,0,.033,.037],[.601,.04,0,.024,.026],[.74,.031,0,.012],[.786,.029,0,.003]],
  (p,h,f) => {
    if (p.x>.49) return mix(ink,pearl,.53+.42*h)
    const wear = .42+.22*Math.cos(36*p.x+5*f)+.28*h
    const coat = mix(mix(obsidian,slate,wear),ash,.3*Math.max(0,h))
    const bib = THREE.MathUtils.smoothstep(p.x,-.14,.13)*THREE.MathUtils.smoothstep(-h+.07*Math.cos(44*p.x),-.16,.79)
    return mix(coat,throat,bib)
  },{ rings:10,nearRings:17,steps:2,grain:2.5,sockets })

  const crown = new Sculpt(ctx,head,'Swept crest',false,fixed(root,head))
  const high = .169+.005*variant
  crown.loft([[.054,.031,0,.014,.016],[-.025,.063,0,.054,.033],[-.106,.114,0,.061,.022],
    [-.186,high-.017,0,.043,.014],[-.227,high+.004,0,.019,.009],[-.252,high+.011,0,.003,.004]],
  (_,h,f,t) => h<-.46 || t>.8 ? mix(wine,pink,.67*t) : mix(dusk,pearl,t+.14*Math.cos(14*f)),
  { rings:8,nearRings:14,steps:2 })
  for (const side of sides) {
    crown.oval([.133,.009,side*.03],[.021,.006,.004],ink,-.05,6,'only')
    crown.loft([[-.055,.023,side*.045,.003],[-.014,.035,side*.064,.007],[.036,.034,side*.059,.003]],
      pearl,{ rings:6,steps:2,near:'only' })
  }
  yield
  yield* crown.finishSteps()
  const face = new Sculpt(ctx,eyes,'Glossy eyes',true,fixed(root,eyes))
  for (const side of sides) {
    face.oval([0,0,side*.063],[.029,.029,.013],wine,0,8,true)
    face.oval([.003,.001,side*.068],[.025,.025,.015],0x110e19,0,9)
    face.oval([.013,.012,side*.081],[.005,.005,.004],0xfffbff,0,5,'only')
  }
  yield
  yield* face.finishSteps()
  const bill = new Sculpt(ctx,jaw,'Lower beak',false,fixed(root,jaw))
  bill.loft([[0,0,0,.022,.047],[.082,-.014,0,.018,.031],[.23,-.009,0,.011,.019],[.36,.001,0,.004,.007]],
    (p,h) => mix(ink,pearl,-h),{ rings:6,nearRings:8,steps:2,near:true })
  yield* bill.finishSteps()
  yield
  skin.over(strand(root,body,[{ bone:tail,at:tail.position,way:new V(-1,0,0),soft:.044 }]))
  skin.loft([[-.164,0,0,.032,.043],[-.218,.002,0,.022,.03],[-.279,.012,0,.004,.01]],
    pearl,{ rings:6,steps:2 })
  const feet = sides.map((side,i) => {
    const z = side*.055, ankle = hip-limb
    const leg = joint(body,'Leg',hip,0,z)
    const foot = joint(leg,'Ankle',-limb)
    const way = new V(-1,0,0)
    skin.over(strand(root,body,[
      { bone:leg,at:leg.position,way,soft:.057 },
      { bone:foot,at:new V(ankle,0,z),way,soft:.032 },
    ]))
    skin.limb(sockets[i],[[hip-.024,-.016,side*.069,.041,.032],
      [hip-.061,-.014,side*.073,.036,.032],[hip-.14,-.006,z,.026],
      [hip-.235,.008,z,.019],[ankle,0,z,.015],[ankle-.061,.004,z,.007]],
      (_,h,__,t) => mix(mix(dusk,down,.29-.5*h),ink,t),{ rings:8,nearRings:10,steps:2 })
    skin.over(fixed(root,foot))
    for (let i=-1;i<=1;i++) {
      skin.loft([[ankle+.011,0,z+i*.006,.011],[ankle-.03,-.007,z+i*.014,.009],
        [ankle-.069,.004,z+i*.021,.007],[ankle-.093+.01*Math.abs(i),.019,z+i*.023,.003]],
        (_,__,___,t) => mix(ink,down,t),{ rings:6,steps:1,near:'only' })
    }
    return { leg,foot }
  })

  const wings = sides.map(side => wing(root,body,side,skin))
  yield
  yield* skin.finishSteps(false,g => {
    trimSockets(g)
    // Reserve negative V for glass while retaining the loft coordinates
    // for the rows of feathers around the neck and breast.
    const uv = g.attributes.uv
    for (let i=0;i<uv.count;i++) uv.setY(i,Math.abs(uv.getY(i)))
  })
  // Film follows the solid body in the same draw, so the chest and
  // fingers already mask anything on the far side of the animal.
  for (const { hold,side } of wings) {
    const levels: THREE.BufferGeometry[] = []
    for (const level of [0,1,2]) {
      yield
      levels.push(membrane(hold,side,level,variant))
    }
    ctx.batch!.add(body,false,levels,{
      root,frame:new THREE.Matrix4(),bones:hold.bones,rests:hold.bones.map(b => restOf(b,root)),
    })
  }

  const rest = head.position.clone(), collar = Math.atan2(rest.y,rest.x)
  const undoNeck = new THREE.Quaternion()
  return {
    span:3.2, length:1.35, eyes, nose, perch,
    pose(p,t) {
      const { hang } = p
      const grip = Math.max(p.grip,hang)
      const bend = p.legs*(1-hang)*Math.atan2(.31,.065)
      body.rotation.z = -Math.PI/2*hang
      body.position.set(hip-limb*Math.cos(bend),-limb*Math.sin(bend),0)
        .applyQuaternion(body.quaternion).negate().add(perch).multiplyScalar(Math.max(hang,p.legs*grip))
      // The breast drops as the hands rise. Keep the ankles fixed
      // once either foot has taken the glider's weight.
      body.position.y -= .034*p.flap*p.spread*(1-grip)
      for (const {leg,foot} of feet) {
        leg.rotation.z = bend
        foot.rotation.z = -1.48*grip
        foot.scale.x = 1-.57*grip
      }
      for (const wing of wings) wing.pose(p)
      // Draw the neck in when standing. Shorten the link itself so the
      // skull and crest keep their shape as the head turns on the ruff.
      const x = rest.x-.112*p.neck, y = rest.y+.13*p.neck
      head.position.copy(rest).multiplyScalar(lerp(Math.hypot(x,y)/rest.length(),1,hang))
      // At the roost the bill still points down. The ruff starts the turn
      // and the head adds just the remainder of the glance over the wing.
      const glance = (1-p.sleep)*Math.sin(.63*t+variant)
      const yaw = lerp(p.headYaw,.31+.048*glance-.09*p.sleep,hang)
      const tilt = lerp(p.tilt,.4+.07*glance-.1*p.sleep,hang)
      const share = .45*lerp(p.neck,1,hang)
      neck.rotation.set(share*tilt,-share*yaw,lerp(Math.atan2(y,x)-collar,-.19,hang),'YZX')
      head.rotation.set(tilt,-yaw,-lerp(p.headPitch,.15,hang),'YZX')
      head.quaternion.premultiply(undoNeck.copy(neck.quaternion).invert())
      jaw.rotation.z = -.24*p.beak*(1-hang)
      const blink = THREE.MathUtils.smoothstep(Math.sin(1.57*t+variant),.991,1)
      eyes.scale.y = Math.max(.018,1-Math.max(p.sleep,blink))
      tail.rotation.z = -.18*p.flap*(1-hang)
    },
  }
}
