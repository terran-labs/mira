/**
 * The Cyber's suspension, drop-subframe cradle, steering and drive linkages (issues 450, 1269):
 * what physically joins every wheel or track pod to the stainless body.
 *
 * Keeps the exact 4 InstancedMesh draws (`cyber-arms`, `cyber-shocks`, `cyber-springs`,
 * `cyber-shafts`) for the whole truck whatever its wheel count:
 *   - `cyber-arms` (box beams): lower & upper wishbones, lower wishbone shock crossbar,
 *     vertical steering knuckle / upright, steered knuckle arm, and per-axle boxed drop-subframe
 *     cradle (fore/aft crossmembers, four vertical drop-pillars bolted up into the belly floor,
 *     and longitudinal side tie-rails).
 *   - `cyber-shafts` (cylinders): half-shaft from central differential output to knuckle CV,
 *     horizontal hub spindle into wheel/pod hub, steering tie-rod articulating with `steer`,
 *     plus per-axle central e-drive / differential housing, differential belly hanger, and
 *     steering rack tube.
 *   - `cyber-shocks`: coilover damper body from the lower wishbone shock crossbar midpoint up
 *     into the inner wheel tub of each configuration.
 *   - `cyber-springs`: closed multi-turn ribbed coilover spring surrounding the damper body.
 *
 * Frame: body frame (+X right, +Y up, -Z forward), metres.
 */
import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import type { WheelSpec } from '../MiraBuggy'

/** Per build: the well's inner wall (half width, m), rest hub height over drawing ground, drawing ground, and knuckle inset. */
export interface LinkageFrame {
  readonly wall: number
  readonly restHubY: number
  readonly ground: number
  /** How far inboard of the hub the ball joints / kingpin sit. */
  readonly joint: number
  /** Keep the extended spindle aligned with the wheel on wide tires. */
  readonly steeredUpright?: boolean
  /** Body-frame height of the steel belly floor (metres). Defaults to -0.23. */
  readonly bellyY?: number
  /** Body-frame height of the wheel-arch roof (metres). Defaults to +0.40. */
  readonly archTopY?: number
  /** How far inboard of the hub the horizontal spindle terminates inside the wheel/pod hub. Defaults to 0.04. */
  readonly hubInset?: number
  /** Reference half-wheelbase for deterministic constructor placement before first setWheel(). */
  readonly hubZ?: number
  /** Long-travel hardware on the mounted Behemoth. */
  readonly bajaHardware?: boolean
}

/**
 * Per-wheel box arm slots in `cyber-arms`:
 *   0,1 lower wishbone legs
 *   2   lower wishbone shock crossbar
 *   3,4 upper wishbone legs
 *   5   vertical steering knuckle / upright
 *   6   steered knuckle arm
 */
export const CYBER_ARMS_PER_WHEEL = 7
/**
 * Per-axle subframe box slots in `cyber-arms`:
 *   0,1 fore & aft lower subframe crossmembers
 *   2..5 four vertical subframe drop-pillars bolted up into chassis belly
 *   6,7 left & right longitudinal lower subframe side rails
 */
export const CYBER_SUBFRAME_ARMS_PER_AXLE = 8
/**
 * Per-wheel cylinder slots in `cyber-shafts`:
 *   0 half-shaft / CV axle
 *   1 horizontal hub spindle
 *   2 steering tie-rod
 */
export const CYBER_SHAFTS_PER_WHEEL = 3
/**
 * Per-axle drive-unit & rack cylinder slots in `cyber-shafts`:
 *   0 central e-drive / differential housing
 *   1 central differential vertical hanger column into chassis belly
 *   2 transverse steering rack tube
 */
export const CYBER_SUBFRAME_SHAFTS_PER_AXLE = 3

const ARM_SPLAY = 0.17
const LOWER_OUT_DY = -0.11
const UPPER_OUT_DY = 0.13
const SHOCK_ON_ARM = 0.7
const RACK_OFFSET = 0.11
const UP = new T.Vector3(0, 1, 0)

