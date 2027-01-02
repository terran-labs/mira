/**
 * Authentic Tesla Cybertruck suspension, cast-aluminum Gigacasting subframe cradle,
 * Electric Drive Modules (EDM), adaptive air-spring struts, steer-by-wire rack & rear-wheel-
 * steering actuator (issues 450, 1269, 2097).
 *
 * All articulated suspension, subframe, steering, and drivetrain hardware packs into ONE single
 * `cyber-linkages:packed` DynamicMeshBatch draw call sharing the non-instanced showroom PBR
 * `shared-plain-palette` pipeline (ZERO extra pipelines, reducing Cyber LOD0 draws from 10 to 7):
 *   - Front axle: sculpted forged-aluminum I-beam double wishbones (lower & upper), machined
 *     cast-aluminum steering knuckle upright + inboard vented rotor hub, low-mounted
 *     electromechanical steer-by-wire rack with ribbed rubber dust boots & forged tie-rods.
 *   - Rear axle(s): signature broad cast-aluminum lower H-arm (twin-bushing side rails +
 *     sculpted pocket-ribbed central H-arm truss & air-strut cradle), forged upper camber links,
 *     central electromechanical rear-wheel-steering (RWS) actuator cylinder with ribbed dust boots
 *     & articulated rear toe-links.
 *   - Drivetrain & Gigacasting cradles: ribbed cast-aluminum Electric Drive Modules (EDM) with
 *     cooling fins & dark inverter penthouse, thick CV half-shafts with multi-ribbed black rubber
 *     bellows boots at both inboard and outboard joints, and cast-aluminum Gigacasting subframe
 *     crossmembers, side cradles, and drop-pillars bolted cleanly into the chassis belly.
 *   - Adaptive Air-Spring Struts (Standard, Tracks, Leviathan): stout matte-black cylindrical
 *     rubber rolling-lobe air bellows capped by anodized aluminum canisters over polished chrome
 *     damper shafts (Behemoth retains heavy-duty trophy-truck remote-reservoir coilovers while
 *     sharing true Cyber underbody, H-arm, Gigacasting, EDM, CV bellows & steering architecture).
 *
 * Frame: body frame (+X right, +Y up, -Z forward), metres.
 */
import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import { DynamicMeshBatch } from '../skins/dynamicBatch'
import { mergedMaterial } from '../skins/mergeStatic'
import { setRole } from '../skins/showroom'
import type { WheelSpec } from '../MiraBuggy'
import {
  LINK_SURFACE,
  buildAdaptiveAirBellows,
  buildAdaptiveAirStrutDamper,
  buildBajaBracket,
  buildBajaCoilSpring,
  buildBajaDamper,
  buildCastKnuckleUpright,
  buildCvHalfShaft,
  buildEdmHanger,
  buildElectricDriveModule,
  buildForgedControlArm,
  buildForgedTieRod,
  buildFrontSteerByWireRack,
  buildFrontStrutBridge,
  buildGigacastingBeam,
  buildHubSpindle,
  buildRearHArmLeg,
  buildRearHArmWeb,
  buildRearSteerActuator,
  buildSteerKnuckleArm,
  buildUpperControlArm,
} from './cyberLinkageShapes'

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
  /** Long-travel trophy-truck reservoir coilover hardware on the mounted Behemoth. */
  readonly bajaHardware?: boolean
  /** Omit inboard wheel brake rotor disc on tracked builds. */
  readonly isTracks?: boolean
}

export interface CyberLinkageMaterials {
  readonly arm: T.Material
  readonly shock: T.Material
  readonly spring: T.Material
  readonly shaft: T.Material
  /** Optional authentic multi-material palette supplied by CyberSkin. */
  readonly castAlum?: T.MeshStandardMaterial
  readonly forgedAlum?: T.MeshStandardMaterial
  readonly elastomer?: T.MeshStandardMaterial
  readonly steelDark?: T.MeshStandardMaterial
  readonly damperChrome?: T.MeshStandardMaterial
}

