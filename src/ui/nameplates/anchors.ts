import type { Object3D, Quaternion, Vector3 } from 'three/webgpu'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { VehicleKind } from '../../vehicles'

/**
 * Each kind's visible body in its own frame, metres from the vehicle object's origin:
 * [minX, minY, minZ, maxX, maxY, maxZ]. Measured from the rendered meshes on 16 November 2026
 * (jet without its exhaust plume). A generated vehicle should supply its own box here.
 */
const BODY: Record<VehicleKind, readonly number[]> = {
  buggy: [-.94, -.52, -1.96, .94, 1.05, 2.05],
  'buggy-classic': [-.94, -.52, -1.96, .94, 1.05, 2.05],
  'buggy-syn3h': [-.94, -.52, -1.96, .94, 1.05, 2.05],
  hovercraft: [-1.4, 0, -2.04, 1.4, 1.03, 2.04],
  tank: [-1.51, -1.39, -3.81, 1.51, 2.67, 3.84],
  jet: [-3.56, -.91, -3.5, 3.56, 1.06, 3.46],
  // From its drawing (vehicles/cyber/shape.ts): tyres to tyres, ground to roof peak, nose to tail.
  cyber: [-1.46, -.81, -2.86, 1.46, .97, 2.86],
  // From vehicles/omega/omegaBody.ts (OMEGA): 2.2 m wide, 2 m tall above groundY -0.95, 5 m long.
  omega: [-1.3, -.95, -2.55, 1.3, 1.05, 2.55],
  // Rey: standing Space Gecko (~1.84 m tall) + twin-tip hoverboard (~1.74 m long) (#459).
  rey: [-0.45, -0.92, -0.88, 0.45, 0.92, 0.88],
}
/** Slack around the measured body, for suspension travel and interpolation. */
const MARGIN = .3

/** World-axis box around a vehicle as drawn: half-sizes along x, y and z, and its top. */
export interface Envelope { radius: number; rise: number; reach: number; top: number }

/**
 * Precomputed local center and half-extents [cx, cy, cz, hx, hy, hz] per vehicle kind, derived
 * from the measured BODY boxes above so rotated world envelopes take one 3x3 matrix multiply
 * instead of 8 quaternion corner transforms.
 */
const makeBox = (b: readonly number[]): readonly [number, number, number, number, number, number] => [
  (b[0] + b[3]) * 0.5, (b[1] + b[4]) * 0.5, (b[2] + b[5]) * 0.5,
  (b[3] - b[0]) * 0.5, (b[4] - b[1]) * 0.5, (b[5] - b[2]) * 0.5,
]
const BODY_BOX: Record<VehicleKind, readonly [number, number, number, number, number, number]> = {
  buggy: makeBox(BODY.buggy),
  'buggy-classic': makeBox(BODY['buggy-classic']),
  'buggy-syn3h': makeBox(BODY['buggy-syn3h']),
  hovercraft: makeBox(BODY.hovercraft),
  tank: makeBox(BODY.tank),
  jet: makeBox(BODY.jet),
  cyber: makeBox(BODY.cyber),
  omega: makeBox(BODY.omega),
  rey: makeBox(BODY.rey),
}

function isTopLevelObject(object: Pick<Object3D, 'getWorldPosition'>): boolean {
  const obj = object as Partial<Object3D>
  if (!obj.position || !obj.quaternion) return false
  const parent = obj.parent
  if (parent === null) return true
  if (parent && parent.parent === null && (parent as { isScene?: boolean }).isScene) {
    const pp = parent.position, pq = parent.quaternion
    return pp.x === 0 && pp.y === 0 && pp.z === 0 && pq.x === 0 && pq.y === 0 && pq.z === 0 && pq.w === 1
  }
  return false
}

/** Rendered coordinates already encode the visible wrap tile. The camera must not rewrap them. */
export function renderedPosition(object: Pick<Object3D, 'getWorldPosition'>, out: Vector3): Vector3 {
  if (isTopLevelObject(object)) return out.copy((object as Object3D).position)
  return object.getWorldPosition(out)
}
/**
 * The vehicle's body box turned to its current orientation, as a world-axis box: `center` gets
 * its middle, `out` its half-sizes (with margin) and the top of the body (without). With the
 * ball out, the ball is the body.
 */
export function renderedEnvelope(vehicle: Pick<Vehicle, 'object' | 'kind' | 'zorb'>, center: Vector3, rotation: Quaternion, offset: Vector3, out: Envelope, margin = MARGIN): Envelope {
  if (isTopLevelObject(vehicle.object)) {
    center.copy(vehicle.object.position)
    rotation.copy(vehicle.object.quaternion)
  } else {
    vehicle.object.getWorldPosition(center)
    vehicle.object.getWorldQuaternion(rotation)
  }
  if (vehicle.zorb.active) {
    offset.copy(vehicle.zorb.offset).applyQuaternion(rotation)
    center.add(offset)
    out.radius = out.rise = out.reach = vehicle.zorb.radius + margin; out.top = center.y + vehicle.zorb.radius
    return out
  }
  const b = BODY_BOX[vehicle.kind] ?? BODY_BOX.buggy
  const cx = b[0], cy = b[1], cz = b[2], hx = b[3], hy = b[4], hz = b[5]
  const qx = rotation.x, qy = rotation.y, qz = rotation.z, qw = rotation.w
  const qx2 = qx + qx, qy2 = qy + qy, qz2 = qz + qz
  const xx = qx * qx2, yy = qy * qy2, zz = qz * qz2
  const xy = qx * qy2, xz = qx * qz2, yz = qy * qz2
  const wx = qw * qx2, wy = qw * qy2, wz = qw * qz2
  const r00 = 1 - (yy + zz), r01 = xy - wz, r02 = xz + wy
  const r10 = xy + wz, r11 = 1 - (xx + zz), r12 = yz - wx
  const r20 = xz - wy, r21 = yz + wx, r22 = 1 - (xx + yy)
  center.x += r00 * cx + r01 * cy + r02 * cz
  center.y += r10 * cx + r11 * cy + r12 * cz
  center.z += r20 * cx + r21 * cy + r22 * cz
  const ehx = (r00 < 0 ? -r00 : r00) * hx + (r01 < 0 ? -r01 : r01) * hy + (r02 < 0 ? -r02 : r02) * hz
  const ehy = (r10 < 0 ? -r10 : r10) * hx + (r11 < 0 ? -r11 : r11) * hy + (r12 < 0 ? -r12 : r12) * hz
  const ehz = (r20 < 0 ? -r20 : r20) * hx + (r21 < 0 ? -r21 : r21) * hy + (r22 < 0 ? -r22 : r22) * hz
  out.radius = ehx + margin
  out.reach = ehz + margin
  out.rise = ehy + margin
  out.top = center.y + ehy
  return out
}
