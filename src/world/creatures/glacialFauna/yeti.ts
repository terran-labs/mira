/** Glacial family (#1012). Body-space lofts share their joints and one skin across all three distances. */
import * as THREE from 'three/webgpu'
import type { CreatureMember, LegSpec } from '../plan'
import type { Gaze } from '../gaze'
import type { CreaturePose } from '../pose'
import type { CreatureRig } from '../rig'
import { placeOf } from '../chain'
import { Sculpt, sides, color, mix, smooth, type Coat, type Paint, type Socket } from '../worldFauna/sculpt'
import { strand, fixed, type Hold } from '../worldFauna/skin'
import { shapeLids } from './yetiLids'
import { yetiSkeleton, type YetiSkeleton } from './yetiSkeleton'
import { makePack, packPressure, type YetiPack } from './yetiPack'
import { combYeti } from './yetiFur'
import { yetiMotion } from './yetiPose'
import type { YetiAge } from './yetiSpecies'
import type { YetiCue } from './yetiLife'

export const YETI_LOOK_COUNT = 3

export interface BipedPalette {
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
const LOOKS: readonly BipedPalette[] = [
  // Wind-weathered charcoal skin inside a hood of ivory fur.
  { fur: color(0xc9c4b9), pale: color(0xede7d8), under: color(0x67758b), mantle: color(0x928f91),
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

export interface BipedBuild {
  /** Height of the trunk above the hips against an adult's, and its girth. */
  tall: number; girth: number
  /** Head and eye size against an adult's. */
  head: number; eye: number
  /** Arm length against an adult's, and how long the coat hangs, metres. */
  arm: number; shag: number
  /** How far it carries its head forward and down, and how grey its face fur has gone, 0 to 1. */
  stoop: number; grey: number
  /** The Alpine builds carry more around the waist and over the brow. */
  forest?: { waist: number; brow: number; drop: number; longReach?: boolean }
}

const BUILDS: Readonly<Record<YetiAge | 'baby', BipedBuild>> = {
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
  gaze?: Gaze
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
  /** How firmly the right hand is holding a child during the lift. */
  carry: number
  /** Progress from the seat to the snow. */
  down?: number
  /** Lean over the supporting arm during the transfer. */
  lower?: number
  /** Meet the other’s eyes during pickup. Positive is up towards the rider. */
  glance?: number
  /** Shoulder roll in radians while the child stays in the sling. */
  rock?: number
  /** Keep the child's eyes open and down while finding a footing. */
  watchSnow?: number
  /** On the snow the parent looks down to the right, the baby up to the left. */
  meet?: number
  /** A seated child exploring the snow. */
  pat?: boolean
  /** Already eased by time seated at the fire. Absent away from camp. */
  cue?: YetiCue
}

export const yetiLookAtRest = (): YetiLook => ({ alert: 0, turn: 0, pace: 0, stride: 0, sit: 0, play: 0, wave: 0, tilt: 0, huddle: 0, carry: 0 })

export interface Yeti {
  rig: CreatureRig
  bones: YetiSkeleton
  pack?: YetiPack
  animate(t: number, look: YetiLook): void
  /** Lowers the hips and brings the feet forward for a sit. Run it on a pose before the rig is applied. */
  posture(pose: CreaturePose, member: CreatureMember, look: YetiLook, ground?: (x: number, z: number) => number): void
  /** The point inside the loaded sling that supports the child’s hips. */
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

type YetiCoat = Coat & { detail?: number; lockWidth?: number; shorn?: boolean; carries?: boolean }

/** Near gets more sections around the silhouette. Never remove a hinge ring to pay for hair. */
function sculptBody(ctx: YetiCoat, b: YetiSkeleton, look: BipedPalette, build: BipedBuild, g: number) {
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
  // The skin above each opening moves too. Let the thigh carry the buttock
  // and the clavicle lift the flank, fading out before the sternum and crotch.
  const flank: Hold = {
    root,
    bones: [...back.bones, ...b.limbs.map(l => l.upper), ...b.arms.flatMap(a => [a.clavicle, a.upper])],
    weigh(p, amount, shares) {
      const outer = Math.abs(p.z) / g
      // Let the outside of the rump turn with the seated thigh, keeping
      // the centre on the pelvis and the mantle on the rib cage.
      const rear = build.forest ? -.26 : -.26 + .24 * smooth(outer, .28, .59)
      const hip = smooth(outer, .02, .205) * (1-smooth(p.y, y(.98), y(1.4))) * smooth(p.x, rear, .075) * (1-smooth(p.x, .29, .515))
      const arm = b.arms[p.z > 0 ? 1 : 0]
      const shoulder = smooth(outer, .25, .565) * smooth(p.y, y(1.55), y(1.96)) * (1-smooth(p.y, y(2.14), y(2.38)))
      const sleeve = .46 * smooth(outer, .36, .62) * (1-smooth(p.y, y(1.94), y(2.21)))
      if (shoulder) {
        shares.set(arm.clavicle, amount*shoulder*(1-sleeve))
        shares.set(arm.upper, amount*shoulder*sleeve)
      }
      if (hip) shares.set(b.limbs[p.z > 0 ? 0 : 1].upper, amount*hip)
      // The soft belly spans the bend in the spine. Carry its front straight
      // from pelvis to breastbone so the rib hinge never folds the coat.
      const trunk = amount * (1 - hip - shoulder)
      const belly = build.forest ? 0 : smooth(p.x / g, -.01, .205) * (1 - smooth(p.y, y(1.73), y(2)))
      back.weigh(p, trunk * (1 - belly), shares)
      if (!build.forest) {
        // The waist lifts the belly clear of a folded thigh. Let the
        // coat behind it stay on the pelvis while that joint rises.
        const upper = smooth(p.y, y(1.22), y(1.92))
        shares.set(b.pelvis, (shares.get(b.pelvis) ?? 0) + (shares.get(b.lumbar) ?? 0))
        shares.set(b.lumbar, trunk * belly * (1 - upper))
        if (belly) shares.set(b.chest, (shares.get(b.chest) ?? 0) + trunk * belly * upper)
      }
    },
  }
  const skin = new Sculpt(ctx, root, 'Yeti skin', false, flank)
  const forest = build.forest
  const frost = mix(mix(look.fur, look.pale, forest ? .23 : .58), color(0xb1bac3), .63 * build.grey)
  const hips: Socket[] = b.limbs.map(l => {
    const z = l.upper.position.z
    return { at: new V(forest ? 0 : .06, y(.985), z * 1.19), way: new V(0, -1, z * 4), along: .331, across: .232 }
  })
  const shoulders: Socket[] = b.arms.map(({ s }) => ({
    at: new V(0, y(2.02) - (forest?.drop ?? 0), s * .555 * g), way: new V(0, -.42, s), along: .255 * g, across: .256 * build.tall,
  }))
  const body: Paint = (p, h) => {
    // Lift only the front of the lowest rings into the arch between the thighs.
    // Leave the back low and round so it can take the weight in a sit.
    if (!forest) {
      // Leave a low pad behind the thigh openings. The last visible ring
      // is about seven tenths of the width across the haunches.
      const pad = 1 - smooth(p.y, y(.868), y(1.12))
      p.x -= .13 * g * pad * smooth(Math.abs(p.z) / g, .06, .245)
      p.z *= 1 + pad * (.32 + .37 * (1 - smooth(p.y, y(.867), y(.95))))
    }
    const arch = smooth(p.x, forest ? -.235 : -.16, .155) * (1 - smooth(Math.abs(p.z), .055, .3))
    p.y += .193 * build.tall * arch * (1 - smooth(p.y, y(.83), y(1.22)))
    if (!forest) {
      // The mantle runs into the nape in one arc. Shape only the back
      // of each section so the front of the chest stays under the chin.
      const rear = smooth(-p.x / g, .01, .35)
      const shoulder = smooth(p.y, y(1.70), y(2.29)) * (1 - smooth(p.y, y(2.21), y(2.48)))
      const rump = smooth(p.y, y(.84), y(1.19)) * (1 - smooth(p.y, y(1.35), y(1.93)))
      // Keep the original support under the sling. The baby leans
      // against this patch during both the stride and the crouch.
      const support = ctx.carries ? packPressure(p.x, p.y, p.z, g) : 0
      p.x += g * rear * (.155 * shoulder * (1 - .85 * support) - .095 * rump)
      // The haunch is fullest a palm above the snow. Pull the low rings
      // back under it and let the waist narrow below the rib cage.
      const haunch = smooth(p.y, y(.867), y(1.08)) * (1 - smooth(p.y, y(1.08), y(1.48)))
      const waist = smooth(p.y, y(1.24), y(1.47)) * (1 - smooth(p.y, y(1.47), y(1.81)))
      p.z *= 1 + (.312 * haunch - .068 * waist) * (1 - smooth(p.x / g, -.025, .16))
      // Leave room for the rolled pelvis at the bottom of the seat.
      p.y += .025 * rear * (1 - smooth(p.y, y(.85), y(1.01)))
    }
    const flank = mix(look.fur, look.pale, .45 * smooth(h, .12, 1))
    const base = mix(flank, look.under, .18 + .21 * (1 - smooth(p.y, y(.83), y(1.6))))
    const saddle = mix(base, look.mantle, look.mantled * smooth(p.y, y(1.68), y(2.14)) * smooth(h, -.72, .59))
    return mix(saddle, frost, smooth(p.y, y(2.08), hy + .18 * size))
  }
  // Keep sections horizontal across the forward sweep of the neck. A section normal
  // to this short, steep bend would turn back through the one below the chin.
  const belly = .50 + .08 * (size - 1), ruff = look.ruff * size
  const trunk = [[-.108, .828, .046, .049], [-.081, .867, .196, .252], [-.054, .95, .308, .411], [0, 1.084, .402, .475],
    [.078, 1.308, belly, .491], [.066, 1.47, belly*.978, .476], [.025, 1.677, .464, .544], [.018, 1.84, .489, .604],
    [0, 1.98, .495, .638], [0, 2.09, .479, .603], [.021, 2.16, .469, .534], [.038, 2.206, .456, .483]]
    .map(([x, h, d, w]) => {
      if (!forest) return [x, y(h), 0, d * g, w * g]
      const belt = smooth(h, .94, 1.25) * (1 - smooth(h, 1.49, 1.93))
      const width = 1 + belt * (forest.waist - 1)
      return [x, y(h), 0, d * g * (1 + .52 * (width - 1)), w * g * width]
    })
  const crown = [[-.188, -.04, .435, .435], [-.122, .046, .407, .432], [-.066, .15, .359, .389],
    [-.042, .249, .279, .311], [-.036, .324, .189, .226], [-.024, .362, .082, .096], [.01, .378, .019, .025]]
    .map(([x, h, d, w]) => {
      const extra = (size - 1) * (1 - smooth(h, -.05, .215))
      const rise = forest ? .145 * smooth(h, .09, .39) : 0
      return [hx + x*size + .13*extra, hy + (h + rise)*size, 0, d*size - .10*extra, w*ruff - .042*extra]
    })
  // At a distance the longer forest coat can carry the outline. Pay for it
  // with fewer sides under the fur and no hidden skin behind the eyes.
  skin.loft([...trunk, ...crown], body, { ...outline(forest ? 20 : 27, 36), fixedUp: [-1, 0, 0], sockets: [...hips, ...shoulders] })

  for (const [i, leg] of b.limbs.entries()) {
    const { upper, lower, cannon, foot, toes } = leg
    const thigh = origin(upper), knee = origin(lower), heel = origin(cannon), sole = origin(foot)
    const legSkin = strand(root, flank, [
      link(upper, thigh.clone().add(new V(0, -.045, 0)), down, .23),
      link(lower, knee, down, .19), link(cannon, heel, down, .11),
      link(foot, sole.clone().add(new V(0, .12, 0)), new V(.34, -1, 0), .09),
      link(toes, origin(toes), ahead, .09),
    ])
    // One contour through the knee and down to the heel. The outside of the
    // knee keeps a generous radius through the longest stride.
    const ring = (a: THREE.Vector3, c: THREE.Vector3, t: number, d: number, w: number) =>
      [...a.clone().lerp(c, t).toArray(), d * g, w * g]
    skin.over(legSkin).limb(hips[i], [
      ring(thigh, knee, .448, .292, .217), ring(thigh, knee, .6, .241, .208),
      ring(thigh, knee, .78, .201, .186), ring(thigh, knee, 1, .182, .171),
      ring(knee, heel, .24, .173, .161), ring(knee, heel, .49, .17, .16), ring(knee, heel, .81, .152, .145),
      ring(knee, heel, 1, .136, .135), [sole.x, .16, sole.z, .135, .134],
      [.077, .106, sole.z, .099, .132], [.142, .084, sole.z, .083, .145],
      [.221, .065, sole.z, .064, .154], [.267, .047, sole.z, .046, .139], [.301, .035, sole.z, .028, .112],
    ], p => {
      const hide = mix(look.skin, look.skinLight, .48 * smooth(p.y, 0, .09))
      const boot = mix(look.under, look.fur, .56 + .21 * smooth(p.y, .14, .84))
      return mix(hide, boot, smooth(p.y - .28 * p.x, .058, .15))
    }, { ...outline(forest ? 10 : 15, 18), direction: 1 })
    // Wider big toe on the inside. All five roll off the forefoot together.
    const side = Math.sign(sole.z)
    for (let k = 0; k < 5; k++) {
      const w = .037 - .0031 * k, x = .388 - .0042 * k*k
      const z = sole.z + side * (-.115 + k * (.069 - .0027 * k))
      skin.loft([[.222, .053, z, .043, w], [x - .055, .05, z, .048, w * 1.08],
        [x - .017, .043, z, .038, w], [x, .047, z, .018, w * .65]],
      (p, h, f, t) => mix(look.skin, look.skinLight, smooth(t, .22, .96) * smooth(h, -.72, .94)),
      { rings: 6, nearRings: 7, steps: 1, near: 'only' })
    }
  }

  const palmEnd = .278
  for (const [i, limb] of b.arms.entries()) {
    const { s, upper, lower, foot, fingers, thumb } = limb
    const shoulder = origin(upper), elbow = origin(lower), wrist = origin(foot), z = shoulder.z
    const sleeve = strand(root, flank, [
      link(upper, shoulder.clone().add(new V(0, -.085*arm, 0)), down, .185 * arm),
      link(lower, elbow, down, .205 * arm), link(foot, wrist, down, .105 * arm),
    ])
    const hand = strand(root, sleeve, [link(fingers, origin(fingers), down, .087 * arm)])
    const row = (h: number, d: number, w: number) => [0, h, z, d * g, w * g]
    const palm = (x: number, h: number, f: number, d: number, w = d) =>
      [x * arm, wrist.y + h * arm, z + s * f * arm, d * arm, w * arm]
    skin.over(hand).limb(shoulders[i], [
      [0, shoulder.y-.074*arm, z*1.043, .249*g, .189*g], [0, shoulder.y-.179*arm, z*1.113, .266*g, .222*g],
      [0, shoulder.y-.31*arm, z*1.104, .249*g, .218*g],
      [0, elbow.y+.203*arm, z*1.03, .229*g, .205*g], row(elbow.y+.093*arm, .204, .184),
      row(elbow.y, .187, .171), row(elbow.y-.10*arm, .188, .173), row(elbow.y-.22*arm, .202, .182),
      row(elbow.y-.35*arm, .201, .18), row(wrist.y+.075*arm, .16, .143),
      palm(0, 0, 0, .113, .125), palm(.008, -.086, 0, .091, .14),
      palm(.017, -.127, 0, .089, .143), palm(.022, -.166, 0, .068, .134), palm(.035, -.232, 0, .048, .113), palm(.05, -palmEnd, 0, .021, .083),
    ], (p, h, f) => {
      const shade = mix(frost, look.under, .17 + .3 * smooth(-s*f, -.24, .97) + .18 * smooth(shoulder.y-p.y, 0, arm))
      const pads = smooth(p.x, .022*arm, .091*arm) * (1-smooth(p.y, wrist.y-.135*arm, wrist.y))
      return mix(mix(look.skin, look.skinLight, pads), shade, smooth(p.y, wrist.y-.055*arm, wrist.y+.096*arm))
    }, { ...outline(forest ? 10 : 15, 20), direction: 1 })
    for (let k = 0; k < 4; k++) {
      const f = (k-1.5)*.062, end = -.368 + .014 * (k-1)**2
      skin.loft([palm(.021, -.16, f, .032), palm(.029, -.236, f*1.06, .035),
        palm(.057, end+.052, f*1.07, .032), palm(.089, end+.014, f, .028), palm(.11, end, f, .014)],
      (p, h, f, t) => mix(look.skin, look.skinLight, .25 + .75 * smooth(t, .34, .95)), { ...outline(6, 9), near: 'only' })
    }
    skin.over(strand(root, sleeve, [link(thumb, origin(thumb), new V(.2, -1, -s), .058*arm)]))
    skin.loft([palm(.02, -.063, -.09, .041), palm(.065, -.13, -.143, .042),
      palm(.116, -.196, -.138, .03), palm(.119, -.211, -.13, .016)], look.skinLight, { ...outline(6, 10), near: true })
  }
  const pack = ctx.carries ? makePack(b, g, ctx.mobile, detail) : undefined
  const fit = {
    pack, detail, arm, seat: y(.825), chest: flank.bones.indexOf(b.chest), width: ctx.lockWidth ?? 1, length: build.shag * 1.94, shoulder: y(2.08),
    wrist: origin(b.arms[0].foot).y, head: origin(b.skull), size, girth: g, forest: !!forest, longReach: forest?.longReach,
  }
  const groom = ctx.shorn ? undefined : combYeti(ctx, fit)
  skin.finish(true, (surface, level) => {
    if (forest && level === 1) {
      // Only the close model has individual fingers. On the six-sided palm
      // curl the two pairs past the centre crease, longer on the thumb side.
      const { position, color } = surface.attributes
      const tip = fit.wrist - palmEnd * arm, wristZ = Math.abs(origin(b.arms[0].foot).z)
      for (let i = 0; i < position.count; i++) {
        if (Math.abs(position.getY(i) - tip) > .01 * arm) continue
        const across = (Math.abs(position.getZ(i)) - wristZ) / arm
        if (Math.abs(across) > .09 || Math.abs(position.getX(i) / arm - .05) > .025) continue
        if (Math.abs(across) < .03) {
          color.setXYZ(i, color.getX(i) * .55, color.getY(i) * .55, color.getZ(i) * .55)
        } else {
          position.setX(i, position.getX(i) + .03 * arm)
          position.setY(i, position.getY(i) - (across < 0 ? .066 : .046) * arm)
        }
      }
    }
    if (level === 2 && !forest) {
      // The far loft skips the widest ring. Lower the next one at the
      // sides, keeping the wrists clear by following the pelvis weight.
      const { position, skinIndex, skinWeight } = surface.attributes
      const pelvis = flank.bones.indexOf(b.pelvis)
      for (let i = 0; i < position.count; i++) {
        const h = position.getY(i)
        if (h < y(1.2) || h > y(1.4)) continue
        if (skinIndex.getX(i) !== pelvis && !(skinIndex.getY(i) === pelvis && skinWeight.getY(i))) continue
        const x = position.getX(i), z = position.getZ(i)
        const outer = smooth(Math.abs(z) / g, .36, .5) * (1 - smooth(x / g, .02, .19))
        position.setXYZ(i, x, h - .208 * build.tall * outer, z * (1 + .126 * outer))
      }
    }
    pack?.fit(surface, level)
    groom?.(surface, level)
  })
  face(ctx, b, back, look, build, frost, ctx.shorn ? undefined : combYeti(ctx, fit, true))
  return pack
}

function face(ctx: Coat, b: YetiSkeleton, back: Hold, look: BipedPalette, build: BipedBuild, frost: THREE.Color,
  fringe?: ReturnType<typeof combYeti>) {
  const { root, skull, jaw, gaze, lids } = b
  const jawSkin = strand(root, skull, [link(jaw, at(jaw, root).add(new V(0, -.033*build.head, 0)), down, .082*build.head)])
  const wet = new Sculpt(ctx, skull, 'Nose', true, jawSkin)
  const glass = new Sculpt(ctx, gaze, 'Eyes', true, fixed(root, gaze))
  const forest = build.forest
  const e = b.eye
  const iris = color(look === LOOKS[1] ? 0x50869d : forest ? 0x995528 : 0x77572a), pupil = color(0x120f15), sky = color(0xe2f3ff)
  // Flat bridge, broad cheeks. Jaw shares rise towards the outer cheek, so the
  // mouth corners and the flesh under the eyes lift together when a visitor stops.
  const smile: Hold = {
    ...jawSkin,
    weigh(p, amount, shares) {
      const cheek = smooth(Math.abs(p.z)/build.head, .06, .21)
      const lift = cheek*.36*smooth((atJaw.y-p.y)/build.head, -.068, .036)
      jawSkin.weigh(p, amount*(1-lift), shares)
      shares.set(jaw,(shares.get(jaw) ?? 0) + amount*lift)
    },
  }
  const atJaw = at(jaw, root)
  const skin = new Sculpt(ctx, skull, 'Smile', false, smile)
  const eyes = { ...smile, bones: [...smile.bones, lids, gaze] }
  const cheeks = new Sculpt(ctx, skull, 'Cheeks and lids', false, eyes)
  cheeks.loft([[.154, .161, 0, .074, .118], [.171, .124, 0, .115, .222], [.173, .061, 0, .119, .284],
    [.17, -.022, 0, .111, .317], [.174, -.086, 0, .123, .32], [.184, -.14, 0, .14, .292],
    [.183, -.192, 0, .128, .253], [.178, -.223, 0, .104, .19], [.17, -.229, 0, .083, .149], [.154, -.233, 0, .065, .08]],
  (p, h, f) => {
    const tint = mix(look.face, look.faceLight, smooth(h, -.08, .87)*(.42+.5*(1-smooth(p.y, -.18, .03))+.12*Math.abs(f)))
    if (forest) p.y += .35 * Math.min(0, p.y + .044)
    return tint
  },
  { rings: 16, nearRings: ctx.mobile ? 29 : 44, steps: ctx.mobile ? 3 : 2 })
  cheeks.finish(true, (g, level) => {
    if (level === 0) shapeLids(g, b, eyes, look.face, look.faceLight)
  })
  const ruff = new Sculpt(ctx, skull, 'Hood', false, back)
  const hood = mix(frost, look.fur, .22)
  if (forest) {
    skin.tube([[.309,-.172,-.093,.004],[.318,-.193,-.048,.008],[.32,-.197,0,.009],
      [.318,-.193,.048,.008],[.309,-.172,.093,.004]],0x30191a,8,2)
    wet.oval([.303, -.112, 0], [.041, .049, .097], 0x3a2722, 0, 10)
    // Let the beard follow the jaw at the chin and fall back against the throat.
    ruff.over(jawSkin).loft([[.11,-.146,0,.109,.259],[.158,-.212,0,.143,.244],
      [.136,-.307,0,.149,.211],[.06,-.405,0,.124,.173],[-.02,-.497,0,.083,.118]],
      hood, { rings: 9, steps: 1 })
    ruff.over(back)
  } else {
    // Give the dark smile a fixed upper edge and let the lower edge travel
    // with the jaw. Keep both corners together as the mouth opens.
    skin.over({
      ...jawSkin,
      weigh(p, amount, shares) {
        const across = Math.abs(p.z) / (.135 * build.head)
        const depth = -.097 + .041 * across * across - (p.y - atJaw.y) / build.head
        const lower = smooth(depth, -.006, .006) * (1 - smooth(across, .56, 1))
        shares.set(skull, amount * (1 - lower))
        shares.set(jaw, amount * lower)
      },
    }).tube([[.297, -.126, -.135, .003], [.31, -.149, -.096, .008], [.317, -.163, -.05, .009],
      [.319, -.167, 0, .009], [.317, -.163, .05, .009], [.31, -.149, .096, .008], [.297, -.126, .135, .003]], 0x341e1c, 8, 2)
    wet.oval([.313, -.093, 0], [.029, .028, .058], 0x322322, 0, 10)
  }
  for (const s of sides) {
    const brow = build.forest?.brow ?? 0
    const z = s*.143, lift = e-.079 + brow * .29
    ruff.loft([[.222, .112+lift, 0, .075+brow, .045], [.24, .13+lift, s*.093, .083+brow, .053+brow*.48],
      [.214, .115+lift, s*.196, .092+brow, .062+brow*.33], [.153, .057, s*.283, .085, .066], [.079, -.06, s*.327, .04, .04]],
    (p, h) => mix(hood, look.under, .57*(1-smooth(p.y, .031, .13))), { rings: 9, nearRings: ctx.mobile ? 12 : 16, steps: 2, axis:[1, 0, 0] })
    glass.loft([[-.061, 0, z, .38*e], [-.034, 0, z, .9*e], [-.005, 0, z, e, e*1.03],
      [.019, 0, z, .92*e], [.034, 0, z, .76*e], [.041, 0, z, .64*e], [.049, 0, z, .14*e]],
    (p, h, f, t) => {
      const ring = smooth(t, .26, .56) * (1 - smooth(t, .7, .86))
      const shade = mix(pupil, iris, ring * (.7 - .28 * h))
      // The pale upper sky reflected across the cornea, under the sun glint.
      const glint = forest ? .22 : .165
      if ((ctx.mobile || forest) && t > .8 && Math.hypot(p.y / e - .55, (p.z-z) / e - .29) < glint) return sky
      const light = Math.hypot((p.y / e - .31), ((p.z - z) / e - .23))
      return mix(shade, sky, smooth(t, .78, .91) * (1 - smooth(light, .035, .18)))
    },
    { rings: 17, nearRings: 22, steps: 2 })
    if (forest) wet.oval([.338, -.123, s*.047], [.009, .011, .019], 0x140d0e, 0, 6, 'only')
    else wet.oval([.337, -.101, s*.027], [.006, .008, .011], 0x100d0d, 0, 6, true)
  }
  ruff.finish(true, fringe)
  skin.finish(true)
  wet.finish(true)
  glass.finish(true, (surface, level) => {
    if (level !== 1) return
    // The middle loft skips the ring through the near glint. Carry it on
    // the nearest upper iris vertex in each eye, clear of the pupil.
    const { position, color } = surface.attributes
    for (let i = 0; i < position.count; i++) {
      const z = position.getZ(i)
      if (position.getX(i) > .038 && Math.hypot(position.getY(i) / e - .52,
        (z - Math.sign(z) * .143) / e - .38) < .13) color.setXYZ(i, sky.r, sky.g, sky.b)
    }
  })
}

/** No world required. Use a batch to share one skeleton between the three skins. */
export function yeti(ctx: YetiCoat, root: THREE.Group, age: YetiAge | 'baby', variant: number,
  legs: readonly LegSpec[], hipHeight: number): Yeti {
  const look = LOOKS[Math.min(LOOKS.length - 1, Math.max(0, Math.round(variant)))]
  return buildBiped(ctx, root, BUILDS[age], look, legs, hipHeight)
}

export function buildBiped(ctx: YetiCoat, root: THREE.Group, build: BipedBuild, look: BipedPalette,
  legs: readonly LegSpec[], hipHeight: number): Yeti {
  const width = build.girth * look.round
  const bones = yetiSkeleton(root, legs, hipHeight, build, width)
  const pack = sculptBody(ctx, bones, look, build, width)
  const rig: CreatureRig = { root, trunk: bones.trunk, legs: bones.limbs, fold: [0, .48] }
  const motion = yetiMotion(rig, bones, build)
  return { rig, bones, pack, seat: bones.seat, posture: motion.posture, animate(t, v) {
    motion.animate(t, v)
    pack?.pose(root.userData.level ?? 0, v.stride, v.pace, v.down ?? 0)
  } }
}
