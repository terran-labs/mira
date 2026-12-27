import * as T from 'three/webgpu'
import { ease, tusk, type Walrus } from './body'
import type { HaulOut } from './site'
import type { WalrusPlace } from './day'
import { paddleStrokes } from './paddles'

const { sin, cos, sqrt, max } = Math
const cl = T.MathUtils.clamp,
  sq = (x: number) => x * x
const vec = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)

const angles = {
  // mid spine height, back, loin, shoulder, brisket, neck, nape, head. Absolute tangent angles.
  stand: [0.532, 0.016, -0.15, -0.29, -0.51, -0.64, -0.53, -0.075],

  // Resting poses share the spine against the ice. The neck can lean
  // against a neighbour without dragging the ribs along with it.
  rest: [0.5, -0.07, -0.136, -0.24, -0.4, -0.33, -0.16, 0.01],
  nest: [0.5, -0.07, -0.136, -0.24, -0.4, -0.33, -0.24, -0.04],
  lean: [0.5, -0.07, -0.136, -0.24, -0.4, -0.33, -0.43, -0.22],
  swim: [0, -0.05, -0.2, 0.02, 0.035, -0.12, -0.15, -0.03],
  ride: [0, 0.075, 0.1, -0.16, -0.26, -0.34, -0.33, -0.035],

  // Progress from the open lead to ice. The tips locate the first purchase.
  reach: [0, -0.49, -0.32, -0.72, -0.91, -1.01, -0.82, -0.24],
  plant: [0, -0.63, -0.45, -0.75, -0.87, -0.85, -0.72, 0.08],
  pull: [0.51, -0.51, -0.57, -0.38, -0.443, -0.431, -0.36, 0.218],
  settle: [0.536, -0.15, -0.42, -0.27, -0.4, -0.46, -0.37, 0.085],
}

export type Posture = keyof typeof angles

