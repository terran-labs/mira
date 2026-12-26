/**
 * The Omega's suspension, subframe cradle, steering and drive linkages (issues 451, 1269):
 * what physically joins every wheel or track pod to the body.
 *
 * Per axle (mounted solidly up into the chassis belly rails at CHASSIS_SEAT_Y = -0.48 m):
 *   - boxed structural drop-subframe cradle (fore/aft crossmembers, four vertical drop-pillars
 *     bolted into the chassis frame, side tie-rails)
 *   - central e-drive / differential housing with vertical hanger column into the belly
 *   - transverse steering rack housing
 *
 * Per wheel or track pod (articulated every frame from the live hub pose and steering angle):
 *   - lower wishbone (two legs from the subframe cradle clevises to the lower ball joint)
 *   - lower wishbone shock crossbar (bridging the two lower legs where the coilover lands)
 *   - upper wishbone (two legs seated inside the 0.46 m inner wheel-well wall to the upper ball joint)
 *   - vertical steering knuckle / upright joining lower ball joint, hub, and upper ball joint
 *   - horizontal hub spindle plugging cleanly into the wheel/pod hub
 *   - half-shaft from the central differential output flange to the knuckle CV hub
 *   - steered knuckle arm and steering tie-rod articulating dynamically with `steer`
 *   - coilover strut + ribbed spring from the lower wishbone shock crossbar up into the inner
 *     wheel-well shock tower (x = +/-0.44 m, seated inside the 0.46 m well wall)
 *
 * All steel members and coilovers pack into ONE `omega-linkage:packed` DynamicMeshBatch draw
 * sharing the non-instanced showroom PBR pipeline (#151).
 *
 * Frame: the body's (+X right, +Y up, -Z forward), metres.
 */
import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import { DynamicMeshBatch } from '../skins/dynamicBatch'
import { mergedMaterial } from '../skins/mergeStatic'
import { craftMaterial } from './craftKit'
import { OMEGA_COLOURS } from './omegaBody'

/**
 * Per-wheel steel rods:
 *   0,1 lower wishbone legs
 *   2   lower wishbone shock crossbar
 *   3,4 upper wishbone legs
 *   5   half-shaft / CV axle
 *   6   vertical steering knuckle / upright
 *   7   horizontal hub spindle
 *   8   steered knuckle arm
 *   9   steering tie-rod
 */
export const OMEGA_STEEL_PER_WHEEL = 10
/**
 * Per-axle subframe cradle & drive unit steel members:
 *   0   central differential / e-drive housing
 *   1   central differential hanger column into chassis belly
 *   2,3 fore & aft lower subframe crossmembers
 *   4..7 four vertical subframe drop-pillars up into chassis rails
 *   8,9 left & right longitudinal lower subframe side rails
 *   10  steering rack tube
 */
export const OMEGA_SUBFRAME_PER_AXLE = 11

/** Body-frame structural datums (synced to omega-*.glb belly at -0.605 m and well wall at +/-0.46 m). */
export const OMEGA_LINKAGE_DATUMS = {
  /** Height where subframe drop-pillars and diff hanger seat cleanly inside the chassis belly. */
  chassisSeatY: -0.48,
  /** Inner wheel-well wall half-width on all Omega builds (stockShell.ts `well = 0.46`). */
  wellWallX: 0.46,
  /** Inboard lower subframe clevis half-width (seated inside the 0.46 m well wall). */
  subframeX: 0.42,
  /** Inboard upper wishbone pivot half-width (seated 2 cm inside the 0.46 m well wall). */
  upperInX: 0.44,
  /** Upper coilover tower half-width (seated 2 cm inside the 0.46 m well wall). */
  shockTopX: 0.44,
  /** Central e-drive / differential output flange half-width. */
  diffHalfX: 0.24,
  /** Steering rack inner tie-rod half-width. */
  rackHalfX: 0.34,
  /** Fore/aft wishbone splay at the chassis/subframe clevises. */
  armSplay: 0.16,
  /** Vertical knuckle ball-joint offsets relative to hub centre. */
  lowerOutDy: -0.11,
  upperOutDy: 0.13,
  /** Fraction along the lower wishbone from subframe to lower ball joint where the coilover lands. */
  shockOnArm: 0.7,
  /** Longitudinal offset of steering rack and knuckle arm from axle centerline (+aft on front, -fore on rear). */
  rackOffset: 0.11,
} as const

