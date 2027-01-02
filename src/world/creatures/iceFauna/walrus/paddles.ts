import { Euler, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../../../../shared/wrap'
import { placeOf } from '../../chain'
import { solveLimb } from '../../rig'
import { ease, PALM, sizes, type Walrus } from './body'
import { place, ROUND, walrusAt, type WalrusPlace } from './day'
import type { HaulOut } from './site'

const { cos, sin, max, min, sqrt } = Math

const WRIST_LIMIT = (49.9 * Math.PI) / 180

// In body space the two live ends of the web are the buried elbow
// and the planted palm. Interpolate the skin between them. A visible
// two-link arm would fold back on itself as the brisket comes over the lip.
function foreflipper({ root, ids, index }: Walrus, side: number) {
  const elbow = ids['fore' + side], palm = ids['foreW' + side]
  const scale = sizes[index]
  const base = new Vector3(), to = new Vector3(), centre = new Vector3()
  const parent = new Quaternion(), q = new Quaternion(), desired = new Quaternion()
  const pivot = elbow.position.clone()
  const out = new Vector3()
  const heading = new Euler(0, 0, 0, 'YXZ')
  const outside = (index === 0 && side < 0) || (index === 3 && side > 0)
  const betweenAdults = index === 1 || (index === 0 && side > 0) || (index === 2 && side < 0)
  return (p: WalrusPlace, h: HaulOut, now: number, at: Vector3, axis: Vector3, lift: number) => {
    const t = p.phase
    const high = (h.sea - p.y) / scale
    elbow.position.copy(pivot)
    // The palm already rests under the chin. Draw the buried elbow in
    // with it, or the web bows out past the ribs into the next sleeper.
    const tuck = betweenAdults ? p.rest : 0
    elbow.position.z += side * 0.086 * (1 - tuck)
    placeOf(elbow, root, base)
    placeOf(ids.chest, root, centre, parent)
    const pull = index === 1 ? 0 : ease(72, 74, t) * ease(92, 90, t)
    const reach = index === 3 ? 1.04 : 1.285
    const plant = pull * ease(reach + 0.21, reach, p.reach) * ease(86.8, 86, t)
    const swim = max(p.ride, p.water * (1 - pull), pull * ease(82, 74, t))
    // Slide the buried pivot up the ribs to scull, then let the
    // underside of the chest settle over the planted palm.
    const shift = (0.134 * swim - 0.061) * (1 - plant) - 0.028 * plant
    base.y += shift
    elbow.position.add(out.set(0, shift, 0).applyQuaternion(q.copy(parent).invert()))
    const stroke = sin(now * 1.68 + index)
    const scratch = outside ? p.rest * Math.pow(0.5 + 0.5 * cos(0.105 * now + index), 18) : 0
    const rub = ease(0.2, 1, scratch)
    at.y = high + 0.031 + lift * (1 - pull * ease(86.8, 86, t)) + 0.27 * ease(0, 0.6, scratch)
    // Keep the palm clear of the lip until it reaches the purchase.
    at.y += 0.16 * pull * ease(74, 79, t) * ease(87, 86, t)
    at.z += side * 0.09 * rub
    let yaw = Math.atan2(axis.x, side * axis.z)
    let pitch = -0.041 + (0.38 + 0.18 * sin(5 * now)) * rub

    // Carry the same palm print from catch to release. Across the bank,
    // positive local Z points in the opposite direction to the lane axis.
    if (plant > 0) {
      const lip = h.purchase?.[index]
      const z = side * 0.715
      const y = (lip?.y ?? 0) / scale - (lip?.dy ?? 0) * z
      at.lerp(to.set(-p.reach + (lip?.du ?? 0) * z + 0.018, high + y + 0.031, z), plant)
      at.y += 0.14 * sin(Math.PI * plant)
      yaw += (-0.78 - yaw) * plant
      pitch += (-0.09 - pitch) * plant
    }
    if (swim > 0) {
      const back = 0.195 + 0.035 * stroke
      to.set(0.463 * sin(back), -0.087 + 0.019 * stroke, side * 0.463 * cos(back)).add(base)
      at.lerp(to, swim)
      at.y += 0.118 * sin(Math.PI * swim)
      yaw += (back - yaw) * swim
      pitch += (-0.07 - pitch) * swim
    }
    const d = to.copy(at).sub(base)
    // Keep the swimming stroke. Only in the pile can the web fold
    // almost parallel to the belly, following the planted palm.
    const sweep = max(-48 - 36 * tuck, min(12, Math.atan2(d.x, side * d.z) * 180 / Math.PI)) * Math.PI / 180
    const slope = Math.atan2(d.y, Math.hypot(d.x, d.z))
    q.setFromEuler(heading.set(-side * slope, side * sweep, 0))
    elbow.scale.z = max(0.78, min(1.2, d.length() / (PALM - 0.086)))
    elbow.quaternion.copy(parent.invert()).multiply(q)
    elbow.position.sub(out.set(0, 0, side * 0.086 * elbow.scale.z).applyQuaternion(elbow.quaternion))
    // The wrist turns through the web, with a bounded angle even at the
    // top of a scratch. The distal surface stays flat against the ice.
    desired.setFromEuler(heading.set(-side * pitch, side * yaw, 0))
    const bend = q.angleTo(desired)
    if (bend > WRIST_LIMIT) desired.slerp(q, 1 - WRIST_LIMIT / bend)
    parent.copy(ids.centre.quaternion).invert()
    palm.position.copy(at).sub(ids.centre.position).applyQuaternion(parent)
    palm.quaternion.copy(parent).multiply(desired)
  }
}

/** Freeze each supporting paddle in the shelf's frame. The opposite
 * diagonal lifts, reaches, then lands before taking the next stroke.
 * The two contacts come from the animal's clock, so a pause in front
 * of a car holds the same stroke for a new arrival and a local player. */
export function paddleStrokes(m: Walrus) {
  const { root, ids, index } = m
  const scale = sizes[index]
  const period = 0.9 * max(0.6, scale)
  const frontPeriod = 0.6 * scale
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
      const fore = hind ? undefined : foreflipper(m, side)
      const upper = ids['aft' + side], lower = ids['aftE' + side]
      const foot = ids['aftW' + side], tip = ids['aftT' + side]
      const limb = { upper, lower, foot }
      const spec = { upper: -lower.position.y, lower: -foot.position.y, fore: false }
      const reach = spec.upper + spec.lower - 0.002
      const goal = { at, turn, pole: new Vector3() }
      // How a hind leg hangs. It reaches forward, back and far out, but never up, the one way opposite to this.
      const hang = new Vector3(0, -0.94, 0.34 * side).normalize()
      const outside = (index === 0 && side < 0) || (index === 3 && side > 0)
      const swim = [upper, lower, foot, tip].map((b) => ({ b, q: new Quaternion() }))

      // Express both imprints in the current root frame, including the
      // turn at the top of the bank. Keep the inner paddles tucked in the heap.
      function imprint(p: WalrusPlace, here: WalrusPlace, size: number, point: Vector3, dir: Vector3) {
        const tuck = outside ? 0 : p.rest
        const x = hind ? 0.91 - 0.09 * tuck : -0.878 - 0.247 * tuck
        const z = side * (hind ? 0.35 - 0.18 * tuck : 0.72 - 0.39 * tuck)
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
        if (fore) return fore(p, h, now, at, axis, lift)
        // The shared solver writes the local transforms of the chain.
        // Always start with the unscaled joints, even on the way into water.
        lower.position.set(0, -spec.upper, 0)
        foot.position.set(0, -spec.lower, 0)
        for (const { b } of swim) b.scale.setScalar(1)
        if (p.ride === 1) return
        // A rear paddle can still be over ice after the ribs have floated.
        // Lift off before turning it into a swimmer's trailing flipper.
        let afloat = 0
        const tow = index !== 1 ? ease(72, 78, p.phase) * ease(91, 86, p.phase) : 0
        let under = 0
        if (p.water > 0 || tow > 0) {
          const c = cos(p.yaw),
            s = sin(p.yaw)
          const bed = (x: number, z: number) => h.floor(p.x + scale * (x * c + z * s), p.z + scale * (z * c - x * s))
          // Swimming off, the toes trail over the shallower shelf behind.
          const depth = -max(bed(at.x, at.z), bed(at.x + 0.4, at.z))
          // The rear paddles trail the hips until they too reach the
          // shallows. Take up the weight there before starting a stroke.
          under = tow * max(0, depth / scale - 0.025)
          afloat = max(p.ride, max(tow, ease(0.12, 0.85, p.water)) * ease(0.04, 0.52, depth / scale))
          if (afloat === 1) return
          lift += 0.18 * ease(0, 0.12, p.water)
          lift *= 1 - ease(0.03, 0.14, under)
          // Coming home they point up the shelf. Lay the paddle along it.
          const rise = max(0, bed(at.x + 0.45 * axis.x, at.z + 0.45 * axis.z) + depth) / (0.45 * scale)
          axis.y += rise * ease(0, 0.12, max(p.water, tow))
          axis.normalize()
        }
        // A long reach raises a wrist. Never shorten the horizontal step
        // while the pad is touching. The belly takes the intervening weight.
        placeOf(upper, root, shoulder)
        const dx = at.x - shoulder.x,
          dz = at.z - shoulder.z
        const vertical = sqrt(max(0, reach * reach - dx * dx - dz * dz))
        // On dry ice a foot that passes under the hip stays low. The calf's nearly went through it, and no knee can
        // follow that.
        lift *= 1 - 0.9 * ease(0.45, 0.15, sqrt(dx * dx + dz * dz)) * ease(0.12, 0, max(p.water, tow))
        at.y = max(0.06 + (h.sea - p.y) / scale + lift - under, shoulder.y - vertical)
        // The knee faces out on the move and in when tucked, and turns along with the leg. A fixed direction would
        // lie along the leg in the middle of a push, and the knee would jump to the other side.
        // In the first shallows it turns toward the swimmer's leg, so the two blend the short way round.
        const knee = 0.7 - 1.28 * (outside ? 0 : p.rest) + 1.3 * ease(0, 0.12, max(p.water, tow))
        goal.pole.set(cos(knee), 0.34 * sin(knee), 0.94 * side * sin(knee))
        goal.pole.applyQuaternion(turn.setFromUnitVectors(hang, across.subVectors(at, shoulder).normalize()))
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
      for (let j = 0; j < 2; j++) {
        // The shorter foreflippers take shorter steps. Their two brief
        // windows of double support let the chest settle between pulls.
        const hind = j === 1
        const stride = hind ? period : frontPeriod
        const beat = p.phase / stride + i * 0.5 + (hind ? 0 : 0.25)
        const phase = beat - Math.floor(beat)
        const time = p.phase - phase * stride - h.phase - offset
        if (active) {
          walrusAt(h, index, time, start)
          walrusAt(h, index, time + stride, end)
        }
        const contact = hind ? 0.26 : 0.32
        const travel = ease(contact, 1 - contact, phase)
        const lift = active * 0.145 * ease(hind ? 0.09 : 0.25, contact, min(phase, 1 - phase))
        strokes[i][j](p, h, now, active, travel, lift)
      }
    }
  }
}
