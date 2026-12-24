/**
 * A Yeti (#1012), sculpted from the same lofts, coat and joints as the deer (worldFauna/deer.ts)
 * and driven by the same rig, on two legs. The owner, 24 December 2026: "an adorable, fairly large
 * family of Yeti-like creatures".
 *
 * Adorable comes from proportion and movement, not from drawing style (docs/ART-STYLE.md): a round
 * belly under heavy shoulders, short legs, arms that hang to the knee, a large head set low with a
 * small bare face and wide-set dark eyes, and a long coat that hangs and hides the joints. The
 * young have a head far too big for them and a shorter trunk. Every form is a smooth loft; nothing
 * is faceted, outlined or flat shaded.
 *
 * Metres at unit scale (a grown adult about 2.6 m) in the body frame: +X forward, +Y up from the
 * ground, +Z right. A vertical loft's first radius runs front to back and its second side to side;
 * its `top` paint coordinate is +1 at the back and -1 at the front.
 */
import * as THREE from 'three/webgpu'
import type { Coat, Paint } from '../worldFauna/sculpt'
import type { CreatureMember, LegSpec } from '../plan'
import type { CreaturePose } from '../pose'
import type { CreatureRig, LegJoints } from '../rig'
import { Sculpt, joint, sides, color, mix, smooth } from '../worldFauna/sculpt'
import type { YetiAge } from './yetiSpecies'

export const YETI_LOOK_COUNT = 3

interface Palette {
  /** The coat, the paler fur of the back and crown, the shaded underfur, and a darker mantle over the shoulders. */
  fur: THREE.Color; pale: THREE.Color; under: THREE.Color; mantle: THREE.Color
  /** Bare skin of the face, hands and soles, and its lighter middle. */
  skin: THREE.Color; skinLight: THREE.Color
  /**
   * The bare face. Pale, so that two dark eyes and a nose read from a vehicle's distance: on the
   * first frames a slate face on a white head was a grey bill with no eyes in it (#1012).
   */
  face: THREE.Color; faceLight: THREE.Color
  /** How much of the mantle shows, 0 to 1. */
  mantled: number
  /** A fuller ruff round the face, and a rounder build, as scales. */
  ruff: number; round: number
}

// Cream, not white: under Glacial's sky a whiter coat keeps no shape at a few metres, and against
// snow it would not be found at all. The shaded underfur is painted, since the sky fills in shadow.
const LOOKS: readonly Palette[] = [
  // Snow: long cream shag, a pale blue face, slate hands and feet.
  { fur: color(0xd9cfba), pale: color(0xebe4d3), under: color(0x9a907f), mantle: color(0xb9ad98), skin: color(0x47505f), skinLight: color(0x6a7484), face: color(0x9db0c6), faceLight: color(0xc6d3df), mantled: .25, ruff: 1, round: 1 },
  // Glacier grey: silver with a blue cast, a pale ruff round the face, rounder.
  { fur: color(0xb4bdc8), pale: color(0xe4e8ea), under: color(0x6f7a88), mantle: color(0x8d98a6), skin: color(0x363c4a), skinLight: color(0x596275), face: color(0xb9a9bd), faceLight: color(0xdccfd9), mantled: .45, ruff: 1.35, round: 1.07 },
  // Honey: warm tawny cream under a darker mantle.
  { fur: color(0xd6b98a), pale: color(0xecdcb8), under: color(0x8b6f4c), mantle: color(0x94734a), skin: color(0x4a3e3a), skinLight: color(0x74625a), face: color(0xd2ab8c), faceLight: color(0xead0b6), mantled: .8, ruff: 1.1, round: 1.02 },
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
  elder: { tall: .96, girth: 1.04, head: .98, eye: .95, arm: 1.04, shag: .15, stoop: 1, grey: 1 },
  adult: { tall: 1, girth: 1, head: 1, eye: 1, arm: 1, shag: .12, stoop: .25, grey: 0 },
  adolescent: { tall: .95, girth: .86, head: 1.14, eye: 1.1, arm: 1.02, shag: .1, stoop: 0, grey: 0 },
  young: { tall: .76, girth: 1.06, head: 1.5, eye: 1.3, arm: .88, shag: .13, stoop: 0, grey: 0 },
  baby: { tall: .72, girth: 1.1, head: 1.62, eye: 1.38, arm: .84, shag: .14, stoop: 0, grey: 0 },
}

