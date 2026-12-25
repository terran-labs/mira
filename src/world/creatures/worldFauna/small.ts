import * as THREE from 'three/webgpu'
import type { Gaze } from '../gaze'
import type { LegSpec, CreatureMember } from '../plan'
import type { CreaturePose } from '../pose'
import type { CreatureRig } from '../rig'
import { standLeg, solveLimb } from '../rig'
import { Chain, placeOf } from '../chain'
import { fixed, strand, type Hold } from './skin'
import { groom } from './groom'
import type { Coat, Paint, Socket } from './sculpt'
import { Sculpt, color, joint, mix, sides, smooth } from './sculpt'
import { BEAVER, BEAVER_RISE, sitUp, waddle } from './speciesSmall'

const ivory = color(0xede0c7)
const dark = color(0x37251d)
const straw = color(0xb98e62)
const chestnut = color(0x694029)
const ash = color(0x89705d)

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
function hide(b: Bones, haunch = 1): Hold {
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
      const share = (fore ? 1 : haunch) * side * (1 - smooth(patch, .23, 1.18)) * (1 - smooth(p.y / hipY, .62, 1.34))
      spine.weigh(p, amount * (1 - share), shares)
      if (share > 0) shares.set(leg.upper, amount * share)
    },
  }
}

/** The knee folds so far back that the thigh, shin and toes pass through
 * the same vertical slice. Follow the stations round the fold. The sculpt
 * samples the paint and then the hold at each point on that ring. */
