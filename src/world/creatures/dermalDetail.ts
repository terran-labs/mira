/**
 * Pure analytical 3D bind-space dermal micro-relief and mottling for organic
 * creatures (#1757, #1738).
 *
 * Uses 3 octaves of rotated 3D quintic value noise with exact closed-form 3D
 * gradients and smooth per-pixel camera-distance attenuation. Contains zero
 * screen-space dFdx/dFdy/fwidth derivatives (eliminating 2x2 pixel-quad
 * staircasing and per-triangle quad-edge normal jumps) and zero Cartesian
 * sin*cos checkerboard grids.
 */
import type { Node } from 'three/webgpu'
import {
  cameraViewMatrix,
  float,
  floor,
  Fn,
  fract,
  normalView,
  positionGeometry,
  positionView,
  smoothstep,
  vec3,
  vec4,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../core/prePassSkip'

type Vec3Tuple = readonly [number, number, number]
type Mat3Rows = readonly [Vec3Tuple, Vec3Tuple, Vec3Tuple]

function eulerRotationMatrix(rx: number, ry: number, rz: number): Mat3Rows {
  const cx = Math.cos(rx), sx = Math.sin(rx)
  const cy = Math.cos(ry), sy = Math.sin(ry)
  const cz = Math.cos(rz), sz = Math.sin(rz)
  // R = Rz * Ry * Rx (exact orthonormal, det = +1)
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ] as const
}

/** Three mutually non-orthogonal 3D orthonormal octave rotations (no axis or inter-octave grid alignment). */
export const DERMAL_ROTATIONS: readonly Mat3Rows[] = [
  eulerRotationMatrix(0.4912, 0.9273, 0.6435),
  eulerRotationMatrix(0.6632, 1.0647, -0.8213),
  eulerRotationMatrix(1.2741, -0.5411, 1.1694),
]

function mulMat3(m: Mat3Rows, v: Node<'vec3'>): Node<'vec3'> {
  return vec3(
    v.x.mul(m[0][0]).add(v.y.mul(m[0][1])).add(v.z.mul(m[0][2])),
    v.x.mul(m[1][0]).add(v.y.mul(m[1][1])).add(v.z.mul(m[1][2])),
    v.x.mul(m[2][0]).add(v.y.mul(m[2][1])).add(v.z.mul(m[2][2])),
  )
}

function mulMat3Transpose(m: Mat3Rows, v: Node<'vec3'>): Node<'vec3'> {
  return vec3(
    v.x.mul(m[0][0]).add(v.y.mul(m[1][0])).add(v.z.mul(m[2][0])),
    v.x.mul(m[0][1]).add(v.y.mul(m[1][1])).add(v.z.mul(m[2][1])),
    v.x.mul(m[0][2]).add(v.y.mul(m[1][2])).add(v.z.mul(m[2][2])),
  )
}

// Precision-safe trig-free 3D->1D hash (Dave Hoskins) for WebGPU/WebGL2 f32 parity.
const hash31 = Fn(([p]: [Node<'vec3'>]) => {
  const p3 = fract(p.mul(0.1031)).toVar()
  p3.addAssign(p3.dot(vec3(p3.y, p3.z, p3.x).add(33.33)))
  return fract(p3.x.add(p3.y).mul(p3.z))
})

/**
 * 3D C2 quintic value noise returning vec4(value in [-1, 1], exact analytical d/dx, d/dy, d/dz).
 */
const valueNoise3DGrad = Fn(([p]: [Node<'vec3'>]) => {
  const i = floor(p)
  const f = fract(p)
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10))
  const du = f.mul(f).mul(30).mul(f.mul(f.sub(2)).add(1))

  const a = hash31(i)
  const b = hash31(i.add(vec3(1, 0, 0)))
  const c = hash31(i.add(vec3(0, 1, 0)))
  const d = hash31(i.add(vec3(1, 1, 0)))
  const e = hash31(i.add(vec3(0, 0, 1)))
  const f1 = hash31(i.add(vec3(1, 0, 1)))
  const g = hash31(i.add(vec3(0, 1, 1)))
  const h = hash31(i.add(vec3(1, 1, 1)))

  const k0 = a
  const k1 = b.sub(a)
  const k2 = c.sub(a)
  const k3 = e.sub(a)
  const k4 = a.sub(b).sub(c).add(d)
  const k5 = a.sub(c).sub(e).add(g)
  const k6 = a.sub(b).sub(e).add(f1)
  const k7 = b.sub(a).add(c).sub(d).add(e).sub(f1).sub(g).add(h)

  const ux = u.x
  const uy = u.y
  const uz = u.z
  const val = k0
    .add(k1.mul(ux))
    .add(k2.mul(uy))
    .add(k3.mul(uz))
    .add(k4.mul(ux).mul(uy))
    .add(k5.mul(uy).mul(uz))
    .add(k6.mul(uz).mul(ux))
    .add(k7.mul(ux).mul(uy).mul(uz))

  const gx = du.x.mul(k1.add(k4.mul(uy)).add(k6.mul(uz)).add(k7.mul(uy).mul(uz)))
  const gy = du.y.mul(k2.add(k5.mul(uz)).add(k4.mul(ux)).add(k7.mul(uz).mul(ux)))
  const gz = du.z.mul(k3.add(k6.mul(ux)).add(k5.mul(uy)).add(k7.mul(ux).mul(uy)))

  return vec4(val.mul(2).sub(1), gx.mul(2), gy.mul(2), gz.mul(2))
})