/** A unit cylinder or box along +Y from y = 0 to y = 1, normals only (no uv). */
function unitAlongY(geo: T.BufferGeometry): T.BufferGeometry {
  geo.translate(0, 0.5, 0)
  geo.deleteAttribute('uv')
  return geo
}

/** Turn a part between the two joint planes. Shoulders at each end
 * distinguish the collars from the moving piston and the narrower rod. */
function turned(profile: [number, number][], sides = 8) {
  const g = new T.LatheGeometry(profile.map(([r, y]) => new T.Vector2(r, y)), sides)
  // Each end ring collapses onto its centre. Keep one triangle per sector there.
  const indices = g.index!.array, keep: number[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2]
    if (profile[a % profile.length][0] > 0) keep.push(a, b, c)
  }
  g.setIndex(keep)
  g.deleteAttribute('uv')
  return g
}

/** Chamfered billet with broad flat webs, a lighter waist and flared
 * clevis ends. The two joint planes stay at 0 and 1 for instancing. */
function billet() {
  const points: number[] = [], indices: number[] = []
  const rim = [
    [-0.36, -0.5], [0.36, -0.5], [0.5, -0.36], [0.5, 0.36],
    [0.36, 0.5], [-0.36, 0.5], [-0.5, 0.36], [-0.5, -0.36],
  ]
  for (const [y, size] of [[0, 1.1], [0.1, 1.1], [0.2, 0.86], [0.8, 0.86], [0.9, 1.1], [1, 1.1]]) {
    const start = points.length / 3
    rim.forEach(([x, z], i) => {
      points.push(x * size, y, z * size)
      if (!start) return
      const a = start + i, b = start + (i + 1) % rim.length
      indices.push(a - rim.length, a, b, a - rim.length, b, b - rim.length)
    })
  }
  const end = points.length / 3 - rim.length
  for (let i = 1; i < rim.length - 1; i++) indices.push(0, i, i + 1, end, end + i + 1, end + i)
  const mesh = new T.BufferGeometry()
  mesh.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  mesh.setIndex(indices)
  const flat = mesh.toNonIndexed()
  mesh.dispose()
  flat.computeVertexNormals()
  return flat
}

/** A continuous winding with its ends buried in the two spring seats.
 * Build at the damper's normal aspect ratio so the wire is round at rest. */
function bajaSpring() {
  const path = []
  for (let i = 0; i <= 84; i++) {
    const t = i / 84, angle = t * Math.PI * 12
    path.push(new T.Vector3(0.84 * Math.cos(angle), 6 * t, 0.84 * Math.sin(angle)))
  }
  const g = new T.TubeGeometry(new T.CatmullRomCurve3(path), 84, 0.15, 6)
  const ends = Array.from(g.index!.array)
  const tip = 84 * 7
  for (let i = 1; i < 5; i++) ends.push(0, i, i + 1, tip, tip + i + 1, tip + i)
  g.setIndex(ends)
  g.scale(1, 1 / 6, 1)
  g.deleteAttribute('uv')
  return g
}

/** Closed multi-turn ribbed coil spring along +Y from 0 to 1, radius ~1 (scaled per instance). */
function buildCoilSpringGeometry(): T.BufferGeometry {
  const rings: T.BufferGeometry[] = []
  const turns = 6
  const pitch = 1 / (turns + 0.5)
  const halfH = pitch * 0.44
  for (let k = 0; k < turns; k++) {
    const y = (k + 0.75) * pitch
    const ring = new T.LatheGeometry([
      new T.Vector2(0.56, y - halfH),
      new T.Vector2(1.0, y),
      new T.Vector2(0.56, y + halfH),
    ], 10)
    ring.deleteAttribute('uv')
    rings.push(ring)
  }
  const merged = mergeGeometries(rings)!
  for (const r of rings) r.dispose()
  return merged
}