/** Rod radii (metres). */
const ARM_R = 0.025
const UPPER_ARM_R = 0.022
const CROSSBAR_R = 0.022
const SHAFT_R = 0.030
const UPRIGHT_R = 0.034
const SPINDLE_R = 0.042
const STEER_ARM_R = 0.020
const TIE_ROD_R = 0.017
const SHOCK_R = 0.050
const DIFF_R = 0.092
const DIFF_HANGER_R = 0.078
const CROSSMEMBER_R = 0.034
const PILLAR_R = 0.032
const RAIL_R = 0.028
const RACK_R = 0.026

export interface LinkWheel {
  /** The hub now, body frame. */
  x: number; y: number; z: number
  /** The hub at rest (sets the drop-subframe cradle height cleanly for Standard/Behemoth/Tracks/Leviathan). */
  restY: number
  /** Current wheel steering angle about +Y, radians (positive left). Defaults to 0. */
  steer?: number
  /** How far inboard from the hub centre the knuckle/kingpin sits, metres. Defaults to 0.13. */
  knuckleIn?: number
  /** How far inboard from the hub centre the spindle terminates inside the hub/pod, metres. Defaults to 0.04. */
  hubInset?: number
}

export interface OmegaAxleAnchors {
  readonly chassisSeatY: number
  readonly lowerInY: number
  readonly diffY: number
  readonly rackY: number
  readonly upperInY: number
  readonly shockTopY: number
  readonly rackDz: number
}

/**
 * Pure kinematic anchor calculation for one Omega axle at longitudinal station `z` and rest hub
 * height `restY`. Guarantees upper wishbones and shock towers stay seated inside the 0.46 m well
 * wall, and lower subframe drop-pillars always extend solidly up into `chassisSeatY = -0.48 m`.
 */
export function omegaAxleAnchors(z: number, restY: number): OmegaAxleAnchors {
  const lowerInY = Math.min(-0.56, restY - 0.06)
  const diffY = Math.min(-0.52, restY + 0.02)
  const rackY = lowerInY + 0.08
  const upperInY = Math.min(-0.34, Math.max(-0.54, restY + 0.18))
  const shockTopY = Math.min(-0.14, Math.max(-0.32, restY + 0.42))
  const rackDz = z < 0 ? OMEGA_LINKAGE_DATUMS.rackOffset : -OMEGA_LINKAGE_DATUMS.rackOffset
  return {
    chassisSeatY: OMEGA_LINKAGE_DATUMS.chassisSeatY,
    lowerInY,
    diffY,
    rackY,
    upperInY,
    shockTopY,
    rackDz,
  }
}

