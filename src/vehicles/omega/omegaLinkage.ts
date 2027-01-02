/**
 * The Omega's suspension, subframe cradle, shock towers, steering and drive linkages (issues 451, 1269, 2110):
 * what physically joins every wheel or track pod to the body with zero undertray, belly-skid, or cargo-tub clipping.
 *
 * Per axle (bolted solidly up into the undertray belly at chassisSeatY = -0.50 m, with every
 * horizontal beam sitting strictly BELOW both the sculpted hybrid undertray and stock belly plate):
 *   - boxed structural drop-subframe cradle (fore/aft crossmembers spanning -subframeX..+subframeX,
 *     four vertical drop-pillars at x = +/-0.39 m seated squarely into the flat belly, outboard side clevis rails)
 *   - central e-drive / differential housing with vertical hanger column into the chassis belly
 *   - full-width rigid e-drive axle output tube extending to outboard CV flanges at +/-subframeX
 *   - full-width transverse steering rack housing extending to +/-subframeX
 *
 * Per wheel or track pod (articulated every frame from the live hub pose and steering angle, with
 * every articulating lower arm, CV half-shaft, and tie-rod starting at |x| = subframeX = 0.495 m,
 * strictly outboard of the sculpted undertray's 0.460..0.477 m max half-width):
 *   - lower wishbone (two forged legs from the outboard subframe clevises to the lower ball joint)
 *   - lower wishbone shock crossbar (bridging the two lower legs directly under the coilover eye)
 *   - upper wishbone (two legs from the structural upper shock-tower clevises to the upper ball joint)
 *   - vertical steering knuckle / upright joining lower ball joint, hub, and upper ball joint
 *   - horizontal hub spindle plugging cleanly into the wheel/pod hub
 *   - articulating CV half-shaft from the outboard e-drive flange to the knuckle CV centre
 *   - steered knuckle arm and steering tie-rod articulating dynamically with `steer`
 *   - structural triangulated upper shock tower: fore/aft rafters converging from the upper wishbone
 *     clevises to the shock crown, upper clevis bridge bar, inboard shock-tower chassis anchor gusset,
 *     and fore/aft tower support struts (vertical subframe-to-UCA stanchions on the front axle;
 *     inboard outer-tub mounting brackets embedded 10 mm into the 27 mm-thick outer cargo tub wall
 *     on rear axles so zero suspension hardware ever pierces the cargo bay interior or grazes the
 *     cargo tub floor corner)
 *   - coilover strut + machined perches + helical-profile spring from the lower wishbone crossbar
 *     up into the coilover shock tower crown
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
 *   0,1   lower wishbone legs
 *   2     lower wishbone shock crossbar
 *   3,4   upper wishbone legs
 *   5     half-shaft / CV axle
 *   6     vertical steering knuckle / upright
 *   7     horizontal hub spindle
 *   8     steered knuckle arm
 *   9     steering tie-rod
 *   10,11 upper shock-tower A-frame rafters (upper wishbone clevises -> shock tower crown)
 *   12    upper wishbone clevis bridge bar
 *   13    shock-tower inboard chassis anchor gusset
 *   14,15 fore & aft upper-clevis structural supports (front: vertical stanchions down to subframe rail;
 *         rear: horizontal mounting brackets seated into the outer cargo-tub wall)
 */
export const OMEGA_STEEL_PER_WHEEL = 16
/**
 * Per-axle subframe cradle & drive unit steel members:
 *   0     central differential / e-drive housing
 *   1     central differential hanger column into chassis belly
 *   2,3   fore & aft full-width lower subframe crossmembers
 *   4..7  four vertical subframe drop-pillars up into flat belly rails
 *   8,9   left & right longitudinal lower subframe side clevis rails
 *   10    full-width transverse steering rack housing
 *   11    full-width rigid e-drive axle output tube to outboard CV flanges
 */
export const OMEGA_SUBFRAME_PER_AXLE = 12