export interface CyberAxleAnchors {
  readonly wallX: number
  readonly chassisSeatY: number
  readonly lowerInY: number
  readonly diffY: number
  readonly rackY: number
  readonly upperInY: number
  readonly shockTopY: number
  readonly diffHalfX: number
  readonly rackHalfX: number
  readonly rackDz: number
}

/**
 * Pure kinematic anchor calculation for one Cyber axle.
 * Seats every inboard mount inside the wheel well and bolts each lowered cradle straight up into
 * `chassisSeatY` inside the stainless belly pan.
 */
export function cyberAxleAnchors(frame: LinkageFrame, z: number, restOverride?: number): CyberAxleAnchors {
  const bellyY = frame.bellyY ?? -0.23
  const archTopY = frame.archTopY ?? 0.40
  const rest = restOverride !== undefined && Number.isFinite(restOverride) ? restOverride : frame.restHubY - frame.ground
  // The lifted truck's crossmembers land on a narrower drop cradle.
  // Lengthen the arms inward so the knuckle can turn inside the tire.
  const wallX = Math.max(0.32, frame.wall - (frame.bajaHardware ? 0.08 : 0.02))
  const chassisSeatY = bellyY + 0.05
  const lowerInY = Math.min(bellyY - 0.05, rest + (frame.bajaHardware ? 0.055 : -0.08))
  const diffY = Math.min(bellyY - 0.01, rest + 0.01)
  const rackY = lowerInY + 0.075
  const upperInY = frame.bajaHardware ? lowerInY + 0.252 : Math.min(bellyY + 0.22, Math.max(bellyY - 0.02, rest + 0.16))
  const shockTopY = frame.bajaHardware ? archTopY - 0.12 : Math.min(archTopY - 0.08, Math.max(bellyY + 0.24, rest + 0.42))
  const diffHalfX = Math.min(0.28, wallX * 0.52)
  const rackHalfX = Math.max(diffHalfX + 0.06, wallX - 0.08)
  const rackDz = z < 0 ? RACK_OFFSET : -RACK_OFFSET
  return {
    wallX, chassisSeatY, lowerInY, diffY, rackY, upperInY, shockTopY, diffHalfX, rackHalfX, rackDz,
  }
}

export interface CyberWheelLinkPoints {
  readonly axle: CyberAxleAnchors
  readonly kx: number
  readonly lowerInFore: readonly [number, number, number]
  readonly lowerInAft: readonly [number, number, number]
  readonly lowerOut: readonly [number, number, number]
  readonly upperInFore: readonly [number, number, number]
  readonly upperInAft: readonly [number, number, number]
  readonly upperOut: readonly [number, number, number]
  readonly shockBarFore: readonly [number, number, number]
  readonly shockBarAft: readonly [number, number, number]
  readonly shockFoot: readonly [number, number, number]
  readonly shockTop: readonly [number, number, number]
  readonly shaftIn: readonly [number, number, number]
  readonly shaftOut: readonly [number, number, number]
  readonly spindleOut: readonly [number, number, number]
  readonly rackIn: readonly [number, number, number]
  readonly steerArmRoot: readonly [number, number, number]
  readonly tieOut: readonly [number, number, number]
}