const HIP = 1.05, SHOULDER = 2, UPPER_ARM = .56, FOREARM = .54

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
  animate(t: number, look: YetiLook): void
  /** Lowers the hips and brings the feet forward for a sit. Run it on a pose before the rig is applied. */
  posture(pose: CreaturePose, member: CreatureMember, look: YetiLook, ground?: (x: number, z: number) => number): void
  /** On its shoulders, where a carried child sits. */
  seat: THREE.Object3D
}

function yetiHead(ctx: Coat, neck: THREE.Group, look: Palette, build: Build, coatPaint: Paint) {
  const head = joint(neck, 'Skull', .05 + .05 * build.stoop, .2)
  head.scale.setScalar(build.head)
  const skull = new Sculpt(ctx, head, 'Crown and ruff')
  const face = new Sculpt(ctx, head, 'Bare face')
  const wet = new Sculpt(ctx, head, 'Nose', true)
  // Half proud of the face: set any deeper and the cheeks close over the eyes.
  const lids = joint(head, 'Eyelids', .25, .012, 0)
  const glass = new Sculpt(ctx, lids, 'Eyes', true)
  const ruff = look.ruff
  // The skull, back to front, in a deep coat that stands out round the face like a hood.
  skull.loft([[-.27, .0, 0, .05, .06], [-.22, .02, 0, .2, .21], [-.1, .05, 0, .28 * ruff, .29 * ruff], [.03, .04, 0, .3 * ruff, .31 * ruff],
    [.13, .01, 0, .27 * ruff, .28 * ruff], [.19, -.01, 0, .2, .21], [.215, -.02, 0, .12, .13]],
  (p, h, f, t) => {
    const crown = mix(coatPaint(p, h, f, t), look.pale, .7 * smooth(h, .2, 1) + .35 * (look.ruff - 1) * smooth(t, .55, .95))
    // An old one has gone grey round the face.
    return mix(crown, color(0xcfd0cf), .55 * build.grey * smooth(t, .5, .95))
  }, { rings: 26, steps: 4, coat: .085 + .03 * (ruff - 1), grain: 1.6, direction: -1 })
  // A tuft on the crown, standing up and falling forward.
  skull.loft([[-.06, .27, 0, .07, .09], [0, .34, 0, .06, .07], [.08, .37, 0, .03, .035], [.14, .35, 0, .002, .002]],
    (p, h) => mix(look.fur, look.pale, .6 + .4 * h), { rings: 10, steps: 3, coat: .07, direction: 1 })
  // The bare face: small, low on the head, short in the muzzle, paler round the mouth.
  face.loft([[.15, -.015, 0, .175, .185], [.21, -.025, 0, .16, .17], [.245, -.04, 0, .125, .14], [.268, -.06, 0, .08, .095], [.278, -.072, 0, .02, .03]],
    (p, h, f, t) => {
      const cheek = mix(look.face, look.faceLight, .7 * smooth(t, .35, .9) * (1 - .6 * smooth(h, .1, .9)))
      // The edge of the face is lost in fur, so it takes the coat's colour.
      return mix(look.fur, cheek, smooth(t, .02, .2))
    }, { rings: 22, steps: 4, grain: 2 })
  // A soft brow over each eye, and the line of the mouth, corners barely turned.
  for (const s of sides) {
    face.tube([[.235, .075, s * .04, .012], [.258, .09, s * .09, .022], [.25, .078, s * .145, .014], [.225, .05, s * .17, .003]], mix(look.face, look.skin, .45), 8, 3)
    face.tube([[.272, -.118, 0, .006], [.266, -.122, s * .045, .006], [.247, -.112, s * .08, .003]], color(0x1d1f24), 6, 2)
  }
  wet.oval([.279, -.06, 0], [.014, .026, .04], 0x15171b, -.2, 12)
  for (const s of sides) wet.oval([.289, -.062, s * .016], [.006, .006, .008], 0x050506, 0, 6)
  // Eyes wide apart and low: dark, a warm ring round a large pupil, and one small light.
  const e = .052 * build.eye
  for (const s of sides) {
    const z = s * .1
    glass.oval([0, 0, z], [.018, e, e * 1.05], 0x1c1410, 0, 14)
    glass.oval([.006, 0, z], [.015, e * .82, e * .86], 0x4a2f1b, 0, 12)
    glass.oval([.011, 0, z], [.012, e * .6, e * .62], 0x050404, 0, 12)
    glass.oval([.019, e * .32, z + s * e * .22], [.004, e * .13, e * .13], 0xe6eef2, 0, 7)
  }
  // Small round ears, mostly lost in the ruff.
  for (const s of sides) {
    skull.loft([[-.02, .1, s * .26 * ruff, .03, .03], [-.03, .17, s * .31 * ruff, .055, .03], [-.04, .24, s * .33 * ruff, .03, .02], [-.045, .27, s * .335 * ruff, .003, .003]],
      (p, h, f, t) => mix(look.fur, look.skin, .5 * smooth(p.x, -.03, .0) * (1 - smooth(t, .7, 1))), { rings: 10, steps: 2, coat: .03, axis: [1, 0, 0] })
  }
  skull.finish(true)
  face.finish(true)
  wet.finish(true)
  glass.finish(true)
  return { head, lids }
}