// Solve each contact pose once at body scale before the animation starts.
// Absolute spine tangents keep the muzzle steady while the chest comes up.
function solve(m: Walrus, pose: Posture) {
  const { bones, ids, girth } = m
  const [cy, B, H, C, F, N, A, J] = angles[pose],
    water = pose === 'swim' || pose === 'ride',
    haul = ['reach', 'plant', 'pull', 'settle'].includes(pose)
  const sy = cy * (girth + 0.008)
  const set = (id: string, rx: number, ry: number, rz: number) => ids[id].rotation.set(rx, ry, rz, 'YZX')
  bones[0].position.y = sy
  const cc = 0.4 * (B + C)
  set('centre', 0, 0, cc)
  set('rib', 0, 0, C - cc)
  set('chest', 0, 0, F - C)
  set('neck', 0, 0, N - F)
  set('nape', 0, 0, A - N)
  set('head', 0, 0, J - A)
  set('jaw', 0, 0, 0.018)
  set('back', 0, water ? 0.074 : 0, B - cc)
  set('hips', 0, water ? 0.168 : 0, H - B)
  set('rump', 0, water ? 0.09 : 0, -H * 0.12)
  bones[0].updateMatrixWorld(true)
  const axis = vec(0, -1, 0)
  function point(b: T.Bone, dir: T.Vector3, hand = 0) {
    dir = dir.clone().normalize()
    const q = new T.Quaternion()
    if (!hand) q.setFromUnitVectors(axis, dir)
    else {
      const lift = vec(0, hand, 0)
      const width = dir.clone().cross(lift).normalize().negate()
      q.setFromRotationMatrix(
        new T.Matrix4().makeBasis(width, dir.clone().negate(), lift.addScaledVector(dir, -lift.dot(dir)).normalize()),
      )
    }
    b.quaternion.copy(b.parent!.getWorldQuaternion(new T.Quaternion()).invert()).multiply(q)
    b.updateMatrixWorld(true)
  }
  const bonePos = (b: T.Bone) => b.getWorldPosition(vec())
  for (const s of [-1, 1])
    for (const hind of [0, 1]) {
      const pre = hind ? 'aft' : 'fore',
        arm = ids[pre + s],
        e = ids[pre + 'E' + s],
        wrist = ids[pre + 'W' + s],
        tip = ids[pre + 'T' + s]
      const elbow = hind ? 0.19 : 0.3,
        wristAt = hind ? 0.397 : 0.57,
        len = hind ? 0.452 : 0.455
      const O = bonePos(arm),
        floating = water || (haul && hind)
      if (floating) {
        const V = hind ? vec(0.92, -0.16, s * 0.26) : vec(0.53, -0.58, s * 0.7)
        const v = pose === 'ride' ? vec(0.09, -0.8, s * 0.64) : V
        point(arm, v)
        point(e, hind ? vec(1, 0.01, s * 0.18) : v.clone().add(vec(0.38, 0.35, 0.02 * s)))
        point(wrist, hind ? vec(1, 0.03, s * 0.42) : vec(0.95, -0.12, 0.58 * s), s)
        point(tip, hind ? vec(1, 0.11, s * 0.51) : vec(0.98, -0.07, 0.52 * s), s)
      } else {
        // Solve a bent elbow with the wrist kept on the shelf.
        const lifted = pose === 'reach' || pose === 'plant'
        const push = pose === 'pull'
        const offset = s > 0 ? 0.025 : -0.022
        const targetY = hind && pose === 'settle' ? -0.15 : lifted ? O.y - 0.32 : push ? 0.06 : 0.068
        // Fold the flipper beside a neighbour under the brisket. Leave the outside one free.
        const tucked = !haul && (m.index === 1 || m.index === 2 || s === (m.index === 0 ? 1 : -1))
        const wish = tucked
          ? vec(hind ? -0.11 : -0.28, targetY - O.y, -0.075 * s)
          : hind
            ? vec(-0.1, targetY - O.y, 0.228 * s)
            : vec(-0.12 + offset - (lifted ? 0.24 : 0), targetY - O.y, (0.27 + offset) * s)
        const d = cl(wish.length(), 0.14, wristAt - 0.002),
          u = wish.normalize()
        const along = (d * d + sq(elbow) - sq(wristAt - elbow)) / (2 * d)
        const pole = vec(0.56, -0.52, 0.08 * s)
        pole.addScaledVector(u, -pole.dot(u)).normalize()
        const one = u
          .clone()
          .multiplyScalar(along)
          .addScaledVector(pole, sqrt(max(0, sq(elbow) - sq(along))))
        point(arm, one)
        point(e, u.clone().multiplyScalar(d).sub(one))
        const hgt = bonePos(wrist).y
        const v = tucked
          ? vec(-1, 0, 0.024 * s)
          : vec(hind ? -0.778 : lifted ? -0.88 : -0.53 + offset, 0, s * (hind ? 0.71 : lifted ? 0.4 : 0.85))
        const down = lifted ? (pose === 'plant' ? 0.13 : -0.48) : cl((0.018 - hgt) / len, -0.8, 0.12)
        point(wrist, v.clone().setY(down), s)
        point(tip, v.clone().setY(down - 0.013), s)
      }
    }
  bones[0].updateMatrixWorld(true)

  return { height: sy, rotations: bones.map((b) => b.quaternion.clone()) }
}

