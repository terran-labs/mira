/** Glacial family (#1012). Body-space lofts share their joints and one skin across all three distances. */
import * as THREE from 'three/webgpu'
import type { CreatureMember, LegSpec } from '../plan'
import type { CreaturePose } from '../pose'
import type { CreatureRig } from '../rig'
import { placeOf } from '../chain'
import { Sculpt, sides, color, mix, smooth, type Coat, type Paint, type Socket } from '../worldFauna/sculpt'
import { strand, fixed, type Hold } from '../worldFauna/skin'
import { yetiSkeleton, type YetiSkeleton } from './yetiSkeleton'
import { yetiMotion } from './yetiPose'
import type { YetiAge } from './yetiSpecies'

export const YETI_LOOK_COUNT = 3

interface Palette {
  /** The coat, the paler fur of the back and crown, the shaded underfur, and a darker mantle over the shoulders. */
  fur: THREE.Color; pale: THREE.Color; under: THREE.Color; mantle: THREE.Color
  /** Bare skin of the face, hands and soles, and its lighter middle. */
  skin: THREE.Color; skinLight: THREE.Color
  /** The darker rim of the face and the lighter skin around the eyes and mouth. */
  face: THREE.Color; faceLight: THREE.Color
  /** How much of the mantle shows, 0 to 1. */
  mantled: number
  /** A fuller ruff round the face, and a rounder build, as scales. */
  ruff: number; round: number
}

// The snow fills in most of the shadows. Give the roots their own colour so a lock
// still reads against the next layer of coat in the light of the midday sky.
const LOOKS: readonly Palette[] = [
  // Wind-weathered charcoal skin inside a hood of ivory fur.
  { fur: color(0xc7bfaf), pale: color(0xede7d8), under: color(0x756c63), mantle: color(0x998d7e),
    skin: color(0x493f3d), skinLight: color(0x786862), face: color(0x433d3b), faceLight: color(0x927c6b),
    mantled: .45, ruff: 1, round: 1 },
  // A fuller silver ruff and a blue-grey face.
  { fur: color(0xa5b2bf), pale: color(0xe3e7ed), under: color(0x586479), mantle: color(0x737e94),
    skin: color(0x333b4b), skinLight: color(0x637285), face: color(0x637c93), faceLight: color(0xb5ccdb),
    mantled: .6, ruff: 1.12, round: 1.05 },
  // Tan cheeks, honey guard hairs and a dark saddle.
  { fur: color(0xc6a77b), pale: color(0xf0dfc2), under: color(0x795939), mantle: color(0x876039),
    skin: color(0x453431), skinLight: color(0x886453), face: color(0x986953), faceLight: color(0xe0b88c),
    mantled: .85, ruff: 1.04, round: 1.02 },
]

interface Build {
  /** Height of the trunk above the hips against an adult's, and its girth. */
  tall: number; girth: number
  /** Head and eye size against an adult's. */
  head: number; eye: number
  /** Arm length against an adult's, and how long the coat hangs, metres. */
  arm: number; shag: number
  /** How far it carries its head forward and down, and how grey its face fur has gone, 0 to 1. */
  stoop: number; grey: number
}

const BUILDS: Readonly<Record<YetiAge | 'baby', Build>> = {
  elder: { tall: .96, girth: 1.04, head: .98, eye: .95, arm: 1, shag: .073, stoop: 1, grey: 1 },
  adult: { tall: 1, girth: 1, head: 1, eye: 1, arm: 1, shag: .057, stoop: .25, grey: 0 },
  adolescent: { tall: .95, girth: .86, head: 1.14, eye: 1.1, arm: .95, shag: .052, stoop: 0, grey: 0 },
  young: { tall: .76, girth: 1.06, head: 1.5, eye: 1.3, arm: .795, shag: .061, stoop: 0, grey: 0 },
  baby: { tall: .72, girth: 1.1, head: 1.62, eye: 1.38, arm: .735, shag: .063, stoop: 0, grey: 0 },
}

export interface YetiLook {
  /** Head up and turned to something, 0 to 1, and where, radians from straight ahead. */
  alert: number
  turn: number
  /** How fast it is going against its cruise, 0 to 1, and strides walked. */
  pace: number
  stride: number
  /** Sitting in the snow, 0 to 1. */
  sit: number
  /** A young one playing: hopping, arms up, turning about, 0 to 1. */
  play: number
  /** A slow wave with one raised arm, 0 to 1. */
  wave: number
  /** Head tipped to one side, -1 to 1. */
  tilt: number
  /** Drawn in against the weather: head down, arms folded across the chest, 0 to 1. */
  huddle: number
  /** Hands up at its shoulders, holding the feet of the child it carries, 0 to 1. */
  carry: number
}