export interface OmegaWheelLinkPoints {
  readonly axle: OmegaAxleAnchors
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

/** Pure endpoint solver for one Omega corner (used both by OmegaLinkage and geometric invariant tests). */
export function omegaWheelLinkPoints(side: number, wheel: LinkWheel): OmegaWheelLinkPoints {
  const s = side < 0 ? -1 : 1
  const { x, y, z, restY } = wheel
  const steer = Number.isFinite(wheel.steer) ? wheel.steer! : 0
  const knuckleIn = Number.isFinite(wheel.knuckleIn) ? wheel.knuckleIn! : 0.13
  const hubInset = Number.isFinite(wheel.hubInset) ? wheel.hubInset! : 0.04
  const d = OMEGA_LINKAGE_DATUMS
  const axle = omegaAxleAnchors(z, restY)
  // Keep kingpin strictly outboard of the subframe clevis even on pathological test inputs.
  const rawKx = x - s * knuckleIn
  const kx = s * Math.max(Math.abs(rawKx), d.subframeX + 0.08)
  const lowerOutY = y + d.lowerOutDy
  const upperOutY = y + d.upperOutDy
  const lInX = s * d.subframeX
  const uInX = s * d.upperInX
  const lowerInFore: [number, number, number] = [lInX, axle.lowerInY, z - d.armSplay]
  const lowerInAft: [number, number, number] = [lInX, axle.lowerInY, z + d.armSplay]
  const lowerOut: [number, number, number] = [kx, lowerOutY, z]
  const upperInFore: [number, number, number] = [uInX, axle.upperInY, z - d.armSplay * 0.8]
  const upperInAft: [number, number, number] = [uInX, axle.upperInY, z + d.armSplay * 0.8]
  const upperOut: [number, number, number] = [kx, upperOutY, z]

  const t = d.shockOnArm
  const lerp3 = (a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ]
  const shockBarFore = lerp3(lowerInFore, lowerOut)
  const shockBarAft = lerp3(lowerInAft, lowerOut)
  const shockFoot: [number, number, number] = [
    (shockBarFore[0] + shockBarAft[0]) * 0.5,
    (shockBarFore[1] + shockBarAft[1]) * 0.5,
    (shockBarFore[2] + shockBarAft[2]) * 0.5,
  ]
  const shockTop: [number, number, number] = [s * d.shockTopX, axle.shockTopY, z + 0.04]
  const shaftIn: [number, number, number] = [s * d.diffHalfX, axle.diffY, z]
  const shaftOut: [number, number, number] = [kx, y, z]
  const spindleOut: [number, number, number] = [x - s * hubInset, y, z]
  const rackIn: [number, number, number] = [s * d.rackHalfX, axle.rackY, z + axle.rackDz]
  const steerArmY = y - 0.03
  const steerArmRoot: [number, number, number] = [kx, steerArmY, z]
  // Rotate steering arm vector (0, 0, rackDz) around +Y by `steer`: (dz*sin, 0, dz*cos).
  const tieOut: [number, number, number] = [
    kx + axle.rackDz * Math.sin(steer),
    steerArmY,
    z + axle.rackDz * Math.cos(steer),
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

const A = new T.Vector3()
const B = new T.Vector3()
const DIR = new T.Vector3()
const SCALE = new T.Vector3()
const TURN = new T.Quaternion()
const UP = new T.Vector3(0, 1, 0)
const M = new T.Matrix4()

export class OmegaLinkage {
  readonly object = new T.Group()
  readonly axleCount: number
  private readonly steel: DynamicMeshBatch
  private readonly shocks: DynamicMeshBatch
  private readonly materials: T.Material[]
  readonly mesh: T.Mesh<T.BufferGeometry, T.Material>

  constructor(readonly count: number) {
    this.object.name = 'omega-linkage'
    this.axleCount = Math.max(1, Math.ceil(count / 2))
    const steel = craftMaterial('frame', 0x2b2e33, { roughness: 0.5, metalness: 0.75 }); steel.name = 'linkage-steel'
    const coil = craftMaterial('chrome', OMEGA_COLOURS.steel, { roughness: 0.3, metalness: 0.9 }); coil.name = 'linkage-coil'
    // A unit cylinder along +Y from 0 to 1: every link is stretched between its two exact endpoints.
    // Built as a plain DynamicMeshBatch so it shares the non-instanced showroom PBR pipeline (#151).
    const rod = new T.CylinderGeometry(1, 1, 1, 6, 1, false).translate(0, 0.5, 0)
    const totalSteelSlots = count * OMEGA_STEEL_PER_WHEEL + this.axleCount * OMEGA_SUBFRAME_PER_AXLE
    this.steel = new DynamicMeshBatch(rod, steel, totalSteelSlots)
    rod.dispose()
    // The coilover body plus six closed helical-style spring ridges seating inside the shock body.
    const shock = new T.CylinderGeometry(0.55, 0.55, 1, 6, 1, false).translate(0, 0.5, 0)
    const spring: T.BufferGeometry[] = [shock]
    const pitch = 0.1, halfWidth = 0.044
    for (let k = 0; k < 6; k++) {
      const y = 0.25 + k * pitch
      spring.push(new T.LatheGeometry([
        new T.Vector2(0.53, y - halfWidth),
        new T.Vector2(1.16, y),
        new T.Vector2(0.53, y + halfWidth),
      ], 6))
    }
    const mergedSpring = mergeGeometries(spring)!
    for (const part of spring) part.dispose()
    this.shocks = new DynamicMeshBatch(mergedSpring, coil, count)
    mergedSpring.dispose()
    const ranges = [this.steel.geometry, this.shocks.geometry]
    for (const [slot, geometry] of ranges.entries()) {
      geometry.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(geometry.attributes.position.count).fill(slot), 1))
    }
    const geometry = mergeGeometries(ranges)!
    for (const name of ['position', 'normal']) {
      const target = geometry.getAttribute(name) as T.BufferAttribute
      target.setUsage(T.StreamDrawUsage)
      let offset = 0
      for (const range of ranges) {
        const attribute = range.getAttribute(name) as T.BufferAttribute
        const end = offset + attribute.array.length
        // DynamicMeshBatch writes through these views directly into the rendered buffer.
        attribute.array = (target.array as Float32Array).subarray(offset, end)
        offset = end
      }
    }
    this.materials = [steel, coil, mergedMaterial([steel, coil])]
    this.mesh = new T.Mesh(geometry, this.materials[2])
    this.mesh.name = 'omega-linkage:packed'
    // Preserve the wheel-well receiver and fixed culling bounds (#445).
    this.mesh.receiveShadow = true
    geometry.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 5.5)
    this.object.add(this.mesh)
  }

