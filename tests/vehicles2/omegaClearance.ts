/**
 * Omega tyre clearance, measured from the meshes the game mounts (issue 925).
 *
 * The tyre is taken as the solid its own wheel mesh sweeps when it spins: a stack of coaxial
 * discs read from the mounted wheel geometry, scaled as OmegaWheels.set scales it. The bodywork is
 * every visible triangle of the mounted close build, sampled to points. From those two this file
 * answers, for a tyre size and a wheel:
 *
 *   hits         does the tyre pass through bodywork at a given hub place and steering angle
 *   minOutset    the least the hub must stand further out for the tyre to clear everything
 *   minLower     the least the bump stop must come down for the tyre to clear everything
 *
 * over the whole of the wheel's travel and its whole steering range. tools/omega-clearance.ts
 * prints the tables; tests/vehicles2/omega-monster-stance.test.ts holds the stance to them.
 */
import { readFileSync } from 'node:fs'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import {
  omegaCrabAngle, omegaCreepSteerScale, omegaGrip, omegaRearSteer, omegaRearSteerFade,
  omegaSteerAngle, omegaSteerFloor, omegaTireScale, omegaTurnShare,
} from '../../shared/omegaParams'
import { steerRig, wheelYaw, type SteerLimits } from '../../src/vehicles/chassis/SteeringRig'
import { Omega } from '../../src/vehicles/omega/Omega'
import { parseOmegaAsset } from '../../src/vehicles/omega/omegaAsset'
import { LEGACY_REAR_FADE, OMEGA_HUB_Z, wheelZ, type OmegaBuild } from '../../src/vehicles/omega/omegaChassis'
import { loadOmegaShape, omegaHybridShape } from '../../src/vehicles/omega/stockBase'
import { harness } from './harness'

const RAD = Math.PI / 180
const MESHES = new URL('../../src/vehicles/omega/meshes/', import.meta.url)
const FILES = ['standard', 'behemoth', 'tracks', 'leviathan'] as const

/** One disc of the tyre's swept solid at the standard size: within `half` of the wheel's middle plane it reaches `radius`. */
export interface Disc { half: number; radius: number }
/** A point of bodywork, in the body's frame. */
export type Cloud = Float32Array

/**
 * The shape players see for a build: the sculpted body from the shipped mesh files, decoded from
 * disk. `shape` says which was measured; 'generated' is the stand-in a headless run would get.
 */
export async function shippedShape(build: number): Promise<{ base: THREE.Object3D; delta: THREE.Object3D | null; shape: 'shipped' | 'generated' }> {
  try {
    const read = (name: string) => new Uint8Array(readFileSync(new URL(`omega-${name}.glb`, MESHES)))
    const [base, delta] = await omegaHybridShape(build, await parseOmegaAsset(read('base'), read(FILES[build])))
    return { base, delta, shape: 'shipped' }
  } catch (err) {
    console.warn('Shipped Omega meshes could not be decoded; measuring the generated shape', err)
    const [base, delta] = await loadOmegaShape(build)
    return { base, delta, shape: 'generated' }
  }
}

/** A truck with its close build mounted, standing in an empty world, at tyre size setting `scale`. */
export async function mountedTruck(build: OmegaBuild, scale = 1): Promise<{ truck: Omega; h: ReturnType<typeof harness>; shape: 'shipped' | 'generated'; dispose(): void }> {
  const before = omegaTireScale.value
  params.set(omegaTireScale.def.id, scale)
  const h = harness()
  const { base, delta, shape } = await shippedShape(build.id)
  const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 3, 0), 0, build.id)
  truck.mountSculpted(base, undefined, delta)
  truck.object.updateWorldMatrix(true, true)
  return { truck, h, shape, dispose() { truck.dispose(); h.world.free(); params.set(omegaTireScale.def.id, before) } }
}

