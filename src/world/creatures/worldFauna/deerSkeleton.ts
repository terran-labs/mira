/** Mule deer in a square stance, in metres. Forward +X, up +Y, right +Z. */
import * as THREE from 'three/webgpu'
import { Chain, carryHead, limitTurn, mouthToGround, placeOf } from '../chain'
import { SIERRA_DEER_FAMILY } from './species'
import type { LegSpec } from '../plan'
import { standLeg } from '../rig'
import type { DeerLook } from './deer'
import { type Ground, joint, sides, smooth } from './sculpt'

export function deerSkeleton(root: THREE.Group, legs: readonly LegSpec[], height: number, buck = false) {
  const trunk = joint(root, 'Deer trunk', 0, height)
  const pelvis = joint(trunk, 'Pelvis', -.37, .86 - height)
  const loin = joint(pelvis, 'Loin', .27, .04)
  const chest = joint(loin, 'Chest', .28, 0)
  const base = joint(chest, 'Neck base', .10, -.02)
  const middle = joint(base, 'Middle neck', .094, .18)
  const upper = joint(middle, 'Upper neck', .126, .164)
  const head = joint(upper, 'Poll', .166, .126)
  const jaw = joint(head, 'Mandible', .03, -.05)
  const gaze = joint(head, 'Gaze', .067, -.005)
  // The four lids pivot on the two centres of the eyes. The globe itself
  // follows the small upward roll of the lower lid without changing shape.
  const lids = sides.map(s => {
    const side = s < 0 ? 'Left' : 'Right'
    const socket = joint(gaze, side + ' orbit', 0, 0, s*.099)
    socket.rotation.y = s*.18
    // A shallow cornea seen edge on. Both lids turn inside the same
    // fixed frame, so the aperture and the seal are unchanged.
    socket.scale.z = .62
    return {
      upper: joint(socket, side + ' upper lid'),
      lower: joint(socket, side + ' lower lid'),
    }
  })
  const ears = sides.map(s => joint(head, s < 0 ? 'Left ear' : 'Right ear', -.078, buck ? .028 : .05, s * .063))
  const tail = joint(pelvis, 'Tail', -.14, .08)
  const limbs = legs.map(spec => {
    const name = (spec.hipZ < 0 ? 'Left ' : 'Right ') + (spec.fore ? 'fore ' : 'hind ')
    const blade = spec.fore ? joint(chest, name + 'blade', .04, .085, Math.sign(spec.hipZ) * .083) : undefined
    const limb = {
      blade, upper: joint(root, name + (spec.fore ? 'upper arm' : 'thigh')),
      lower: joint(root, name + (spec.fore ? 'forearm' : 'gaskin')),
      cannon: joint(root, name + 'cannon'), foot: joint(root, name + 'hoof'),
    }
    standLeg(limb, spec)
    // Keep the sole and the exact lengths from the shared standing solve.
    const girdle = blade ?? pelvis
    girdle.attach(limb.upper)
    limb.upper.attach(limb.lower)
    limb.lower.attach(limb.cannon)
    limb.cannon.attach(limb.foot)
    return limb
  })
  return { trunk, pelvis, loin, chest, base, middle, upper, head, jaw, lids, gaze, ears, tail, limbs }
}

// Latitude of each open margin above or below the equator, in radians.
export const lidArc = { top: .946, bottom: .985 }

export type DeerSkeleton = ReturnType<typeof deerSkeleton>

/** Use the room's time throughout, including follow-through. The same pose can be
 * sampled out of order by the shield fit, the laboratory and a late joiner. */
