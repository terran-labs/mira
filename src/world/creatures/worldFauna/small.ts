import * as THREE from 'three/webgpu'
import type { Gaze } from '../gaze'
import type { LegSpec, CreatureMember } from '../plan'
import type { CreaturePose } from '../pose'
import type { CreatureRig, LegJoints } from '../rig'
import { standLeg } from '../rig'
import { Chain } from '../chain'
import { fixed, strand, type Hold } from './skin'
import { groom } from './groom'
import type { Coat, Paint, Socket } from './sculpt'
import { Sculpt, color, joint, mix, sides, smooth } from './sculpt'
import { BEAVER_RISE, sitUp, waddle } from './speciesSmall'

const ivory = color(0xede0c7)
const dark = color(0x37251d)
const cinnamon = color(0x90603b)
const straw = color(0xb98e62)
const chestnut = color(0x694029)
const ash = color(0x89705d)

function eyes(face: Sculpt, wet: Sculpt, x: number, y: number, width: number, r: number, rim: number) {
  for (const s of sides) {
    const z = s*width
    face.oval([x,y,z],[r*1.54,r*1.26,r*.45],rim,.11,13)
    face.oval([x+.08*r,y,z+s*r*.17],[r*1.18,r*1.06,r*.48],0x39251a,.09,11)
    wet.oval([x+.14*r,y,z+s*r*.33],[r,r*.92,r*.71],0x211712,.09,15)
    wet.oval([x+.33*r,y+.1*r,z+s*r*.71],[r*.69,r*.64,r*.36],0x0b0c0d,0,12)
    wet.oval([x+.49*r,y+.4*r,z+s*r],[r*.13,r*.12,r*.07],0xfff6e4,0,7)
    face.tube([[x-r*1.13,y,z,.08*r],[x-.5*r,y+.93*r,z+s*r*.54,.13*r],
      [x+.42*r,y+r,z+s*r*.6,.12*r],[x+r*1.23,y+.32*r,z,.045*r]],0x2c201b,6,2)
  }
}

function whiskers(face: Sculpt, x: number, y: number, z: number, length: number, darkHair: boolean) {
  for (const side of sides) {
    for (let i = 0; i < (face.mobile ? 4 : 9); i++) {
      const sweep = face.random() * .57 - .3
      const up = face.random() * .7 - .45
      const l = length*(.72 + .45*face.random())
      const root = x - length*.13*face.random()
      const height = y + .06*length*(face.random()-.5)
      const shade = (i % 3 === 0) === darkHair ? ivory : dark
      face.tube([[root,height,side*z,l*.006],[root+l*sweep*.38,height+up*l*.48,side*(z+l*.48),l*.004],
        [root+l*sweep-l*.16,height+up*l*.78,side*(z+l),l*.0005]],shade,4,2)
    }
  }
}

/** What a small animal's face and tail are doing this frame, from its pose and the visit glance. */
export interface SmallLook {
  /** Head down to nibble, gnaw or drink, 0 to 1. */
  feed: number
  /** Up and attentive: looking about, or at a quiet visitor, 0 to 1. */
  alert: number
  /** Where the alert head turns, radians from straight ahead. */
  turn: number
  /** The same turn as the eyes, head, neck and chest each get to it, eased. `turn` is the head's. */
  gaze?: Gaze
  /** Sitting easy, 0 to 1. */
  rest: number
  /** How fast it is going against its cruise, 0 to 1, and strides taken. */
  pace: number
  stride: number
  /** Playful curiosity while greeting a patient visitor (binky hop, head tilt, tail wag), 0 to 1. */
  play?: number
}

/** A small animal built to be driven by `creatures/rig.ts`. */
export interface SmallAnimal {
  rig: CreatureRig
  /** Rear up or carry the fore paws for the moment, before the rig is applied. Display only. */
  posture(pose: CreaturePose, member: CreatureMember, look: SmallLook): void
  animate(t: number, look: SmallLook): void
  /** Rises now and then to look about while it lingers, on the room clock (`lookout`). */
  lookout?: boolean
}

interface LimbShape {
  /** Sections for the forearm or gaskin and the cannon, hanging down -Y from each joint. */
  lower?: number[][]
  cannon?: number[][]
  /** The paw, built at the sole with +X forward. */
  paw(foot: Sculpt): void
  paint: THREE.ColorRepresentation | Paint
}

// One leg as rigid parts on their own nodes. The upper bone stays inside the haunch or chest,
// so it carries no mesh: fewer draws for something nobody can see.
function limb(ctx: Coat, root: THREE.Group, name: string, shape: LimbShape): LegJoints {
  const upper = joint(root,`${name} upper`), lower = joint(root,`${name} lower`)
  const cannon = joint(root,`${name} cannon`), foot = joint(root,`${name} paw`)
  for (const [node, sections] of [[lower, shape.lower], [cannon, shape.cannon]] as const) {
    if (!sections) continue
    const part = new Sculpt(ctx,node,name)
    part.loft(sections,shape.paint,{rings:8,steps:2})
    part.finish()
  }
  const paw = new Sculpt(ctx,foot,`${name} paw`)
  shape.paw(paw)
  paw.finish()
  return { upper, lower, cannon, foot }
}

const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z)
const tau = 2 * Math.PI