/** Pure endpoint solver for one Cyber wheel or track pod corner (shared with invariant tests). */
export function cyberWheelLinkPoints(
  frame: LinkageFrame,
  side: number,
  hub: T.Vector3Like,
  steer: number,
  restOverride?: number,
): CyberWheelLinkPoints {
  const s = side < 0 ? -1 : 1
  const safeSteer = Number.isFinite(steer) ? steer : 0
  const axle = cyberAxleAnchors(frame, hub.z, restOverride)
  const hubInset = frame.hubInset ?? 0.04
  // Keep the long spindle on the steered axle. A fixed lateral offset
  // swings the tire through the upright at full lock and droop.
  const yaw = frame.steeredUpright ? safeSteer : 0
  const dx = s * Math.cos(yaw), dz = s * Math.sin(yaw)
  const rawKx = hub.x - dx * frame.joint
  const kx = s * Math.max(Math.abs(rawKx), axle.wallX + 0.08)
  const kz = hub.z + dz * frame.joint
  const wX = s * axle.wallX
  const lowerOutY = hub.y + LOWER_OUT_DY
  const upperOutY = hub.y + UPPER_OUT_DY
  const lowerInFore: [number, number, number] = [wX, axle.lowerInY, hub.z - ARM_SPLAY]
  const lowerInAft: [number, number, number] = [wX, axle.lowerInY, hub.z + ARM_SPLAY]
  const lowerOut: [number, number, number] = [kx, lowerOutY, kz]
  const upperInFore: [number, number, number] = [wX, axle.upperInY, hub.z - ARM_SPLAY * 0.8]
  const upperInAft: [number, number, number] = [wX, axle.upperInY, hub.z + ARM_SPLAY * 0.8]
  const upperOut: [number, number, number] = [kx, upperOutY, kz]

  const lerp3 = (a: readonly [number, number, number], b: readonly [number, number, number], t: number): [number, number, number] => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ]
  // Skew the Baja bridge forward so the damper passes ahead of the drive shaft.
  const shockBarFore = lerp3(lowerInFore, lowerOut, frame.bajaHardware ? 0.31 : SHOCK_ON_ARM)
  const shockBarAft = lerp3(lowerInAft, lowerOut, frame.bajaHardware ? 0.91 : SHOCK_ON_ARM)
  const shockFoot: [number, number, number] = [
    (shockBarFore[0] + shockBarAft[0]) * 0.5,
    (shockBarFore[1] + shockBarAft[1]) * 0.5,
    (shockBarFore[2] + shockBarAft[2]) * 0.5,
  ]
  const shockTop: [number, number, number] = [wX, axle.shockTopY, hub.z - (frame.bajaHardware ? 0.155 : 0.04)]
  const shaftIn: [number, number, number] = [s * axle.diffHalfX, axle.diffY, hub.z]
  const shaftOut: [number, number, number] = [kx, hub.y, kz]
  const spindleOut: [number, number, number] = [hub.x - dx * hubInset, hub.y, hub.z + dz * hubInset]
  const rackIn: [number, number, number] = [s * axle.rackHalfX, axle.rackY, hub.z + axle.rackDz]
  const steerArmY = hub.y - 0.03
  const steerArmRoot: [number, number, number] = [kx, steerArmY, kz]
  const tieOut: [number, number, number] = [
    kx + axle.rackDz * Math.sin(safeSteer),
    steerArmY,
    kz + axle.rackDz * Math.cos(safeSteer),
  ]
  return {
    axle, kx,
    lowerInFore, lowerInAft, lowerOut,
    upperInFore, upperInAft, upperOut,
    shockBarFore, shockBarAft, shockFoot, shockTop,
    shaftIn, shaftOut, spindleOut,
    rackIn, steerArmRoot, tieOut,
  }
}

export class CyberLinkages {
  readonly object = new T.Group()
  readonly axleCount: number
  private readonly arms: T.InstancedMesh
  private readonly shocks: T.InstancedMesh
  private readonly springs: T.InstancedMesh
  private readonly shafts: T.InstancedMesh
  private readonly owned: T.BufferGeometry[] = []
  private readonly m = new T.Matrix4()
  private readonly q = new T.Quaternion()
  private readonly a = new T.Vector3()
  private readonly b = new T.Vector3()
  private readonly c = new T.Vector3()
  private readonly e = new T.Vector3()
  private readonly d = new T.Vector3()
  private readonly s = new T.Vector3()
  private restOverride: number | undefined