  /** Stretch slot `i` of `mesh` from A to B at radius `r`. */
  private link(mesh: DynamicMeshBatch, i: number, a: T.Vector3, b: T.Vector3, r: number): void {
    DIR.subVectors(b, a)
    const length = DIR.length()
    if (length < 1e-6) { M.makeScale(0, 0, 0); mesh.setMatrixAt(i, M, false); return }
    TURN.setFromUnitVectors(UP, DIR.divideScalar(length))
    M.compose(a, TURN, SCALE.set(r, length, r))
    mesh.setMatrixAt(i, M, false)
  }

  /** Stretch slot `i` between two numeric [x, y, z] tuples. */
  private linkPts(mesh: DynamicMeshBatch, i: number, a: readonly [number, number, number], b: readonly [number, number, number], r: number): void {
    this.link(mesh, i, A.set(a[0], a[1], a[2]), B.set(b[0], b[1], b[2]), r)
  }

  /** Place the structural subframe cradle, central differential, and steering rack for axle `axleIndex`. */
  private setAxleSubframe(axleIndex: number, z: number, axle: OmegaAxleAnchors): void {
    const base = this.count * OMEGA_STEEL_PER_WHEEL + axleIndex * OMEGA_SUBFRAME_PER_AXLE
    const d = OMEGA_LINKAGE_DATUMS
    const sx = d.subframeX
    const splay = d.armSplay
    // 0: Central e-drive / differential housing spanning between left and right half-shaft flanges.
    this.link(this.steel, base + 0, A.set(-d.diffHalfX, axle.diffY, z), B.set(d.diffHalfX, axle.diffY, z), DIFF_R)
    // 1: Central differential hanger column bolted straight up into the chassis belly.
    this.link(this.steel, base + 1, A.set(0, axle.diffY, z), B.set(0, axle.chassisSeatY, z), DIFF_HANGER_R)
    // 2, 3: Fore and aft transverse lower subframe crossmembers joining left and right lower arm clevises.
    this.link(this.steel, base + 2, A.set(-sx, axle.lowerInY, z - splay), B.set(sx, axle.lowerInY, z - splay), CROSSMEMBER_R)
    this.link(this.steel, base + 3, A.set(-sx, axle.lowerInY, z + splay), B.set(sx, axle.lowerInY, z + splay), CROSSMEMBER_R)
    // 4..7: Four vertical subframe drop-pillars bolting all four lower arm clevises straight up into the chassis rails.
    this.link(this.steel, base + 4, A.set(-sx, axle.lowerInY, z - splay), B.set(-sx, axle.chassisSeatY, z - splay), PILLAR_R)
    this.link(this.steel, base + 5, A.set(-sx, axle.lowerInY, z + splay), B.set(-sx, axle.chassisSeatY, z + splay), PILLAR_R)
    this.link(this.steel, base + 6, A.set(sx, axle.lowerInY, z - splay), B.set(sx, axle.chassisSeatY, z - splay), PILLAR_R)
    this.link(this.steel, base + 7, A.set(sx, axle.lowerInY, z + splay), B.set(sx, axle.chassisSeatY, z + splay), PILLAR_R)
    // 8, 9: Left and right longitudinal lower subframe side rails closing the boxed cradle.
    this.link(this.steel, base + 8, A.set(-sx, axle.lowerInY, z - splay), B.set(-sx, axle.lowerInY, z + splay), RAIL_R)
    this.link(this.steel, base + 9, A.set(sx, axle.lowerInY, z - splay), B.set(sx, axle.lowerInY, z + splay), RAIL_R)
    // 10: Transverse steering rack housing.
    this.link(this.steel, base + 10, A.set(-d.rackHalfX, axle.rackY, z + axle.rackDz), B.set(d.rackHalfX, axle.rackY, z + axle.rackDz), RACK_R)
  }