type Point = [number, number]
interface Build {
  // From the pelvis to the back of the skull, in the same frame as the loft.
  spine: [Point, Point, Point, Point, Point, Point]
  tail: [Point, Point, Point]
  eye: [number, number, number, number]
  nose: Point
  ears: [number, number, number]
  fold: [number, number]
}

function skeleton(root: THREE.Group, specs: readonly LegSpec[], height: number, build: Build) {
  const trunk = joint(root, 'Trunk', 0, height)
  function run(parent: THREE.Group, from: Point, points: Point[], names: string[]) {
    return points.map(([x, y], i) => {
      const [u, v] = points[i - 1] ?? from
      parent = joint(parent, names[i], x - u, y - v)
      return parent
    })
  }
  const back = run(trunk, [0, height], build.spine, ['Pelvis', 'Loin', 'Breast', 'Withers', 'Nape', 'Skull'])
  const [pelvis, loin, chest, base, nape, head] = back
  const tail = run(pelvis, build.spine[0], build.tail, ['Tail', 'Tail bend', 'Tail tip'])
  const [x, y] = build.spine[5]
  const [ex, ey, ez, r] = build.eye
  const eyes = joint(head, 'Lids', ex - x, ey - y)
  const nose = joint(head, 'Nose', build.nose[0] - x, build.nose[1] - y)
  const jaw = joint(head, 'Jaw', ex - x, ey - y - r)
  const [earX, earY, earZ] = build.ears
  const ears = sides.map(s => joint(head, 'Ear', earX - x, earY - y, s * earZ))
  const legs = specs.map((spec, i) => {
    const side = i % 2 ? 'Left ' : 'Right '
    const upper = joint(root, side + (spec.fore ? 'arm' : 'thigh'))
    const lower = joint(root, side + (spec.fore ? 'forearm' : 'shin'))
    const cannon = joint(root, side + (spec.fore ? 'wrist' : 'hock'))
    const foot = joint(root, side + 'paw')
    const leg = { upper, lower, cannon, foot }
    standLeg(leg, spec)
    const knee = lower.position.clone(), ankle = cannon.position.clone()
    const socket: Socket = {
      at: V(spec.hipX, spec.hipY * (spec.fore ? .78 : .92), spec.hipZ * 1.23),
      way: V(0, -.81, Math.sign(spec.hipZ) * .59),
      along: spec.upper * (spec.fore ? .39 : .76),
      across: spec.upper * (spec.fore ? .32 : .5),
    }
    const girdle = spec.fore ? chest : pelvis
    girdle.attach(upper)
    upper.attach(lower)
    lower.attach(cannon)
    cannon.attach(foot)
    return { ...leg, spec, socket, knee, ankle }
  })
  const rig: CreatureRig = { root, trunk, legs, fold: build.fold }
  const neck = new Chain([base, nape], head, [.94, .88], [.55, .45])
  const brush = new Chain(tail, joint(tail[2], 'End'), [1, .88, .78], [.52, .3, .18])
  return { root, rig, build, back, pelvis, loin, chest, neck, head, ears, eyes, nose, jaw, legs, tail, brush }
}

type Bones = ReturnType<typeof skeleton>

/** The shoulder and haunch carry the adjacent flank, giving up their share
 * before the belly reaches either midline. The rim keeps these same weights. */
function hide(b: Bones): Hold {
  const { root, back, legs, build } = b
  const spine = strand(root, back[0], back.slice(1).map((bone, i) => {
    const [x, y] = build.spine[i + 1]
    const dx = x - build.spine[i][0]
    return { bone, at: V(x, y), way: V(1, i >= 2 ? .28 : 0), soft: dx * .76 }
  }))
  return {
    root, bones: [...back, ...legs.map(l => l.upper)],
    weigh(p, amount, shares) {
      const leg = legs[(p.x > 0 ? 0 : 2) + (p.z > 0 ? 0 : 1)]
      const { hipX, hipZ, hipY, upper, fore } = leg.spec
      const patch = Math.hypot((p.x - hipX) / (upper * (fore ? .8 : 1.32)), (p.y - hipY) / upper)
      const side = smooth(Math.abs(p.z / hipZ), .18, .97) * smooth(Math.abs(p.x / hipX), 0, .68)
      const share = side * (1 - smooth(patch, .23, 1.18)) * (1 - smooth(p.y / hipY, .62, 1.34))
      spine.weigh(p, amount * (1 - share), shares)
      if (share > 0) shares.set(leg.upper, amount * share)
    },
  }
}

/** The knee folds so far back that the thigh, shin and toes pass through
 * the same vertical slice. Follow the stations round the fold. The sculpt
 * samples the paint and then the hold at each point on that ring. */