export const yetiLookAtRest = (): YetiLook => ({ alert: 0, turn: 0, pace: 0, stride: 0, sit: 0, play: 0, wave: 0, tilt: 0, huddle: 0, carry: 0 })

export interface Yeti {
  rig: CreatureRig
  bones: YetiSkeleton
  animate(t: number, look: YetiLook): void
  /** Lowers the hips and brings the feet forward for a sit. Run it on a pose before the rig is applied. */
  posture(pose: CreaturePose, member: CreatureMember, look: YetiLook, ground?: (x: number, z: number) => number): void
  /** On its shoulders, where a carried child sits. */
  seat: THREE.Object3D
}


const V = THREE.Vector3
const at = (bone: THREE.Object3D, root: THREE.Object3D) => {
  const p = new V()
  placeOf(bone, root, p)
  return p
}
const up = new V(0, 1, 0), down = new V(0, -1, 0), ahead = new V(1, 0, 0)
const link = (bone: THREE.Object3D, at: THREE.Vector3, way: THREE.Vector3, soft: number) => ({ bone, at, way, soft })

type YetiCoat = Coat & { detail?: number; lockWidth?: number; longHair?: boolean }

/** Near gets more sections around the silhouette. Never remove a hinge ring to pay for hair. */
function sculptBody(ctx: YetiCoat, b: YetiSkeleton, look: Palette, build: Build, g: number) {
  const { root, height: y } = b
  const origin = (bone: THREE.Object3D) => at(bone, root)
  const { x: hx, y: hy } = origin(b.skull)
  const size = build.head, arm = build.arm
  const detail = Math.min(2, Math.max(0, Math.round(ctx.detail ?? 1)))
  const outline = (rings: number, near: number) => ({ rings, nearRings: Math.round(near * [.78, 1, 1.22][detail]), steps: detail ? 2 : 1 })
  const back = strand(root, b.pelvis, [
    link(b.lumbar, origin(b.lumbar), up, .24), link(b.ribs, origin(b.ribs), up, .24),
    link(b.chest, origin(b.chest), up, .24),
    link(b.neck, origin(b.neck).add(new V(.13, .035, 0)), new V(.45, 1, 0), .15),
    link(b.nape, origin(b.nape), new V(.58, 1, 0), .135),
    link(b.skull, origin(b.skull).add(new V(-.07, -.08, 0)), new V(.62, 1, 0), .13),
  ])
  const skin = new Sculpt(ctx, root, 'Yeti skin', false, back)
  const frost = mix(look.fur, look.pale, .45 + .5 * build.grey)
  const hips: Socket[] = b.limbs.map(l => {
    const z = l.upper.position.z
    return { at: new V(0, y(.955), z), way: new V(0, -1, z * 1.42), along: .251, across: .215 }
  })
  const shoulders: Socket[] = b.arms.map(({ s }) => ({
    at: new V(0, y(2.02), s * .555 * g), way: new V(0, -.24, s), along: .245 * g, across: .23 * build.tall,
  }))
  const body: Paint = (p, h) => {
    const flank = mix(look.fur, look.pale, .45 * smooth(h, .12, 1))
    const base = mix(flank, look.under, .48 * (1 - smooth(p.y, y(.83), y(1.6))))
    const saddle = mix(base, look.mantle, look.mantled * smooth(p.y, y(1.68), y(2.14)) * smooth(h, -.72, .59))
    return mix(saddle, frost, smooth(p.y, y(2.08), hy + .18 * size))
  }
  // Keep sections horizontal across the forward sweep of the neck. A section normal
  // to this short, steep bend would turn back through the one below the chin.
  const belly = .491 + .09 * (size - 1), ruff = look.ruff * size
  const trunk = [[0,.902,.09,.15], [0,.947,.23,.34], [0,1.023,.353,.448], [0,1.13,.422,.489],
    [.048,1.324,belly,.539], [.036,1.49,belly*.98,.544], [.018,1.69,.458,.556], [0,1.84,.46,.58],
    [0,1.98,.462,.615], [0,2.09,.453,.61], [.025,2.18,.43,.557], [.076,2.238,.441,.478]]
    .map(([x,h,d,w]) => [x, y(h), 0, d * g, w * g])
  const crown = [[-.105,-.036,.392,.434], [-.055,.04,.34,.408], [-.04,.15,.325,.376],
    [-.042,.249,.279,.311], [-.036,.324,.189,.226], [-.024,.362,.082,.096], [.01,.378,.019,.025]]
    .map(([x,h,d,w]) => [hx + x * size, hy + h * size, 0, d * size, w * ruff])
  skin.loft([...trunk, ...crown], body, { ...outline(20, 36), fixedUp: [-1,0,0], sockets: [...hips, ...shoulders] })

  for (const [i, leg] of b.limbs.entries()) {
    const { upper, lower, cannon, foot, toes } = leg
    const thigh = origin(upper), knee = origin(lower), heel = origin(cannon), sole = origin(foot)
    const legSkin = strand(root, back, [
      link(upper, thigh.clone().add(new V(0,-.045,0)), down, .23),
      link(lower, knee, down, .19), link(cannon, heel, down, .11),
      link(foot, sole.clone().add(new V(0,.12,0)), new V(.34,-1,0), .09),
      link(toes, origin(toes), ahead, .09),
    ])
    // One contour through the knee and down to the heel. The outside of the
    // knee keeps a generous radius through the longest stride.
    const ring = (a: THREE.Vector3, c: THREE.Vector3, t: number, d: number, w: number) =>
      [...a.clone().lerp(c,t).toArray(), d * g, w * g]
    skin.over(legSkin).limb(hips[i], [
      ring(thigh,knee,.41,.25,.239), ring(thigh,knee,.58,.228,.213),
      ring(thigh,knee,.78,.201,.186), ring(thigh,knee,1,.182,.171),
      ring(knee,heel,.24,.173,.161), ring(knee,heel,.49,.17,.16), ring(knee,heel,.81,.152,.145),
      ring(knee,heel,1,.136,.135), [sole.x,.16,sole.z,.135,.134],
      [.077,.106,sole.z,.099,.132], [.142,.084,sole.z,.083,.145],
      [.229,.065,sole.z,.064,.154], [.302,.047,sole.z,.046,.139], [.36,.035,sole.z,.027,.096],
    ], (p,h) => mix(look.skin, mix(look.under, look.fur, .36 + .39 * smooth(p.y,.14,.88)), smooth(p.y,.018,.075)),
    { ...outline(12, 20), direction: 1 })
  }

  for (const [i, limb] of b.arms.entries()) {
    const { s, clavicle, upper, lower, foot, fingers, thumb } = limb
    const shoulder = origin(upper), elbow = origin(lower), wrist = origin(foot), z = shoulder.z
    const sleeve = strand(root, back, [
      link(clavicle, new V(0,shoulder.y,s*.34*g), new V(0,0,s), .19),
      link(upper, shoulder.clone().add(new V(0,-.042,0)), new V(0,-1,.52*s), .22 * arm),
      link(lower, elbow, down, .205 * arm), link(foot, wrist, down, .105 * arm),
    ])
    const hand = strand(root, sleeve, [link(fingers, origin(fingers), down, .087 * arm)])
    const row = (h: number, d: number, w: number) => [0, h, z, d * g, w * g]
    const palm = (x: number, h: number, f: number, d: number, w = d) =>
      [x * arm, wrist.y + h * arm, z + s * f * arm, d * arm, w * arm]
    skin.over(hand).limb(shoulders[i], [
      [0,shoulder.y-.069*arm,z*1.065,.25*g,.235*g], [0,shoulder.y-.185*arm,z*1.127,.257*g,.222*g],
      [0,shoulder.y-.315*arm,z*1.084,.25*g,.218*g],
      [0,elbow.y+.203*arm,z*1.03,.229*g,.205*g], row(elbow.y+.093*arm,.204,.184),
      row(elbow.y,.187,.171), row(elbow.y-.10*arm,.188,.173), row(elbow.y-.22*arm,.202,.182),
      row(elbow.y-.35*arm,.201,.18), row(wrist.y+.075*arm,.16,.143),
      palm(0,0,0,.113,.125), palm(.008,-.086,0,.091,.14),
      palm(.022,-.166,0,.068,.134), palm(.03,-.225,0,.04,.113),
    ], (p,h,f) => {
      const shade = mix(frost, look.under, .25 + .42 * smooth(-s*f,-.24,.97) + .18 * smooth(shoulder.y-p.y,0,arm))
      return mix(look.skin, shade, smooth(p.y,wrist.y-.055*arm,wrist.y+.096*arm))
    }, { ...outline(12, 22), direction: 1 })
    for (let k = 0; k < 4; k++) {
      const f = (k-1.5)*.061, end = -.37 + .013 * (k-1)**2
      skin.loft([palm(.021,-.16,f,.032),palm(.029,-.245,f,.034),
        palm(.056,end+.026,f,.029),palm(.07,end,f,.013)], look.skinLight, { ...outline(6,9), near: true })
    }
    skin.over(strand(root, sleeve, [link(thumb,origin(thumb),new V(.2,-1,-s),.058*arm)]))
    skin.loft([palm(.02,-.063,-.09,.041),palm(.065,-.13,-.143,.042),
      palm(.116,-.196,-.138,.03),palm(.119,-.211,-.13,.016)],look.skinLight,{ ...outline(6,10), near: true })
  }
  skin.finish(true)
  face(ctx, b, back, look, build, frost)
}