/** Body-frame structural datums synced to sculpted omega-*.glb undertray & rear cargo tub (#2110). */
export const OMEGA_LINKAGE_DATUMS = {
  /** Height where subframe drop-pillars and diff hanger seat cleanly inside the chassis belly. */
  chassisSeatY: -0.50,
  /** Inner wheel-well wall half-width on fallback stockShell builds (`stockShell.ts well = 0.46`). */
  wellWallX: 0.46,
  /** Vertical subframe drop-pillar half-width (seated squarely inside the undertray's flat belly <= 0.405 m). */
  subframeRailX: 0.39,
  /** Outboard lower subframe clevis, CV flange, and rack-end half-width (strictly outboard of 0.477 m undertray!). */
  subframeX: 0.495,
  /** Front-axle inboard upper wishbone pivot half-width (strictly outboard of 0.463 m front undertray). */
  upperInX: 0.495,
  /** Front-axle upper coilover tower half-width (supported by structural A-frame tower + inner-wall gusset). */
  shockTopX: 0.485,
  /** Central e-drive / differential barrel half-width. */
  diffBarrelHalfX: 0.22,
  /** Outboard CV half-shaft inner flange half-width (matches subframeX so shafts never cross undertray!). */
  diffHalfX: 0.495,
  /** Steering rack inner tie-rod joint half-width (matches subframeX so tie-rods never cross undertray!). */
  rackHalfX: 0.495,
  /** Fore/aft wishbone splay at the chassis/subframe clevises. */
  armSplay: 0.16,
  /** Fore/aft upper wishbone splay (front keeps clear of 48-deg steered tire; rear aligns with clevis rails). */
  frontUpperSplay: 0.145,
  rearUpperSplay: 0.16,
  /** Vertical knuckle ball-joint offsets relative to hub centre. */
  lowerOutDy: -0.11,
  upperOutDy: 0.13,
  /** Fraction along the lower wishbone from subframe to lower ball joint where the coilover lands. */
  shockOnArm: 0.7,
  /** Longitudinal offset of steering rack and knuckle arm from axle centerline (+aft on front, -fore on rear). */
  rackOffset: 0.11,
} as const

/** Rod radii (metres). */
const ARM_R = 0.027
const UPPER_ARM_R = 0.022
const CROSSBAR_R = 0.023
const SHAFT_R = 0.030
const UPRIGHT_R = 0.035
const SPINDLE_R = 0.044
const STEER_ARM_R = 0.020
const TIE_ROD_R = 0.017
const TOWER_POST_R = 0.022
const TOWER_BRIDGE_R = 0.022
const TOWER_TIE_R = 0.025
const SHOCK_R = 0.048
const DIFF_R = 0.050
const DIFF_HANGER_R = 0.064
const AXLE_TUBE_R = 0.031
const CROSSMEMBER_R = 0.028
const PILLAR_R = 0.030
const RAIL_R = 0.026
const RACK_R = 0.022

export interface OmegaUndertraySection {
  readonly halfW: number
  readonly bottomY: number
  readonly bevelX: number
  readonly sideY: number
  readonly topY: number
}

/**
 * Exact sculpted hybrid undertray cross-section at longitudinal station `z` (game frame, -Z forward),
 * matching `src/vehicles/omega/blender/sculptexterior.py: underbody(size)`.
 */
export function omegaUndertrayProfile(z: number, is6x6 = false): OmegaUndertraySection {
  const stretch = is6x6 ? 1.3 : 0
  const stations: readonly (readonly [number, number, number])[] = [
    [-2.12, 0.443, -0.521],
    [-1.49, 0.463, -0.593],
    [-0.67, 0.482, -0.605],
    [0.92, 0.482, -0.605],
    [2.005 + stretch, 0.461, -0.563],
    [2.325 + stretch, 0.428, -0.412],
  ]
  let halfW = stations[0][1], bottomY = stations[0][2]
  if (z >= stations[stations.length - 1][0]) {
    halfW = stations[stations.length - 1][1]
    bottomY = stations[stations.length - 1][2]
  } else if (z > stations[0][0]) {
    for (let i = 0; i < stations.length - 1; i++) {
      const [z0, w0, y0] = stations[i]
      const [z1, w1, y1] = stations[i + 1]
      if (z <= z1) {
        const t = (z - z0) / (z1 - z0)
        halfW = w0 + (w1 - w0) * t
        bottomY = y0 + (y1 - y0) * t
        break
      }
    }
  }
  return {
    halfW,
    bottomY,
    bevelX: halfW - 0.055,
    sideY: bottomY + 0.060,
    topY: bottomY + 0.125,
  }
}