function paw(skin: Sculpt, b: Bones, leg: Bones['legs'][number], coat: Paint,
  thigh: number, shin: number, length: number, width: number, rings: number, compact = false) {
  const { spec, upper, lower, cannon, foot, knee, ankle, socket } = leg
  const { hipX, hipY, hipZ, footX, footZ, fore } = spec
  const heel = spec.ankle
  const sign = Math.sign(hipZ)
  const hip = V(hipX, hipY, hipZ)
  const out = sign * thigh * (fore ? .21 : .34)
  const middle = hip.clone().lerp(knee, fore ? .64 : .49)
  const calf = knee.clone().lerp(ankle, .5)
  const row = (p: THREE.Vector3, offset: number, h: number, w: number) => [p.x, p.y, p.z + offset, h, w]
  const sections = [
    row(hip.clone().lerp(knee, fore ? .43 : .17), out * .78, thigh, thigh * .74),
    row(middle, out, thigh * .96, thigh * .73),
    row(middle.clone().lerp(knee, .61), out, thigh * .72, thigh * .63),
    row(knee.clone().lerp(calf,.10), out * 1.19, shin * .93, shin * 1.26),
    row(knee.clone().lerp(calf, .59), out * 1.1, shin * 1.04, shin * 1.12),
    row(calf, out * .74, shin, shin),
    row(ankle.clone().lerp(calf, .34), out * .39, shin * .73, shin * .82),
    row(ankle, 0, shin * .64, shin * .74),
    [footX, heel + spec.cannon * .38, footZ, shin * .58, width * .61],
    [footX, heel * 1.19, footZ, heel * .92, width * .78],
    [footX + length * .19, heel, footZ, heel, width],
    [footX + length * .72, heel * .72, footZ, heel * .72, width * .94],
    [footX + length, heel * .45, footZ, heel * .24, width * .36],
  ]
  const order = compact ? [0,2,3,5,7,8,9,11,12] : sections.map((_,i) => i)
  let ring = 0
  const hold: Hold = {
    root: b.root, bones: [upper, lower, cannon, foot],
    weigh(_p, amount, shares) {
      const knee = smooth(ring, 1.45, 4.8), hock = smooth(ring, 5.7, 7.86), heel = smooth(ring, 8, 9.65)
      if (knee < 1) shares.set(upper, amount * (1 - knee))
      if (knee > hock) shares.set(lower, amount * (knee - hock))
      if (hock > heel) shares.set(cannon, amount * (hock - heel))
      if (heel > 0) shares.set(foot, amount * heel)
    },
  }
  skin.over(hold).limb(socket, order.map(i => sections[i]), (p, h, f, t) => {
    const a = t * (order.length - 1), i = Math.min(order.length - 2, Math.floor(a))
    ring = order[i] + (a - i) * (order[i+1] - order[i])
    return coat(p, h, f, t)
  }, { rings: 10, nearRings: rings, steps: 2, axis: [0, 0, 1], grain: 3 })
}

function sockets(b: Bones) {
  const [x, y, z, r] = b.build.eye
  const [u, v, w] = b.build.ears
  const eyes = sides.map(s => ({ at: V(x, y, s*z), way: V(.32, 0, s), along: r*1.8, across: r*1.58 }))
  const ears = sides.map(s => ({ at: V(u,v,s*w), way: V(0,.8,.6*s), along: r, across: r*.87 }))
  const [a, c] = b.build.tail[0]
  const radius = Math.abs(b.build.spine[0][0]) * .32
  const tail = { at: V(a,c), way: V(-1,0), along: radius, across: radius }
  return { eyes, ears, tail, all: [...b.legs.map(l => l.socket), ...eyes, ...ears, tail] }
}

/** The first ring is the bony edge of the orbit. Only its dark inner
 * margin closes with the eye. The last ring lies behind the cornea. */
function muzzle(ctx: Coat, skin: Sculpt, b: Bones, orbits: Socket[], brow: THREE.Color,
  pad: number, chin: THREE.Color, whisker: number) {
  const { root, eyes, head, nose, jaw, build } = b
  const [x, y, z, r] = build.eye
  const [u, v] = build.nose
  const wet = new Sculpt(ctx, root, 'Eyes and nose', true, fixed(root, eyes))
  for (const [i, edge] of orbits.entries()) {
    const s = sides[i]
    const ring = (d: number, h: number, w: number) => [x + d*r*.32, y, s*(z + d*r), h*r, w*r]
    const lid = strand(root, head, [{ bone: eyes, at: V(x, y, z*s), way: edge.way, soft: r*.37 }])
    skin.over(lid).limb(edge, [ring(-.33,1.51,1.67), ring(.08,1.17,1.37), ring(.16,.9,1.1), ring(.08,.73,.88)],
      (_p,h,_f,t) => mix(mix(brow,ivory,.11+.11*h),dark,smooth(t,.32,.79)),
      { fixedUp: [0,1,0], rings: 12, steps: 1, near: true })
    wet.oval([x,y,s*(z-.09*r)], [r,.89*r,.53*r], 0x1d100b, .06, 12, true)
    wet.oval([x+.12*r,y+.08*r,s*(z+.16*r)], [.69*r,.62*r,.32*r], 0x09080a, .06, 9, 'only')
    wet.oval([x+.33*r,y+.39*r,s*(z+.41*r)], [.13*r,.12*r,.06*r], 0xfff5dc, 0, 6, 'only')
  }
  wet.over(fixed(root, nose)).oval([u,v,0], [pad*.56,pad*.51,pad], 0x51332a, -.2, 10, true)
  wet.finish()
  skin.over(fixed(root, jaw)).oval([u-1.65*pad,v-1.4*pad,0], [1.65*pad,.72*pad,1.56*pad], chin, -.12, 10, true)
  skin.over(fixed(root, nose))
  for (const s of sides) {
    skin.tube([[u-pad*1.6,v-1.37*pad,s*1.46*pad,pad*.035],
      [u-.38*pad,v-pad,s*.75*pad,pad*.105],[u+.23*pad,v-.28*pad,0,pad*.06]],dark,5,1)
    for (let j = 0; j < 5; j++) {
      const a = (j - 2) * .21 + s*.025
      const y0 = v - pad*(.35 + j*.11)
      const l = whisker * (1 - .06*Math.abs(j-2))
      skin.tube([[u-pad,y0,s*pad*1.4,l*.006],[u-pad+l*a*.52,y0+a*l*.41,s*(pad*1.4+l*.53),l*.004],
        [u-pad+l*(a-.21),y0+l*(a-.06),s*(pad*1.4+l),l*.0006]], j % 3 ? ivory : dark,4,1)
    }
  }
}