/**
 * Per-wheel structural arm slots (indexed via `getArmMatrixAt`):
 *   0,1 lower wishbone / rear H-arm legs
 *   2   front lower wishbone air-strut bridge / rear sculpted cast-aluminum H-arm central web
 *   3,4 upper forged wishbone / camber link legs
 *   5   vertical cast-aluminum steering knuckle / upright
 *   6   steered knuckle arm
 */
export const CYBER_ARMS_PER_WHEEL = 7
/**
 * Per-axle Gigacasting subframe cradle slots (indexed via `getArmMatrixAt`):
 *   0,1 fore & aft transverse cast-aluminum subframe crossmembers
 *   2..5 four vertical cast-aluminum Gigacasting drop-pillars bolted up into chassis belly
 *   6,7 left & right longitudinal cast-aluminum subframe side cradles
 */
export const CYBER_SUBFRAME_ARMS_PER_AXLE = 8
/**
 * Per-wheel drivetrain & steering slots (indexed via `getShaftMatrixAt`):
 *   0 thick CV half-shaft with dual ribbed elastomer bellows boots
 *   1 horizontal wheel-bearing hub spindle (+ inboard brake rotor silhouette on wheeled builds)
 *   2 forged steering tie-rod / rear toe-link
 */
export const CYBER_SHAFTS_PER_WHEEL = 3
/**
 * Per-axle EDM & steering actuator slots (indexed via `getShaftMatrixAt`):
 *   0 ribbed cast-aluminum Electric Drive Module (EDM) with cooling fins & inverter penthouse
 *   1 cast-aluminum EDM upper hanger column bolted up into chassis belly
 *   2 front electromechanical steer-by-wire rack OR rear-wheel-steering (RWS) actuator
 */
export const CYBER_SUBFRAME_SHAFTS_PER_AXLE = 3

const ARM_SPLAY = 0.17
const LOWER_OUT_DY = -0.11
const UPPER_OUT_DY = 0.13
const SHOCK_ON_ARM = 0.7
const RACK_OFFSET = 0.11
const UP = new T.Vector3(0, 1, 0)
const WORLD_Z = new T.Vector3(0, 0, 1)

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
 * Seats every inboard mount inside the wheel well and bolts each lowered Gigacasting cradle
 * straight up into `chassisSeatY` inside the belly pan.
 */