export interface DermalDetailOptions {
  mobile: boolean
  /** Normal tilt strength for medium weathered hide undulation (dimensionless, ~0.06..0.22). */
  hideBump: number
  /** Normal tilt strength for fine close-up dermal grain (dimensionless, ~0.02..0.12). */
  grainBump: number
  /** Spatial frequency multiplier for broad/medium hide undulation (default 1). */
  hideFreq?: number
  /** Spatial frequency multiplier for fine dermal grain (default 1). */
  grainFreq?: number
  /** Optional 0..1 mask excluding eyes, tusks, or glossy anatomy. */
  mask?: Node<'float'>
  /** Optional base view-space normal to perturb (defaults to normalView). */
  baseNormal?: Node<'vec3'>
}

export function buildDermalDetail({
  mobile,
  hideBump,
  grainBump,
  hideFreq = 1,
  grainFreq = 1,
  mask,
  baseNormal = normalView,
}: DermalDetailOptions) {
  const q = positionGeometry
  const camDist = positionView.length()

  // Smooth per-pixel Euclidean distance fade (zero fwidth/dFdx/dFdy).
  const oct1AA = smoothstep(54, 24, camDist)
  const oct2AA = smoothstep(26, 10, camDist)
  const oct3AA = smoothstep(13, 4.2, camDist)

  // Three non-integer, non-orthogonal rotated 3D noise octaves in bind space.
  const p1 = mulMat3(DERMAL_ROTATIONS[0], q.mul(4.6 * hideFreq)).add(vec3(11.3, 4.7, 19.1))
  const n1 = valueNoise3DGrad(p1)
  const g1 = mulMat3Transpose(DERMAL_ROTATIONS[0], vec3(n1.y, n1.z, n1.w))

  const p2 = mulMat3(DERMAL_ROTATIONS[1], q.mul(10.3 * hideFreq)).add(vec3(27.9, 13.4, 5.8))
  const n2 = valueNoise3DGrad(p2)
  const g2 = mulMat3Transpose(DERMAL_ROTATIONS[1], vec3(n2.y, n2.z, n2.w))

  const p3 = mulMat3(DERMAL_ROTATIONS[2], q.mul(21.7 * grainFreq)).add(vec3(7.2, 31.6, 14.9))
  const n3 = valueNoise3DGrad(p3)
  const g3 = mulMat3Transpose(DERMAL_ROTATIONS[2], vec3(n3.y, n3.z, n3.w))

  const scale = mask ? float(mobile ? 0.65 : 1).mul(mask) : float(mobile ? 0.65 : 1)
  const gradBind = g1.mul(hideBump * 0.65).mul(oct1AA)
    .add(g2.mul(hideBump * 0.55).mul(oct2AA))
    .add(g3.mul(grainBump).mul(oct3AA))
    .mul(scale)

  // Transform isotropic 3D analytical gradient rigidly into view space and project
  // strictly onto the smooth tangent plane perpendicular to baseNormal.
  const nView = baseNormal.normalize()
  const gradView = cameraViewMatrix.mul(vec4(gradBind, 0)).xyz
  const gradTangent = gradView.sub(nView.mul(gradView.dot(nView)))
  const perturbed = nView.sub(gradTangent).normalize()
  const normal = skipInNormalsPrePass(perturbed, baseNormal)

  const mottle = n1.x
  const leather = n1.x.mul(0.55).add(n2.x.mul(0.45))
  const grain = n3.x.mul(oct3AA)

  return { normal, leather, grain, mottle }
}