function senses(b: Bones, t: number, sniff: number, chew: number, glance: number) {
  const { nose, jaw, eyes, build } = b
  const r = build.eye[3], [x,y] = build.spine[5]
  const blink = smooth(Math.cos(t * 1.42 + .47 * Math.sin(t * .93)), .992, .9998)
  eyes.position.y = build.eye[1] - y - .21*r*blink
  eyes.scale.set(1, 1-.995*blink, 1-.23*blink)
  eyes.rotation.y = .026 * glance
  nose.position.set(build.nose[0]-x+.035*r*sniff, build.nose[1]-y+.135*r*sniff, 0)
  jaw.rotation.z = -.105*chew
}

function tailSkin(b: Bones) {
  const { build, tail, root } = b
  return strand(root, tail[0], tail.slice(1).map((bone, i) => {
    const [x, y] = build.tail[i+1], [u,v] = build.tail[i]
    return { bone, at: V(x,y), way: V(x-u,y-v), soft: Math.hypot(x-u,y-v)*.85 }
  }))
}

// Round the back as the feet pass under the belly. Open it before the
// hind toes leave the ground. The ground rig already supplies pitch and rise.
function spring(b: Bones, t: number, look: SmallLook) {
  const { pace, stride, gaze, turn, alert } = look
  const gather = pace * Math.cos(tau*(stride-.35))
  const watch = .22 + .78*alert
  b.pelvis.rotation.z = .14*gather
  b.loin.rotation.z = -.18*gather
  b.chest.rotation.set(0, .13*(gaze?.chest ?? turn)*watch, -.08*gather + .016*Math.sin(t*3.7)*(1-pace))
  return gather
}