// One leg as four rigid parts, as the deer's: each hangs down -Y from its upper joint and overlaps
// the next, so the coat closes over every angle a stride or a sit reaches.
function yetiLeg(ctx: Coat, root: THREE.Group, spec: LegSpec, look: Palette, build: Build, coatPaint: Paint): LegJoints {
  const part = (name: string) => joint(root, name)
  const upper = part('Thigh'), lower = part('Shin'), cannon = part('Heel'), foot = part('Foot')
  const u = spec.upper, l = spec.lower, c = spec.cannon, g = build.girth, shag = build.shag
  const leg: Paint = (p, h, f, t) => mix(coatPaint(p, h, f, 0), look.under, .25 + .3 * t)
  const thigh = new Sculpt(ctx, upper, 'Thigh coat')
  thigh.loft([[0, .16, 0, .2 * g, .2 * g], [0, .02, 0, .26 * g, .24 * g], [0, -u * .5, 0, .22 * g, .2 * g], [0, -u, 0, .17, .16], [0, -u - .05, 0, .1, .1]],
    leg, { rings: 16, steps: 3, coat: shag, direction: 1 })
  thigh.finish(true)
  // Long hair down the shin, falling over the foot like a boot.
  const shin = new Sculpt(ctx, lower, 'Shin coat')
  shin.loft([[0, .06, 0, .15, .15], [0, -l * .3, 0, .17, .16], [0, -l * .7, 0, .16, .15], [0, -l, 0, .15, .145], [0, -l - .04, 0, .09, .09]],
    leg, { rings: 14, steps: 3, coat: shag * 1.25, direction: 1 })
  shin.finish(true)
  const heel = new Sculpt(ctx, cannon, 'Heel coat')
  heel.loft([[0, .04, 0, .11, .11], [0, -c * .5, 0, .13, .125], [0, -c, 0, .12, .12], [0, -c - .03, 0, .07, .07]], leg, { rings: 12, steps: 2, coat: shag, direction: 1 })
  heel.finish(true)
  // A broad, flat foot, furred on top and bare underneath, with five round toes.
  const sole = new Sculpt(ctx, foot, 'Broad foot')
  sole.loft([[-.14, .06, 0, .05, .08], [-.07, .08, 0, .085, .12], [.08, .075, 0, .075, .15], [.22, .055, 0, .052, .15], [.3, .04, 0, .03, .11]],
    (p, h) => mix(look.skin, coatPaint(p, 0, 0, 0), smooth(h, -.5, .1)), { rings: 14, steps: 3, coat: shag * .5, direction: -1 })
  for (let toe = 0; toe < 5; toe++) {
    const z = (toe - 2) * .056
    sole.oval([.31 - .012 * Math.abs(toe - 1.6), .032, z], [.04, .03, .026], look.skin.getHex(), 0, 8)
  }
  sole.finish(true)
  return { upper, lower, cannon, foot }
}