export function deerMotion(root: THREE.Group, b: DeerSkeleton, lip: THREE.Vector3, land: Ground, kind: string, offset: number) {
  const { pelvis, loin, chest, base, middle, upper, head, jaw, lids, gaze, ears, tail, limbs } = b
  const neck = new Chain([base, middle, upper], head, [1.64, .94, .85], [.69, .21, .10])
  const standing = chest.position.clone()
  const give = { joint: chest, rest: standing.clone(), most: .115 }
  const where = new THREE.Vector3(), parent = new THREE.Quaternion(), wanted = new THREE.Quaternion()
  const angles = new THREE.Euler()
  const fawn = kind === 'fawn', buck = kind === 'buck'
  // The world clock wraps each hour. Fit a whole number of blinks in it,
  // with a different phase per animal and a little variation between blinks.
  const count = 640 + Math.round(46 * Math.cos(offset))
  const period = 3600 / count, first = fawn ? 1 : buck ? 3.8 : 2
  const settle = 7.3 + .6 * Math.cos(offset)
  const glance = (t: number) => .38 * Math.tanh(2.7 * Math.sin(t * .47 + .63 * Math.sin(t * .71)))
  const surface = new THREE.Vector3(), actual = new THREE.Vector3()
  return function animate(t: number, look: DeerLook) {
    const near = !root.userData.level, far = root.userData.level === 2
    const { alert, pace, stride } = look
    // Listen on arrival, lower the head for a short doze, then look up
    // again. A posed rest without an arrival time is the doze itself.
    const age = look.since === undefined ? 2 : look.since - settle
    const doze = smooth(age,0,2) * (1 - smooth(age,5,7))
    const rest = look.rest * (1 - alert) * doze, play = (look.play ?? 0) * (1 - pace)
    const dip = look.feed * (1 - alert)
    const gait = look.gait
    const walk = !gait || gait.duty > .5
    const phase = 2 * Math.PI * stride
    const sway = near ? pace * Math.sin(phase + .49) * (walk ? 1 : .36) : 0
    const nod = pace * (.042 * Math.sin(phase * 2 - .6) - (walk ? .068 : .145))
    const bow = fawn ? play * Math.max(0, Math.sin(3.6 * t)) ** 6 : 0
    const breath = near ? Math.sin(t * (fawn ? 2.42 : 1.65) + .31 * Math.sin(t * .51)) : 0
    // Stop the glance behind the shoulder before a rear bearing wraps through pi.
    const lookAt = (lag: number, target = look.turn) => {
      const turn = THREE.MathUtils.clamp(target,-2.35,2.35) * (1-smooth(Math.abs(target),2.4,Math.PI))
      return far ? 0 : (1-dip) * ((1-alert)*(1-pace)*glance(t-lag) + smooth(alert,lag,1)*turn)
    }
    const carry = .16 * alert - .26 * rest + .08 * play + nod - .17 * bow + .012 * breath

    pelvis.position.z = -.013 * sway
    pelvis.rotation.set(.035 * sway, -.043 * sway, .025 * bow - .019 * dip)
    loin.rotation.set(-.03 * sway, .045 * sway, -.041 * dip + .007 * pace * Math.sin(2 * phase))
    chest.rotation.set(-.04 * sway, .041 * sway + .14 * lookAt(.32,look.gaze?.chest), -.106 * dip - .064 * bow)
    for (let i = 0; i < limbs.length; i++) {
      const { blade } = limbs[i]
      // The hoof is ahead on touchdown, below the shoulder halfway through
      // stance and behind at lift. Each blade follows its own leg.
      if (blade) blade.rotation.z = gait ? .105 * pace *
        Math.sin(2 * Math.PI * (gait.phases[i] + .5 * gait.duty - stride)) : 0
    }

    // The poll turns back against the neck as the muzzle nears the ground.
    // Keep the base seated between the blades. Only the chest can yield.
    // Settle between the planted forefeet and lean into the bite. Keeping
    // this separate from any extra reach lets the shared solver handle banks.
    const amount = smooth(dip, .59, 1)
    let sipping = false
    if (amount > 0 && (look.drink ?? 0) > 0 && Number.isFinite(look.waterY)) {
      root.localToWorld(surface.set(SIERRA_DEER_FAMILY.shallows, 0, 0))
      const level = look.waterY!
      sipping = land(surface.x, surface.z) <= level && Math.abs(surface.y - level) <= .3 * root.scale.y
      surface.y = level + .001 * root.scale.y
    }
    const lean = sipping ? amount : 0
    give.rest.copy(standing)
    give.rest.x += .023 * dip + .08 * lean
    give.rest.y -= .044 * dip + .062 * lean
    chest.position.copy(give.rest)
    neck.spread(.61 * lookAt(.17,look.gaze?.neck), (carry - .2 * b.trunk.rotation.z) * (1 - dip) - 2.03 * dip)
    placeOf(chest, root, where, parent)
    const chew = offset + t * (fawn ? 8.4 : 6.15) + .43 * Math.sin(1.43 * t)
    angles.set(.185 * play * Math.sin(t * 2.3), lookAt(.075,look.gaze?.head) + .057 * dip * (1 - lean) * Math.sin(t * 1.49),
      (.42 * carry - .036) * (1 - dip) - dip * (fawn ? .78 : .71) + .16 * lean, 'YZX')
    wanted.setFromEuler(angles).premultiply(parent.invert())
    if (sipping) {
      // Grass is everywhere under the head. Water is at one specific point
      // beyond the toe. Aim the lip there and let the chest take up only the
      // distance the neck could not cover, in the frame the chest hangs in.
      carryHead(neck, head, lip, wanted, 1.54)
      head.localToWorld(where.copy(lip)).lerp(surface, amount)
      const short = carryHead(neck, head, lip, wanted, 1.54, chest.worldToLocal(where))
      if (short > .0005) {
        chest.localToWorld(where)
        head.localToWorld(actual.copy(lip))
        chest.position.add(loin.worldToLocal(where).sub(loin.worldToLocal(actual)).clampLength(0, give.most))
      }
    } else {
      mouthToGround(neck, head, lip, wanted, 1.54, land, amount, .012, give)
    }
    // After a mouthful the doe chews on the way up. One ear stays on
    // the sound behind her while the other follows the direction she looks.
    const listening = near && kind === 'doe' ? (1-pace) *
      (1-smooth(alert,.36,.94)) * (1-smooth(look.until ?? 0,1,3)) : 0
    const bite = near ? (sipping ? .17 : 1) * Math.max(dip,.41*rest,.82*listening) : 0
    const swallow = buck && near ? smooth(look.until ?? 0, 1, 2) * (1 - smooth(look.until ?? 0, 2, 3)) : 0
    jaw.rotation.set(.024 * bite * Math.cos(chew), .021 * bite * Math.sin(chew),
      -.022 * bite * (1 + Math.sin(chew)) + .024 * swallow)
    const cycle = Math.round((t - first) / period)
    const peak = first + period * cycle + .32 * Math.sin(offset + cycle * (2 * Math.PI * 237 / count))
    const blink = near ? 1 - smooth(Math.abs(t - peak), .012, .1) : 0
    const close = blink + (1 - blink) * .48 * rest * (1 - pace) * (1 - dip)
    const arc = (lidArc.top + lidArc.bottom) * close
    for (const [i,pair] of lids.entries()) {
      pair.upper.rotation.x = sides[i] * .75 * arc
      pair.lower.rotation.x = -sides[i] * .25 * arc
    }
    gaze.rotation.set(0, .032 * lookAt(0,look.gaze?.eyes), near ? -.32 * angles.z : 0)
    for (const [i, ear] of ears.entries()) {
      const listen = Math.max(0, Math.sin(.86 * t + 2.9 * i + offset)) ** 8
      const flick = Math.max(0, Math.cos(1.82 * t + 2.7 * i + .45 * Math.sin(t))) ** 34
      const s = sides[i]
      // The forward ear swivels under the beam. Leave its full backward
      // turn available to listen behind the animal.
      const swivel = .2 * alert - .42 * listen - (.21 * dip + .43 * listening) * i +
        .35 * play * (1 - i) + s * .25 * lookAt(.25)
      ear.rotation.set(near ? s * (.29 * flick - (buck ? .07 : .19) * alert + .21 * rest) : 0,
        near ? s * (buck ? Math.min(.24, swivel) : swivel) : 0, 0)
      limitTurn(ear.quaternion, .82)
    }
    const lag = t - .055
    tail.rotation.x = far ? 0 : .37 * Math.max(0, Math.sin(1.56 * lag + .41 * Math.sin(.59 * lag))) ** 22
      + .38 * play * Math.sin(lag * 7) + .11 * sway
    tail.rotation.z = far ? 0 : -.18 * pace - .24 * play
  }
}