/** The kit carries one swept ear even across the meadow. */
export function cottontail(ctx: Coat, root: THREE.Group, kit: boolean, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  const b = skeleton(root, legs, hipHeight, {
    spine: [[-.09,.1],[-.028,.124],[.032,.129],[.061,.139],[.079,.164],[.098,.187]],
    tail: [[-.155,.107],[-.174,.118],[-.191,.136]],
    eye: [.125,.203,.053,kit ? .013 : .0119], nose: [kit ? .181 : .19,.164],
    ears: [.082,.239,.023], fold: [.6,.3],
  })
  const holes = sockets(b)
  const skin = new Sculpt(ctx, root, 'Cottontail', false, hide(b))
  const ticked = color(kit ? 0x93735a : 0x836249)
  const snout = b.build.nose[0]
  const coat: Paint = (p,h) => {
    const fleck = .14*Math.sin(242*p.x+115*p.y)*Math.cos(217*p.z)
    const top = mix(ticked, dark, .36*smooth(h,.28,1)+fleck)
    const bib = (1-smooth(h,-.91,-.38)) * (.72+.2*smooth(p.x,.08,.18))
    const blaze = smooth(p.x,.105,.17)*(1-smooth(Math.abs(h+.24),.1,.58))
    return mix(mix(top, straw, .54*blaze), ivory, bib)
  }
  skin.loft([[-.16,.109,0,.027,.028],[-.148,.114,0,.065,.059],[-.115,.12,0,.091,.08],
    [-.076,.123,0,.101,.085],[-.034,.12,0,.094,.081],[.008,.112,0,.081,.071],
    [.038,.116,0,.077,.063],[.059,.132,0,.082,.059],[.074,.147,0,.091,.056],
    [.086,.161,0,.089,.055],[.1,.177,0,.078,.057],[.118,.187,0,.066,.058],
    [.134,.185,0,.061,.052],[.15,.177,0,.048,.044],[snout-.014,.165,0,.03,.034],
    [snout-.004,.163,0,.02,.024],[snout,.164,0,.007,.011]], coat,
    { rings: 18, nearRings: 30, steps: 3, fixedUp: [0,1,0], sockets: holes.all, grain: 3 })
  for (const leg of b.legs) {
    const fur: Paint = (p,h,f,t) => mix(coat(p,h,f,t), ivory, .62*smooth(t,.22,1))
    if (leg.spec.fore) paw(skin,b,leg,fur,.026,.014,.034,.013,10)
    else paw(skin,b,leg,fur,.047,.019,.09,.018,12)
  }
  skin.over(tailSkin(b)).limb(holes.tail, [[-.161,.11,0,.026,.026],[-.176,.115,0,.034,.033],
    [-.193,.129,0,.035,.031],[-.205,.146,0,.021,.02],[-.209,.156,0,.004,.005]],
    (_p,h) => mix(ivory,ash,.73*smooth(h,-.82,-.13)), {rings: 11, steps: 2, grain: 3})
  const pink = color(0xb57b6b)
  const ears = b.ears.map((ear, i) => {
    const s = sides[i], tip = joint(ear, 'Ear bend', -.015,.062,s*.008)
    const length = kit ? .109 : .137
    const ring = (t: number, h: number, w: number) =>
      [.082 - length*(.22*t+.045*Math.sin(t*Math.PI)), .239+t*length, s*(.023+.014*t), h, w]
    const hold = strand(root, ear, [{bone: tip, at: V(.067,.301), way: V(-.18,1), soft: .043}])
    skin.over(hold).limb(holes.ears[i], [ring(0,.011,.011),ring(.16,.011,.016),ring(.36,.009,.02),
      ring(.6,.008,.021),ring(.8,.006,.016),ring(.94,.004,.009),ring(1,.001,.001)],
      (_p,h,f,t) => {
        const rim = mix(ticked,dark,smooth(t,.63,.96))
        const lining = mix(pink,ivory,.8*smooth(Math.abs(f),.36,.94))
        return mix(rim,lining,(1-smooth(h,-.55,.05))*(1-smooth(t,.74,.95)))
      }, {rings: 12, nearRings: 16, steps: 3, grain: 4})
    return new Chain([ear,tip], joint(tip,'Ear tip',-.01,length-.062),[1.16,.66],[.74,.26])
  })
  muzzle(ctx,skin,b,holes.eyes,ash,.011,ivory,.07)
  skin.finish(true, groom(ctx, {
    hairs: [2750,1610,420,0], length: .009, root: .82, tip: 1.14,
    thick: p => p.x > .093 || p.y > .251 || p.y < .022 ? 0 : p.x < -.15 ? 2.6 : 1,
    lie(p,n,random,along) {
      const tail = p.x < -.154
      along.set(-.74, (tail ? .78 : -.46) + .14*random(), n.z*.25).normalize()
      return (tail ? .012 : .008) * (.69+.54*random())
    },
  }))
  return {
    rig: b.rig, lookout: true,
    posture(pose,member,look) {
      const upright = Math.max(look.alert,look.play ?? 0)*(1-look.pace)
      sitUp(pose,member,.85*upright,upright,[.13,.15])
    },
    animate(t,look) {
      const { feed, alert, rest, pace, turn, gaze, stride } = look
      const play = (look.play ?? 0)*(1-pace)
      const bounce = play*Math.max(0,Math.sin(t*2.9))**6
      const dip = feed*(1-alert), gather = spring(b,t,look)
      const listen = Math.max(alert,play)*(1-pace)
      const watch = .22+.78*alert
      b.pelvis.position.y = .1-hipHeight + .046*bounce
      b.pelvis.rotation.y = .14*bounce*Math.sin(t*8.5)
      b.neck.spread(.37*(gaze?.neck ?? turn)*watch, -.97*dip-.31*listen-.16*rest+.12*gather)
      b.head.rotation.set(.17*play*Math.sin(t*2.6), .5*turn*watch,
        -.48*dip-.39*listen-.11*rest+.033*Math.sin(t*3.7)-.08*pace, 'YZX')
      const sniff = Math.sin(22*t+.84*Math.sin(t*3.1))*(.67+.32*Math.sin(2.6*t))
      senses(b,t,sniff,dip*(.5+.5*Math.sin(t*14)),gaze?.eyes ?? turn)
      ears.forEach((ear,i) => {
        const s = sides[i]
        ear.trail(t,.062,(at,out) => {
          const flick = Math.max(0,Math.cos(1.68*at+s))**32 * (1-pace)
          const hop = Math.sin(tau*(stride-.13-(t-at)*2.4))
          out.x = s*(.16+.095*Math.sin(.84*at+s)+.32*flick)
          out.y = -.37*s + .46*(gaze?.neck ?? turn) + .38*s*flick
          out.z = (kit && i===0 ? .63 : .085)*(1-.68*listen)*(1-pace)
            + pace*(.83+.17*hop) + .35*dip + .08*flick + .037*Math.sin(at*2.7+s)
        })
      })
      b.brush.trail(t,.042,(at,out) => {
        out.z = .2*listen + .22*pace*Math.sin(tau*stride-13*(t-at)) + .08*Math.sin(at*3)
      })
    },
  }
}

function willow(face: Sculpt) {
  face.tube([[.226,-.069,-.27,.002],[.215,-.051,-.12,.005],[.217,-.05,0,.006],
    [.20,-.042,.108,.005],[.23,-.004,.222,.0035],[.261,.016,.285,.001]],0x735030,7)
  for (let i = 0; i < 7; i++) {
    const z = .126 + i*.021
    const x = .203 + .35*(z-.12)
    const y = -.044 + .34*(z-.105)
    const s = i%2 ? 1 : -1
    face.loft([[x,y,z,.001,.001],[x+.02*s,y+.018,z+.014,.002,.009],
      [x+.052*s,y+.038,z+.043,.0003,.0006]],i%2 ? 0x7d9137 : 0x586c2d,{rings:6,steps:2})
  }
}

const beaverFur = (seal: THREE.Color) => (p: THREE.Vector3, h: number) => {
  const highlight = .13 * Math.sin(p.x*87+p.z*163+Math.cos(p.y*56)*1.2)
  return mix(mix(seal,dark,.64*smooth(h,.5,1)),cinnamon,.33*(1-smooth(h,-.75,.09))+highlight)
}