  constructor(
    private readonly layout: readonly WheelSpec[],
    private readonly frame: LinkageFrame,
    mats: { arm: T.Material; shock: T.Material; spring: T.Material; shaft: T.Material },
  ) {
    this.object.name = 'cyber-linkages'
    const n = layout.length
    this.axleCount = Math.max(1, Math.ceil(n / 2))
    const make = (geo: T.BufferGeometry, mat: T.Material, count: number, name: string) => {
      this.owned.push(geo)
      const mesh = new T.InstancedMesh(geo, mat, count)
      mesh.name = name
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.frustumCulled = false
      this.object.add(mesh)
      return mesh
    }
    const baja = frame.bajaHardware
    this.arms = make(
      baja ? billet() : unitAlongY(new T.BoxGeometry(1, 1, 1)),
      mats.arm,
      n * CYBER_ARMS_PER_WHEEL + this.axleCount * CYBER_SUBFRAME_ARMS_PER_AXLE + (baja ? n * 2 : 0),
      'cyber-arms',
    )
    const damper = baja ? turned([
      [0, 0], [0.94, 0], [0.94, 0.08], [0.54, 0.09], [0.54, 0.19],
      [2, 0.20], [2, 0.235], [1, 0.245], [1, 0.91], [2, 0.92], [2, 0.96], [1, 1], [0, 1],
    ], 10) : unitAlongY(new T.CylinderGeometry(1, 1, 1, 8, 1))
    this.shocks = make(damper, mats.shock, baja ? n * 2 : n, 'cyber-shocks')
    this.springs = make(baja ? bajaSpring() : buildCoilSpringGeometry(), mats.spring, n, 'cyber-springs')
    this.shafts = make(
      baja ? turned([[0, 0], [1.33, 0], [1.33, 0.08], [0.91, 0.19], [0.91, 0.81], [1.33, 0.92], [1.33, 1], [0, 1]], 6)
        : unitAlongY(new T.CylinderGeometry(1, 1, 1, 8, 1)),
      mats.shaft,
      n * CYBER_SHAFTS_PER_WHEEL + this.axleCount * CYBER_SUBFRAME_SHAFTS_PER_AXLE,
      'cyber-shafts',
    )
    const hubZ = frame.hubZ ?? 1.85
    for (let i = 0; i < n; i++) {
      this.setWheel(i, this.a.set(layout[i].side * (frame.wall + 0.36), frame.restHubY - frame.ground, -hubZ * layout[i].axle), 0)
    }
  }

  /** Update live body-frame rest hub height when `cyber.suspensionLift` changes. */
  setRestY(restY: number): void {
    if (Number.isFinite(restY)) this.restOverride = restY
  }

  /** A part from a to b with cross-section `w` by `h` (box) or radius `w` (cylinder). */
  private place(mesh: T.InstancedMesh, index: number, a: T.Vector3, b: T.Vector3, w: number, h = w): void {
    const d = this.d.subVectors(b, a)
    const len = d.length()
    if (len < 1e-5) {
      this.m.makeScale(0, 0, 0)
      mesh.setMatrixAt(index, this.m)
      return
    }
    d.multiplyScalar(1 / len)
    this.q.setFromUnitVectors(UP, d)
    this.m.compose(a, this.q, this.s.set(w, len, h))
    mesh.setMatrixAt(index, this.m)
  }

  private placePts(
    mesh: T.InstancedMesh,
    index: number,
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    w: number,
    h = w,
  ): void {
    this.place(mesh, index, this.a.set(a[0], a[1], a[2]), this.b.set(b[0], b[1], b[2]), w, h)
  }