function face(ctx: Coat, b: YetiSkeleton, back: Hold, look: Palette, build: Build, frost: THREE.Color) {
  const { root, skull, jaw, gaze, lids } = b
  const jawSkin = strand(root, back, [link(jaw, at(jaw,root).add(new V(0,-.05*build.head,0)), down, .064*build.head)])
  const skin = new Sculpt(ctx, skull, 'Face', false, jawSkin)
  const wet = new Sculpt(ctx, skull, 'Nose', true, back)
  const glass = new Sculpt(ctx, gaze, 'Eyes', true, fixed(root, gaze))
  const e = .055 * build.eye
  const iris = color(0x7c4724), pupil = color(0x110c0b)
  // Cheeks turn from a warm shadow under the hood into the small, bare muzzle.
  skin.loft([[.204,.17,0,.093,.102],[.201,.112,0,.11,.19],[.189,.035,0,.114,.244],
    [.188,-.064,0,.133,.254],[.191,-.128,0,.141,.193],[.181,-.179,0,.119,.162],
    [.15,-.212,0,.088,.117],[.118,-.227,0,.04,.069]],
  (p,h,f) => mix(look.face,look.faceLight,smooth(h,-.12,.86)*(.28+.58*(1-smooth(p.y,-.18,.03))+.13*Math.abs(f))),
  { rings: 14, nearRings: 28, steps: 3 })
  skin.tube([[.296,-.123,-.116,.002],[.317,-.133,-.08,.006],[.332,-.143,0,.007],
    [.317,-.133,.08,.006],[.296,-.123,.116,.002]],0x402824,7,2)
  wet.oval([.329,-.066,0],[.031,.029,.057],0x332524,0,10)
  const lidHold = strand(root, back, [link(lids,at(lids,root).add(new V(.003*build.head,0,0)),ahead,.031*build.head)])
  for (const s of sides) {
    const z = s*.112, lift = e-.055
    skin.over(back).loft([[.232,.129+lift,0,.041,.045],[.255,.119+lift,s*.088,.074,.046],
      [.221,.097+lift,s*.182,.058,.048],[.164,.049,s*.26,.021,.032]],
    (p,h) => mix(frost,look.under,.62*(1-smooth(p.y,.046,.144))),{ rings: 9, nearRings: 15, steps: 3, axis:[1,0,0] })
    skin.oval([.252,.006,z],[.051,e*1.28,e*1.34],mix(look.faceLight,look.pale,.16),0,10)
    glass.loft([[-.038,0,z,.68*e],[-.012,0,z,e,e*1.04],[.008,0,z,.93*e],
      [.02,0,z,.73*e],[.026,0,z,.56*e],[.031,0,z,.12*e]],
    (p,h,f,t)=>mix(pupil,iris,smooth(t,.14,.42)*(1-smooth(t,.53,.76))*(.7-.24*h)),
    { rings: 10, nearRings: 20, steps: 2 })
    // An upper lid sweeps forward over the eye. The globe keeps its full height.
    skin.over(lidHold).loft([[.276,.01+.92*e,z-e,.009],[.29,.009+.94*e,z-.68*e,.016],
      [.303,.008+e,z,.016],[.29,.009+.94*e,z+.68*e,.016],[.276,.01+.92*e,z+e,.009]],
      look.face,{ rings: 7, nearRings: 10, steps: 2, axis:[1,0,0], near:true })
    wet.oval([.354,-.074,s*.027],[.006,.008,.011],0x100d0d,0,6,true)
  }
  skin.finish(true)
  wet.finish(true)
  glass.finish(true)
}

/** No world required. Use a batch to share one skeleton between the three skins. */
export function yeti(ctx: YetiCoat, root: THREE.Group, age: YetiAge | 'baby', variant: number,
  legs: readonly LegSpec[], hipHeight: number): Yeti {
  const look = LOOKS[Math.min(LOOKS.length - 1, Math.max(0, Math.round(variant)))]
  const build = BUILDS[age], width = build.girth * look.round
  const bones = yetiSkeleton(root, legs, hipHeight, build, width)
  sculptBody(ctx, bones, look, build, width)
  const rig: CreatureRig = { root, trunk: bones.trunk, legs: bones.limbs, fold: [0,.48] }
  return { rig, bones, seat: bones.seat, ...yetiMotion(rig, bones, build) }
}