// Broad, flattened tail with scaly crosshatching and a furred root.
const beaverTail = (seal: THREE.Color): Paint => (p,h,f,t) => {
  const scales = Math.sin((p.x+p.z)*145)*Math.sin((p.x-p.z)*145)
  return mix(color(0x342822),seal,(t<.72 ? .18+.17*scales : .56))
}

function beaverHead(ctx: Coat, parent: THREE.Group, fur: (p: THREE.Vector3, h: number) => THREE.Color, swimming: boolean) {
  const head = joint(parent,'Beaver head',.224,.272)
  const face = new Sculpt(ctx,head,'Beaver muzzle')
  const wet = new Sculpt(ctx,head,'Beaver eyes and rhinarium',true)
  face.loft([[-.103,-.018,0,.077,.085],[-.035,.003,0,.126,.124],[.055,.011,0,.121,.132],
    [.123,-.004,0,.091,.116],[.18,-.016,0,.065,.09],[.218,-.022,0,.033,.054]],
    fur,{rings:26,steps:4,coat:.009,grain:2})
  for (const s of sides) {
    face.oval([-.012,.095,s*.092],[.027,.034,.021],0x573a2b,.2,13)
    face.oval([-.004,.098,s*.103],[.018,.023,.013],0x2e211c,.18,10)
    face.oval([.161,-.031,s*.052],[.062,.052,.049],0x735239,-.24,15)
    wet.oval([.226,.008,.024*s],[.011,.006,.009],0x130f0d,0,8)
    face.tube([[.199,-.062,.055*s,.001],[.207,-.059,.031*s,.004],[.22,-.048,0,.002]],0x281e19)
  }
  eyes(face,wet,.088,.047,.109,.014,0x805431)
  wet.oval([.207,.006,0],[.027,.023,.046],0x28201c,-.19,14)
  face.oval([.161,-.068,0],[.048,.025,.062],0xa67b53,0,12)
  whiskers(face,.196,-.032,.078,.119,true)
  if (swimming) willow(face)
  face.finish()
  wet.finish()
  return head
}

/** The swimming beaver, posed by its lane in index.ts. */
export function beaver(ctx: Coat, root: THREE.Group) {
  const body = new Sculpt(ctx,root,'Beaver coat and paddle')
  const seal = color(0x493227)
  const fur = beaverFur(seal)
  body.loft([[-.415,.152,0,.045,.049],[-.359,.181,0,.136,.145],[-.246,.206,0,.187,.195],
    [-.105,.215,0,.204,.204],[.02,.209,0,.18,.187],[.162,.208,0,.162,.142],
    [.244,.238,0,.137,.12],[.296,.269,0,.069,.08]],fur,
    {rings:28,steps:4,coat:.005,grain:1.5})
  const tailY = .065
  body.loft([[-.692,tailY+.022,0,.007,.016],[-.652,tailY+.025,0,.018,.064],
    [-.555,tailY+.029,0,.025,.093],[-.475,tailY+.046,0,.029,.088],
    [-.396,.099,0,.043,.064],[-.329,.148,0,.067,.088]],beaverTail(seal),{rings:24,steps:6,grain:2})
  body.finish()
  const head = beaverHead(ctx,root,fur,true)
  return (t: number,curiosity=0,turn=0) => {
    head.rotation.y = .12*Math.sin(t*.86)*(1-curiosity) + .63*turn*curiosity
    head.rotation.z = .09 + .045*Math.sin(t*1.72) + .02*Math.sin(t*4) + .26*curiosity
  }
}

/** Five lines run over the back. The cream lines around the eyes are
 * interrupted by the swollen cheek, which can carry a mouthful on one side. */