  /** Place the per-axle boxed drop-subframe cradle, differential housing, and steering rack. */
  private setAxleSubframe(axleIndex: number, z: number, axle: CyberAxleAnchors): void {
    const aBase = this.layout.length * CYBER_ARMS_PER_WHEEL + axleIndex * CYBER_SUBFRAME_ARMS_PER_AXLE
    const wx = axle.wallX
    // 0, 1: Fore and aft transverse lower subframe crossmembers.
    this.place(this.arms, aBase + 0, this.a.set(-wx, axle.lowerInY, z - ARM_SPLAY), this.b.set(wx, axle.lowerInY, z - ARM_SPLAY), 0.068, 0.062)
    this.place(this.arms, aBase + 1, this.a.set(-wx, axle.lowerInY, z + ARM_SPLAY), this.b.set(wx, axle.lowerInY, z + ARM_SPLAY), 0.068, 0.062)
    // 2..5: Four vertical subframe drop-pillars bolting all four lower arm clevises straight up into the belly.
    this.place(this.arms, aBase + 2, this.a.set(-wx, axle.lowerInY, z - ARM_SPLAY), this.b.set(-wx, axle.chassisSeatY, z - ARM_SPLAY), 0.064, 0.064)
    this.place(this.arms, aBase + 3, this.a.set(-wx, axle.lowerInY, z + ARM_SPLAY), this.b.set(-wx, axle.chassisSeatY, z + ARM_SPLAY), 0.064, 0.064)
    this.place(this.arms, aBase + 4, this.a.set(wx, axle.lowerInY, z - ARM_SPLAY), this.b.set(wx, axle.chassisSeatY, z - ARM_SPLAY), 0.064, 0.064)
    this.place(this.arms, aBase + 5, this.a.set(wx, axle.lowerInY, z + ARM_SPLAY), this.b.set(wx, axle.chassisSeatY, z + ARM_SPLAY), 0.064, 0.064)
    // 6, 7: Left and right longitudinal lower subframe side rails.
    this.place(this.arms, aBase + 6, this.a.set(-wx, axle.lowerInY, z - ARM_SPLAY), this.b.set(-wx, axle.lowerInY, z + ARM_SPLAY), 0.056, 0.056)
    this.place(this.arms, aBase + 7, this.a.set(wx, axle.lowerInY, z - ARM_SPLAY), this.b.set(wx, axle.lowerInY, z + ARM_SPLAY), 0.056, 0.056)

    const sBase = this.layout.length * CYBER_SHAFTS_PER_WHEEL + axleIndex * CYBER_SUBFRAME_SHAFTS_PER_AXLE
    // 0: Central e-drive / differential housing.
    this.place(this.shafts, sBase + 0, this.a.set(-axle.diffHalfX, axle.diffY, z), this.b.set(axle.diffHalfX, axle.diffY, z), 0.090)
    // 1: Central differential hanger column bolted straight up into the belly.
    this.place(this.shafts, sBase + 1, this.a.set(0, axle.diffY, z), this.b.set(0, axle.chassisSeatY, z), 0.076)
    // 2: Transverse steering rack housing.
    this.place(this.shafts, sBase + 2, this.a.set(-axle.rackHalfX, axle.rackY, z + axle.rackDz), this.b.set(axle.rackHalfX, axle.rackY, z + axle.rackDz), 0.026)
  }