function eachTriangle(mesh: THREE.Mesh, toBody: THREE.Matrix4, fn: (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => void): void {
  const { index, attributes: { position } } = mesh.geometry
  if (!position) return
  const count = index?.count ?? position.count
  const poses: THREE.Matrix4[] = []
  if (mesh instanceof THREE.InstancedMesh) {
    for (let i = 0; i < mesh.count; i++) { const m = new THREE.Matrix4(); mesh.getMatrixAt(i, m); poses.push(m.premultiply(mesh.matrixWorld).premultiply(toBody)) }
  } else poses.push(new THREE.Matrix4().multiplyMatrices(toBody, mesh.matrixWorld))
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (const pose of poses) {
    for (let i = 0; i + 2 < count; i += 3) {
      a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(pose)
      b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(pose)
      c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(pose)
      fn(a, b, c)
    }
  }
}

/** Points no further than `spacing` apart over every visible triangle under `root`, in `frame`'s coordinates, kept where `keep` says. */
export function samplePoints(root: THREE.Object3D, frame: THREE.Object3D, spacing: number, keep: (x: number, y: number, z: number) => boolean): Cloud {
  root.updateWorldMatrix(true, true)
  const toBody = frame.matrixWorld.clone().invert()
  const out: number[] = []
  root.traverseVisible(node => {
    if (!(node instanceof THREE.Mesh) || node.userData.waterFarHalf || node.userData.arrivalGhost) return
    eachTriangle(node, toBody, (a, b, c) => {
      const longest = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a))
      const n = Math.max(1, Math.ceil(longest / spacing))
      for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n - i; j++) {
          const u = i / n, v = j / n, w = 1 - u - v
          const x = a.x * w + b.x * u + c.x * v, y = a.y * w + b.y * u + c.y * v, z = a.z * w + b.z * u + c.z * v
          if (keep(x, y, z)) out.push(x, y, z)
        }
      }
    })
  })
  // Small triangles each give their corners: keep one point a cell of half the spacing.
  const seen = new Set<string>(), kept: number[] = [], cell = spacing / 2
  for (let k = 0; k < out.length; k += 3) {
    const key = `${Math.round(out[k] / cell)},${Math.round(out[k + 1] / cell)},${Math.round(out[k + 2] / cell)}`
    if (seen.has(key)) continue
    seen.add(key); kept.push(out[k], out[k + 1], out[k + 2])
  }
  return new Float32Array(kept)
}

/** The bodywork near wheel `i` of a mounted truck: everything of the close build on the wheel's side of the truck within `reach` of its axle line. */
export function bodyCloud(truck: Omega, i: number, reach: number, spacing = 0.012): Cloud {
  const wheel = truck.wheels[i], z0 = wheelZ(wheel)
  return samplePoints(truck.craft.object, truck.object, spacing, (x, _y, z) => x * wheel.side > 0.2 && Math.abs(z - z0) < reach)
}

/**
 * The mounted wheel as discs at the standard size: `count` of them from the middle plane out, each
 * reaching the largest radius the mesh has at or beyond its inner edge, so the stack contains the wheel.
 */
export function wheelDiscs(truck: Omega, count = 8): Disc[] {
  let half = 0
  const points: [number, number][] = []
  const v = new THREE.Vector3()
  for (const mesh of truck.gear.meshes) {
    const p = mesh.geometry.attributes.position
    for (let k = 0; k < p.count; k++) {
      v.fromBufferAttribute(p, k)
      const a = Math.abs(v.x), r = Math.hypot(v.y, v.z)
      points.push([a, r]); if (a > half) half = a
    }
  }
  const discs: Disc[] = []
  for (let k = 0; k < count; k++) {
    const inner = half * k / count
    let radius = 0
    for (const [a, r] of points) if (a >= inner - 1e-6 && r > radius) radius = r
    discs.push({ half: half * (k + 1) / count, radius })
  }
  return discs
}

/** The width OmegaWheels.set draws a tyre at, as a multiple of the mesh's (Omega.placeWheels). */
export const drawnWidth = (build: OmegaBuild, scale: number): number => build.width * (1 + (scale - 1) * 0.5)

/** Each wheel's furthest steering angle either way, radians: every mix of full steering and full crab, driving and stopped on the brake. */
export function yawReach(build: OmegaBuild): number[] {
  const pods = build.gear === 'tracks'
  const steerAngle = Math.min(omegaSteerAngle.value, build.maxSteerDeg ?? Infinity)
  const rearSteer = Math.min(pods ? steerAngle : omegaRearSteer.value, build.maxRearSteerDeg ?? Infinity)
  const crabAngle = Math.min(omegaCrabAngle.value, steerAngle, build.maxRearSteerDeg ?? Infinity)
  const limits: SteerLimits = {
    steerAngle, rearSteer, crabAngle, grip: omegaGrip.value * build.grip, turnShare: omegaTurnShare.value, floorDeg: omegaSteerFloor.value,
    rearFadeFrom: LEGACY_REAR_FADE[0], rearFadeTo: Math.max(LEGACY_REAR_FADE[0] + 1, omegaRearSteerFade.value), airReach: 0,
  }
  const clamp = (n: number, cap: number) => Math.max(-cap, Math.min(cap, n))
  const reach = build.wheels.map(() => 0)
  for (const turn of [-1, 0, 1]) for (const crab of [-1, 0, 1]) for (const stopped of [false, true]) {
    const out = steerRig(turn, crab, 0, 2 * OMEGA_HUB_Z, 9.81, limits, { front: 0, rear: 0, same: 0 })
    const boost = omegaCreepSteerScale.value
    if (stopped && turn && boost > 1) {
      // Omega.applyForces: creeping, or stopped on the brake, the fronts go to the full creep lock.
      const cap = (pods ? build.maxSteerDeg! : Math.min(48, (build.maxSteerDeg ?? 44) + 4)) * RAD
      out.front = -turn * cap
      out.rear = clamp(out.rear * boost * (1 + (boost - 1) * 1.4), Math.min(cap, (build.maxRearSteerDeg ?? Infinity) * RAD))
    }
    out.rear = clamp(out.rear, (build.maxRearSteerDeg ?? Infinity) * RAD)
    build.wheels.forEach((wheel, i) => { reach[i] = Math.max(reach[i], Math.abs(wheelYaw(wheel.front, wheel.steerShare, out))) })
  }
  return reach
}