export function chipmunk(ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  const b = skeleton(root, legs, hipHeight, {
    spine: [[-.04,.045],[-.012,.056],[.012,.052],[.03,.058],[.045,.067],[.06,.074]],
    tail: [[-.074,.048],[-.109,.066],[-.143,.111]],
    eye: [.081,.082,.028,.0067], nose: [.119,.066], ears: [.056,.1,.018],
    fold: [.7,.35],
  })
  const holes = sockets(b)
  const cheeks = sides.map(s => joint(b.head, 'Cheek pouch', .024,-.011,.012*s))
  const trunk = hide(b)
  const skin = new Sculpt(ctx,root,'Chipmunk',false,{
    root, bones: [...trunk.bones,...cheeks],
    weigh(p,amount,shares) {
      const d = Math.hypot((p.x-.083)/.025,(p.y-.061)/.018)
      const full = (1-smooth(d,.29,1.28))*smooth(Math.abs(p.z),.008,.021)
      trunk.weigh(p,amount*(1-full),shares)
      if (full) shares.set(cheeks[p.z > 0 ? 1 : 0],amount*full)
    },
  })
  const russet = color(0x9b5731), cream = color(0xe2bd87)
  const coat: Paint = (p,h) => {
    const flank = mix(ivory,russet,smooth(h,-.84,-.18))
    if (p.x < .046) {
      const winding = .056*Math.sin(91*p.x)
      const band = Math.acos(THREE.MathUtils.clamp(h,-1,1))
      const line = .5+.5*Math.cos(10*band+winding)
      const strength = smooth(p.x,-.075,-.047)*(1-smooth(p.x,.018,.045))*smooth(h,.09,.31)
      return mix(flank,mix(cream,dark,line),strength)
    }
    const d = p.y-.082+.18*(p.x-.078)+.0007*Math.cos(224*p.x)
    const side = smooth(Math.abs(p.z),.007,.017)*(1-smooth(p.x,.099,.118))
    const blaze = 1-smooth(Math.abs(Math.abs(d)-.011),.002,.007)
    return mix(mix(flank,ivory,.89*side*blaze),dark,side*(1-smooth(Math.abs(d),.003,.008)))
  }
  // 40 sides near, 20 on a phone and at middle. Every dark centre and
  // every light centre lands on a vertex at each of those resolutions.
  skin.loft([[-.075,.048,0,.014,.012],[-.062,.05,0,.031,.028],[-.039,.055,0,.037,.034],
    [-.004,.052,0,.033,.03],[.024,.054,0,.029,.026],[.042,.062,0,.026,.023],
    [.057,.072,0,.032,.028],[.076,.073,0,.037,.033],[.092,.072,0,.03,.03],
    [.109,.067,0,.016,.017],[.119,.066,0,.006,.008]],coat,
    { rings: 33, nearRings: ctx.mobile ? 29 : 40, steps: 3, sockets: holes.all, fixedUp: [0,1,0], grain: 5 })
  for (const leg of b.legs) {
    const fur: Paint = (_p,_h,_f,t) => mix(russet,cream,smooth(t,.28,.86))
    if (leg.spec.fore) paw(skin,b,leg,fur,.0115,.006,.017,.0073,8,true)
    else paw(skin,b,leg,fur,.021,.009,.034,.008,9,true)
  }
  sides.forEach((s,i) => {
    const ear = b.ears[i]
    skin.over(fixed(root,ear)).limb(holes.ears[i], [[.056,.1,.019*s,.007,.009],[.054,.109,.023*s,.006,.0115],
      [.052,.118,.024*s,.004,.008],[.052,.121,.025*s,.001,.002]],
      (_p,h,f,t) => mix(chestnut,cream,.85*smooth(Math.abs(f)+.55*t,.72,1.24)+.13*h),{rings:9,steps:2})
  })
  skin.over(tailSkin(b)).limb(holes.tail,[[-.077,.048,0,.01],[-.1,.056,0,.013],[-.126,.078,0,.017],
    [-.147,.111,0,.02],[-.153,.14,0,.016],[-.15,.16,0,.008],[-.144,.168,0,.001]],
    (_p,h,f,t) => mix(mix(chestnut,straw,.73*Math.abs(f)+.12*h),ivory,smooth(t,.78,1)),
    {rings:10,nearRings:15,steps:3,grain:4})
  muzzle(ctx,skin,b,holes.eyes,cream,.005,ivory,.034)
  const average = mix(cream,dark,.5)
  skin.finish(true,groom(ctx,{
    hairs:[1410,880,120,0], root:.76, tip:1.22, length:.005,
    thick: p => p.x < -.075 ? 8 : p.x < .04 && p.y > .025 ? 1 : 0,
    lie(p,n,random,along) {
      const tail = p.x < -.075
      along.set(-.63,tail ? .82 : -.15,n.z*.4).normalize()
      return (tail ? .011 : .004)*(.72+.48*random())
    },
    under(p,_uv,n,c,level) {
      // At far the samples no longer resolve alternating stripes. Preserve
      // the mean over the back and keep the russet sides and pale underside.
      if (level !== 2 || p.x < -.072 || p.x > .042 || p.y < .053) return
      const t = smooth(n.y,.06,.39)
      c.x += t*(average.r*1.34-c.x)
      c.y += t*(average.g*1.34-c.y)
      c.z += t*(average.b*1.34-c.z)
    },
  }))
  return {
    rig:b.rig,
    posture(pose,member,look) {
      const sit = Math.max(look.feed,look.alert,look.play ?? 0)*(1-look.rest)*(1-look.pace)
      sitUp(pose,member,.98*sit,sit,[.083,.022])
    },
    animate(t,look) {
      const {feed,alert,pace,turn,gaze,stride} = look
      const sit = Math.max(feed,alert,look.play ?? 0)*(1-look.rest)*(1-pace)
      const eat = feed*(1-alert)*(1-pace)
      const bite = eat*(.5+.5*Math.sin(t*24)) * smooth(Math.sin(t*1.8),-.68,.28)
      const glance = .4+.6*alert
      const gather = spring(b,t,look)
      b.neck.spread(.38*(gaze?.neck ?? turn)*glance,-.28*sit-.12*eat+.13*gather)
      b.head.rotation.set(.09*alert*Math.sin(3.3*t),.5*turn*glance,-.49*sit-.27*eat-.06*bite,'YZX')
      cheeks.forEach((cheek,i) => {
        const full = eat*(.52+.47*Math.sin(t*2.7+sides[i]*Math.PI*.5))
        cheek.scale.set(1,1+.13*full,1+.46*full)
        b.ears[i].rotation.z = .51*pace+.18*Math.max(0,Math.sin(2.7*t+i))**14
      })
      senses(b,t,.65*Math.sin(t*26),bite,gaze?.eyes ?? turn)
      b.brush.trail(t,.052,(at,out) => {
        const flick = Math.max(0,Math.sin(at*2.1))**15*(1-pace)
        out.z = .84*pace-1.12*sit+.14*pace*Math.sin(tau*stride-35*(t-at))
        out.y = .42*Math.sin(at*4.6)*sit+.61*flick
        out.x = .23*flick-.22*alert
      })
    },
  }
}