export function cyberAxleAnchors(frame: LinkageFrame, z: number, restOverride?: number): CyberAxleAnchors {
  const bellyY = frame.bellyY ?? -0.23
  const archTopY = frame.archTopY ?? 0.40
  const rest = restOverride !== undefined && Number.isFinite(restOverride) ? restOverride : frame.restHubY - frame.ground
  const wallX = Math.max(0.32, frame.wall - (frame.bajaHardware ? 0.08 : 0.02))
  const chassisSeatY = bellyY + 0.05
  // Seat every inboard subframe pivot cleanly below the recessed axle-bay ceiling (`bellyY`)
  // so lower wishbones, rear H-arms, EDMs, and steering racks/RWS actuators never slice through
  // the belly pan or skid plates at full compression, ride height, full droop, or full steer lock.
  const lowerInY = Math.min(bellyY - 0.055, rest + (frame.bajaHardware ? 0.055 : -0.08))
  const diffY = Math.min(bellyY - 0.015, rest + 0.01)
  const rackY = Math.min(bellyY - 0.020, lowerInY + 0.055)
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

interface SlotRef {
  readonly batch: DynamicMeshBatch
  readonly slot: number
}

export class CyberLinkages {
  readonly object = new T.Group()
  readonly axleCount: number
  readonly mesh: T.Mesh<T.BufferGeometry, T.Material>
  readonly isAirSuspension: boolean

  private readonly batches: DynamicMeshBatch[] = []
  private readonly armSlots: SlotRef[] = []
  private readonly shaftSlots: SlotRef[] = []
  private readonly shockBatch: DynamicMeshBatch
  private readonly springBatch: DynamicMeshBatch
  private readonly bajaBracketBatch: DynamicMeshBatch | null
  private readonly ownedMaterials: T.Material[] = []
  private readonly mergedMat: T.Material
  private readonly packedPos: T.BufferAttribute
  private readonly packedNor: T.BufferAttribute

  // Scratch vectors / matrices (zero per-frame heap allocations).
  private readonly m = new T.Matrix4()
  private readonly q = new T.Quaternion()
  private readonly a = new T.Vector3()
  private readonly b = new T.Vector3()
  private readonly c = new T.Vector3()
  private readonly e = new T.Vector3()
  private readonly d = new T.Vector3()
  private readonly s = new T.Vector3()
  private readonly bx = new T.Vector3()
  private readonly by = new T.Vector3()
  private readonly bz = new T.Vector3()
  private restOverride: number | undefined

  constructor(
    private readonly layout: readonly WheelSpec[],
    private readonly frame: LinkageFrame,
    mats: CyberLinkageMaterials,
  ) {
    this.object.name = 'cyber-linkages'
    const n = layout.length
    this.axleCount = Math.max(1, Math.ceil(n / 2))
    const baja = !!frame.bajaHardware
    this.isAirSuspension = !baja

    // Build 6-slot procedural material palette (cast aluminum, forged aluminum, rubber elastomer,
    // dark chromoly steel, polished chrome damper/rotor, Behemoth accent spring).
    const ownMat = (m: T.MeshStandardMaterial) => { this.ownedMaterials.push(m); return m }
    const asStd = (m: T.Material, fallbackColor: number, r: number, met: number, name: string) =>
      m instanceof T.MeshStandardMaterial ? m : ownMat(setRole(new T.MeshStandardMaterial({ color: fallbackColor, roughness: r, metalness: met, name }), 'trim'))

    const castAlum = mats.castAlum ?? ownMat(setRole(new T.MeshStandardMaterial({ color: 0xb4bcc4, roughness: 0.44, metalness: 0.82, name: 'cyber-cast-alum' }), 'trim'))
    const forgedAlum = mats.forgedAlum ?? ownMat(setRole(new T.MeshStandardMaterial({ color: 0xd0d6dc, roughness: 0.28, metalness: 0.88, name: 'cyber-forged-alum' }), 'trim'))
    const elastomer = mats.elastomer ?? ownMat(setRole(new T.MeshStandardMaterial({ color: 0x16181c, roughness: 0.88, metalness: 0.04, name: 'cyber-elastomer' }), 'trim'))
    const steelDark = mats.steelDark ?? ownMat(setRole(new T.MeshStandardMaterial({ color: 0x262a30, roughness: 0.42, metalness: 0.78, name: 'cyber-steel-dark' }), 'trim'))
    const damperChrome = mats.damperChrome ?? asStd(mats.shock, 0xdce2e8, 0.16, 0.95, 'cyber-damper-chrome')
    const accentSpring = asStd(mats.spring, 0xb81a18, 0.34, 0.38, 'cyber-accent-spring')

    const palette: T.MeshStandardMaterial[] = new Array(6)
    palette[LINK_SURFACE.castAlum] = castAlum
    palette[LINK_SURFACE.forgedAlum] = forgedAlum
    palette[LINK_SURFACE.elastomer] = elastomer
    palette[LINK_SURFACE.steelDark] = steelDark
    palette[LINK_SURFACE.damperChrome] = damperChrome
    palette[LINK_SURFACE.accent] = accentSpring
    this.mergedMat = mergedMaterial(palette)

    const addBatch = (geo: T.BufferGeometry, count: number): DynamicMeshBatch => {
      const batch = new DynamicMeshBatch(geo, this.mergedMat, count)
      geo.dispose()
      this.batches.push(batch)
      return batch
    }

    // Count front vs rear wheels so each axle family gets its authentic Cybertruck hardware.
    const frontIndices: number[] = []
    const rearIndices: number[] = []
    for (let i = 0; i < n; i++) {
      if (layout[i].front) frontIndices.push(i)
      else rearIndices.push(i)
    }
    const frontCount = Math.max(1, frontIndices.length)
    const rearCount = Math.max(1, rearIndices.length)

    // Bespoke sculpted per-component DynamicMeshBatches.
    const frontLowerBatch = addBatch(buildForgedControlArm(LINK_SURFACE.forgedAlum), frontCount * 2)
    const rearHArmLegBatch = addBatch(buildRearHArmLeg(), rearCount * 2)
    const frontBridgeBatch = addBatch(buildFrontStrutBridge(LINK_SURFACE.forgedAlum), frontCount)
    const rearHArmWebBatch = addBatch(buildRearHArmWeb(), rearCount)
    const upperArmBatch = addBatch(buildUpperControlArm(LINK_SURFACE.forgedAlum), n * 2)
    const knuckleBatch = addBatch(buildCastKnuckleUpright(), n)
    const steerArmBatch = addBatch(buildSteerKnuckleArm(), n)
    const subframeBatch = addBatch(buildGigacastingBeam(), this.axleCount * CYBER_SUBFRAME_ARMS_PER_AXLE)

    const cvShaftBatch = addBatch(buildCvHalfShaft(), n)
    const spindleBatch = addBatch(buildHubSpindle(!frame.isTracks), n)
    const tieRodBatch = addBatch(buildForgedTieRod(), n)
    const edmBatch = addBatch(buildElectricDriveModule(), this.axleCount)
    const edmHangerBatch = addBatch(buildEdmHanger(), this.axleCount)
    const frontRackBatch = addBatch(buildFrontSteerByWireRack(), 1)
    const rearActuatorBatch = this.axleCount > 1 ? addBatch(buildRearSteerActuator(), this.axleCount - 1) : null

    this.shockBatch = addBatch(baja ? buildBajaDamper() : buildAdaptiveAirStrutDamper(), baja ? n * 2 : n)
    this.springBatch = addBatch(baja ? buildBajaCoilSpring() : buildAdaptiveAirBellows(), n)
    this.bajaBracketBatch = baja ? addBatch(buildBajaBracket(), n * 2) : null

    // Map public `getArmMatrixAt` slots (wheel 0..6, then axle subframe 0..7) to owning batches.
    let fCursor = 0, rCursor = 0
    for (let i = 0; i < n; i++) {
      if (layout[i].front) {
        const fi = fCursor++
        this.armSlots.push(
          { batch: frontLowerBatch, slot: fi * 2 + 0 },
          { batch: frontLowerBatch, slot: fi * 2 + 1 },
          { batch: frontBridgeBatch, slot: fi },
        )
      } else {
        const ri = rCursor++
        this.armSlots.push(
          { batch: rearHArmLegBatch, slot: ri * 2 + 0 },
          { batch: rearHArmLegBatch, slot: ri * 2 + 1 },
          { batch: rearHArmWebBatch, slot: ri },
        )
      }
      this.armSlots.push(
        { batch: upperArmBatch, slot: i * 2 + 0 },
        { batch: upperArmBatch, slot: i * 2 + 1 },
        { batch: knuckleBatch, slot: i },
        { batch: steerArmBatch, slot: i },
      )
    }
    for (let a = 0; a < this.axleCount; a++) {
      for (let s = 0; s < CYBER_SUBFRAME_ARMS_PER_AXLE; s++) {
        this.armSlots.push({ batch: subframeBatch, slot: a * CYBER_SUBFRAME_ARMS_PER_AXLE + s })
      }
    }

    // Map public `getShaftMatrixAt` slots (wheel 0..2, then axle subframe 0..2) to owning batches.
    for (let i = 0; i < n; i++) {
      this.shaftSlots.push(
        { batch: cvShaftBatch, slot: i },
        { batch: spindleBatch, slot: i },
        { batch: tieRodBatch, slot: i },
      )
    }
    for (let a = 0; a < this.axleCount; a++) {
      const rackBatch = a === 0 || !rearActuatorBatch ? frontRackBatch : rearActuatorBatch
      const rackSlot = a === 0 || !rearActuatorBatch ? 0 : a - 1
      this.shaftSlots.push(
        { batch: edmBatch, slot: a },
        { batch: edmHangerBatch, slot: a },
        { batch: rackBatch, slot: rackSlot },
      )
    }

    // Merge all DynamicMeshBatch geometries into ONE single GPU buffer & ONE draw call (like OmegaLinkage).
    const ranges = this.batches.map(b => b.geometry)
    const packedGeo = mergeGeometries(ranges, false)
    if (!packedGeo) throw new Error('Failed to merge CyberLinkages packed batch geometry')
    this.packedPos = packedGeo.getAttribute('position') as T.BufferAttribute
    this.packedNor = packedGeo.getAttribute('normal') as T.BufferAttribute
    this.packedPos.setUsage(T.StreamDrawUsage)
    this.packedNor.setUsage(T.StreamDrawUsage)

    for (const name of ['position', 'normal'] as const) {
      const target = packedGeo.getAttribute(name) as T.BufferAttribute
      let offset = 0
      for (const range of ranges) {
        const attr = range.getAttribute(name) as T.BufferAttribute
        const end = offset + attr.array.length
        attr.array = (target.array as Float32Array).subarray(offset, end)
        offset = end
      }
    }
    packedGeo.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 6.0)

    this.mesh = new T.Mesh(packedGeo, this.mergedMat)
    this.mesh.name = 'cyber-linkages:packed'
    this.mesh.castShadow = false
    this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false
    this.object.add(this.mesh)

    const hubZ = frame.hubZ ?? 1.85
    for (let i = 0; i < n; i++) {
      this.setWheel(i, this.a.set(layout[i].side * (frame.wall + 0.36), frame.restHubY - frame.ground, -hubZ * layout[i].axle), 0)
    }
  }

  /** Update live body-frame rest hub height when `cyber.suspensionLift` changes. */
  setRestY(restY: number): void {
    if (Number.isFinite(restY)) this.restOverride = restY
  }

  /** Total triangle count across the entire packed suspension draw. */
  triangleCount(): number {
    const g = this.mesh.geometry
    return Math.round((g.index ? g.index.count : g.attributes.position.count) / 3)
  }

  /** Stretch a template from `a` to `b` with cross-section `(w, h)` along local `(X, Z)`. */
  private place(batch: DynamicMeshBatch, index: number, a: T.Vector3, b: T.Vector3, w: number, h = w): void {
    const d = this.d.subVectors(b, a)
    const len = d.length()
    if (len < 1e-5) {
      this.m.makeScale(0, 0, 0)
      batch.setMatrixAt(index, this.m, false)
      return
    }
    d.multiplyScalar(1 / len)
    this.q.setFromUnitVectors(UP, d)
    this.m.compose(a, this.q, this.s.set(w, len, h))
    batch.setMatrixAt(index, this.m, false)
  }

  /**
   * Stretch a template from `a` to `b` with deterministic right-handed basis:
   *   local +Y = `b - a` (exact endpoint match),
   *   local +Z aligned as closely as possible to `upRef`,
   *   local +X = `localY × localZ` (right-handed, det > 0).
   */
  private placeOriented(
    batch: DynamicMeshBatch,
    index: number,
    a: T.Vector3,
    b: T.Vector3,
    upRef: T.Vector3,
    w: number,
    h = w,
  ): void {
    const by = this.by.subVectors(b, a)
    const len = by.length()
    if (len < 1e-5) {
      this.m.makeScale(0, 0, 0)
      batch.setMatrixAt(index, this.m, false)
      return
    }
    const yDir = this.d.copy(by).multiplyScalar(1 / len)
    const bx = this.bx.crossVectors(yDir, upRef)
    if (bx.lengthSq() < 1e-6) bx.crossVectors(yDir, WORLD_Z)
    bx.normalize()
    const bz = this.bz.crossVectors(bx, yDir).normalize()
    bx.multiplyScalar(w)
    bz.multiplyScalar(h)
    this.m.makeBasis(bx, by, bz)
    this.m.setPosition(a)
    batch.setMatrixAt(index, this.m, false)
  }

  private placeArm(slot: number, a: readonly [number, number, number], b: readonly [number, number, number], w: number, h = w, upRef?: T.Vector3): void {
    const ref = this.armSlots[slot]
    this.a.set(a[0], a[1], a[2])
    this.b.set(b[0], b[1], b[2])
    if (upRef) this.placeOriented(ref.batch, ref.slot, this.a, this.b, upRef, w, h)
    else this.place(ref.batch, ref.slot, this.a, this.b, w, h)
  }

  private placeShaft(slot: number, a: readonly [number, number, number], b: readonly [number, number, number], w: number, h = w, upRef?: T.Vector3): void {
    const ref = this.shaftSlots[slot]
    this.a.set(a[0], a[1], a[2])
    this.b.set(b[0], b[1], b[2])
    if (upRef) this.placeOriented(ref.batch, ref.slot, this.a, this.b, upRef, w, h)
    else this.place(ref.batch, ref.slot, this.a, this.b, w, h)
  }

  /** Flush any dirty vertex/normal writes to the single packed BufferGeometry. */
  private commit(): void {
    this.packedPos.needsUpdate = true
    this.packedNor.needsUpdate = true
  }

  /** Place the per-axle cast-aluminum Gigacasting subframe cradle, ribbed EDM, and front rack / rear RWS actuator. */
  private setAxleSubframe(axleIndex: number, z: number, axle: CyberAxleAnchors): void {
    const aBase = this.layout.length * CYBER_ARMS_PER_WHEEL + axleIndex * CYBER_SUBFRAME_ARMS_PER_AXLE
    const wx = axle.wallX
    // 0, 1: Fore and aft transverse cast-aluminum Gigacasting subframe crossmembers.
    this.placeArm(aBase + 0, [-wx, axle.lowerInY, z - ARM_SPLAY], [wx, axle.lowerInY, z - ARM_SPLAY], 0.072, 0.068, UP)
    this.placeArm(aBase + 1, [-wx, axle.lowerInY, z + ARM_SPLAY], [wx, axle.lowerInY, z + ARM_SPLAY], 0.072, 0.068, UP)
    // 2..5: Four vertical cast-aluminum Gigacasting drop-pillars bolted cleanly up into chassis belly.
    this.placeArm(aBase + 2, [-wx, axle.lowerInY, z - ARM_SPLAY], [-wx, axle.chassisSeatY, z - ARM_SPLAY], 0.068, 0.068, WORLD_Z)
    this.placeArm(aBase + 3, [-wx, axle.lowerInY, z + ARM_SPLAY], [-wx, axle.chassisSeatY, z + ARM_SPLAY], 0.068, 0.068, WORLD_Z)
    this.placeArm(aBase + 4, [wx, axle.lowerInY, z - ARM_SPLAY], [wx, axle.chassisSeatY, z - ARM_SPLAY], 0.068, 0.068, WORLD_Z)
    this.placeArm(aBase + 5, [wx, axle.lowerInY, z + ARM_SPLAY], [wx, axle.chassisSeatY, z + ARM_SPLAY], 0.068, 0.068, WORLD_Z)
    // 6, 7: Left and right longitudinal cast-aluminum subframe side cradles.
    this.placeArm(aBase + 6, [-wx, axle.lowerInY, z - ARM_SPLAY], [-wx, axle.lowerInY, z + ARM_SPLAY], 0.062, 0.064, UP)
    this.placeArm(aBase + 7, [wx, axle.lowerInY, z - ARM_SPLAY], [wx, axle.lowerInY, z + ARM_SPLAY], 0.062, 0.064, UP)

    const sBase = this.layout.length * CYBER_SHAFTS_PER_WHEEL + axleIndex * CYBER_SUBFRAME_SHAFTS_PER_AXLE
    // 0: Central ribbed cast-aluminum Electric Drive Module (EDM) with top inverter penthouse (+Z -> UP).
    this.placeShaft(sBase + 0, [-axle.diffHalfX, axle.diffY, z], [axle.diffHalfX, axle.diffY, z], 0.104, 0.104, UP)
    // 1: Central cast-aluminum EDM upper hanger bolted solidly up into chassis belly.
    this.placeShaft(sBase + 1, [0, axle.diffY, z], [0, axle.chassisSeatY, z], 0.078, 0.078, WORLD_Z)
    // 2: Front electromechanical steer-by-wire rack (axle 0) OR rear-wheel-steering actuator (axle > 0).
    this.placeShaft(
      sBase + 2,
      [-axle.rackHalfX, axle.rackY, z + axle.rackDz],
      [axle.rackHalfX, axle.rackY, z + axle.rackDz],
      axleIndex === 0 ? 0.028 : 0.032,
      axleIndex === 0 ? 0.028 : 0.032,
      UP,
    )
  }

  /** Re-pose wheel `index`'s authentic suspension linkage and its axle Gigacasting subframe cradle. */
  setWheel(index: number, hub: T.Vector3, steer: number): void {
    const w = this.layout[index]
    if (!w || !Number.isFinite(hub.x) || !Number.isFinite(hub.y) || !Number.isFinite(hub.z) || !Number.isFinite(steer)) return
    const pts = cyberWheelLinkPoints(this.frame, w.side, hub, steer, this.restOverride)
    const k = index * CYBER_ARMS_PER_WHEEL
    const baja = !!this.frame.bajaHardware

    if (w.front) {
      // Front Forged Aluminum Double Wishbone (tapered I-beam lower A-arms + forged strut bridge).
      this.placeArm(k + 0, pts.lowerInFore, pts.lowerOut, baja ? 0.088 : 0.068, baja ? 0.062 : 0.044, UP)
      this.placeArm(k + 1, pts.lowerInAft, pts.lowerOut, baja ? 0.088 : 0.068, baja ? 0.062 : 0.044, UP)
      this.placeArm(k + 2, pts.shockBarFore, pts.shockBarAft, 0.056, 0.038, UP)
    } else {
      // Rear Signature Cast-Aluminum Lower H-Arm: heavy twin-bushing rails + broad sculpted H-arm central web!
      this.placeArm(k + 0, pts.lowerInFore, pts.lowerOut, baja ? 0.092 : 0.076, baja ? 0.064 : 0.052, UP)
      this.placeArm(k + 1, pts.lowerInAft, pts.lowerOut, baja ? 0.092 : 0.076, baja ? 0.064 : 0.052, UP)
      // Orient the H-arm central cast web coplanar with the pivoting lower H-arm triangle!
      const ref = this.armSlots[k + 2]
      this.a.set(pts.shockBarFore[0], pts.shockBarFore[1], pts.shockBarFore[2])
      this.b.set(pts.shockBarAft[0], pts.shockBarAft[1], pts.shockBarAft[2])
      const by = this.by.subVectors(this.b, this.a)
      const barLen = by.length()
      if (barLen > 1e-5) {
        const u = this.d.copy(by).multiplyScalar(1 / barLen)
        // Span vector from inboard midpoint to lower ball joint defines exact H-arm plane.
        this.c.set(
          pts.lowerOut[0] - (pts.lowerInFore[0] + pts.lowerInAft[0]) * 0.5,
          pts.lowerOut[1] - (pts.lowerInFore[1] + pts.lowerInAft[1]) * 0.5,
          pts.lowerOut[2] - (pts.lowerInFore[2] + pts.lowerInAft[2]) * 0.5,
        )
        const armSpan = this.c.length()
        const n = this.bz.crossVectors(u, this.c)
        if (n.y < 0) n.negate()
        if (n.lengthSq() < 1e-6) n.copy(UP)
        else n.normalize()
        // Right-handed: X = u × n, Y = b - a, Z = n (det > 0 on both left and right sides!).
        const xAxis = this.bx.crossVectors(u, n).normalize()
        const spanHalf = Math.max(0.08, Math.min(0.18, armSpan * 0.34))
        xAxis.multiplyScalar(spanHalf)
        n.multiplyScalar(baja ? 0.060 : 0.054)
        this.m.makeBasis(xAxis, by, n)
        this.m.setPosition(this.a)
        ref.batch.setMatrixAt(ref.slot, this.m, false)
      }
    }

    // 3, 4: Forged Aluminum Upper Wishbone / Camber Links.
    this.placeArm(k + 3, pts.upperInFore, pts.upperOut, baja ? 0.066 : 0.052, baja ? 0.048 : 0.036, UP)
    this.placeArm(k + 4, pts.upperInAft, pts.upperOut, baja ? 0.066 : 0.052, baja ? 0.048 : 0.036, UP)
    // 5: Heavy Machined Cast-Aluminum Steering Knuckle Upright.
    this.placeArm(k + 5, pts.lowerOut, pts.upperOut, baja ? 0.088 : 0.074, baja ? 0.090 : 0.078, WORLD_Z)
    // 6: Cast-Aluminum Steered Knuckle Arm (rotates dynamically with front & rear steer).
    this.placeArm(k + 6, pts.steerArmRoot, pts.tieOut, 0.042, 0.034, UP)

    const s = index * CYBER_SHAFTS_PER_WHEEL
    // 0: Thick CV Half-Shaft with Dual Multi-Ribbed Rubber Bellows Boots.
    this.placeShaft(s + 0, pts.shaftIn, pts.shaftOut, 0.036)
    // 1: Horizontal Wheel-Bearing Hub Spindle (+ Inboard Vented Brake Rotor Silhouette).
    this.placeShaft(s + 1, pts.shaftOut, pts.spindleOut, 0.044)
    // 2: Forged Aluminum Steering Tie-Rod (Front) / Rear Toe-Link (Rear).
    this.placeShaft(s + 2, pts.rackIn, pts.tieOut, baja ? 0.023 : 0.019)

    // Adaptive Air-Spring Strut (Standard/Tracks/Leviathan) OR Behemoth Reservoir Coilover.
    this.a.set(pts.shockFoot[0], pts.shockFoot[1], pts.shockFoot[2])
    this.b.set(pts.shockTop[0], pts.shockTop[1], pts.shockTop[2])
    this.place(this.shockBatch, index, this.a, this.b, baja ? 0.032 : 0.030)
    this.c.lerpVectors(this.a, this.b, 0.22)
    this.e.lerpVectors(this.a, this.b, 0.94)
    this.place(this.springBatch, index, this.c, this.e, baja ? 0.062 : 0.066)

    if (baja && this.bajaBracketBatch) {
      // Twin billet saddle brackets carrying Behemoth's remote piggyback reservoir parallel to the damper.
      this.c.lerpVectors(this.a, this.b, 0.46)
      this.e.copy(this.c).z -= 0.091
      this.e.x -= 0.067 * w.side
      this.place(this.bajaBracketBatch, index * 2, this.c, this.e, 0.021, 0.026)
      this.a.lerp(this.b, 0.79)
      this.b.copy(this.a).z -= 0.091
      this.b.x -= 0.067 * w.side
      this.place(this.bajaBracketBatch, index * 2 + 1, this.a, this.b, 0.021, 0.026)
      this.place(this.shockBatch, this.layout.length + index, this.e, this.b, 0.021)
    }

    const axleIndex = Math.min(this.axleCount - 1, index >> 1)
    this.setAxleSubframe(axleIndex, hub.z, pts.axle)
    this.commit()
  }

  /** Read back exact slot matrices (used by geometric invariant tests). */
  getArmMatrixAt(slot: number, out: T.Matrix4): void {
    const ref = this.armSlots[slot]
    if (ref) ref.batch.getMatrixAt(ref.slot, out)
  }
  getShaftMatrixAt(slot: number, out: T.Matrix4): void {
    const ref = this.shaftSlots[slot]
    if (ref) ref.batch.getMatrixAt(ref.slot, out)
  }
  getShockMatrixAt(wheelIndex: number, out: T.Matrix4): void { this.shockBatch.getMatrixAt(wheelIndex, out) }
  getSpringMatrixAt(wheelIndex: number, out: T.Matrix4): void { this.springBatch.getMatrixAt(wheelIndex, out) }
  get activeFrame(): LinkageFrame { return this.frame }

  private disposed = false

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.mesh.geometry.dispose()
    this.mergedMat.dispose()
    for (const b of this.batches) b.geometry.dispose()
    for (const m of this.ownedMaterials) m.dispose()
    this.object.removeFromParent()
    retire(this.object)
  }
}
