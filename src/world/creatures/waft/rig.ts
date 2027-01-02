import { Bone, Group, MathUtils, Object3D, Skeleton, Vector3 } from 'three/webgpu'
import { Chain } from '../chain'
import { followGaze } from '../gaze'
import { domeHeight } from './cap'

const { sin, cos, PI } = Math
const V = Vector3
// A slight outward sweep, then a bend shared by the middle two
// joints. The chain still solves to the same fingertip on the cap.
const workingBend = [.12, .56, .48, -1.45, -3.2, .71, .5, 0]
export const SIDES = [-1, 1] as const
export const SLEEVE_SCALE = .8
/** From the wrist to the middle pad in the unscaled sleeve. */
export const FINGER_REACH = .21
/** Radius at the two sides of the rolled hem where gardeners pass. */
export const HEM_RADIUS = .841
export const CROWN_HEIGHT = 1.52
export const EYE_HEIGHT = .875, EYE_DEPTH = .307
export const REST_HEIGHT = 1.45, WORK_HEIGHT = .73
export const gardenerPhase = (seed: number) => ((Math.imul(seed, 73856093) >>> 0) / 4294967296) * 2 * PI
export const breathRate = (phase: number) => .63 + .04 * cos(phase)
export const STROKE_RATE = 1.64
export const RELEASE = .12

/** Rest centres in the gardener's frame. The sleeves emerge under the hem.
 * The hand has its own joint inside the cuff. */
export function sleeve(side: number) {
  return [
    [.3, .21], [.425, .05], [.51, -.134], [.565, -.34], [.577, -.56],
    [.538, -.795], [.50, -1.025], [.485, -1.19], [.48, -1.19 - FINGER_REACH],
  ].map(([x, y]) => new V(x * side, y * SLEEVE_SCALE, 0))
}

export interface Task {
  /** Centre of the crown of the cap, relative to the hem in the gardener's frame. */
  cap: Vector3
  dome?: Float32Array
  yaw?: number
  tending: number
  look: number
  turn: number
  lookUp?: number
  /** Local time since the last descent began, and its duration in seconds. */
  descent?: number
  duration?: number
  /** Seconds since the drip. Each part follows on the same clock. */
  dripAge?: number
  dripSide?: number
  approach?: number
  turnLag?: number
  greeting?: number
  /** One open palm for a visitor. Independent of passing the other gardener. */
  wave?: number
  /** Fold the arms clear of a vehicle without changing the round or the glow. */
  waiting?: number
}

function listenAt(age: number, delay: number, rise = 1.55) {
  const t = age - delay
  return MathUtils.smoothstep(t, 0, rise) * (1 - MathUtils.smoothstep(t, 3.15, 4.9))
}