/**
 * Outer lateral wall half-width of Omega's sculpted rear cargo tub (`sculptcabin.py: tub_liner`)
 * at height `y` (game frame). The inner visible cargo wall sits 27 mm further inboard (`outerX - 0.027`).
 */
export function omegaRearTubOuterX(buildId: number, y: number): number {
  const recess = buildId === 1 ? 0.550 : buildId === 2 ? 0.535 : buildId === 3 ? 0.610 : 0.500
  const hasShoulder = buildId === 0 || buildId === 2
  const yStart = hasShoulder ? -0.230 : -0.546
  if (y <= yStart) return recess
  const t = Math.min(1, (y - yStart) / (0.439 - yStart))
  return recess + (0.790 - recess) * t
}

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
  /** Omega configuration id (0 Standard, 1 Behemoth, 2 Tracks, 3 Leviathan 6x6). Defaults to 0. */
  buildId?: number
}

export interface OmegaAxleAnchors {
  readonly chassisSeatY: number
  readonly lowerInY: number
  readonly diffY: number
  readonly rackY: number
  readonly upperInY: number
  readonly upperInX: number
  readonly shockTopY: number
  readonly shockTopX: number
  readonly towerAnchorX: number
  readonly upperSupportX: number
  readonly rackDz: number
}

/**
 * Pure kinematic anchor calculation for one Omega axle at longitudinal station `z`, rest hub
 * height `restY`, and configuration `buildId`.
 *
 * Guarantees:
 * - Every horizontal lower subframe beam, e-drive barrel, axle tube, and steering rack sits
 *   strictly BELOW both the sculpted hybrid undertray (-0.572..-0.594 m) and stock belly plate (-0.619 m).
 * - Every articulating lower arm, half-shaft, and tie-rod begins at |x| = 0.495 m (strictly outboard
 *   of the 0.477 m max undertray half-width).
 * - Front upper arms and shock towers mount on structural A-frame towers tied cleanly down to the
 *   subframe and inward into the front inner wheel-well bulkhead; rear upper arms and shock towers sit
 *   strictly OUTSIDE the rear cargo tub outer wall and bolt 10 mm into its 27 mm-thick outer skin so
 *   zero suspension hardware ever pierces the cargo bay interior.
 */