  /** Place wheel `i`'s links and its axle subframe cradle from its hub. `side` is -1 left, 1 right. */
  set(i: number, side: number, wheel: LinkWheel): void {
    const { x, y, z, restY } = wheel
    if (i < 0 || i >= this.count) return
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(restY) || !Number.isFinite(side)) return
    const pts = omegaWheelLinkPoints(side, wheel)
    const k = i * OMEGA_STEEL_PER_WHEEL
    // 0, 1: Lower wishbone legs (subframe clevises -> lower ball joint).
    this.linkPts(this.steel, k + 0, pts.lowerInFore, pts.lowerOut, ARM_R)
    this.linkPts(this.steel, k + 1, pts.lowerInAft, pts.lowerOut, ARM_R)
    // 2: Lower wishbone shock crossbar (bridges the two lower legs directly under the coilover eye).
    this.linkPts(this.steel, k + 2, pts.shockBarFore, pts.shockBarAft, CROSSBAR_R)
    // 3, 4: Upper wishbone legs (inner well wall -> upper ball joint).
    this.linkPts(this.steel, k + 3, pts.upperInFore, pts.upperOut, UPPER_ARM_R)
    this.linkPts(this.steel, k + 4, pts.upperInAft, pts.upperOut, UPPER_ARM_R)
    // 5: Half-shaft (differential output flange -> knuckle CV centre).
    this.linkPts(this.steel, k + 5, pts.shaftIn, pts.shaftOut, SHAFT_R)
    // 6: Vertical steering knuckle / upright (lower ball joint -> hub -> upper ball joint).
    this.linkPts(this.steel, k + 6, pts.lowerOut, pts.upperOut, UPRIGHT_R)
    // 7: Horizontal hub spindle (knuckle centre -> wheel/track-pod hub).
    this.linkPts(this.steel, k + 7, pts.shaftOut, pts.spindleOut, SPINDLE_R)
    // 8: Steered knuckle arm (rotates with `steer` around kingpin).
    this.linkPts(this.steel, k + 8, pts.steerArmRoot, pts.tieOut, STEER_ARM_R)
    // 9: Steering tie-rod (steering rack output -> steered knuckle arm tip).
    this.linkPts(this.steel, k + 9, pts.rackIn, pts.tieOut, TIE_ROD_R)
    // Coilover: lower wishbone shock crossbar midpoint -> upper shock tower seated inside inner well wall.
    this.linkPts(this.shocks, i, pts.shockFoot, pts.shockTop, SHOCK_R)
    // Subframe cradle for this wheel's axle.
    const axleIndex = Math.min(this.axleCount - 1, i >> 1)
    this.setAxleSubframe(axleIndex, z, pts.axle)
  }

  /** Read back a steel or shock slot's last written transform matrix (for geometric invariant tests). */
  getSteelMatrixAt(slot: number, out: T.Matrix4): void { this.steel.getMatrixAt(slot, out) }
  getShockMatrixAt(wheelIndex: number, out: T.Matrix4): void { this.shocks.getMatrixAt(wheelIndex, out) }

  /** Send this frame's placements to the renderer. */
  commit(): void {
    this.mesh.geometry.attributes.position.needsUpdate = true
    this.mesh.geometry.attributes.normal.needsUpdate = true
  }

  /** Triangles drawn, for the budget. */
  get triangles(): number {
    return this.mesh.geometry.index!.count / 3
  }

  dispose(): void {
    this.object.removeFromParent()
    this.mesh.geometry.dispose()
    this.steel.geometry.dispose()
    this.shocks.geometry.dispose()
    for (const material of this.materials) material.dispose()
    retire(this.object, this.mesh)
  }
}
