import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../../../../shared/wrap'
import { placeOf } from '../../chain'
import { solveLimb } from '../../rig'
import { ease, sizes, type Walrus } from './body'
import { place, ROUND, walrusAt, type WalrusPlace } from './day'
import type { HaulOut } from './site'

const { cos, sin, max, min, sqrt } = Math

/** Freeze each supporting paddle in the shelf's frame. The opposite
 * diagonal lifts, reaches, then lands before taking the next stroke.
 * The two contacts come from the animal's clock, so a pause in front
 * of a car holds the same stroke for a new arrival and a local player. */
export function paddleStrokes({ root, ids, index }: Walrus) {
  const scale = sizes[index]
  const period = 0.9 * max(0.6, scale)
  const offset = index >= 2 ? ROUND / 2 : 0
  const start = place(),
    end = place()
  const at = new Vector3(),
    next = new Vector3(),
    axis = new Vector3(),
    ahead = new Vector3()
  const shoulder = new Vector3(),
    across = new Vector3(),
    up = new Vector3()
  const turn = new Quaternion(),
    basis = new Matrix4()
  const strokes = [-1, 1].map((diagonal) =>
    [false, true].map((hind) => {
      const side = hind ? -diagonal : diagonal
      const prefix = hind ? 'aft' : 'fore'
      const upper = ids[prefix + side],
        lower = ids[prefix + 'E' + side]
      const foot = ids[prefix + 'W' + side],
        tip = ids[prefix + 'T' + side]
      const limb = { upper, lower, foot }
      const spec = { upper: -lower.position.y, lower: -foot.position.y, fore: false }
      const reach = spec.upper + spec.lower - 0.002
      const goal = { at, turn, pole: new Vector3(1, 0.85, 0.18 * side) }
      const outside = (index === 0 && side < 0) || (index === 3 && side > 0)
      const swim = [upper, lower, foot, tip].map((b) => ({ b, q: new Quaternion() }))

      // Express both imprints in the current root frame, including the
      // turn at the top of the bank. Keep the inner paddles tucked in the heap.
      function imprint(p: WalrusPlace, here: WalrusPlace, size: number, point: Vector3, dir: Vector3) {
        const tuck = outside ? 0 : p.rest
        const x = hind ? 0.91 - 0.09 * tuck : -0.77 - 0.16 * tuck
        const z = side * (hind ? 0.35 - 0.18 * tuck : 0.5 - 0.2 * tuck)
        const dx = wrapDelta(here.x, p.x, size) / scale,
          dz = wrapDelta(here.z, p.z, size) / scale
        const c = cos(here.yaw),
          s = sin(here.yaw)
        const a = cos(p.yaw - here.yaw),
          b = sin(p.yaw - here.yaw)
        point.set(c * dx - s * dz + a * x + b * z, 0, s * dx + c * dz + a * z - b * x)
        const out = side * (hind ? 0.77 : 0.92) * (1 - tuck)
        dir.set(-0.71 * a + out * b, -0.09, 0.71 * b + out * a).normalize()
      }

      return (p: WalrusPlace, h: HaulOut, now: number, active: number, travel: number, lift: number) => {
        // The shared solver writes the local transforms of the chain.
        // Always start with the unscaled joints, even on the way into water.
        lower.position.set(0, -spec.upper, 0)
        foot.position.set(0, -spec.lower, 0)
        for (const { b } of swim) b.scale.setScalar(1)
        if (p.ride === 1) return
        if (active === 0) imprint(p, p, h.size, at, axis)
        else {
          imprint(start, p, h.size, at, axis)
          imprint(end, p, h.size, next, ahead)
          at.lerp(next, travel)
          axis.lerp(ahead, travel)
          // The first and last half steps meet the tucked pose at zero speed.
          if (active < 1) {
            imprint(p, p, h.size, next, ahead)
            at.lerp(next, 1 - active)
            axis.lerp(ahead, 1 - active)
          }
          axis.normalize()
        }
        // A rear paddle can still be over ice after the ribs have floated.
        // Lift off before turning it into a swimmer's trailing flipper.
        let afloat = 0
        const tow = hind && index !== 1 ? ease(72, 78, p.phase) * ease(91, 86, p.phase) : 0
        let under = 0
        if (p.water > 0 || tow > 0) {
          const c = cos(p.yaw),
            s = sin(p.yaw)
          const depth = -h.floor(p.x + scale * (at.x * c + at.z * s), p.z + scale * (at.z * c - at.x * s))
          // The rear paddles trail the hips until they too reach the
          // shallows. Take up the weight there before starting a stroke.
          under = tow * max(0, depth / scale - 0.025)
          afloat = max(p.ride, max(tow, ease(0.12, 0.85, p.water)) * ease(0.04, 0.52, depth / scale))
          if (afloat === 1) return
          lift += 0.18 * ease(0, 0.12, p.water)
          lift *= 1 - ease(0.03, 0.14, under)
        }
        // Scratch with the free foreflipper only after lifting the wrist.
        if (!hind && outside && p.rest > 0) {
          const scratch = p.rest * Math.pow(0.5 + 0.5 * cos(0.105 * now + index), 18)
          const rub = ease(0.2, 1, scratch)
          lift += 0.27 * ease(0, 0.6, scratch)
          at.z += side * 0.09 * rub
          axis.y += (0.35 + 0.18 * sin(5 * now)) * rub
          axis.normalize()
        }
        // A long reach raises a wrist. Never shorten the horizontal step
        // while the pad is touching. The belly takes the intervening weight.
        placeOf(upper, root, shoulder)
        const dx = at.x - shoulder.x,
          dz = at.z - shoulder.z
        const vertical = sqrt(max(0, reach * reach - dx * dx - dz * dz))
        at.y = max(0.06 + (h.sea - p.y) / scale + lift - under, shoulder.y - vertical)
        across.set(side * axis.z, 0, -side * axis.x).normalize()
        axis.negate()
        turn.setFromRotationMatrix(basis.makeBasis(across, axis, up.crossVectors(across, axis)))
        if (afloat > 0) for (const { b, q } of swim) q.copy(b.quaternion)
        solveLimb(limb, root, spec, goal)
        tip.quaternion.identity()
        if (afloat > 0) for (const { b, q } of swim) b.quaternion.slerp(q, afloat)
      }
    }),
  )

  return (p: WalrusPlace, h: HaulOut, now: number) => {
    const active = ease(0, 0.008, 1 - p.rest)
    for (let i = 0; i < 2; i++) {
      const beat = p.phase / period + i * 0.5
      const phase = beat - Math.floor(beat)
      const time = p.phase - phase * period - h.phase - offset
      if (active) {
        walrusAt(h, index, time, start)
        walrusAt(h, index, time + period, end)
      }
      const travel = ease(0.26, 0.74, phase)
      const lift = active * 0.145 * ease(0.09, 0.26, min(phase, 1 - phase))
      for (const stroke of strokes[i]) stroke(p, h, now, active, travel, lift)
    }
  }
}