export function* walrusMotion(m: Walrus) {
  const { root, ids, bones, index } = m
  const scale = root.scale.x
  root.scale.setScalar(1)
  root.updateMatrixWorld(true)
  const frames = {} as Record<Posture, ReturnType<typeof solve>>
  for (const name of Object.keys(angles) as Posture[]) {
    frames[name] = solve(m, name)
    yield
  }
  root.scale.setScalar(scale)
  const adjust = new T.Quaternion(),
    e = new T.Euler()
  const turn = (id: string, x: number, y: number, z: number) =>
    ids[id].quaternion.multiply(adjust.setFromEuler(e.set(x, y, z, 'YZX')))
  const plant = paddleStrokes(m)
  const end = tusk(m, 0, 1).sub(ids.head.userData.p)
  const pin = vec(),
    joint = vec()
  return (p: WalrusPlace, t: number, look: number, h: HaulOut) => {
    const a = frames[p.from],
      b = frames[p.to]
    for (let i = 0; i < bones.length; i++) {
      const q = bones[i].quaternion
      if (p.water === 1) q.copy(frames.swim.rotations[i])
      else {
        q.slerpQuaternions(a.rotations[i], b.rotations[i], p.blend)
        if (p.water > 0) q.slerp(frames.swim.rotations[i], p.water)
      }
      if (p.ride > 0) q.slerp(frames.ride.rotations[i], p.ride)
    }
    const breath = sin(0.855 * t + 2 * index),
      sigh = p.rest * Math.pow(0.5 + 0.5 * sin(0.19 * t + index), 10)
    const grounded = T.MathUtils.lerp(a.height, b.height, p.blend)
    ids.centre.position.y = grounded * (1 - p.water) + 0.008 * breath + 0.016 * sigh
    ids.rib.scale.set(1, 1 + 0.012 * breath + 0.016 * sigh, 1 + 0.008 * breath)
    const wave = p.water * sin(t * 1.68 + index)
    turn('back', 0, wave * 0.065, 0)
    turn('hips', 0, wave * 0.105, 0)
    turn('rump', 0, wave * 0.066, 0)
    // On a long shallow shelf the hips run aground before the front
    // paddles have finished the pull. Keep the bend on a steep lip only.
    if (p.rest < 1 && p.water < 1) {
      const x = p.x + 0.8 * scale * cos(p.yaw),
        z = p.z - 0.8 * scale * sin(p.yaw)
      const shelf = (h.sea + h.floor(x, z) - p.y) / scale
      const height = ids.centre.position.y - shelf
      const back = T.MathUtils.lerp(angles[p.from][1], angles[p.to][1], p.blend)
      const level = cl((0.43 * m.girth - height) / 0.8, -0.7, 0.35)
      turn('back', 0, 0, max(0, level - back) * (1 - p.water) * (1 - p.rest))
    }
    const attention = 0.08 * sin(0.33 * t + index) + look
    turn('chest', 0, 0.09 * attention * (1 - p.rest), 0)
    turn('neck', 0, 0.26 * attention * (1 - p.rest), 0)
    turn('nape', 0.06 * attention, (0.3 + 0.35 * p.rest) * attention, -0.025 * breath - sigh * 0.05)
    turn('head', 0.11 * attention, 0.35 * attention, 0.03 * cos(0.32 * t + index))
    turn('jaw', 0, 0, sigh * 0.08)
    // Lower the brisket onto the tusks during the pull. Solve around
    // the rib in body coordinates, independent of camera and wrap tile.
    if (p.act === 'haul out' && index !== 3) {
      const take = ease(79, 82, p.phase) * ease(91, 86, p.phase)
      pin.copy(end)
      for (const name of ['head', 'nape', 'neck', 'chest', 'rib', 'centre']) {
        const bone = ids[name]
        bone.updateMatrix()
        pin.applyMatrix4(bone.matrix)
      }
      joint.copy(ids.rib.position).applyMatrix4(ids.centre.matrix)
      const c = cos(p.yaw),
        s = sin(p.yaw)
      const x = p.x + scale * (pin.x * c + pin.z * s),
        z = p.z + scale * (pin.z * c - pin.x * s)
      const target = (h.sea + h.floor(x, z) - p.y) / scale - joint.y
      pin.sub(joint)
      const angle = Math.atan2(pin.y, -pin.x) - Math.asin(cl(target / Math.hypot(pin.x, pin.y), -1, 1))
      turn('rib', 0, 0, take * cl(angle, -0.46, 0.55))
    }
    for (const s of [-1, 1]) {
      turn('lip' + s, 0, 0.014 * s * breath, 0.016 * cos(0.9 * t))
      turn('fore' + s, s * 0.07 * wave, 0, -0.18 * p.stroke)
      turn('aftW' + s, 0.065 * wave, 0, 0.15 * wave * s)
    }
    plant(p, h, t)
  }
}