export function createRig(seed: number) {
  const root = new Group(), bones: Bone[] = []
  function bone(parent: Object3D, name: string, at = new V()) {
    const joint = new Bone()
    joint.name = name
    joint.position.copy(at)
    bones.push(joint)
    parent.add(joint)
    return joint
  }
  const hem = bone(root, 'Hem')
  const face = bone(hem, 'Hood', new V(0, .32, 0))
  const pod = bone(face, 'Bell', new V(0, .46, 0))
  const crown = bone(pod, 'Crown', new V(0, .59, 0))
  const eyes = SIDES.map(s => bone(pod, s > 0 ? 'Eye' : 'Far eye', new V(.226 * s, EYE_HEIGHT - .78, EYE_DEPTH)))
  // Pivot each lobe at the fold above it. The roll of the rim is shared
  // between adjacent lobes, including at the back seam.
  const petals = Array.from({ length: 4 }, (_, i) => {
    const angle = (PI - .26) / 4 + i * PI / 2
    const joint = bone(hem, 'Petal ' + i, new V(.33 * sin(angle), .25, .33 * cos(angle)))
    return { joint, tangent: new V(-cos(angle), 0, sin(angle)) }
  })
  const arms = SIDES.map(side => {
    const points = sleeve(side)
    let parent = hem
    const run = points.slice(0, -1).map((p, i) => {
      parent = bone(parent, (side > 0 ? 'Right ' : 'Left ') + (i === 7 ? 'hand' : 'sleeve ' + i),
        i ? p.clone().sub(points[i - 1]) : p)
      return parent
    })
    const tip = new Object3D()
    tip.position.subVectors(points[8], points[7])
    parent.add(tip)
    const chain = new Chain(run, tip, [.61, .78, .82, .86, .86, .9, .92, .52], [.16, .18, .18, .15, .13, .1, .07, .03])
    // The middle pad stays on the solver target. The other two open
    // from the palm independently, just before the hand arrives.
    const fingers = [-1, 0, 1].map(f => bone(parent, parent.name + ' finger ' + f, new V(f * .04, -.046, .006)))
    const pad = tip.position.clone().sub(fingers[1].position)
    return { run, side, chain, tip, fingers, pad }
  })
  root.updateMatrixWorld(true)
  const skeleton = new Skeleton(bones)
  const phase = gardenerPhase(seed)
  const reach = new V(), rest = new V()
  const gaze = followGaze(undefined, 0, .55, 0)

  // Replay the short turn from its start. A jump in the stand's clock has
  // exactly the same effect as watching that moment arrive in real time.
  function pose(t: number, task: Task) {
    const { cap, dripAge = -1, dripSide = 1, approach = 0, greeting = 0 } = task
    const tending = task.tending * (1 - (task.waiting ?? 0))
    const time = t * breathRate(phase) + phase
    const breathe = sin(time)
    // The eyes find the drip while the last stroke finishes. The hood
    // catches up, followed by the bell, crown and loose petal edges.
    const listen = listenAt(dripAge, .42)
    const lead = listenAt(dripAge, 0, .71) - listen
    const lookUp = task.lookUp ?? 0
    const bow = .065 + tending * .24 + .11 * greeting - .49 * lookUp
    gaze.eyes = gaze.head = gaze.neck = gaze.chest = 0
    followGaze(gaze, task.look + .31 * dripSide * listen, .57, task.turn)
    face.rotation.set(.61 * (bow - .27 * listen) + .022 * sin(time), gaze.head * (.59 + .5 * greeting),
      .025 * sin(time * .6) + .19 * listen - .15 * gaze.head * greeting)
    pod.rotation.set(.54 * (bow - .27 * listenAt(dripAge, .78)) + .041 * sin(time - .65), gaze.neck * .24, .021 * sin(time - .8))
    pod.scale.set(1 + breathe * .032, 1 - breathe * .018, 1 + breathe * .032)
    crown.rotation.set(.47 * (bow - .27 * listenAt(dripAge, 1.07)) + .074 * sin(time - 1.2), gaze.chest * .15, .06 * cos(time - 1.4))
    crown.scale.set(1 + .13 * sin(time - .85), 1 + .04 * breathe, 1 + .13 * sin(time - .85))
    const descent = task.descent ?? -1
    const duration = task.duration ?? 4
    petals.forEach(({ joint, tangent }, i) => {
      // Sample the descent a little late on each side. This keeps the
      // lag on a room clock even after pausing or seeking backwards.
      const lag = .28 + .11 * i
      const u = MathUtils.clamp((descent - lag) / duration, 0, 1)
      const lift = 4 * u * (1 - u)
      const drift = .044 * sin(time - lag * 2) + .023 * sin(1.37 * time - i)
      const bank = tangent.z * (.14 * gaze.head + .27 * (task.turnLag ?? 0))
      const trail = (listen - listenAt(dripAge, .8 + lag)) * (.11 + .075 * tangent.x)
      joint.quaternion.setFromAxisAngle(tangent, (drift + .155 * lift + bank + trail) * (1 - greeting))
    })
    const blink = MathUtils.smoothstep(cos(t * .79 + phase), .994, 1)
    eyes.forEach((eye, i) => {
      // Turn around the face first so looking down never scissors the lids.
      eye.rotation.set(.045 + .105 * tending - .33 * lead - .12 * lookUp,
        SIDES[i] * .40 + gaze.eyes * .36 + .23 * dripSide * lead, -SIDES[i] * .125, 'YXZ')
      eye.scale.y = 1 - .94 * blink
    })
    for (const { chain, side, run, fingers, pad, tip } of arms) {
      const wave = side > 0 ? (task.wave ?? 0) * (1 - (task.waiting ?? 0)) : 0
      // The last joint slides out of the sleeve only as the fingers unfold.
      run[7].position.y = (-.165 + .10 * (1 - tending)) * SLEEVE_SCALE
      const stroke = time * STROKE_RATE
      const lift = side > 0 ? MathUtils.smoothstep(-cos(stroke), RELEASE, .86) : 0
      const open = MathUtils.smoothstep(tending, .24, .89)
      const spread = -.045 + (.245 - .16 * lift) * open + .34 * wave
      // The tips arrive curled and unroll onto the pads. Curl in again
      // on the return, leading with the outer finger. Give the solver
      // the actual middle fingertip so it stays on the dome as it bends.
      for (const [i, finger] of fingers.entries()) {
        const curl = side > 0 ? MathUtils.smoothstep(-cos(stroke + .12 * (i - 1)), -.34, .68) : 0
        finger.rotation.set((.16 + curl * .42) * open, 0, (i - 1) * spread)
      }
      tip.position.copy(pad).applyQuaternion(fingers[1].quaternion).add(fingers[1].position)
      let joint = 0
      chain.trail(time + side, .26, (a, e) => {
        const bend = tending * workingBend[joint++]
        e.x = -.48 + .21 * sin(a) + bend
        e.z = side * (-.57 + .19 * cos(a * .71) + .64 * bend)
        e.y = .1 * sin(a + side)
      })
      // Gather the cuffs in front between caps. Both poses reach from the
      // same rest curve, so seeking in either direction never snaps a joint.
      const restX = side * MathUtils.lerp(.16 + .035 * sin(time * .82), .069, listen)
      const restY = MathUtils.lerp(-.44 + .052 * cos(time + side), -.365 + side * .012, listen)
      const restZ = .56 + side * (.095 - .07 * listen) + .031 * sin(time * .76)
      // Fold one palm just ahead of the other under the lip while
      // approaching. Let the hands open again after the rims part.
      rest.set(restX, restY, restZ)
      if (approach) rest.lerp(reach.set(side * .048, -.205 + side * .036, .399 + side * .056), approach)
      // Sweep out below the lip before turning the palm up beside it.
      rest.x += .77 * wave
      rest.y += .61 * wave * wave
      rest.z += .12 * wave
      // Brush outwards against the dome. Lift for the return only, then
      // set the pad down before starting the next stroke. The other palm
      // keeps its place as the bell moves above it.
      if (tending > 0) {
        reach.copy(cap)
        const x = side > 0 ? .195 + .105 * sin(stroke) : -.195
        const z = side > 0 ? .064 + .016 * cos(stroke) : -.075
        reach.x += x
        reach.z += z
        if (task.dome) reach.y += domeHeight(task.dome, x, z, task.yaw ?? 0)
        reach.y += .002 + .285 * lift
        // Release just the waving hand. Its partner keeps brushing the cap.
        reach.lerp(rest, 1 - tending * (1 - wave))
      } else reach.copy(rest)
      chain.reach(reach)
    }
    const swell = (.5 + .5 * breathe) * (.5 + .5 * sin(.47 * time + phase))
    return .46 + .28 * swell * swell + .24 * task.tending
  }
  return { root, skeleton, hem, face, pod, crown, eyes, petals, arms, pose }
}

export type WaftRig = ReturnType<typeof createRig>