function paw(skin: Sculpt, b: Bones, leg: Bones['legs'][number], coat: Paint,
  thigh: number, shin: number, length: number, width: number, rings: number, shape: 'open' | 'compact' | 'tucked' | 'hop' = 'open') {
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
  if (shape === 'tucked' || shape === 'hop') {
    // In a crouch the shin folds against the thigh. The skin spans that
    // fold, then turns back towards the heel as the leg opens.
    const dx = knee.x - hipX, dy = hipY - ankle.y
    const fold = (forward: number, drop: number, side: number, h: number, w: number) =>
      [hipX + dx*forward, hipY - dy*drop, hipZ + sign*thigh*side, thigh*h, thigh*w]
    if (shape === 'hop') {
      // Leave the flank outwards along the socket normal. The first
      // ring fits inside the rim even on the kit's shallower haunch.
      sections[0] = fold(.25,.32,.36,1,.64)
      sections[1] = fold(.27,.48,.51,.99,.59)
      sections[2] = fold(.29,.63,.57,.90,.54)
      sections[3] = fold(.27,.76,.56,.77,.49)
      sections[4] = fold(.20,.87,.50,.59,.43)
      sections[5] = fold(.09,.95,.39,.42,.39)
      sections[6] = fold(-.025,1.02,.29,.34,.35)
      sections[7] = row(ankle.clone().lerp(V(footX,heel,footZ),.24), 0, shin*.71, shin*.77)
    } else {
      // The beaver's first station leaves the hip down and out. Its
      // upper edge continues the barrel before turning towards the knee.
      sections[0] = fold(.29, .23, .54, 1, .66)
      sections[1] = fold(.32, .38, .67, 1, .62)
      sections[2] = fold(.36, .54, .71, .94, .56)
      sections[3] = fold(.38, .7, .65, .84, .53)
      sections[4] = fold(.32, .87, .50, .65, .49)
      sections[5] = fold(.23, .98, .37, .44, .42)
      sections[6] = row(ankle.clone().lerp(calf,.25), out*.48, shin*.77, shin*.91)
    }
  }
  const order = shape === 'compact' ? [0,2,3,5,7,8,9,11,12] : sections.map((_,i) => i)
  let ring = 0
  const hold: Hold = {
    root: b.root, bones: [upper, lower, cannon, foot, b.pelvis],
    weigh(_p, amount, shares) {
      if (shape === 'hop' && ring < 8) {
        // A bounding rabbit folds its shin almost flat against the thigh.
        // The loose skin above the knee stays with the rump as the knee
        // rolls under it. The lower fold follows the hock out of the tuck.
        const hock = smooth(ring, 2.4, 7.1)
        const fold = smooth(ring, 1, 5)
        const bend = (.16 + .48 * fold) * (1 - hock)
        shares.set(b.pelvis, amount * (1 - hock - bend))
        shares.set(upper, amount * bend * (1 - fold))
        shares.set(lower, amount * bend * fold)
        shares.set(cannon, amount * hock)
        return
      }
      const knee = smooth(ring, 1.45, 4.8), hock = smooth(ring, 5.7, 7.86), heel = smooth(ring, 8, 9.65)
      if (knee < 1) {
        const hip = shape === 'tucked' ? .76 * (1 - smooth(ring,0,3.5)) : 0
        if (hip) shares.set(b.pelvis, amount * (1 - knee) * hip)
        shares.set(upper, amount * (1 - knee) * (1 - hip))
      }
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
  pad: number, chin: THREE.Color, whisker: number, mask?: (p: THREE.Vector3, base: THREE.Color) => THREE.Color) {
  const { root, eyes, head, nose, jaw, build } = b
  const [x, y, z, r] = build.eye
  const [u, v] = build.nose
  const wet = new Sculpt(ctx, root, 'Eyes and nose', true, fixed(root, eyes))
  for (const [i, edge] of orbits.entries()) {
    const s = sides[i]
    const ring = (d: number, h: number, w: number) => [x + d*r*.32, y, s*(z + d*r), h*r, w*r]
    const lid = strand(root, head, [{ bone: eyes, at: V(x, y, z*s), way: edge.way, soft: r*.37 }])
    skin.over(lid).limb(edge, [ring(-.33,1.51,1.67), ring(.08,1.17,1.37), ring(.16,.9,1.1), ring(.08,.73,.88)],
      (p,h,_f,t) => mix(mask ? mask(p,brow) : mix(brow,ivory,.11+.11*h),dark,smooth(t,.32,.79)),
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
  const b = skeleton(root, legs, hipHeight, kit ? {
    spine: [[-.075,.088],[-.027,.105],[.027,.113],[.047,.13],[.065,.15],[.089,.172]],
    tail: [[-.13,.11],[-.145,.119],[-.158,.133]],
    eye: [.116,.191,.065,.0154], nose: [.169,.156], ears: [.074,.236,.028], fold: [.62,.32],
  } : {
    spine: [[-.09,.1],[-.028,.124],[.032,.129],[.061,.139],[.079,.164],[.098,.187]],
    tail: [[-.152,.121],[-.167,.13],[-.18,.144]],
    eye: [.125,.203,.053,.0119], nose: [.19,.164],
    ears: [.082,.239,.023], fold: [.6,.3],
  })
  // The elbows fold back into the breast. Open the sockets over the fold,
  // so the coat runs down over it when the rabbit tucks its paws in.
  for (const { spec, socket, knee } of b.legs) {
    if (spec.fore) {
      socket.at.x += .53 * (knee.x - spec.hipX)
      socket.at.y = .61 * spec.hipY
      socket.along = .029
      socket.across = .024
    } else {
      socket.at.x += .26 * (knee.x - spec.hipX)
      socket.at.y = .80 * spec.hipY
      socket.at.z = spec.hipZ * 1.36
      socket.way.set(.06, -.74, .67 * Math.sign(spec.hipZ))
      socket.along = .056
      socket.across = .037
    }
  }
  const holes = sockets(b)
  const skin = new Sculpt(ctx, root, 'Cottontail', false, hide(b, .18))
  const ticked = color(kit ? 0x93735a : 0x836249)
  const rust = color(0xa65e36)
  const [snout] = b.build.nose, [earX,earY,earZ] = b.build.ears
  const [hx,hy] = b.build.spine[0]
  const loin = b.loin.position.clone(), breast = b.chest.position.clone()
  const tailX = b.build.tail[0][0]
  const coat: Paint = (p,h) => {
    const stripe = (1-smooth(Math.abs(p.z),.004,.036))*smooth(h,.58,.96)
    const nape = smooth(p.y,.134,.225)*(1-smooth(Math.abs(p.x-.048),0,.062))
    const top = mix(mix(ticked,dark,.19*smooth(h,.14,1)+.21*stripe),rust,nape*.43)
    const bib = (1-smooth(h,-.91,-.38)) * (.72+.2*smooth(p.x,.08,.18))
    const blaze = smooth(p.x,.105,.17)*(1-smooth(Math.abs(h+.24),.1,.58))
    return mix(mix(top, straw, .54*blaze), ivory, bib)
  }
  skin.loft(kit ? [
    [-.138,.096,0,.026,.029],[-.123,.104,0,.063,.065],[-.091,.106,0,.088,.081],
    [-.055,.104,0,.091,.083],[-.024,.104,0,.085,.08],[.008,.106,0,.082,.075],
    [.028,.117,0,.091,.071],[.042,.13,0,.095,.069],[.055,.143,0,.097,.068],
    [.073,.154,0,.094,.069],[.088,.166,0,.087,.071],[.108,.172,0,.079,.07],
    [.13,.172,0,.069,.063],[.145,.166,0,.054,.055],[.159,.158,0,.036,.042],
    [.166,.155,0,.023,.027],[snout,.156,0,.008,.011],
  ] : [[-.16,.109,0,.027,.028],[-.148,.114,0,.065,.059],[-.115,.12,0,.091,.08],
    [-.076,.123,0,.101,.085],[-.034,.12,0,.094,.081],[.008,.112,0,.089,.077],
    [.038,.116,0,.09,.071],[.059,.132,0,.091,.065],[.074,.147,0,.091,.056],
    [.086,.161,0,.089,.055],[.1,.177,0,.078,.057],[.118,.187,0,.066,.058],
    [.134,.185,0,.061,.052],[.15,.177,0,.048,.044],[snout-.014,.165,0,.03,.034],
    [snout-.004,.163,0,.02,.024],[snout,.164,0,.007,.011]], coat,
    { rings: 18, nearRings: 30, steps: 3, fixedUp: [0,1,0], sockets: holes.all, grain: 3 })
  for (const leg of b.legs) {
    // A folded leg turns through half a circle. Keep the light belly on
    // the underside, even when the top of a ring turns to face the ground.
    const fur: Paint = (p,_h,f,t) => {
      const h = (p.y - leg.spec.hipY) / (leg.spec.fore ? .085 : .096)
      const down = leg.spec.fore ? h : h * smooth(t,.23,.75)
      return mix(coat(p,down,f,t), ivory, .62*smooth(t,.31,1))
    }
    if (leg.spec.fore) paw(skin,b,leg,fur,.028,kit ? .019 : .016,.035,.015,10)
    else paw(skin,b,leg,fur,.047,kit ? .021 : .019,kit ? .073 : .09,.018,12,'hop')
  }
  // The tail runs backwards, so the positive side of a ring faces down.
  skin.over(tailSkin(b)).limb(holes.tail, [[-.004,.002,.021],[-.016,.006,.026],
    [-.029,.016,.025],[-.038,.029,.015],[-.042,.037,.004]]
    .map(([x,y,r]) => [tailX+x,b.build.tail[0][1]+y,0,r,.94*r]),
    (_p,h) => mix(ticked,ivory,smooth(h,-.64,.2)), {rings: 11, steps: 2, grain: 3})
  const pink = color(0xb57b6b)
  const ears = b.ears.map((ear, i) => {
    const length = (snout-earX)*(kit ? .67 : .98)
    const s = sides[i], tip = joint(ear, 'Ear bend', -.12*length,.48*length,s*.007)
    const ring = (t: number, h: number, w: number) =>
      [earX-length*(.17*t+.04*Math.sin(t*Math.PI)),earY+t*length,s*(earZ+.014*t),h,w*(kit ? .83 : 1)]
    const hold = strand(root, ear, [{bone: tip, at: V(earX-.12*length,earY+.48*length), way: V(-.18,1), soft: .31*length}])
    skin.over(hold).limb(holes.ears[i], [ring(0,.011,.011),ring(.16,.011,.019),ring(.36,.01,.024),
      ring(.64,.009,.025),ring(.85,.007,.021),ring(.961,.005,.013),ring(1,.002,.004)],
      (_p,h,f,t) => {
        const rim = mix(ticked,dark,smooth(t,.63,.96))
        const lining = mix(pink,ivory,.83*smooth(Math.abs(f)+.74*t,.25,1.05))
        return mix(rim,lining,(1-smooth(h,-.55,.05))*(1-smooth(t,.74,.95)))
      }, {rings: 12, nearRings: 16, steps: 3, grain: 4})
    return new Chain([ear,tip], joint(tip,'Ear tip',-.01,.52*length),[1.16,.66],[.74,.26])
  })
  muzzle(ctx,skin,b,holes.eyes,ash,.011,ivory,.07, p => {
    const h = (p.y-b.build.eye[1]) / .06
    return mix(coat(p,h,0,0), straw, .17+.12*h)
  })
  skin.finish(true, groom(ctx, {
    hairs: [2700,1610,420,0], length: .009, root: .82, tip: 1.14,
    thick: p => p.y > earY+.01 ? .82 : p.x > .093 || p.y < .022 ? 0 : p.x < tailX ? 2 : 1,
    lie(p,n,random,along,hair) {
      if (p.y > earY+.01) {
        along.set(-.12,.8,-n.z*.56).normalize()
        return .004
      }
      const tail = p.x < tailX
      along.set(-.74,(tail ? .78 : -.46)+.14*random(),n.z*.25).normalize()
      hair.shade.multiplyScalar(.67+.62*random())
      hair.spread = 1.25
      // At the rounded tip the hairs point straight out of the white tuft.
      const trim = tail && !kit ? .008*smooth(tailX-p.x,.012,.036) : 0
      return (tail ? .012-trim : kit ? .011 : .008)*(.69+.54*random())
    },
  }))
  return {
    rig: b.rig, lookout: true,
    posture(pose,member,look) {
      const upright = Math.max(look.alert,look.play ?? 0)*(1-look.pace)
      sitUp(pose,member,.85*upright,upright,kit ? [.112,.117] : [.13,.136])
      // The rig tips the long hind toes down as they leave the ground.
      // Tuck all four paws into the arc between takeoff and first contact.
      const bound = pose.gait?.bound
      if (!bound || !look.pace) return
      const phase = pose.stride - bound.at
      const flight = (phase - Math.floor(phase)) / bound.span
      const lift = flight < 1 ? Math.sin(Math.PI * flight) ** 2 * look.pace * member.spec.scale : 0
      for (let i=0; i<4; i++) {
        const foot = pose.feet[i]
        if (foot.stance) continue
        const tuck = (i < 2 ? .016 : .028) * lift
        foot.y += tuck
        foot.lift += tuck
        if (i < 2) continue
        const ease = smooth(foot.swing,0,.18)*(1-smooth(foot.swing,.18,.52))
        const reach = ease*look.pace*member.spec.scale*(kit ? .045 : .061)
        foot.x -= pose.hx*reach
        foot.z -= pose.hz*reach
      }
    },
    animate(t,look) {
      const { feed, alert, rest, pace, turn, gaze, stride } = look
      const play = (look.play ?? 0)*(1-pace)
      const bounce = play*Math.max(0,Math.sin(t*2.9))**6
      const dip = feed*(1-alert), gather = spring(b,t,look)
      const listen = Math.max(alert,play)*(1-pace)
      const watch = .22+.78*alert
      const flex = gather*(kit ? .76 : 1)
      b.pelvis.position.set(hx+.017*flex,hy-hipHeight+.046*bounce,0)
      b.loin.position.set(loin.x-.026*flex,loin.y+.011*flex,0)
      b.chest.position.set(breast.x-.019*flex,breast.y-.011*flex,0)
      b.pelvis.rotation.z += .11*gather
      b.loin.rotation.z -= .14*gather+.095*dip
      b.chest.rotation.z -= .045*gather+.16*dip
      b.pelvis.rotation.y = .14*bounce*Math.sin(t*8.5)
      b.neck.spread(.37*(gaze?.neck ?? turn)*watch, -.714*dip-.31*listen-.16*rest+.12*gather)
      b.head.rotation.set(.17*play*Math.sin(t*2.6), .5*turn*watch,
        -.48*dip-.39*listen-.11*rest+.033*Math.sin(t*3.7)-.08*pace, 'YZX')
      const sniff = Math.sin(22*t+.84*Math.sin(t*3.1))*(.67+.32*Math.sin(2.6*t))
      senses(b,t,sniff,dip*(.5+.5*Math.sin(t*14)),gaze?.eyes ?? turn)
      ears.forEach((ear,i) => {
        const s = sides[i]
        ear.trail(t,.062,(at,out) => {
          const flick = Math.max(0,Math.cos(1.68*at+s))**32 * (1-pace)
          const hop = Math.cos(tau*(stride-.04-(t-at)*1.75))
          out.x = s*(.21+.065*s+.08*Math.sin(.84*at+s)+.32*flick)
          out.y = -.37*s + .46*(gaze?.neck ?? turn) + .38*s*flick
          out.z = (kit && i===0 ? .56 : .09+.15*s)*(1-.54*listen)*(1-.56*pace)
            + pace*(.59+.32*hop) + .35*dip + .08*flick + .037*Math.sin(at*2.7+s)
        })
      })
      b.brush.trail(t,.042,(at,out) => {
        out.z = .14*listen - pace*(.17+.21*Math.cos(tau*(stride-.86)-13*(t-at))) + .055*Math.sin(at*3)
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

/** Bank and water share the same hide, paws and paddle. The wet coat
 * lies flatter, especially where the back breaks the surface. */
function beaverBody(ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number, swimming: boolean) {
  const b = skeleton(root,legs,hipHeight,{
    spine: [[-.19,.21],[-.054,.257],[.065,.258],[.13,.272],[.175,.301],[.224,.322]],
    tail: [[-.391,.189],[-.528,.039],[-.633,.025]],
    eye: [.312,.364,.111,.016], nose: [.431,.326], ears: [.211,.405,.089],
    fold: [.5,.3],
  })
  const seal = color(swimming ? 0x513728 : 0x72503a), hand = color(0x3d2e25)
  const muzzleFur = color(0x9d7351), winter = color(0xa78260)
  const fur: Paint = (p,h) => {
    const crown = smooth(h,.15,.95), bib = (1-smooth(h,-.84,.1))*smooth(p.x,-.22,.29)
    const fleck = Math.sin(p.x*87+p.z*163+Math.cos(p.y*56)*1.2)
    const guard = mix(seal,dark,.36*crown+.08*fleck)
    return mix(mix(guard,winter,.63*bib),muzzleFur,.68*smooth(p.x,.314,.429))
  }
  const skin = new Sculpt(ctx,root,'Beaver',false,hide(b,.34))
  const palms: THREE.Group[] = []
  for (const { socket, spec } of b.legs) {
    if (spec.fore) continue
    socket.at.x += .027
    socket.at.y = spec.hipY - .017
    socket.at.z = spec.hipZ * 1.43
    socket.along = .119
    socket.across = .088
    socket.way.set(.11,-.69,.72*Math.sign(spec.hipZ))
  }
  const holes = sockets(b)
  skin.loft([[-.416,.198,0,.037,.049],[-.382,.222,0,.113,.125],
    [-.318,.244,0,.166,.179],[-.216,.255,0,.197,.207],[-.119,.252,0,.198,.203],
    [-.034,.25,0,.188,.188],[.052,.254,0,.17,.163],[.13,.271,0,.146,.141],
    [.177,.294,0,.132,.124],[.224,.314,0,.128,.123],[.27,.32,0,.125,.13],
    [.312,.32,0,.111,.121],[.349,.315,0,.092,.107],[.39,.306,0,.072,.092],
    [.424,.304,0,.048,.072],[.441,.301,0,.021,.038]],fur,
    {rings:18,nearRings:28,steps:3,fixedUp:[0,1,0],sockets:holes.all,grain:1.9})

  for (const leg of b.legs) {
    const {fore,footX:x,footZ:z} = leg.spec
    const coat: Paint = (p,h,f,t) => {
      const base = fore ? seal : mix(fur(p,(p.y-.25)/.20,f,t),seal,smooth(t,0,.43))
      return mix(base,hand,smooth(t,.39,.76))
    }
    // The ground rig aims a carried foot toe down. For grooming, turn
    // the palm and its fingers back towards the muzzle at the wrist.
    const pad = fore && !swimming ? joint(leg.foot,'Palm',0,leg.spec.ankle) : leg.foot
    if (fore) {
      palms.push(pad)
      paw(skin,b,{ ...leg, foot:pad },coat,.057,.031,.045,.023,13)
    } else paw(skin,b,leg,coat,.099,.043,.144,.059,14,'tucked')
    // The web holds the rear toes together almost to the tips. The
    // fingers split nearer the palm, with the middle one reaching first.
    skin.over(fixed(root,pad))
    for (let i=-2;i<=2;i++) {
      const inset = Math.abs(i)
      const digits = fore ? [[x+.022,.01,z+i*.007,.0056],[x+.043,.006,z+i*.008,.005],
        [x+.062-.004*inset,.002,z+i*.01,.0012]] : [[x+.072,.015,z+i*.017,.009],
        [x+.13,.009,z+i*.021,.007],[x+.166-.008*inset,.002,z+i*.025,.0017]]
      skin.loft(digits,(p,h,f,t) => mix(hand,ash,smooth(t,.68,1)),{rings:6,steps:1,near:true})
    }
  }
  for (const [i,s] of sides.entries()) {
    skin.over(fixed(root,b.ears[i])).limb(holes.ears[i],[
      [.209,.398,.082*s,.021,.022],[.209,.417,.092*s,.026,.024],
      [.21,.437,.102*s,.022,.018],[.21,.446,.103*s,.009,.007]],
    (p,h,f,t) => mix(dark,seal,.26+.74*smooth(t,.46,.94)),{rings:10,steps:2})
    skin.over(fixed(root,b.head)).oval([.386,.295,s*.052],[.058,.05,.048],muzzleFur,-.23,13,true)
  }
  muzzle(ctx,skin,b,holes.eyes,seal,.04,winter,.111, p =>
    mix(seal,muzzleFur,.16*smooth(p.y,.352,.376)))
  // The broad end is nearly flat. A crosshatch follows it as it bends.
  const paddle = color(0x302622)
  skin.over(tailSkin(b)).limb(holes.tail,[[-.388,.191,0,.048,.075],
    [-.413,.161,0,.043,.073],[-.444,.115,0,.036,.067],[-.477,.074,0,.03,.071],[-.528,.039,0,.024,.082],
    [-.593,.028,0,.024,.095],[-.654,.024,0,.02,.083],[-.694,.022,0,.014,.059],
    [-.716,.021,0,.006,.018]],(p,h,f,t) => {
      const scales = Math.sin((p.x+p.z)*91)*Math.sin((p.x-p.z)*91)
      return mix(paddle,seal,.73*(1-smooth(t,.03,.39))+.25+.24*scales)
    },{rings:13,nearRings:21,steps:3,axis:[0,0,1],grain:2})
  skin.finish(true,groom(ctx,{
    hairs:swimming ? [1110,330,40,0] : [2280,740,153,0],length:swimming ? .011 : .022,root:.85,tip:1.26,
    thick(p,n) {
      if (p.x < -.412 || p.x > .36 || p.y < .087) return 0
      return .35 + .78*Math.abs(n.y)+.31*Math.abs(n.x)
    },
    lie(p,n,random,along) {
      along.set(-1,-.46+.21*random(),.23*n.z)
      along.addScaledVector(n,-n.dot(along)).normalize()
      return (swimming ? .01 : .023)*(.62+.63*random())*(1-.66*smooth(p.x,.18,.35))
    },
  }))
  if (swimming) {
    const twig = new Sculpt(ctx,b.head,'Willow',false,fixed(root,b.jaw))
    willow(twig)
    twig.finish()
  }
  return { ...b, palms }
}

/** Front paws folded below the chin. The web opens on the power stroke,
 * turns edge on for the recovery, and trails while the animal looks up. */
export function beaver(ctx: Coat, root: THREE.Group) {
  const legs = BEAVER.legs
  const height = legs.reduce((sum,leg) => sum+leg.hipY,0)/legs.length
  const b = beaverBody(ctx,root,legs,height,true)
  const { trunk } = b.rig
  const angle = new THREE.Euler()
  const goal = { at: V(0,0), turn: new THREE.Quaternion(), pole: V(0,0) }
  // The swimming frame in the habitat already follows the surface, including
  // the bow wave and the pitch on the way into the lodge.
  trunk.position.y = height-BEAVER_RISE-.043
  return (t: number, curiosity=0, turn=0) => {
    // The waterline controller hides this frame at the end of a dive.
    // All parts of the skin descend from the trunk, including the willow.
    trunk.scale.setScalar(root.visible ? 1 : 0)
    if (!root.visible) return
    const swim = 1-.77*curiosity
    const steer = .63*turn*curiosity+.12*Math.sin(t*.86)*(1-curiosity)
    const phase = t*6.3
    b.pelvis.rotation.y = .06*swim*Math.sin(phase)
    b.loin.rotation.y = -.045*swim*Math.sin(phase-.47)
    b.chest.rotation.y = .16*steer
    // Lift the jaw clear of the ordinary bow ripple. The waterline frame
    // still carries the head and the willow under on the way into the lodge.
    b.neck.spread(.43*steer,.12+.065*curiosity)
    b.head.rotation.set(0,.41*steer,.045+.074*curiosity+.016*Math.sin(phase))
    senses(b,t,.54*Math.sin(t*13),0,turn)
    for (const leg of b.legs) {
      const s = Math.sign(leg.spec.hipZ)
      if (leg.spec.fore) {
        goal.at.set(.222,.042,.045*s)
        goal.pole.set(-1,-.24,.27*s)
        angle.set(0,.41*s,-.55,'YZX')
      } else {
        const kick = phase+s*.39
        const back = .5-.5*Math.cos(kick)
        const open = swim*smooth(Math.sin(kick),-.58,.86)
        goal.at.set(-.174-.166*back*swim,.034+.036*back,s*(.133+.078*open))
        goal.pole.set(.63,-.23,.62*s)
        // Press back with the broad web. Bring it forward flat under the body.
        angle.set(s*(.10+.17*open),s*(.17-.42*open),-2.69+.98*open-.32*back,'ZXY')
      }
      goal.turn.setFromEuler(angle)
      solveLimb(leg,root,leg.spec,goal)
    }
    b.brush.trail(t,.105,(at,out) => {
      out.y = -.8*steer+.23*swim*Math.sin(3.15*at)
      out.x = .31*steer
      out.z = .078*Math.sin(6.3*at)
    })
    b.tail[0].rotation.z -= .94
    b.tail[1].rotation.z += .8
  }
}

/** Five lines run over the back. The cream lines around the eyes are
 * interrupted by the swollen cheek, which can carry a mouthful on one side. */
export function chipmunk(ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  const b = skeleton(root, legs, hipHeight, {
    spine: [[-.044,.041],[-.014,.046],[.02,.045],[.037,.048],[.051,.052],[.065,.056]],
    tail: [[-.081,.045],[-.107,.075],[-.127,.121]],
    eye: [.082,.064,.025,.0065], nose: [.122,.05], ears: [.058,.078,.018],
    fold: [.7,.35],
  })
  const holes = sockets(b)
  const cheeks = sides.map(s => joint(b.head, 'Cheek pouch', .021,-.013,.011*s))
  const seed = joint(b.jaw, 'Seed', .031,-.016)
  const trunk = hide(b)
  const skin = new Sculpt(ctx,root,'Chipmunk',false,{
    root, bones: [...trunk.bones,...cheeks],
    weigh(p,amount,shares) {
      const d = Math.hypot((p.x-.086)/.024,(p.y-.043)/.015)
      const full = (1-smooth(d,.29,1.28))*smooth(Math.abs(p.z),.008,.021)
      trunk.weigh(p,amount*(1-full),shares)
      if (full) shares.set(cheeks[p.z > 0 ? 1 : 0],amount*full)
    },
  })
  const russet = color(0x945d3d), buff = color(0xc19667), grey = color(0x887461)
  const cream = color(0xefdaa9)
  const mask = (p: THREE.Vector3, base: THREE.Color) => {
    // A dark stroke runs from the nose through the eye to the ear. Follow
    // it over the orbital rim so the lid never cuts a square out of the stripe.
    const d = Math.abs(p.y-.064+.25*(p.x-.082))
    const side = smooth(Math.abs(p.z),.008,.019)*smooth(p.x,.056,.069)*(1-smooth(p.x,.103,.121))
    const line = 1-smooth(Math.abs(d-.0105),.0016,.0056)
    return mix(mix(base,cream,side*line),dark,side*(1-smooth(d,.0034,.0073)))
  }
  const coat: Paint = (p,h) => {
    const base = mix(buff,russet,Math.max(1-smooth(p.x,-.079,-.032),smooth(p.x,.019,.065)))
    const flank = mix(ivory,base,smooth(h,-.83,-.23))
    if (p.x >= .049) return mask(p,flank)
    // Each half has two outer black stripes with buff between them.
    // Only the channel beside the centre stripe on each side is cream.
    const band = Math.acos(THREE.MathUtils.clamp(h,-1,1))
    // Let the outside stripe end above the thigh, before its forward
    // sweep can cut a square out of it. Each tip narrows to its centre.
    const stripe = Math.round(5*band/Math.PI)
    const offset = Math.abs(band - stripe*Math.PI/5)
    const across = Math.min(4,(5*band/Math.PI)**2)
    const ends = smooth(p.x,-.078+.01*across,-.053+.01*across) *
      (1-smooth(p.x,.025-.003*across,.049-.002*across))
    const ink = 1-smooth(offset,.05*ends,.06+.24*ends)
    const light = 1-smooth(Math.abs(band-Math.PI/10),.06,.3)
    const field = mix(grey,cream,light)
    return mix(flank,mix(field,dark,ink),ends*smooth(h,.02,.26))
  }
  // Forty samples near, twenty on a phone and at middle. Each dark and
  // light centre lands on a vertex at all three resolutions.
  skin.loft([[-.083,.045,0,.012,.012],[-.07,.046,0,.025,.023],[-.055,.048,0,.029,.028],
    [-.036,.048,0,.03,.029],[-.014,.046,0,.029,.028],[.008,.044,0,.028,.026],
    [.024,.043,0,.027,.025],[.04,.045,0,.026,.024],[.053,.049,0,.026,.024],
    [.065,.053,0,.028,.027],[.078,.054,0,.028,.029],[.086,.053,0,.026,.028],
    [.096,.052,0,.022,.025],[.106,.051,0,.016,.02],[.115,.05,0,.01,.012],
    [.122,.05,0,.005,.0065]],coat,
    { rings: 33, nearRings: ctx.mobile ? 29 : 40, steps: 2, sockets: holes.all, fixedUp: [0,1,0], grain: 5 })
  for (const leg of b.legs) {
    const fur: Paint = (_p,_h,_f,t) => mix(buff,cream,smooth(t,.32,.86))
    if (leg.spec.fore) {
      paw(skin,b,leg,fur,.011,.0054,.012,.0066,8,'compact')
      const {footX:x,footZ:z} = leg.spec
      skin.over(fixed(root,leg.foot))
      for (const finger of [-1,0,1]) {
        skin.tube([[x+.007,.003,z+.0029*finger,.0016],[x+.013,.0022,z+.0034*finger,.00145],
          [x+.017-.002*Math.abs(finger),.0013,z+.0039*finger,.00052]],buff,4,1)
      }
    } else paw(skin,b,leg,fur,.017,.008,.032,.0077,9,'compact')
  }
  // Ears sweep about one transverse axis, leaving room for the seed
  // and both independent cheek pouches in the family skeleton.
  sides.forEach((s,i) => {
    skin.over(fixed(root,b.ears[0])).limb(holes.ears[i], [[.058,.077,.018*s,.006,.0085],
      [.056,.085,.021*s,.0055,.0105],[.053,.091,.022*s,.004,.008],[.052,.094,.023*s,.001,.002]],
      (_p,h,f,t) => mix(chestnut,cream,.85*smooth(Math.abs(f)+.55*t,.72,1.24)+.13*h),{rings:9,steps:2})
  })
  skin.over(tailSkin(b)).limb(holes.tail,[[-.083,.045,0,.004,.005],[-.101,.06,0,.005,.007],
    [-.119,.088,0,.009,.011],[-.128,.115,0,.011,.0135],[-.131,.138,0,.008,.011],
    [-.129,.156,0,.004,.007],[-.124,.164,0,.0015,.0025]],
    (_p,h,f,t) => mix(mix(dark,ash,.18+.41*Math.abs(h)),ivory,smooth(Math.abs(f)+.3*smooth(t,.76,1),.72,1.06)),
    {rings:10,nearRings:15,steps:3,grain:4,axis:[0,0,1]})
  muzzle(ctx,skin,b,holes.eyes,russet,.0046,ivory,.031,mask)
  skin.over(fixed(root,seed)).loft([[.107,.0415,0,.001],[.112,.0415,0,.0048,.0058],
    [.117,.0415,0,.004],[.121,.0415,0,.0006]],(_p,h) => mix(chestnut,straw,.51+.4*h),
    {rings:7,steps:1,near:true})
  const ground = mix(dark,grey,.31), bars = mix(grey,cream,.53)
  skin.finish(true,groom(ctx,{
    hairs:[1260,960,120,0], root:.88, tip:1.24, length:.005,
    thick: p => p.x < -.083 ? 9 : p.x < .04 && p.y > .025 ? 1 : 0,
    lie(p,n,random,along,hair) {
      if (p.x < -.083) {
        const tip = smooth(p.y,.08,.155)
        along.set(-.74+tip,.84,n.z*.55).normalize()
        hair.flare = .13
        hair.spread = 1.52
        hair.tip = 1.37
        return .006*(.69+.39*random())
      }
      along.set(-.63,-.15,n.z*.4).normalize()
      return .004*(.72+.48*random())
    },
    under(p,_uv,n,c,level) {
      // Eleven samples round the distant body resolve two light bars.
      // Keep them over the darker average of the back between the bars.
      if (level !== 2 || p.x < -.072 || p.x > .042 || p.y < .043) return
      const t = smooth(n.y,.04,.36)
      const bar = 1-smooth(Math.abs(Math.abs(p.z)-.014),.001,.012)
      const shade = mix(ground,bars,bar)
      c.x += t*(shade.r*1.34-c.x)
      c.y += t*(shade.g*1.34-c.y)
      c.z += t*(shade.b*1.34-c.z)
    },
  }))
  // Use the stop clock for the hands, the bite and the pouches alike.
  // A short silent beat between seeds leaves just the ears listening.
  let eat = 0, bite = 0, twist = 0, side = 0, pause = 0
  const seated = (look: SmallLook) => Math.max(look.feed,look.alert,look.play ?? 0)*(1-look.rest)*(1-look.pace)
  return {
    rig:b.rig,
    posture(pose,member,look) {
      const sit = seated(look), t = pose.since
      eat = look.feed*(1-look.alert)*(1-look.rest)*(1-look.pace)
      pause = smooth(Math.cos(3*t),.46,.87)*eat
      const busy = eat-pause
      bite = busy*(.5+.5*Math.sin(32*t))
      twist = busy*Math.sin(16*t)
      side = Math.sin(3*t)*(1-pause)
      sitUp(pose,member,.97*sit,sit,[.052+.018*eat+.005*twist,.005+.006*eat-.004*bite],.38,.7*twist)
    },
    animate(t,look) {
      const {alert,pace,turn,gaze,stride} = look
      const sit = seated(look), glance = (.4+.6*alert)*(1-eat)
      const gather = spring(b,t,look)
      b.chest.rotation.z *= 1-pause
      b.neck.spread(.38*(gaze?.neck ?? turn)*glance,-.27*sit-.17*eat+.13*gather)
      b.head.rotation.set(.09*alert*Math.sin(3.3*t),.5*turn*glance,-.48*sit-.21*eat-.055*bite+.07*pause,'YZX')
      cheeks.forEach((cheek,i) => {
        const full = eat*(.5+.5*side*sides[i])
        cheek.scale.set(1,1+.25*full,1+.83*full)
      })
      b.ears[0].rotation.z = .51*pace+.23*Math.max(0,Math.sin(2.7*t))**14-.18*pause
      senses(b,t,.65*Math.sin(t*26)*(1-pause),bite,gaze?.eyes ?? turn)
      seed.scale.setScalar(Math.max(.0001,smooth(eat,.55,.95)))
      seed.rotation.set(twist*.66,twist*.36,.32*side)
      b.brush.trail(t,.052,(at,out) => {
        const flick = Math.max(0,Math.sin(at*2.1))**15*(1-pace)*(1-pause)
        out.z = -1.06*sit+.1*pace*Math.sin(tau*stride-35*(t-at))
        out.y = .36*Math.sin(at*4.6)*sit*(1-pause)+.61*flick
        out.x = .23*flick-.22*alert
      })
      // Bow the brush sideways when raised. The run draws it upright.
      const bow = 1-.8*pace
      b.tail[0].rotation.x += .14*bow
      b.tail[1].rotation.x -= .26*bow
      b.tail[2].rotation.x -= .14*bow
      // Straighten the resting hook from the root outwards in a run.
      b.tail[0].rotation.z -= .72*pace
      b.tail[1].rotation.z += .36*pace
      b.tail[2].rotation.z += .32*pace
    },
  }
}

/** A rolling walk. Sitting to wash, the tail becomes a third support. */
export function bankBeaver(ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  const b = beaverBody(ctx,root,legs,hipHeight,false)
  const at = V(0,0)
  const [base,heel,tip] = b.tail
  const [[x,y],[u,v]] = b.build.tail
  const length = Math.hypot(x-u,y-v), fall = Math.atan2(y-v,x-u)
  let wash = 0, stroke = 0, rise = 0
  return {
    rig: b.rig,
    posture(pose,member,look) {
      waddle(pose,.07,look.pace)
      const phase = pose.since * 8
      wash = look.rest*smooth(Math.sin(pose.since*2.6),-.94,-.15)
      stroke = wash*Math.sin(phase)
      const before = pose.y
      sitUp(pose,member,.69*look.rest,look.rest,[.257+.012*wash,.043+.012*wash*Math.cos(phase)],.72,.34*stroke)
      rise = (pose.y-before)/member.spec.scale
    },
    animate(t,look) {
      const { feed, alert, turn, rest, pace, stride, gaze } = look
      const dip = feed*(1-alert)*(1-rest)
      const sway = Math.sin(tau*stride)*pace
      const glance = .18*Math.sin(t*.86)*(1-alert)*(1-dip)*(1-rest)
      b.pelvis.rotation.y = .059*sway
      b.loin.rotation.y = -.086*sway
      b.chest.rotation.set(-.036*sway,.09*alert*(gaze?.chest ?? turn),.012*Math.sin(t*3))
      b.neck.spread(.34*(gaze?.neck ?? turn)*alert+glance,-.34*rest-.69*dip+.14*alert)
      b.head.rotation.set(.16*alert*(1-pace)*Math.sin(t*1.9),.57*turn*alert,
        -.045+.022*Math.sin(2*t)+.17*alert-.45*rest-.42*dip-.09*wash,'YZX')
      senses(b,t,Math.sin(t*12),(.5+.5*Math.sin(t*15))*(dip+.5*wash),gaze?.eyes ?? turn)
      b.ears.forEach((ear,i) => { ear.rotation.z = .21*Math.max(0,Math.sin(2.3*t+i))**12 })
      b.palms.forEach((palm,i) => {
        const side = Math.sign(b.legs[i].spec.hipZ)
        palm.rotation.set(0,side*.69*rest,rest*(1.94+.25*side*stroke),'ZYX')
      })
      // sitUp lifts the root. Measure the heel above the original ground
      // and leave room for the edge pointing down when the paddle rolls.
      placeOf(base,root,at)
      const bank = .17*(1-rest)*(1-pace)
      const slope = Math.asin(THREE.MathUtils.clamp((at.y+rise-v+.009*rest-.015*pace-.019*bank)/length,-1,1))-fall
      base.rotation.set(0,.13*sway+.038*Math.sin(t*.7),slope-b.rig.trunk.rotation.z)
      heel.rotation.set(bank,0,-slope,'ZXY')
      tip.rotation.y = .06*pace*Math.sin(tau*(stride-.14))
    },
  }
}