/** A wheel to test: where its hub is at the bump stop, its side, its tyre's size and width, the angles it steers through and how far it drops. */
export interface WheelCase {
  discs: readonly Disc[]
  /** -1 left, 1 right. */
  side: number
  /** The hub at its bump stop, body frame. */
  x: number; y: number; z: number
  /** Tyre radius as a multiple of the discs', and width as a multiple of theirs. */
  size: number; width: number
  /** Steering angles to test, radians. */
  yaws: readonly number[]
  /** Hub drops below the bump stop to test, metres. */
  drops: readonly number[]
  /** Clearance kept round the tyre, metres. */
  margin: number
  /**
   * Share of the tyre's radius that is the open wheel dish, where the hub carrier and the arm ends
   * live: points nearer the axle than this are not in the tyre. Omit to treat the wheel as solid.
   */
  core?: number
}

/** The tyre's inner edge as a share of its radius: the sidewall ring OmegaWheels draws starts here. */
export const TYRE_CORE = 0.6

const span = (from: number, to: number, n: number): number[] => Array.from({ length: n }, (_, k) => from + (to - from) * k / Math.max(1, n - 1))
/** `n` angles from one lock to the other. */
export const yawSweep = (reach: number, n = 9): number[] => reach > 1e-6 ? span(-reach, reach, n) : [0]
/** Hub drops from the bump stop to full droop (Omega's DROOP_EXTRA is half the travel again), about `step` apart. */
export const dropSweep = (travel: number, step = 0.03): number[] => span(0, travel * 1.5, Math.max(2, Math.ceil(travel * 1.5 / step) + 1))

/** The tyre's furthest reach from its hub: along the tread and across it, margin included. */
function bounds(c: WheelCase): { reach: number; wide: number; far2: number; deepest: number } {
  const reach = Math.max(...c.discs.map(d => d.radius)) * c.size + c.margin
  const wide = Math.max(...c.discs.map(d => d.half)) * c.width + c.margin
  return { reach, wide, far2: reach * reach + wide * wide, deepest: Math.max(...c.drops) }
}

/** How many points of `cloud` lie inside the tyre, and how deep the deepest is, metres. `first`: stop at the first one. */
export function hits(cloud: Cloud, c: WheelCase, first = false): { count: number; depth: number } {
  let count = 0, depth = 0
  const { reach, far2, deepest } = bounds(c)
  const trig = c.yaws.map(yaw => [Math.cos(yaw), Math.sin(yaw)] as const)
  const core = (c.core ?? 0) * (reach - c.margin)
  for (let k = 0; k < cloud.length; k += 3) {
    const dx = cloud[k] - c.x, dy = cloud[k + 1] - c.y, dz = cloud[k + 2] - c.z
    if (dx * dx + dz * dz >= far2 || dy >= reach || dy <= -deepest - reach) continue
    for (const [cos, sin] of trig) {
      const a = Math.abs(dx * cos - dz * sin), f = dx * sin + dz * cos
      for (const drop of c.drops) {
        const r = Math.hypot(f, dy + drop)
        if (r < core) continue
        let inside = 0
        for (const disc of c.discs) {
          const d = Math.min(disc.half * c.width + c.margin - a, disc.radius * c.size + c.margin - r)
          if (d > inside) inside = d
        }
        if (inside > 0) { count++; if (inside > depth) depth = inside; if (first) return { count, depth } }
      }
    }
  }
  return { count, depth }
}

/** The smallest value at or above 0 that lies in none of the open intervals (pairs lo, hi). */
function firstFree(intervals: number[]): number {
  const order = Array.from({ length: intervals.length / 2 }, (_, k) => k).sort((p, q) => intervals[p * 2] - intervals[q * 2])
  let at = 0
  for (const k of order) {
    const lo = intervals[k * 2], hi = intervals[k * 2 + 1]
    if (lo >= at) break
    if (hi > at) at = hi
  }
  return at
}

/**
 * The least distance the hub must move further out, metres, for the tyre to clear every point at
 * every angle and drop in `c`. 0 when it clears where it is.
 */