  /** Re-pose wheel `index`'s linkage and its axle subframe cradle to its drawn hub (body frame). */
  setWheel(index: number, hub: T.Vector3, steer: number): void {
    const w = this.layout[index]
    if (!w || !Number.isFinite(hub.x) || !Number.isFinite(hub.y) || !Number.isFinite(hub.z) || !Number.isFinite(steer)) return
    const pts = cyberWheelLinkPoints(this.frame, w.side, hub, steer, this.restOverride)
    const k = index * CYBER_ARMS_PER_WHEEL
    // 0, 1: Lower wishbone legs (subframe clevises -> lower ball joint).
    const baja = this.frame.bajaHardware
    this.placePts(this.arms, k + 0, pts.lowerInFore, pts.lowerOut, baja ? 0.088 : 0.048, baja ? 0.065 : 0.032)
    this.placePts(this.arms, k + 1, pts.lowerInAft, pts.lowerOut, baja ? 0.088 : 0.048, baja ? 0.065 : 0.032)
    // 2: Lower wishbone shock crossbar (bridges both lower legs directly under the coilover eye).
    this.placePts(this.arms, k + 2, pts.shockBarFore, pts.shockBarAft, 0.042, 0.030)
    // 3, 4: Upper wishbone legs (inner well wall -> upper ball joint).
    this.placePts(this.arms, k + 3, pts.upperInFore, pts.upperOut, baja ? 0.066 : 0.038, baja ? 0.054 : 0.026)
    this.placePts(this.arms, k + 4, pts.upperInAft, pts.upperOut, baja ? 0.066 : 0.038, baja ? 0.054 : 0.026)
    // 5: Vertical steering knuckle / upright (lower ball joint -> hub -> upper ball joint).
    this.placePts(this.arms, k + 5, pts.lowerOut, pts.upperOut, baja ? 0.083 : 0.064, baja ? 0.088 : 0.068)
    // 6: Steered knuckle arm (rotates with `steer` around kingpin).
    this.placePts(this.arms, k + 6, pts.steerArmRoot, pts.tieOut, 0.036, 0.030)

    const s = index * CYBER_SHAFTS_PER_WHEEL
    // 0: Half-shaft (differential output -> knuckle CV).
    this.placePts(this.shafts, s + 0, pts.shaftIn, pts.shaftOut, 0.030)
    // 1: Horizontal hub spindle (knuckle -> wheel/track-pod hub).
    this.placePts(this.shafts, s + 1, pts.shaftOut, pts.spindleOut, 0.042)
    // 2: Steering tie-rod (rack output -> steered knuckle arm tip).
    this.placePts(this.shafts, s + 2, pts.rackIn, pts.tieOut, baja ? 0.023 : 0.017)

    // Coilover from the lower shock crossbar midpoint into the inner well wall.
    this.placePts(this.shocks, index, pts.shockFoot, pts.shockTop, baja ? 0.032 : 0.028)
    this.a.set(pts.shockFoot[0], pts.shockFoot[1], pts.shockFoot[2])
    this.b.set(pts.shockTop[0], pts.shockTop[1], pts.shockTop[2])
    this.c.lerpVectors(this.a, this.b, 0.22)
    this.e.lerpVectors(this.a, this.b, 0.94)
    this.place(this.springs, index, this.c, this.e, baja ? 0.062 : 0.054)
    if (baja) {
      // Two saddle brackets carry the remote canister just forward of
      // the damper. Keep its axis parallel as the suspension strokes.
      const base = this.arms.count - this.layout.length * 2 + index * 2
      this.c.lerpVectors(this.a, this.b, 0.46)
      this.e.copy(this.c).z -= 0.091
      this.e.x -= 0.067 * w.side
      this.place(this.arms, base, this.c, this.e, 0.021, 0.026)
      this.a.lerp(this.b, 0.79)
      this.b.copy(this.a).z -= 0.091
      this.b.x -= 0.067 * w.side
      this.place(this.arms, base + 1, this.a, this.b, 0.021, 0.026)
      this.place(this.shocks, this.layout.length + index, this.e, this.b, 0.019)
    }

    const axleIndex = Math.min(this.axleCount - 1, index >> 1)
    this.setAxleSubframe(axleIndex, hub.z, pts.axle)

    this.arms.instanceMatrix.needsUpdate = true
    this.shocks.instanceMatrix.needsUpdate = true
    this.springs.instanceMatrix.needsUpdate = true
    this.shafts.instanceMatrix.needsUpdate = true
  }

  /** Read back instance matrices (for geometric invariant tests). */
  getArmMatrixAt(slot: number, out: T.Matrix4): void { this.arms.getMatrixAt(slot, out) }
  getShaftMatrixAt(slot: number, out: T.Matrix4): void { this.shafts.getMatrixAt(slot, out) }
  getShockMatrixAt(wheelIndex: number, out: T.Matrix4): void { this.shocks.getMatrixAt(wheelIndex, out) }
  getSpringMatrixAt(wheelIndex: number, out: T.Matrix4): void { this.springs.getMatrixAt(wheelIndex, out) }
  get activeFrame(): LinkageFrame { return this.frame }

  private disposed = false

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.arms.dispose()
    this.shocks.dispose()
    this.springs.dispose()
    this.shafts.dispose()
    for (const g of this.owned) g.dispose()
    this.object.removeFromParent()
    retire(this.object)
  }
}