function yetiArm(ctx: Coat, torso: THREE.Group, side: number, y: number, look: Palette, build: Build, coatPaint: Paint) {
  const g = build.girth, a = build.arm, shag = build.shag
  const shoulder = joint(torso, 'Shoulder', 0, y, side * .47 * g)
  const elbow = joint(shoulder, 'Elbow', 0, -UPPER_ARM * a, 0)
  const wrist = joint(elbow, 'Wrist', 0, -FOREARM * a, 0)
  const arm: Paint = (p, h, f, t) => mix(coatPaint(p, h, f, .8), look.under, .2 + .25 * t)
  const upper = new Sculpt(ctx, shoulder, 'Upper arm coat')
  upper.loft([[0, .1, 0, .17 * g, .15 * g], [0, 0, 0, .19 * g, .17 * g], [0, -UPPER_ARM * a * .5, 0, .16, .15], [0, -UPPER_ARM * a, 0, .13, .125], [0, -UPPER_ARM * a - .05, 0, .08, .08]],
    arm, { rings: 14, steps: 3, coat: shag, direction: 1 })
  upper.finish(true)
  // The forearm is the shaggiest part of all: a long cuff that hangs past the wrist.
  const fore = new Sculpt(ctx, elbow, 'Forearm coat')
  fore.loft([[0, .06, 0, .12, .12], [0, -FOREARM * a * .35, 0, .15, .145], [0, -FOREARM * a * .75, 0, .16, .15], [0, -FOREARM * a, 0, .13, .13], [0, -FOREARM * a - .05, 0, .07, .07]],
    arm, { rings: 14, steps: 3, coat: shag * 1.4, direction: 1 })
  fore.finish(true)
  const hand = new Sculpt(ctx, wrist, 'Hand')
  hand.loft([[0, .03, 0, .075, .08], [.01, -.07, 0, .06, .1], [.02, -.15, 0, .04, .1], [.025, -.19, 0, .015, .07]],
    (p, h, f, t) => mix(coatPaint(p, 0, 0, 0), look.skin, smooth(t, .15, .5)), { rings: 12, steps: 3 })
  // Four blunt fingers and a thumb, curled a little.
  for (let k = 0; k < 4; k++) {
    const z = (k - 1.5) * .045
    hand.tube([[.02, -.16, z, .024], [.035, -.23, z, .022], [.03, -.29, z, .017], [.015, -.32, z, .006]], look.skin, 7, 2)
  }
  hand.tube([[.02, -.08, -side * .08, .026], [.05, -.13, -side * .125, .022], [.06, -.18, -side * .13, .008]], look.skin, 7, 2)
  hand.finish(true)
  return { shoulder, elbow, wrist }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x

/** A Yeti built to be driven by `creatures/rig.ts`. `root` is posed by the rig, never frozen. */
export function yeti(ctx: Coat, root: THREE.Group, age: YetiAge | 'baby', variant: number, legs: readonly LegSpec[], hipHeight: number): Yeti {
  const look = LOOKS[Math.min(LOOKS.length - 1, Math.max(0, Math.round(variant)))]
  const build = BUILDS[age]
  const g = build.girth * look.round
  /** A height on an adult's trunk, carried to this one's shorter or taller trunk. */
  const Y = (y: number) => HIP + (y - HIP) * build.tall
  // Paler down the back and over the crown, the coat's own colour on the flanks, shaded underfur
  // at the front below the chest and wherever the hair parts, and a darker mantle on the shoulders.
  const coatPaint: Paint = (p, h, f, t) => {
    const flank = mix(look.fur, look.pale, .55 * smooth(h, .15, 1))
    const belly = mix(flank, look.under, .5 * (1 - smooth(h, -1, -.35)) * (1 - smooth(t, .45, .8)))
    return mix(belly, look.mantle, look.mantled * smooth(t, .62, .86) * smooth(h, -.4, .6))
  }
  const trunk = joint(root, 'Yeti hips', 0, hipHeight)
  // Between the rig's tilt and the body: this is what sways, leans and hops.
  const sway = joint(trunk, 'Yeti sway')
  const torso = joint(sway, 'Yeti torso', 0, -hipHeight)
  const body = new Sculpt(ctx, torso, 'Yeti body')
  const sections = [[0, .86, 0, .2, .26], [0, .98, 0, .36, .43], [.035, 1.24, 0, .45, .5], [.045, 1.5, 0, .44, .49],
    [.02, 1.76, 0, .39, .47], [0, 1.95, 0, .32, .45], [-.01, 2.08, 0, .23, .31], [0, 2.17, 0, .14, .18]]
  body.loft(sections.map(([x, y, z, d, w]) => [x * g, Y(y), z, d * g, w * g]), coatPaint,
    { rings: 30, steps: 4, coat: build.shag, grain: 1, direction: -1 })
  // A second, longer layer over the first: the shag that hangs off the belly and shoulders and
  // gives the outline its softness. Slightly proud of the body so its tufts start outside it.
  body.loft(sections.slice(1, 7).map(([x, y, z, d, w]) => [x * g, Y(y - .03), z, d * g + .012, w * g + .012]), coatPaint,
    { rings: 24, steps: 3, coat: build.shag * 1.5, grain: 1, direction: -1 })
  body.finish(true)
  const joints = legs.map(spec => yetiLeg(ctx, root, spec, look, build, coatPaint))
  const arms = sides.map(side => yetiArm(ctx, torso, side, Y(SHOULDER), look, build, coatPaint))
  const neck = joint(torso, 'Yeti neck', .02 + .07 * build.stoop, Y(2.1) - .04 * build.stoop)
  const { head, lids } = yetiHead(ctx, neck, look, build, coatPaint)
  const seat = joint(torso, 'Shoulder seat', -.12, Y(2.16), 0)
  const idle = .04 + .1 * build.stoop

  function animate(t: number, v: YetiLook) {
    const sit = clamp01(v.sit), pace = clamp01(v.pace) * (1 - sit), huddle = clamp01(v.huddle), carry = clamp01(v.carry)
    const play = clamp01(v.play) * (1 - pace) * (1 - sit), wave = clamp01(v.wave) * (1 - pace), alert = clamp01(v.alert)
    const step = 2 * Math.PI * v.stride
    // The weight rolls over whichever foot is down, and the head stays level over it.
    const roll = .075 * pace * Math.sin(step - .44)
    const hop = play * Math.max(0, Math.sin(t * 3.3)) ** 2
    const breath = Math.sin(t * 1.15)
    sway.position.y = .11 * hop
    sway.rotation.set(roll, .55 * play * Math.sin(t * 1.25), -(.05 * pace + .12 * sit + .14 * huddle + .05 * build.stoop) + .03 * hop)
    neck.position.y = Y(2.1) - .04 * build.stoop + .006 * breath
    // An easy look about when nothing has its attention; toward whatever does when something has.
    const scan = .34 * Math.sin(t * .31) * (1 - alert) * (1 - pace) * (1 - huddle)
    neck.rotation.set(-.5 * roll, .45 * (v.turn * alert + scan), -(idle + .22 * huddle) * (1 - .6 * alert) + .03 * breath * (1 - pace))
    head.rotation.set(-.5 * roll + .3 * clamp01(Math.abs(v.tilt)) * Math.sign(v.tilt) + .18 * play * Math.sin(t * 2.1),
      .55 * (v.turn * alert + scan), -.25 * huddle + .09 * alert + .05 * pace * Math.sin(2 * step))
    lids.scale.y = 1 - .94 * smooth(Math.cos(t * 1.07 + .2 * Math.sin(t * .63)), .993, .9999) - .3 * huddle
    for (let i = 0; i < 2; i++) {
      const s = sides[i], arm = arms[i]
      // Arms swing against the legs: the right one comes forward as the left foot does.
      const swing = .34 * pace * Math.sin(step - 1.95) * s
      // Standing: hanging a little out from the body and forward, elbows soft.
      let fwd = .1 + swing, out = .17, bend = .28 + .2 * pace * Math.max(0, s * Math.sin(step - 1.95)), twist = 0
      // Sitting: hands on the knees.
      fwd = lerp(fwd, .8, sit); bend = lerp(bend, .55, sit)
      // Huddled: arms folded across the chest.
      fwd = lerp(fwd, .55, huddle); out = lerp(out, -.42, huddle); bend = lerp(bend, 1.7, huddle)
      // Carrying: hands up at its own shoulders, holding a small foot each.
      fwd = lerp(fwd, .5, carry); out = lerp(out, .1, carry); bend = lerp(bend, 2.25, carry)
      // Playing: both arms flung up, one after the other.
      const fling = play * (.5 + .5 * Math.sin(t * 3.3 + i * Math.PI))
      out = lerp(out, 2.1, fling); bend = lerp(bend, .4, fling)
      // Waving: the right arm raised out and up, the forearm tipping slowly from side to side.
      if (i === 1 && wave > 0) {
        out = lerp(out, 2.35, wave); fwd = lerp(fwd, .15, wave); bend = lerp(bend, .5, wave)
        twist = wave * .42 * Math.sin(t * 2.6)
      }
      arm.shoulder.rotation.set(-s * out, 0, fwd)
      arm.elbow.rotation.set(-s * twist, 0, bend)
      arm.wrist.rotation.set(0, 0, .12 + .3 * sit)
    }
  }

  function posture(pose: CreaturePose, member: CreatureMember, v: YetiLook, ground?: (x: number, z: number) => number) {
    const sit = clamp01(v.sit)
    if (sit <= 0) return
    const scale = member.spec.scale
    // Down onto the snow, knees up and feet out in front.
    pose.y -= (HIP - .2) * scale * sit
    for (const foot of pose.feet) {
      foot.x += pose.hx * .55 * scale * sit
      foot.z += pose.hz * .55 * scale * sit
      if (ground) foot.y = ground(foot.x, foot.z)
    }
  }

  const rig: CreatureRig = { root, trunk, legs: joints, fold: [0, .5] }
  return { rig, animate, posture, seat }
}