export function minOutset(cloud: Cloud, c: WheelCase): number {
  const intervals: number[] = []
  const { reach, far2, deepest } = bounds(c), far = Math.sqrt(far2)
  const trig = c.yaws.map(yaw => [Math.cos(yaw), Math.sin(yaw)] as const)
  for (let k = 0; k < cloud.length; k += 3) {
    const dx = cloud[k] - c.x, dy = cloud[k + 1] - c.y, dz = cloud[k + 2] - c.z
    // Only points the tyre can still meet as it moves out: beside or outboard of where its inner end is now.
    if (Math.abs(dz) >= far || dy >= reach || dy <= -deepest - reach || dx * c.side <= -far) continue
    for (const [cos, sin] of trig) {
      // Moving the hub out by o: a = a0 - qa o along the axle, f = f0 - qf o along the tread.
      const a0 = dx * cos - dz * sin, f0 = dx * sin + dz * cos, qa = c.side * cos, qf = c.side * sin
      for (const drop of c.drops) {
        const h = dy + drop
        if (Math.abs(h) >= reach) continue
        for (const disc of c.discs) {
          const R = disc.radius * c.size + c.margin, A = disc.half * c.width + c.margin
          if (Math.abs(h) >= R) continue
          const C = Math.sqrt(R * R - h * h)
          let lo = Math.min((a0 - A) / qa, (a0 + A) / qa), hi = Math.max((a0 - A) / qa, (a0 + A) / qa)
          if (Math.abs(qf) > 1e-9) {
            lo = Math.max(lo, Math.min((f0 - C) / qf, (f0 + C) / qf)); hi = Math.min(hi, Math.max((f0 - C) / qf, (f0 + C) / qf))
          } else if (Math.abs(f0) >= C) continue
          if (hi > 0 && hi > lo) intervals.push(lo, hi)
        }
      }
    }
  }
  return firstFree(intervals)
}

/**
 * The least distance the bump stop must come down, metres, for the tyre to clear every point at
 * every angle and drop in `c`: the body then rides that much higher over the wheel. 0 when it clears.
 */
export function minLower(cloud: Cloud, c: WheelCase): number {
  const intervals: number[] = []
  const { reach, wide, far2, deepest } = bounds(c)
  const trig = c.yaws.map(yaw => [Math.cos(yaw), Math.sin(yaw)] as const)
  for (let k = 0; k < cloud.length; k += 3) {
    const dx = cloud[k] - c.x, dy = cloud[k + 1] - c.y, dz = cloud[k + 2] - c.z
    // Lowering only takes the tyre down: nothing above its top now can be met.
    if (dx * dx + dz * dz >= far2 || dy >= reach) continue
    for (const [cos, sin] of trig) {
      const a = Math.abs(dx * cos - dz * sin), f = dx * sin + dz * cos
      if (a >= wide || Math.abs(f) >= reach) continue
      for (const disc of c.discs) {
        const R = disc.radius * c.size + c.margin
        if (a >= disc.half * c.width + c.margin || Math.abs(f) >= R) continue
        const C = Math.sqrt(R * R - f * f)
        // Over the whole of the travel at once: the hub anywhere from its stop to its deepest drop.
        if (-dy + C > 0) intervals.push(-dy - deepest - C, -dy + C)
      }
    }
  }
  return firstFree(intervals)
}

/** The gap between two tyres on one side of the truck, metres (negative: they overlap by that much), from discs and their rims' points. */
export function tyreGap(discs: readonly Disc[], size: number, width: number, a: { x: number; y: number; z: number; yaw: number }, b: { x: number; y: number; z: number; yaw: number }): number {
  // Points round each disc's two rims of tyre b, measured against tyre a's discs.
  let gap = Infinity
  const cosA = Math.cos(a.yaw), sinA = Math.sin(a.yaw), cosB = Math.cos(b.yaw), sinB = Math.sin(b.yaw)
  for (const disc of discs) {
    const R = disc.radius * size
    for (const end of [-1, 1]) {
      const ax = end * disc.half * width
      for (let s = 0; s < 96; s++) {
        const th = s / 96 * Math.PI * 2, f = Math.cos(th) * R, h = Math.sin(th) * R
        // Wheel b's frame to the body's: the axle is (cos, 0, -sin), the tread's run is (sin, 0, cos).
        const px = b.x + ax * cosB + f * sinB, py = b.y + h, pz = b.z - ax * sinB + f * cosB
        const dx = px - a.x, dy = py - a.y, dz = pz - a.z
        const aa = Math.abs(dx * cosA - dz * sinA), rr = Math.hypot(dx * sinA + dz * cosA, dy)
        for (const other of discs) {
          const out = Math.max(aa - other.half * width, rr - other.radius * size)
          if (out < gap) gap = out
        }
      }
    }
  }
  return gap
}