export function omegaAxleAnchors(z: number, restY: number, buildId = 0): OmegaAxleAnchors {
  const d = OMEGA_LINKAGE_DATUMS
  const front = z < 0
  const lowerInY = Math.min(-0.715, restY - 0.11)
  const diffY = lowerInY + 0.042
  const rackY = lowerInY + 0.055
  const upperInY = front
    ? Math.min(-0.36, Math.max(-0.54, restY + 0.18))
    : Math.min(-0.38, Math.max(-0.54, restY + 0.16))
  const shockTopY = front
    ? Math.min(-0.18, Math.max(-0.34, restY + 0.36))
    : Math.min(-0.22, Math.max(-0.34, restY + 0.34))
  const upperInX = front
    ? d.upperInX
    : Math.max(d.subframeX, omegaRearTubOuterX(buildId, upperInY) + 0.015)
  const shockTopX = front
    ? d.shockTopX
    : Math.max(d.subframeX, omegaRearTubOuterX(buildId, shockTopY) + 0.015)
  // Front tower ties cleanly into the innerBody bulkhead; rear tower pads embed 10 mm into the
  // 27 mm-thick outer cargo-tub skin without ever approaching the inner cargo bay wall.
  const towerAnchorX = front
    ? (buildId === 2 ? 0.25 : 0.16)
    : omegaRearTubOuterX(buildId, shockTopY) - 0.010
  const upperSupportX = front
    ? d.subframeX
    : omegaRearTubOuterX(buildId, upperInY) - 0.010
  const rackDz = front ? d.rackOffset : -d.rackOffset
  return {
    chassisSeatY: d.chassisSeatY,
    lowerInY,
    diffY,
    rackY,
    upperInY,
    upperInX,
    shockTopY,
    shockTopX,
    towerAnchorX,
    upperSupportX,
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
  readonly upperSupportFore: readonly [number, number, number]
  readonly upperSupportAft: readonly [number, number, number]
  readonly towerAnchor: readonly [number, number, number]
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
  const buildId = Number.isFinite(wheel.buildId) ? wheel.buildId! : 0
  const d = OMEGA_LINKAGE_DATUMS
  const front = z < 0
  const axle = omegaAxleAnchors(z, restY, buildId)
  // Keep kingpin strictly outboard of both subframe and upper tower clevises even on pathological test inputs.
  const rawKx = x - s * knuckleIn
  const minKx = Math.max(d.subframeX, axle.upperInX) + 0.08
  const kx = s * Math.max(Math.abs(rawKx), minKx)
  const lowerOutY = y + d.lowerOutDy
  const upperOutY = y + d.upperOutDy
  const lInX = s * d.subframeX
  const uInX = s * axle.upperInX
  const upperSplay = front ? d.frontUpperSplay : d.rearUpperSplay
  const lowerInFore: [number, number, number] = [lInX, axle.lowerInY, z - d.armSplay]
  const lowerInAft: [number, number, number] = [lInX, axle.lowerInY, z + d.armSplay]
  const lowerOut: [number, number, number] = [kx, lowerOutY, z]
  const upperInFore: [number, number, number] = [uInX, axle.upperInY, z - upperSplay]
  const upperInAft: [number, number, number] = [uInX, axle.upperInY, z + upperSplay]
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
  const shockTop: [number, number, number] = [s * axle.shockTopX, axle.shockTopY, z]
  // Front upper clevises sit atop vertical stanchions rising from the subframe side rail;
  // rear upper clevises bolt horizontally into the outer cargo tub wall.
  const supportY = front ? axle.lowerInY : axle.upperInY
  const upperSupportFore: [number, number, number] = [s * axle.upperSupportX, supportY, z - upperSplay]
  const upperSupportAft: [number, number, number] = [s * axle.upperSupportX, supportY, z + upperSplay]
  const towerAnchor: [number, number, number] = [s * axle.towerAnchorX, axle.shockTopY, z]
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
    upperSupportFore, upperSupportAft, towerAnchor,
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
    const steel = craftMaterial('frame', 0x2b2e33, { roughness: 0.45, metalness: 0.78 }); steel.name = 'linkage-steel'
    const coil = craftMaterial('chrome', OMEGA_COLOURS.steel, { roughness: 0.28, metalness: 0.92 }); coil.name = 'linkage-coil'
    // Crisp 8-sided forged link along +Y from 0 to 1: every link is stretched between its two exact endpoints.
    // Built as a plain DynamicMeshBatch so it shares the non-instanced showroom PBR pipeline (#151).
    const rod = new T.CylinderGeometry(1, 1, 1, 8, 1, false).translate(0, 0.5, 0)
    const totalSteelSlots = count * OMEGA_STEEL_PER_WHEEL + this.axleCount * OMEGA_SUBFRAME_PER_AXLE
    this.steel = new DynamicMeshBatch(rod, steel, totalSteelSlots)
    rod.dispose()
    // Coilover strut: lower chrome piston rod, upper damper reservoir body, machined top/bottom spring perches,
    // and 7 closed helical-style spring ridges seating cleanly around the damper body.
    const piston = new T.CylinderGeometry(0.36, 0.36, 0.45, 8, 1, false).translate(0, 0.225, 0)
    const body = new T.CylinderGeometry(0.58, 0.58, 0.62, 8, 1, false).translate(0, 0.69, 0)
    const lowerPerch = new T.CylinderGeometry(1.06, 0.85, 0.055, 8, 1, false).translate(0, 0.16, 0)
    const upperPerch = new T.CylinderGeometry(0.95, 1.08, 0.055, 8, 1, false).translate(0, 0.92, 0)
    const spring: T.BufferGeometry[] = [piston, body, lowerPerch, upperPerch]
    const pitch = 0.102, halfWidth = 0.040
    for (let k = 0; k < 7; k++) {
      const y = 0.235 + k * pitch
      spring.push(new T.LatheGeometry([
        new T.Vector2(0.58, y - halfWidth),
        new T.Vector2(1.16, y),
        new T.Vector2(0.58, y + halfWidth),
      ], 8))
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

  /** Place the structural subframe cradle, central e-drive, axle tubes, and steering rack for axle `axleIndex`. */
  private setAxleSubframe(axleIndex: number, z: number, axle: OmegaAxleAnchors): void {
    const base = this.count * OMEGA_STEEL_PER_WHEEL + axleIndex * OMEGA_SUBFRAME_PER_AXLE
    const d = OMEGA_LINKAGE_DATUMS
    const sx = d.subframeX
    const rx = d.subframeRailX
    const splay = d.armSplay
    // 0: Central e-drive / differential housing barrel (strictly below undertray floor!).
    this.link(this.steel, base + 0, A.set(-d.diffBarrelHalfX, axle.diffY, z), B.set(d.diffBarrelHalfX, axle.diffY, z), DIFF_R)
    // 1: Central differential hanger column bolted straight up into the flat chassis belly.
    this.link(this.steel, base + 1, A.set(0, axle.diffY, z), B.set(0, axle.chassisSeatY, z), DIFF_HANGER_R)
    // 2, 3: Fore and aft full-width lower subframe crossmembers joining left and right outboard lower arm clevises.
    this.link(this.steel, base + 2, A.set(-sx, axle.lowerInY, z - splay), B.set(sx, axle.lowerInY, z - splay), CROSSMEMBER_R)
    this.link(this.steel, base + 3, A.set(-sx, axle.lowerInY, z + splay), B.set(sx, axle.lowerInY, z + splay), CROSSMEMBER_R)
    // 4..7: Four vertical subframe drop-pillars at x = +/-0.39 m bolting square up into the flat belly rails.
    this.link(this.steel, base + 4, A.set(-rx, axle.lowerInY, z - splay), B.set(-rx, axle.chassisSeatY, z - splay), PILLAR_R)
    this.link(this.steel, base + 5, A.set(-rx, axle.lowerInY, z + splay), B.set(-rx, axle.chassisSeatY, z + splay), PILLAR_R)
    this.link(this.steel, base + 6, A.set(rx, axle.lowerInY, z - splay), B.set(rx, axle.chassisSeatY, z - splay), PILLAR_R)
    this.link(this.steel, base + 7, A.set(rx, axle.lowerInY, z + splay), B.set(rx, axle.chassisSeatY, z + splay), PILLAR_R)
    // 8, 9: Left and right longitudinal lower subframe side clevis rails closing the outboard cradle boxes.
    this.link(this.steel, base + 8, A.set(-sx, axle.lowerInY, z - splay), B.set(-sx, axle.lowerInY, z + splay), RAIL_R)
    this.link(this.steel, base + 9, A.set(sx, axle.lowerInY, z - splay), B.set(sx, axle.lowerInY, z + splay), RAIL_R)
    // 10: Full-width transverse steering rack housing extending cleanly to outboard tie-rod joints (+/-subframeX).
    this.link(this.steel, base + 10, A.set(-d.rackHalfX, axle.rackY, z + axle.rackDz), B.set(d.rackHalfX, axle.rackY, z + axle.rackDz), RACK_R)
    // 11: Full-width rigid e-drive axle output tube carrying torque out to the outboard CV flanges (+/-subframeX).
    this.link(this.steel, base + 11, A.set(-d.diffHalfX, axle.diffY, z), B.set(d.diffHalfX, axle.diffY, z), AXLE_TUBE_R)
  }

  /** Place wheel `i`'s links, upper shock tower, and its axle subframe cradle from its hub. `side` is -1 left, 1 right. */
  set(i: number, side: number, wheel: LinkWheel): void {
    const { x, y, z, restY } = wheel
    if (i < 0 || i >= this.count) return
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(restY) || !Number.isFinite(side)) return
    const pts = omegaWheelLinkPoints(side, wheel)
    const k = i * OMEGA_STEEL_PER_WHEEL
    // 0, 1: Lower wishbone legs (outboard subframe clevises -> lower ball joint).
    this.linkPts(this.steel, k + 0, pts.lowerInFore, pts.lowerOut, ARM_R)
    this.linkPts(this.steel, k + 1, pts.lowerInAft, pts.lowerOut, ARM_R)
    // 2: Lower wishbone shock crossbar (bridges the two lower legs directly under the coilover eye).
    this.linkPts(this.steel, k + 2, pts.shockBarFore, pts.shockBarAft, CROSSBAR_R)
    // 3, 4: Upper wishbone legs (structural upper tower clevises -> upper ball joint).
    this.linkPts(this.steel, k + 3, pts.upperInFore, pts.upperOut, UPPER_ARM_R)
    this.linkPts(this.steel, k + 4, pts.upperInAft, pts.upperOut, UPPER_ARM_R)
    // 5: Articulating CV half-shaft (outboard e-drive CV flange -> knuckle CV centre).
    this.linkPts(this.steel, k + 5, pts.shaftIn, pts.shaftOut, SHAFT_R)
    // 6: Vertical steering knuckle / upright (lower ball joint -> hub -> upper ball joint).
    this.linkPts(this.steel, k + 6, pts.lowerOut, pts.upperOut, UPRIGHT_R)
    // 7: Horizontal hub spindle (knuckle centre -> wheel/track-pod hub).
    this.linkPts(this.steel, k + 7, pts.shaftOut, pts.spindleOut, SPINDLE_R)
    // 8: Steered knuckle arm (rotates with `steer` around kingpin).
    this.linkPts(this.steel, k + 8, pts.steerArmRoot, pts.tieOut, STEER_ARM_R)
    // 9: Steering tie-rod (outboard steering rack joint -> steered knuckle arm tip).
    this.linkPts(this.steel, k + 9, pts.rackIn, pts.tieOut, TIE_ROD_R)
    // 10, 11: Triangulated upper shock-tower A-frame rafters converging from upper clevises to shock crown.
    this.linkPts(this.steel, k + 10, pts.upperInFore, pts.shockTop, TOWER_POST_R)
    this.linkPts(this.steel, k + 11, pts.upperInAft, pts.shockTop, TOWER_POST_R)
    // 12: Upper wishbone clevis bridge bar connecting fore and aft upper arm mounts cleanly to the tower.
    this.linkPts(this.steel, k + 12, pts.upperInFore, pts.upperInAft, TOWER_BRIDGE_R)
    // 13: Inboard shock-tower chassis anchor gusset bolted into the front inner well wall or rear tub outer skin.
    this.linkPts(this.steel, k + 13, pts.shockTop, pts.towerAnchor, TOWER_TIE_R)
    // 14, 15: Fore & aft upper-clevis structural supports (front: stanchions to subframe rail; rear: outer-tub brackets).
    this.linkPts(this.steel, k + 14, pts.upperSupportFore, pts.upperInFore, TOWER_POST_R)
    this.linkPts(this.steel, k + 15, pts.upperSupportAft, pts.upperInAft, TOWER_POST_R)
    // Coilover: lower wishbone shock crossbar midpoint -> structural upper shock tower crown.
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