/** The beaver of the bank on four jointed legs: a low waddle, up on its tail to groom. */
export function bankBeaver(ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  const trunk = joint(root,'Beaver trunk',0,hipHeight)
  // The sculpt sits on the ground; the torso carries it up by BEAVER_RISE with the hips.
  const torso = joint(trunk,'Beaver torso',0,BEAVER_RISE-hipHeight)
  const body = new Sculpt(ctx,torso,'Beaver coat')
  const seal = color(0x674737)
  const fur = beaverFur(seal)
  body.loft([[-.415,.152,0,.045,.049],[-.359,.181,0,.136,.145],[-.246,.206,0,.187,.195],
    [-.105,.215,0,.204,.204],[.02,.209,0,.18,.187],[.162,.208,0,.162,.142],
    [.244,.238,0,.137,.12],[.296,.269,0,.069,.08]],fur,{rings:28,steps:4,coat:.016,grain:1.5})
  for (const s of sides) {
    const z = s*.128
    body.oval([-.19,.14,z],[.153,.114,.082],0x5b3926,.22,16)
    // The shoulder; the forearm below it is the leg.
    body.loft([[.063,.275,z*.48,.044],[.08,.21,z*.73,.06],[.11,.155,z*.85,.042]],
      (p,h,f,t)=>mix(seal,dark,.3*t),{rings:14,steps:3,coat:.008,direction:1})
  }
  body.finish()
  const tail = joint(torso,'Beaver paddle',-.36,.125)
  const paddle = new Sculpt(ctx,tail,'Beaver paddle')
  paddle.loft([[-.332,-.103,0,.007,.016],[-.292,-.1,0,.018,.064],
    [-.195,-.096,0,.025,.093],[-.115,-.079,0,.029,.088],
    [-.036,-.026,0,.043,.064],[.031,.023,0,.067,.088]],beaverTail(seal),{rings:24,steps:6,grain:2})
  paddle.finish()
  const head = beaverHead(ctx,torso,fur,false)
  const hand = color(0x382b26)
  const joints = legs.map(spec => limb(ctx,root,spec.fore ? 'Beaver foreleg' : 'Beaver hind leg', spec.fore ? {
    lower: [[0,.015,0,.042,.037],[0,-.055,0,.033,.03],[0,-.125,0,.023,.023],[0,-.135,0,.017,.017]],
    cannon: [[0,.008,0,.02],[0,-.03,0,.017],[0,-.038,0,.013]],
    paw: paw => {
      paw.loft([[-.01,.018,0,.016,.018],[.015,.012,0,.014,.022],[.035,.008,0,.008,.016]],seal,{rings:8,steps:2})
      for (let k = -2; k <= 2; k++) {
        paw.tube([[.03,.01,k*.007,.005],[.048,.005,k*.008,.004],[.058-.003*Math.abs(k),.002,k*.009,.001]],hand,6)
      }
    },
    paint: (p,h,f,t) => mix(seal,dark,.3+.5*t),
  } : {
    lower: [[0,.02,0,.055,.048],[0,-.065,0,.042,.037],[0,-.13,0,.028,.028],[0,-.14,0,.02,.02]],
    cannon: [[0,.01,0,.024],[0,-.045,0,.021],[0,-.055,0,.016]],
    // The great webbed hind foot reaches forward of the heel.
    paw: paw => {
      paw.oval([.06,.014,0],[.085,.016,.05],0x43332a,0,12)
      for (let k = -2; k <= 2; k++) {
        paw.tube([[.12,.012,k*.016,.007],[.15,.006,k*.02,.005],[.162-.004*Math.abs(k),.002,k*.022,.001]],hand,6)
      }
    },
    paint: (p,h,f,t) => mix(seal,dark,.35+.5*t),
  }))
  const rig: CreatureRig = { root, trunk, legs: joints, fold: [.5,.3] }
  return {
    rig,
    // Up on its tail to groom, fore paws working at its face.
    posture(pose, member, look) {
      waddle(pose,.07,look.pace)
      sitUp(pose,member,.95*look.rest,look.rest,[.3,.26+BEAVER_RISE])
    },
    animate(t, look) {
      const { feed, alert, turn, rest, pace } = look
      const dip = feed*(1-alert)
      head.rotation.y = .12*Math.sin(t*.86)*(1-alert)*(1-dip) + .63*turn*alert + .2*rest*Math.sin(t*2.3)
      head.rotation.x = .16*alert*(1-pace)*Math.sin(t*1.9)
      head.rotation.z = -.07 + .045*Math.sin(t*1.72) + .02*Math.sin(t*4) + .26*alert
        - (.42 + .05*Math.sin(t*7))*dip + .18*rest*Math.sin(t*3.1)
      // The paddle sways with the waddle and drags: angled down by the body's rise so its
      // tip stays on the ground, lifted a touch at a walk.
      tail.rotation.y = .1*pace*Math.sin(2*Math.PI*look.stride) + .04*Math.sin(t*.4)
      tail.rotation.z = .15 - .04*pace
    },
  }
}
