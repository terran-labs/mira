/**
 * Photorealistic Cyber exoskeleton skin (issue 450):
 *   - Standard mounts the Blender body and wheel kit with procedural jets.
 *     Behemoth, Tracks and Leviathan share generated cabin hardware.
 *     Tracks also mounts the fleet's shared mechanical pod.
 *   - Applies 100% procedural showroom PBR materials at runtime: brushed 30X stainless steel, matte
 *     automotive cladding, deep dark wheel-well liners, slatted vault tonneau, dark-satin alloy
 *     wheels, ventilated steel rotors, procedural rubber tyres & scrolling chevron tracks, and
 *     photorealistic dark-tinted armored automotive glass (low roughness, sharp Fresnel sky/sun
 *     reflections, subtle interior visibility, ZERO force-field hex).
 *   - Discrete LOD0 / LOD1 / LOD2 registered with registerVehicleDetail (zero DynamicDrawUsage).
 *   - Headless Node environments (no DOM/fetch) fall back to a lightweight procedural stand-in and
 *     tests can also call attachGlbAssets() directly with generated scenes and the shared track pod.
 */
import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import type { BuggySkin } from '../skins/BuggySkin'
import { markReducedShowroomDetail, setRole } from '../skins/showroom'
import { applySharedPlainShowroom } from '../skins/sharedPlain'
import { stockDraws } from '../skins/stockDraws'
import { retainVehicleGeometry, releaseVehicleGeometry } from '../skins/geometryLifetime'
import { TrackBatches } from '../tracks/trackBatches'
import { loadCyberShape } from './stockBase'
import { detailLevel, mergedMaterial, mergedSurfaces, mergeStatic, registerVehicleDetail } from '../skins/mergeStatic'
import type { WheelSpec } from '../MiraBuggy'
import { JetPlume, createPlumeGeometry, shareable, type PlumeFittings, type PlumeShape, type PlumeWater, type ThrusterLook } from '../jetgen/JetPlume'
import { params } from '../../../shared/params'
import { headlightDrl } from '../effects/headlights'
import { CYBER_CONFIG, cyberWrapTint } from './params'
import { BAJA_LIFT, BAJA_TUB_X, BAJA_TYRE_SCALE, TRACK_CHASSIS_LIFT, BAJA_WHEEL_OUTSET, TRACK_WHEEL_OUTSET, LEVIATHAN_WHEEL_OUTSET, CYBER_BAJA_TYRE_HALF_WIDTH, CYBER_SHAPE, CYBER_THRUSTER_SPEC, cyberArches, cyberMaxHubY, type ArchOutline, type CyberShape, type Station } from './shape'
import type { ThrusterOut } from '../chassis/ThrusterPack'
import { LEVIATHAN_CARRY } from './leviathanCarry'
import { CyberLinkages, type LinkageFrame } from './cyberLinkages'
import { appendCyberUnderbody } from './cyberUnderbody'
import { solarDraw } from './solarDraw'
import { SolarTonneau, coverFrame, cyberSolarArray } from './solarTonneau'
import { trimTint } from '../skins/trimTint'
import { markRideInterior } from '../effects/rideVisibility'
import { meshToHubMatrix, treadPoints, treadReach as reachOf } from '../skins/treadReach'
import { buildAeroWheel, buildBajaWheel, buildTrackPod, sampleTrackLoop, type BuiltWheelCorner } from './cyberWheels'
import {
  loadTrackPod, TRACK_POD_LIFT, TRACK_POD_HALF_WIDTH, TRACK_POD_TARGET_LENGTH,
  mountTrackPodCorner, updateTrackPodScroll, type TrackPodHandle,
} from '../trackPod'

/** Preserve the long, low belt silhouette at both distance switches. */
function distantPod(radius: number, halfWidth: number) {
  const z = TRACK_POD_TARGET_LENGTH / 2
  const shape = new T.Shape()
  shape.moveTo(-z, -0.18)
  shape.lineTo(-0.22, 0.29)
  shape.lineTo(0.22, 0.29)
  shape.lineTo(z, -0.18)
  shape.lineTo(z - 0.17, -radius)
  shape.lineTo(0.17 - z, -radius)
  shape.closePath()
  const geometry = new T.ExtrudeGeometry(shape, { depth: 2 * halfWidth, bevelEnabled: false })
  return geometry.translate(0, 0, -halfWidth).rotateY(Math.PI / 2)
}

/** Reference dimensions of the authored road and off-road wheels. */
const WHEEL_GLB_BASE_RADIUS = 0.45
export const WHEEL_GLB_BASE_HALF_W: Record<'aero' | 'baja' | 'track', number> = {
  aero: 0.152,
  baja: 0.175,
  track: TRACK_POD_HALF_WIDTH,
}

/** Fleet Tire Standard (PATTERN.md Rule 10): smooth road carcass on Standard, hybrid macro-shoulder off-road on Behemoth & Leviathan, shared track pods on Tracks. */
export function cyberWheelKind(config: number): 'aero' | 'baja' | 'track' {
  if (config === CYBER_CONFIG.tracks) return 'track'
  if (config === CYBER_CONFIG.knobby || config === CYBER_CONFIG.leviathan) return 'baja'
  return 'aero'
}

type Jets = Pick<ThrusterOut, 'pitch' | 'roll' | 'yaw' | 'boost' | 'belly' | 'retro'>
const CYBER_THRUSTER_FITTINGS: PlumeFittings = {
  nozzles: CYBER_THRUSTER_SPEC.rear, ports: CYBER_THRUSTER_SPEC.lift,
}
const IDLE_JETS: Jets = { pitch: 0, roll: 0, yaw: 0, belly: 0, boost: 0, retro: 0 }
const BUMPER_PORTS = [...CYBER_THRUSTER_SPEC.yaw, ...CYBER_THRUSTER_SPEC.retro]
const BUMPER_FITTING: PlumeFittings = { nozzles: [{ x: 0, y: 0, z: 0, r: 0.065 }], ports: [] }
const BUMPER_SHAPE: PlumeShape = { main: 19, port: 0, ports: 'cone' }
let bumperGeometry: T.BufferGeometry | undefined
const CYBER_THRUSTER_SHAPE: PlumeShape = { main: 9.2, port: 8.2, ports: 'cone' }
const CYBER_COLD_GAS_LOOK: ThrusterLook = {
  hue: 196, length: 1.05, brightness: 1.35, heat: 0.72,
  diamonds: 5.5, pinch: 0.38, sheath: 0.35, flicker: 1.4,
  portRings: 3.5, portSpeed: 0, portSolid: 1, portSharp: 9, portFade: 1.35, portPulse: 2.6, portJet: 1,
}
let sharedCyberPlumeGeo: T.BufferGeometry | undefined
function cyberPlumeGeometry(): T.BufferGeometry {
  if (!sharedCyberPlumeGeo) {
    sharedCyberPlumeGeo = createPlumeGeometry(CYBER_THRUSTER_FITTINGS, CYBER_THRUSTER_SHAPE)
    shareable.add(sharedCyberPlumeGeo)
  }
  return sharedCyberPlumeGeo
}

/** Minimal closed wedge builder for headless Node fallback (zero network calls in unit tests). */
class FallbackPanels {
  private readonly positions: number[] = []
  quad(a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like, d: T.Vector3Like): void { this.tri(a, b, c); this.tri(a, c, d) }
  tri(a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like): void { this.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z) }
  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number): void {
    const p = (sx: number, sy: number, sz: number) => ({ x: cx + sx * hx, y: cy + sy * hy, z: cz + sz * hz })
    this.quad(p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1))
    this.quad(p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1))
    this.quad(p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1))
    this.quad(p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1))
    this.quad(p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1))
    this.quad(p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1))
  }
  get empty(): boolean { return this.positions.length === 0 }
  geometry(): T.BufferGeometry {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.computeVertexNormals()
    return g
  }
}
const at = (x: number, y: number, z: number) => ({ x, y, z })

function buildFallbackBody(
  shape: CyberShape,
  layout: readonly WheelSpec[],
  name: string,
  far: boolean,
  steelMat: T.Material,
  frameMat: T.Material,
  glassMat: T.Material,
  headMat: T.Material,
  tailMat: T.Material,
  tyreMat: T.Material,
): { group: T.Group; owned: T.BufferGeometry[] } {
  const group = new T.Group()
  group.name = name
  const owned: T.BufferGeometry[] = []
  const steel = new FallbackPanels(), frame = new FallbackPanels(), glass = new FallbackPanels()
  const head = new FallbackPanels(), tail = new FallbackPanels()
  const { sill, stations, cab } = shape
  const [sx, sy] = sill
  const loftClosed = (out: FallbackPanels, sts: readonly Station[], ring: (s: Station) => [number, number][], floorY: (s: Station) => number) => {
    const full = (s: Station) => {
      const half = ring(s)
      return [...half.map(([x, y]) => at(-x, y, s.z)), ...half.slice().reverse().map(([x, y]) => at(x, y, s.z))]
    }
    for (let i = 0; i + 1 < sts.length; i++) {
      const a = full(sts[i]), b = full(sts[i + 1])
      for (let k = 0; k + 1 < a.length; k++) out.quad(a[k], b[k], b[k + 1], a[k + 1])
      const fa = floorY(sts[i]), fb = floorY(sts[i + 1])
      out.quad(at(a[0].x, fa, a[0].z), at(a[a.length - 1].x, fa, a[a.length - 1].z), at(b[b.length - 1].x, fb, b[b.length - 1].z), at(b[0].x, fb, b[0].z))
    }
    const cap = (s: Station, nose: boolean) => {
      const loop = full(s), f = floorY(s)
      const c = at(0, (f + loop[Math.floor(loop.length / 2)].y) * 0.5, s.z)
      for (let k = 0; k + 1 < loop.length; k++) nose ? out.tri(c, loop[k + 1], loop[k]) : out.tri(c, loop[k], loop[k + 1])
      nose ? out.tri(c, loop[0], loop[loop.length - 1]) : out.tri(c, loop[loop.length - 1], loop[0])
    }
    cap(sts[0], true); cap(sts[sts.length - 1], false)
  }
  loftClosed(steel, stations, s => [[sx, s.sill ?? sy], [s.belt[0], s.belt[1]]], s => s.sill ?? sy)
  loftClosed(steel, stations.slice(0, cab[0] + 1), s => [[s.belt[0], s.belt[1]], [s.top[0], s.top[1]]], s => s.belt[1])
  loftClosed(glass, stations.slice(cab[0], cab[2] + 1), s => [[s.belt[0], s.belt[1]], [s.top[0], s.top[1]]], s => s.belt[1])
  loftClosed(frame, stations.slice(cab[2]), s => [[s.belt[0], s.belt[1]], [s.top[0], s.top[1]]], s => s.belt[1])
  const nose = stations[0], rear = stations[stations.length - 1]
  head.box(0, nose.top[1] - 0.02, nose.z - 0.01, nose.top[0] * 0.96, 0.022, 0.014)
  tail.box(0, rear.top[1] - 0.03, rear.z + 0.01, rear.top[0] * 0.96, 0.022, 0.014)
  const addP = (p: FallbackPanels, m: T.Material, shadow: boolean) => {
    if (p.empty) return
    const g = p.geometry(); owned.push(g)
    const mesh = new T.Mesh(g, m); mesh.castShadow = mesh.receiveShadow = shadow
    group.add(mesh)
  }
  addP(steel, steelMat, !far); addP(frame, frameMat, !far); addP(glass, glassMat, false); addP(head, headMat, false); addP(tail, tailMat, false)
  if (far) {
    for (const w of layout) {
      const wg = new T.CylinderGeometry(shape.wheelRadius, shape.wheelRadius, shape.tyreHalfWidth * 2, 8)
      wg.rotateZ(Math.PI / 2)
      wg.translate(w.side * shape.hub.x, shape.wheelRadius, -shape.hub.z * w.axle)
      owned.push(wg)
      group.add(new T.Mesh(wg, tyreMat))
    }
  }
  mergeStatic(group, true)
  group.position.y = -shape.ground
  return { group, owned }
}

/** Base raw brushed 30X cold-rolled stainless steel and dark slatted vault colours. */
const RAW_STAINLESS = new T.Color(0xc8cfd6)
const RAW_TONNEAU = new T.Color(0x282d34)

interface CyberWheelTemplate {
  spinRoles: readonly string[]
  spinGeometry: T.BufferGeometry
  caliperRole: string | null
  caliperGeometry: T.BufferGeometry | null
  /** Unmerged source CyberTyre geometries (already warmed by warmAlternateTreads, #592). */
  tyreSources: readonly { geometry: T.BufferGeometry; local: T.Matrix4 | null }[]
}

const cyberWheelTemplates = new WeakMap<T.Object3D, CyberWheelTemplate | null>()

function normalizeForMerge(source: T.BufferGeometry, local: T.Matrix4 | null, slot?: number): T.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source.clone()
  if (local) {
    g.applyMatrix4(local)
    if (local.determinant() < 0) {
      for (const a of Object.values(g.attributes)) {
        for (let i = 0; i < a.count; i += 3) {
          for (let k = 0; k < a.itemSize; k++) {
            const a1 = a.getComponent(i + 1, k), a2 = a.getComponent(i + 2, k)
            a.setComponent(i + 1, k, a2)
            a.setComponent(i + 2, k, a1)
          }
        }
      }
    }
  }
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv' && attr !== 'color') g.deleteAttribute(attr)
  }
  if (!g.attributes.normal) g.computeVertexNormals()
  const count = g.attributes.position.count
  if (!g.attributes.uv) g.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2))
  if (slot !== undefined) g.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(count).fill(slot), 1))
  g.clearGroups()
  return g
}

function getCyberWheelTemplate(wheelScene: T.Object3D, wheelNodes: readonly T.Object3D[], invWheel: T.Matrix4): CyberWheelTemplate | null {
  if (cyberWheelTemplates.has(wheelScene)) return cyberWheelTemplates.get(wheelScene) ?? null
  const mLocal = new T.Matrix4(), identity = new T.Matrix4()
  const spinRaw: { role: string; geometry: T.BufferGeometry; local: T.Matrix4 | null }[] = []
  const calRaw: { role: string; geometry: T.BufferGeometry; local: T.Matrix4 | null }[] = []
  const tyreSources: { geometry: T.BufferGeometry; local: T.Matrix4 | null }[] = []
  for (const srcNode of wheelNodes) {
    srcNode.traverse(o => {
      if (!(o instanceof T.Mesh)) return
      const srcMat = Array.isArray(o.material) ? o.material[0] : o.material
      const role = srcMat?.name ?? ''
      mLocal.multiplyMatrices(invWheel, o.matrixWorld)
      const local = mLocal.equals(identity) ? null : mLocal.clone()
      const caliper = o.name === 'Wheel_Caliper' || srcNode.name === 'Wheel_Caliper'
      if (caliper) calRaw.push({ role, geometry: o.geometry, local })
      else {
        spinRaw.push({ role, geometry: o.geometry, local })
        if (role === 'CyberTyre') tyreSources.push({ geometry: o.geometry, local })
      }
    })
  }
  const distinctSpin: string[] = []
  for (const p of spinRaw) if (!distinctSpin.includes(p.role)) distinctSpin.push(p.role)
  // Cyber Wheel_Spin has 5 roles (tyre, alloy, recessed dark barrel liner, rotor, centre-cap cladding).
  // Fold recessed CyberLiner into dark CyberAlloy when needed so all spin surfaces fit the 4-slot tyre4 palette
  // in ONE InstancedMesh with zero new pipelines while keeping the centre cap trim-tintable (#445).
  const foldLiner = distinctSpin.length > 4 && distinctSpin.includes('CyberLiner') && distinctSpin.includes('CyberAlloy')
  const spinRoleOf = (role: string) => foldLiner && role === 'CyberLiner' ? 'CyberAlloy' : role
  const packedSpin: string[] = []
  for (const p of spinRaw) {
    const r = spinRoleOf(p.role)
    if (!packedSpin.includes(r)) packedSpin.push(r)
  }
  const tyreIdx = packedSpin.indexOf('CyberTyre')
  if (tyreIdx < 0 || packedSpin.length === 0 || packedSpin.length > 4) {
    cyberWheelTemplates.set(wheelScene, null)
    return null
  }
  const spinRoles = ['CyberTyre', ...packedSpin.filter(r => r !== 'CyberTyre')]
  const spinParts = spinRaw.map(p => normalizeForMerge(p.geometry, p.local, spinRoles.length > 1 ? spinRoles.indexOf(spinRoleOf(p.role)) : undefined))
  const spinGeometry = spinParts.length === 1 ? spinParts[0] : mergeGeometries(spinParts, false)
  if (spinParts.length > 1) for (const p of spinParts) p.dispose()
  if (!spinGeometry) {
    cyberWheelTemplates.set(wheelScene, null)
    return null
  }
  spinGeometry.computeBoundingBox()
  spinGeometry.computeBoundingSphere()

  let caliperRole: string | null = null
  let caliperGeometry: T.BufferGeometry | null = null
  if (calRaw.length > 0 && calRaw.every(c => c.role === calRaw[0].role)) {
    caliperRole = calRaw[0].role
    const calParts = calRaw.map(p => normalizeForMerge(p.geometry, p.local))
    const mergedCal = calParts.length === 1 ? calParts[0] : mergeGeometries(calParts, false)
    if (calParts.length > 1) for (const p of calParts) p.dispose()
    if (mergedCal) {
      mergedCal.computeBoundingBox()
      mergedCal.computeBoundingSphere()
      caliperGeometry = mergedCal
    }
  }
  const template: CyberWheelTemplate = { spinRoles, spinGeometry, caliperRole, caliperGeometry, tyreSources }
  cyberWheelTemplates.set(wheelScene, template)
  return template
}

/** Cloned wheel or track pod animation handles mounted from GLB or fallback geometry. */
interface GlbWheelHandle {
  readonly root: T.Group
  readonly scaleNode: T.Group
  readonly sideFlip?: T.Group
  readonly spinner: T.Object3D | null
  readonly flipped: boolean
  readonly baseRadiusScale: number
  readonly baseWidthScale: number
  readonly trackRock?: T.Group
  readonly trackPod?: TrackPodHandle
  readonly fallbackTrack?: NonNullable<BuiltWheelCorner['trackAnim']>
  /** The wheel's drawn tyre meshes, kept at mounting (the showroom swaps their materials later). None on a track pod. */
  readonly tyres?: readonly T.Mesh[]
  /** Source tyre geometries for batched InstancedMesh wheels (reusing warmAlternateTreads convex hulls, #592). */
  readonly tyreSources?: readonly { geometry: T.BufferGeometry; local: T.Matrix4 | null }[]
}

export class CyberSkin implements BuggySkin {
  readonly object = new T.Group()
  readonly ready: Promise<void>
  readonly ownLamps = true

  // 100% procedural showroom PBR materials (zero bitmap textures; realistic dark armored glass, zero force-field hex).
  private readonly steel = setRole(new T.MeshStandardMaterial({ color: 0xc8cfd6, roughness: 0.24, metalness: 0.94, name: 'cyber-steel' }), 'chrome')
  private readonly frame = setRole(new T.MeshStandardMaterial({ color: 0x171a1f, roughness: 0.74, metalness: 0.08, name: 'cyber-cladding' }), 'frame')
  private readonly liner = setRole(new T.MeshStandardMaterial({ color: 0x0e1013, roughness: 0.92, metalness: 0.02, name: 'cyber-liner' }), 'frame')
  private readonly darkAlloy = setRole(new T.MeshStandardMaterial({ color: 0x20242a, roughness: 0.34, metalness: 0.78, name: 'cyber-alloy' }), 'frame')
  private readonly rotor = setRole(new T.MeshStandardMaterial({ color: 0xb0b8c0, roughness: 0.26, metalness: 0.92, name: 'cyber-rotor' }), 'chrome')
  private readonly paint = (() => { const m = setRole(new T.MeshStandardMaterial({ color: 0x282d34, roughness: 0.42, metalness: 0.55, name: 'cyber-tonneau' }), 'paint'); m.userData.separate = true; return m })()
  private readonly accent = setRole(new T.MeshStandardMaterial({ color: 0xb81a18, roughness: 0.34, metalness: 0.38, name: 'cyber-accent' }), 'accent')
  /** Photorealistic obsidian-smoked armored automotive glass: low roughness, clearcoat Fresnel reflection, ZERO force-field hex. */
  private readonly canopy = (() => {
    const m = setRole(new T.MeshPhysicalMaterial({
      color: 0x030508, roughness: 0.04, metalness: 0.16,
      clearcoat: 1.0, clearcoatRoughness: 0.02, ior: 1.52,
      transparent: true, opacity: 0.88, depthWrite: false, side: T.DoubleSide,
      name: 'cyber-glass',
    }), 'trim')
    m.userData.glass = true
    return m
  })()
  private readonly trim = setRole(new T.MeshStandardMaterial({ color: 0x1d2127, roughness: 0.86, metalness: 0.06, name: 'cyber-interior' }), 'trim')
  /** Matte charcoal seats; 'trim' keeps the vehicle's own colour and roughness. */
  private readonly seat = setRole(new T.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.9, metalness: 0, name: 'cyber-seat' }), 'trim')
  /** The driver's own seat back and headrest: the seat's look, its own material so the ride camera can leave it out. */
  private readonly driverSeat = (() => { const m = setRole(new T.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.9, metalness: 0, name: 'cyber-driver-seat' }), 'trim'); m.userData.separate = true; return m })()
  /** The cabin's light parts (the dash's top, the pillar and door-top trim), so the view from the seat is not a dark box. */
  private readonly trimLight = setRole(new T.MeshStandardMaterial({ color: 0xb4b7bb, roughness: 0.82, metalness: 0, name: 'cyber-interior-light' }), 'trim')
  /** Dark centre screen with a faint cool glow (trim keeps its emission at every tier). */
  private readonly screen = setRole(new T.MeshStandardMaterial({ color: 0x07090c, emissive: 0x3a6c9a, emissiveIntensity: 0.35, roughness: 0.18, metalness: 0.1, name: 'cyber-screen' }), 'trim')
  private readonly head = setRole(new T.MeshStandardMaterial({ color: 0xf4f8ff, emissive: 0xeef6ff, emissiveIntensity: 1, roughness: 0.16, name: 'cyber-headlight' }), 'lamp')
  private readonly tail = setRole(new T.MeshStandardMaterial({ color: 0x3e0505, emissive: 0xff1608, emissiveIntensity: 1, roughness: 0.22, name: 'cyber-taillight' }), 'lamp')
  private readonly running = setRole(new T.MeshStandardMaterial({ color: 0x390305, emissive: 0xff0208, roughness: 0.22, name: 'cyber-running' }), 'lamp')
  private readonly amber = setRole(new T.MeshStandardMaterial({ color: 0x562204, emissive: 0xff7808, emissiveIntensity: 5.5, roughness: 0.22, name: 'cyber-amber' }), 'lamp')
  private readonly tyre = setRole(new T.MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.93, metalness: 0.0, name: 'cyber-tyre' }), 'tyre')
  private readonly track = setRole(new T.MeshStandardMaterial({ color: 0x17191d, roughness: 0.90, metalness: 0.02, name: 'cyber-track' }), 'track')

  /** Photovoltaic cells: deep blue-black, glossy under their glass, and the bright aluminium frame between them. */
  private readonly solarCell = setRole(new T.MeshStandardMaterial({ color: 0x070d1c, roughness: 0.22, metalness: 0.3, name: 'cyber-solar-cell' }), 'trim')
  /** Coilover springs (Behemoth): the accent colour as painted metal trim. */
  private readonly springMat = setRole(new T.MeshStandardMaterial({ color: 0xb81a18, roughness: 0.34, metalness: 0.38, name: 'cyber-spring' }), 'trim')
  /** Authentic Cybertruck raw die-cast aluminum (Gigacasting cradles, rear H-arms, knuckles, EDMs, RWS housing). */
  private readonly castAlum = setRole(new T.MeshStandardMaterial({ color: 0xb4bcc4, roughness: 0.44, metalness: 0.82, name: 'cyber-cast-alum' }), 'trim')
  /** Machined forged billet aluminum (front double wishbones, upper arms, tie-rods, air-strut caps). */
  private readonly forgedAlum = setRole(new T.MeshStandardMaterial({ color: 0xd0d6dc, roughness: 0.28, metalness: 0.88, name: 'cyber-forged-alum' }), 'trim')
  /** Matte vulcanized rubber elastomer (adaptive air-spring bellows, ribbed CV axle boots, steering dust boots). */
  private readonly elastomer = setRole(new T.MeshStandardMaterial({ color: 0x16181c, roughness: 0.88, metalness: 0.04, name: 'cyber-elastomer' }), 'trim')
  /** Dark chromoly / black-oxide structural steel (half-shaft bars, damper tubes, EDM inverter penthouse). */
  private readonly steelDark = setRole(new T.MeshStandardMaterial({ color: 0x262a30, roughness: 0.42, metalness: 0.78, name: 'cyber-steel-dark' }), 'trim')

  readonly headGlow = this.head.emissive
  readonly tailGlow = this.tail.emissive
  readonly sources: readonly T.MeshStandardMaterial[] = [
    this.steel, this.frame, this.liner, this.darkAlloy, this.rotor, this.paint, this.accent, this.springMat,
    this.castAlum, this.forgedAlum, this.elastomer, this.steelDark,
    this.canopy, this.trim, this.trimLight, this.seat, this.driverSeat, this.screen, this.head, this.tail, this.running, this.amber, this.tyre, this.track, this.solarCell,
  ]
  readonly coveredExtraMeshes: T.Mesh[] = []

  private body = new T.Group()
  private lod1 = new T.Group()
  private lod2 = new T.Group()
  private readonly wheelsGroup = new T.Group()
  private readonly wheelHandles: GlbWheelHandle[] = []
  private trackBatches: TrackBatches | null = null
  private batchedSpin: T.InstancedMesh | null = null
  private batchedCaliper: T.InstancedMesh | null = null
  private readonly batchedMat = new T.Matrix4()
  private readonly cleatDummy = new T.Object3D()
  private readonly owned: T.BufferGeometry[] = []
  private readonly config: number
  private readonly shape: CyberShape
  private readonly wheelRadius: number
  private plume: JetPlume | null = null
  /** Wishbones, subframe cradle, coilovers, knuckles, tie-rods and half shafts (all configs including Tracks, #1269). */
  private linkages: CyberLinkages | null = null
  /** Contact and suspension queries read these poses even though rendering is instanced. */
  trackPod(index: number): TrackPodHandle | undefined { return this.wheelHandles[index]?.trackPod }

  /** Live suspension linkages handle, exposed for geometric invariant tests. */
  get currentLinkages(): CyberLinkages | null { return this.linkages }
  /** The Leviathan's 3 x 3 book-fold photovoltaic tonneau (cyber.solarArray); unbuilt on the other configs. */
  readonly solar: SolarTonneau
  private readonly bumperPlumes: JetPlume[] = []
  private lastTyreScale: [number, number] = [1, 1]
  private detach?: () => void
  private detachDetail: () => void = () => {}
  private detail: 0 | 1 | 2 = 0
  private lastHead: boolean | null = null
  private lastHeadNight = NaN
  private lastHeadDrl = NaN
  private lastTail = -1
  private splitTail = false
  private readonly lastBodyColor = RAW_STAINLESS.clone()
  private hasBodyColor = false
  private readonly unlistenWrap = params.onChange(id => {
    if (id === cyberWrapTint.def.id && this.hasBodyColor) this.applyStainlessWrap()
    if (id === cyberSolarArray.def.id) this.setSolarEnabled(this.config === CYBER_CONFIG.leviathan && cyberSolarArray.value >= 1)
    if (id === headlightDrl.def.id && this.lastHead !== null) {
      this.setLights(Math.floor(this.lastTail / 1000) === 2, this.lastHead, Number.isFinite(this.lastHeadNight) ? this.lastHeadNight : 1)
    }
  })
  private disposed = false

  constructor(private readonly layout: readonly WheelSpec[], shape: CyberShape = CYBER_SHAPE, config = 0) {
    this.config = config
    this.shape = shape
    this.arches = cyberArches(config)
    this.wheelRadius = shape.wheelRadius
    // Cyber renders as clean brushed stainless steel and satin cladding with zero buggy hex scales.
    for (const m of this.sources) m.userData.noScales = true
    this.track.userData.trackWidth = TRACK_POD_HALF_WIDTH * 2
    this.object.name = config === CYBER_CONFIG.leviathan ? 'cyber-leviathan' : 'cyber'
    this.wheelsGroup.name = 'cyber-wheels'
    this.body.name = 'cyber-lod0'
    this.lod1.name = 'cyber-lod1'
    this.lod2.name = 'cyber-lod2'
    this.lod1.visible = false
    this.lod2.visible = false
    this.object.add(this.body, this.lod1, this.lod2, this.wheelsGroup)
    const six = config === CYBER_CONFIG.leviathan
    this.solar = new SolarTonneau(coverFrame(six), shape.ground, { frame: this.rotor, cell: this.solarCell, tonneau: this.paint, liner: this.liner, strut: this.rotor })
    this.setSolarEnabled(six && cyberSolarArray.value >= 1)
    // Keep the procedural solar tonneau hidden until attachGlbAssets() applies showroom materials,
    // so swapping to Leviathan never renders unconverted raw MeshStandardMaterial frames (#408).
    if (typeof window !== 'undefined') this.solar.object.visible = false
    this.object.add(this.solar.object)

    if (config === CYBER_CONFIG.standard) {
      const plume = new JetPlume(CYBER_THRUSTER_FITTINGS, cyberPlumeGeometry(), CYBER_THRUSTER_SHAPE)
      plume.mesh.name = 'cyber-cold-gas-plume'
      plume.mesh.visible = false
      plume.setLook(CYBER_COLD_GAS_LOOK)
      plume.setLevels(0, 0, 0, 0, 0.6, 0.6)
      this.object.add(plume.mesh)
      this.plume = plume
      this.coveredExtraMeshes.push(plume.mesh, plume.beyond)

      bumperGeometry ??= createPlumeGeometry(BUMPER_FITTING, BUMPER_SHAPE)
      shareable.add(bumperGeometry)
      for (const port of BUMPER_PORTS) {
        const jet = new JetPlume(BUMPER_FITTING, bumperGeometry, BUMPER_SHAPE)
        jet.mesh.name = port.dir[0] ? 'cyber-yaw' : 'cyber-retro'
        jet.mesh.position.set(port.x, port.y, port.z)
        jet.mesh.rotation.y = Math.atan2(-port.dir[0], -port.dir[2])
        jet.setLook(CYBER_COLD_GAS_LOOK)
        jet.mesh.visible = false
        this.bumperPlumes.push(jet)
        this.object.add(jet.mesh)
      }
    }

    this.setLights(false, false)

    if (typeof window !== 'undefined') {
      this.ready = Promise.all([
        loadCyberShape(config),
        config === CYBER_CONFIG.tracks ? loadTrackPod() : null,
      ]).then(([[base, delta, wheels], pod]) => {
        if (this.disposed) return
        const wheelScene = pod ?? wheels
        if (!wheelScene) throw new Error('Cyber configuration is missing its running gear')
        this.attachGlbAssets(base, wheelScene, delta)
      })
    } else {
      this.buildFallback()
      this.ready = Promise.resolve()
    }
  }

  /** Map a Blender GLB material name to CyberSkin's procedural showroom PBR material. */
  mapGlbMaterial(name: string): T.MeshStandardMaterial {
    switch (name) {
      case 'CyberSteel': return this.steel
      case 'CyberGlass': return this.canopy
      case 'CyberCladding': return this.frame
      case 'CyberLiner': return this.liner
      case 'CyberTonneau': return this.paint
      case 'CyberAlloy': return this.darkAlloy
      case 'CyberRotor': return this.rotor
      case 'CyberTyre': return this.tyre
      case 'CyberTrack': return this.track
      case 'CyberHeadLamp': return this.head
      case 'CyberTailLamp': return this.tail
      case 'CyberRunningLamp': return this.running
      case 'CyberAmberLamp': return this.amber
      case 'CyberAccent': return this.accent
      case 'CyberInterior': return this.trim
      case 'CyberSeat': return this.seat
      case 'CyberDriverSeat': return this.driverSeat
      case 'CyberInteriorLight': return this.trimLight
      case 'CyberScreen': return this.screen
      default: {
        const low = name.toLowerCase()
        if (low.includes('belt') || low.includes('track')) return this.track
        if (low.includes('rotor') || low.includes('sprocket') || low.includes('steel') || low.includes('pin') || low.includes('clevis')) return this.rotor
        if (low.includes('accent') || low.includes('strut')) return this.accent
        if (low.includes('carrier') || low.includes('alloy') || low.includes('bogie') || low.includes('wheel')) return this.darkAlloy
        return this.frame
      }
    }
  }

  /** Remove and dispose any previously mounted body/wheel geometry (e.g. fallback before GLB attach). */
  private clearGeometry(): void {
    this.detachDetail()
    this.detachDetail = () => {}
    this.detach?.()
    this.detach = undefined
    this.clearSolarDraws()
    this.trackBatches?.dispose()
    this.trackBatches = null
    const dropped: T.Object3D[] = []
    for (const group of [this.body, this.lod1, this.lod2]) {
      group.traverse(o => {
        if (o instanceof T.Mesh) {
          dropped.push(o)
          if (mergedSurfaces.has(o.material)) o.material.dispose()
        }
      })
    }
    this.wheelsGroup.traverse(o => {
      if (o instanceof T.Mesh) {
        dropped.push(o)
        if (mergedSurfaces.has(o.material)) o.material.dispose()
      }
      if (o instanceof T.InstancedMesh) o.dispose()
    })
    this.batchedSpin = null
    this.batchedCaliper = null
    this.body.clear()
    this.lod1.clear()
    this.lod2.clear()
    this.wheelsGroup.clear()
    if (dropped.length) retire(...dropped)
    this.wheelHandles.length = 0
    this.glbTonneau.length = 0
    this.linkages?.dispose()
    this.linkages = null
    this.hubCap.length = 0
    for (const g of this.owned) releaseVehicleGeometry(g)
    this.owned.length = 0
  }

  /**
   * Mount the shared cabin, configuration body and wheels or track pods with procedural
   * showroom PBR materials, static per-LOD batching, and discrete LOD1/LOD2.
   */
  attachGlbAssets(baseScene: T.Object3D, wheelScene: T.Object3D, deltaScene?: T.Object3D | null): void {
    // Validate the source before clearing a working rig, including on a lab remount.
    const hull = deltaScene ?? baseScene
    if (!hull.getObjectByName('LOD0') && !hull.getObjectByName('LOD0_Steel')) throw new Error('Cyber is missing its hull')
    const tracks = this.config === CYBER_CONFIG.tracks
    const wheel = wheelScene.getObjectByName('WheelRoot') ?? wheelScene.getObjectByName('Wheel_Spin') ?? wheelScene
    let tread = false
    wheel.traverse(part => {
      if (!(part instanceof T.Mesh) || !part.geometry.attributes.position?.count) return
      const material = Array.isArray(part.material) ? part.material[0] : part.material
      if (tracks ? part.name === 'Track_Belt' : material?.name === 'CyberTyre') tread = true
    })
    if (!tread) throw new Error('Cyber is missing its running gear')
    this.clearGeometry()
    // The packed panes are closed solids with outward normals. Draw their
    // exterior only, and hide them from the ride camera as before.
    this.canopy.side = baseScene.userData.classA === true ? T.FrontSide : T.DoubleSide
    this.paint.userData.separate = this.config === CYBER_CONFIG.standard || this.config === CYBER_CONFIG.leviathan
    const groundY = -this.shape.ground
    const six = this.config === CYBER_CONFIG.leviathan
    const bodySrc = deltaScene ?? baseScene
    // A truck with one rear lamp material still needs its old running light.
    // Read the assembly even on a cache hit or a Vehicle Lab remount.
    this.splitTail = false
    baseScene.getObjectByName('Shared_RearLight')?.traverse(part => {
      if (part instanceof T.Mesh && part.material.name === 'CyberRunningLamp') this.splitTail = true
    })
    const braking = Math.floor(this.lastTail / 1000) === 2
    this.lastTail = -1
    this.setLights(braking, this.lastHead ?? false, this.lastHeadNight)

    baseScene.updateMatrixWorld(true)
    if (deltaScene) deltaScene.updateMatrixWorld(true)
    const invBase = baseScene.matrixWorld.clone().invert()
    const invBody = bodySrc.matrixWorld.clone().invert()

    const appendNode = (src: T.Object3D | undefined, invRoot: T.Matrix4, target: T.Group, far: boolean, extraMat?: T.Matrix4) => {
      if (!src) return
      const mat4 = new T.Matrix4()
      src.traverse(o => {
        if (!(o instanceof T.Mesh)) return
        const srcMat = Array.isArray(o.material) ? o.material[0] : o.material
        const matName = srcMat?.name ?? ''
        const mat = this.mapGlbMaterial(matName)
        const geo = o.geometry.clone()
        mat4.multiplyMatrices(invRoot, o.matrixWorld)
        if (extraMat) mat4.premultiply(extraMat)
        geo.applyMatrix4(mat4)
        const mesh = new T.Mesh(geo, mat)
        mesh.name = o.name
        const unlit = mat === this.canopy || mat === this.head || mat === this.tail || mat === this.running || mat === this.amber
        mesh.castShadow = !(far || unlit)
        mesh.receiveShadow = !unlit
        target.add(mesh)
      })
    }

    // Static body and distant wheels are immutable after batching. Keep each driver's
    // material uniforms, showroom attachments and moving wheel handles independent.
    const palette = Object.fromEntries(this.sources.map((material, i) => [String(i), material]))
    const mountLod = (target: T.Group, cacheKey: string, reduced: boolean, far: boolean, build: (group: T.Group) => void) => {
      const group = stockDraws(baseScene, bodySrc, cacheKey, palette, () => {
        const parts = new T.Group()
        build(parts)
        mergeStatic(parts, true, baseScene.userData.classA === true)
        return parts
      })
      for (const child of [...group.children]) target.add(child)
      target.traverse(o => {
        if (!(o instanceof T.Mesh)) return
        this.owned.push(o.geometry)
        if (o.geometry.hasAttribute('color')) o.material.vertexColors = true
        if (!far && o.material === this.paint) {
          this.glbTonneau.push(o)
          o.visible = this.solar.fold === 0
        }
        if (o.material === this.canopy || o.material === this.driverSeat) o.userData.hideInRide = true
      })
      // The cabin fades in ride view without a wire, so what remains near 0 is the shell's outline (issue 653).
      markRideInterior(target, m => m === this.trim || m === this.seat || m === this.driverSeat || m === this.trimLight || m === this.screen)
      target.position.set(0, groundY, 0)
      if (reduced) markReducedShowroomDetail(target)
    }

    // LOD0: modular Class-A exterior (LOD0_Steel + LOD0_Cladding) composed with shared interior/glass/lights/thrusters
    // and authentic Cybertruck structural battery belly pan, front/rear aluminum bash skid shields & Gigacasting pockets (#2097).
    mountLod(this.body, `body-v2097:${this.config}`, false, false, group => {
      const legacyLod0 = bodySrc.getObjectByName('LOD0')
      if (legacyLod0) {
        appendNode(legacyLod0, invBody, group, false)
      } else {
        appendNode(bodySrc.getObjectByName('LOD0_Steel'), invBody, group, false)
        appendNode(bodySrc.getObjectByName('LOD0_Cladding'), invBody, group, false)
        const sharedCarry = six ? LEVIATHAN_CARRY : undefined
        const sharedNames = [
          'Shared_Window', 'Shared_FrontLight', 'Shared_RearLight',
          'Shared_Interior', 'Shared_Trim', 'Shared_Seats', 'Shared_DriverSeat', 'Shared_Screen',
          ...(six ? [] : ['Shared_Thruster']),
          ...(this.config === CYBER_CONFIG.standard ? ['Standard_BumperJets'] : []),
        ]
        for (const name of sharedNames) appendNode(baseScene.getObjectByName(name), invBase, group, false, sharedCarry)
      }
      appendCyberUnderbody(group, this.config, {
        steel: this.steel,
        castAlum: this.castAlum,
        darkAlloy: this.darkAlloy,
        liner: this.liner,
        rotor: this.rotor,
      }, this.linkageFrame(this.config === CYBER_CONFIG.knobby))
    })

    const appendPlainLodWheels = (target: T.Group, segments: number, far: boolean) => {
      const baja = this.config === CYBER_CONFIG.knobby
      const halfW = tracks ? TRACK_POD_HALF_WIDTH : baja ? CYBER_BAJA_TYRE_HALF_WIDTH : this.shape.tyreHalfWidth
      const x = this.shape.hub.x + (baja ? BAJA_WHEEL_OUTSET : six ? LEVIATHAN_WHEEL_OUTSET : tracks ? TRACK_WHEEL_OUTSET : 0)
      const r = this.shape.wheelRadius * (baja ? BAJA_TYRE_SCALE : 1)
      const hubY = this.restHubY()
      for (const w of this.layout) {
        const wg = tracks ? distantPod(r, halfW) : new T.CylinderGeometry(r, r, halfW * 2, segments).rotateZ(Math.PI / 2)
        wg.translate(w.side * x, hubY, -this.shape.hub.z * w.axle)
        const wm = new T.Mesh(wg, this.liner)
        wm.name = 'LOD_Wheel'
        wm.castShadow = !far
        wm.receiveShadow = true
        target.add(wm)
      }
    }

    // The lab may supply its own shape and axle layout for a configuration.
    const wheelKey = [this.config, this.shape.wheelRadius, this.shape.tyreHalfWidth, this.shape.hub.x,
      this.shape.hub.z, ...this.layout.flatMap(w => [w.side, w.axle])].join(',')
    mountLod(this.lod1, 'LOD1:' + wheelKey, true, false, group => {
      appendNode(bodySrc.getObjectByName('LOD1'), invBody, group, false)
      appendPlainLodWheels(group, 8, false)
    })
    mountLod(this.lod2, 'LOD2:' + wheelKey, true, true, group => {
      appendNode(bodySrc.getObjectByName('LOD2'), invBody, group, true)
      appendPlainLodWheels(group, 6, true)
    })

    this.body.visible = this.detail === 0
    this.lod1.visible = this.detail === 1
    this.lod2.visible = this.detail === 2
    this.wheelsGroup.visible = this.detail === 0

    // Mount 4 or 6 canonical wheel / track-pod corners from wheelScene.
    const wKind = cyberWheelKind(this.config)
    const classA = wheelScene.userData.classA === true
    const baseRadiusScale = classA ? 1 : this.shape.wheelRadius / WHEEL_GLB_BASE_RADIUS
    const baseWidthScale = classA || wKind === 'track'
      ? 1
      : (this.config === CYBER_CONFIG.knobby ? CYBER_BAJA_TYRE_HALF_WIDTH : this.shape.tyreHalfWidth) / WHEEL_GLB_BASE_HALF_W[wKind]
    if (wKind === 'track') this.track.userData.trackWidth = TRACK_POD_HALF_WIDTH * 2
    wheelScene.updateMatrixWorld(true)
    const wheelNodes: T.Object3D[] = []
    const legacyWheelRoot = wheelScene.getObjectByName('WheelRoot')
    if (legacyWheelRoot) {
      wheelNodes.push(legacyWheelRoot)
    } else {
      const spinNode = wheelScene.getObjectByName('Wheel_Spin')
      const calNode = wheelScene.getObjectByName('Wheel_Caliper')
      if (spinNode) wheelNodes.push(spinNode)
      if (calNode) wheelNodes.push(calNode)
      if (wheelNodes.length === 0) wheelNodes.push(wheelScene)
    }
    const invWheel = (legacyWheelRoot ?? wheelScene).matrixWorld.clone().invert()
    const mLocal = new T.Matrix4(), identity = new T.Matrix4()

    const template = wKind === 'track' ? null : getCyberWheelTemplate(wheelScene, wheelNodes, invWheel)

    if (wKind === 'track') {
      for (let i = 0; i < this.layout.length; i++) {
        const side = this.layout[i].side
        const pod = mountTrackPodCorner({
          podScene: wheelScene,
          side,
          targetRadius: this.shape.wheelRadius,
          targetLength: TRACK_POD_TARGET_LENGTH,
          targetHalfWidth: TRACK_POD_HALF_WIDTH,
          namePrefix: `cyber-wheel-${i}`,
          mapMaterial: name => this.mapGlbMaterial(name),
          isBeltMaterial: mat => mat === this.track,
          owned: this.owned,
        })
        pod.rock.name = 'cyber-track-rock'
        // The live transform hierarchy remains in chassis space for tread
        // queries. Only the three batches are attached to the truck.
        this.wheelHandles.push({
          root: pod.root, scaleNode: pod.scaleNode, spinner: pod.sprocket, flipped: pod.flipped,
          baseRadiusScale: pod.baseRadiusScale, baseWidthScale: pod.baseWidthScale,
          trackRock: pod.rock, trackPod: pod, tyres: [...pod.belts],
        })
      }
      this.trackBatches = new TrackBatches(this.wheelHandles[0].trackPod!, this.layout.length, 'cyber')
      this.wheelsGroup.add(...this.trackBatches.meshes)
    } else if (template) {
      // Batch all 4 or 6 sculpted wheel spins into ONE InstancedMesh hitting the existing tyre4 pipeline
      // (tyre at slot 0, <= 4 surfaces) and all calipers into ONE non-shadow InstancedMesh (#445).
      for (let i = 0; i < this.layout.length; i++) {
        const side = this.layout[i].side
        const root = new T.Group()
        root.name = `cyber-wheel-${i}`
        const scaleNode = new T.Group()
        const sideFlip = new T.Group()
        if (side < 0) sideFlip.rotation.y = Math.PI
        const spinner = new T.Group()
        spinner.name = `cyber-wheel-pivot-${i}`
        sideFlip.add(spinner)
        scaleNode.add(sideFlip)
        root.add(scaleNode)
        this.wheelsGroup.add(root)
        this.wheelHandles.push({
          root, scaleNode, sideFlip, spinner, flipped: side < 0, baseRadiusScale, baseWidthScale,
          tyreSources: template.tyreSources,
        })
      }
      const spinMats = template.spinRoles.map(role => this.mapGlbMaterial(role))
      const spinMat = spinMats.length > 1 ? mergedMaterial(spinMats) : spinMats[0]
      const spinGeo = retainVehicleGeometry(template.spinGeometry)
      spinMat.vertexColors = spinGeo.hasAttribute('color')
      this.owned.push(spinGeo)
      const spinMesh = new T.InstancedMesh(spinGeo, spinMat, this.layout.length)
      spinMesh.name = 'cyber-wheel:spin'
      spinMesh.castShadow = spinMesh.receiveShadow = true
      spinMesh.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 6.0)
      const batchedHolder = new T.Group()
      batchedHolder.name = 'cyber-batched-wheels'
      const spinGroup = new T.Group()
      spinGroup.name = 'cyber-wheel-spin'
      spinGroup.add(spinMesh)
      batchedHolder.add(spinGroup)
      this.batchedSpin = spinMesh
      if (template.caliperGeometry && template.caliperRole) {
        const calGeo = retainVehicleGeometry(template.caliperGeometry)
        this.owned.push(calGeo)
        const calMesh = new T.InstancedMesh(calGeo, this.mapGlbMaterial(template.caliperRole), this.layout.length)
        calMesh.material.vertexColors = calGeo.hasAttribute('color')
        calMesh.name = 'Wheel_Caliper'
        calMesh.castShadow = false
        calMesh.receiveShadow = true
        calMesh.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 6.0)
        batchedHolder.add(calMesh)
        this.batchedCaliper = calMesh
      }
      this.wheelsGroup.add(batchedHolder)
    } else {
      for (let i = 0; i < this.layout.length; i++) {
        const side = this.layout[i].side
        const root = new T.Group()
        root.name = `cyber-wheel-${i}`
        const scaleNode = new T.Group()
        const sideFlip = new T.Group()
        if (side < 0) sideFlip.rotation.y = Math.PI
        const spinner = new T.Group()
        spinner.name = 'cyber-wheel-spin'
        const tyres: T.Mesh[] = []
        for (const srcNode of wheelNodes) {
          srcNode.traverse(o => {
            if (!(o instanceof T.Mesh)) return
            const srcMat = Array.isArray(o.material) ? o.material[0] : o.material
            const mat = this.mapGlbMaterial(srcMat?.name ?? '')
            mLocal.multiplyMatrices(invWheel, o.matrixWorld)
            const geo = mLocal.equals(identity) ? retainVehicleGeometry(o.geometry) : o.geometry.clone().applyMatrix4(mLocal)
            this.owned.push(geo)
            const caliper = o.name === 'Wheel_Caliper' || srcNode.name === 'Wheel_Caliper'
            const mesh = caliper ? new T.Mesh(geo, mat) : new T.InstancedMesh(geo, mat, 1)
            mesh.name = o.name
            mesh.castShadow = !caliper
            mesh.receiveShadow = true
            if (mat === this.tyre && !caliper) tyres.push(mesh)
            if (caliper) sideFlip.add(mesh)
            else spinner.add(mesh)
          })
        }
        sideFlip.add(spinner)
        scaleNode.add(sideFlip)
        root.add(scaleNode)
        this.wheelsGroup.add(root)
        this.wheelHandles.push({ root, scaleNode, sideFlip, spinner, flipped: side < 0, baseRadiusScale, baseWidthScale, tyres })
      }
    }

    this.warmTread()
    this.mountLinkages(this.config === CYBER_CONFIG.knobby)
    this.applyTyreScales()
    this.mountSolarDraws()
    this.applyShowroomSafe()
    this.syncCover()
    this.registerDetail()
  }

  /** Fast synchronous headless fallback for Node tests (uses identical showroom roles & automotive glass). */
  private buildFallback(): void {
    const d0 = buildFallbackBody(this.shape, this.layout, 'cyber-lod0', false, this.steel, this.frame, this.canopy, this.head, this.tail, this.tyre)
    const d1 = buildFallbackBody(this.shape, this.layout, 'cyber-lod1', true, this.steel, this.frame, this.canopy, this.head, this.tail, this.liner)
    const d2 = buildFallbackBody(this.shape, this.layout, 'cyber-lod2', true, this.steel, this.frame, this.canopy, this.head, this.tail, this.liner)
    markReducedShowroomDetail(d1.group)
    markReducedShowroomDetail(d2.group)
    this.body.position.copy(d0.group.position)
    this.lod1.position.copy(d1.group.position)
    this.lod2.position.copy(d2.group.position)
    for (const c of [...d0.group.children]) this.body.add(c)
    for (const c of [...d1.group.children]) this.lod1.add(c)
    for (const c of [...d2.group.children]) this.lod2.add(c)
    this.owned.push(...d0.owned, ...d1.owned, ...d2.owned)

    const wMats = {
      steel: this.steel, frame: this.frame, darkAlloy: this.darkAlloy,
      accent: this.accent, tyre: this.tyre, track: this.track,
    }
    for (let i = 0; i < this.layout.length; i++) {
      const side = this.layout[i].side
      const built = this.config === CYBER_CONFIG.tracks
        ? buildTrackPod(this.shape.wheelRadius, this.shape.tyreHalfWidth, side, wMats)
        : (this.config === CYBER_CONFIG.knobby || this.config === CYBER_CONFIG.leviathan)
          ? buildBajaWheel(this.shape.wheelRadius, this.shape.tyreHalfWidth, side, wMats)
          : buildAeroWheel(this.shape.wheelRadius, this.shape.tyreHalfWidth, side, wMats)
      built.root.name = `cyber-wheel-${i}`
      this.owned.push(...built.owned)
      this.wheelsGroup.add(built.root)
      const tyres: T.Mesh[] = []
      // The generated wheel merges its tyre and rim into one mesh (mergeStatic): keep whatever carries the tyre.
      if (!built.trackAnim) built.spinner.traverse(o => { if (o instanceof T.Mesh && (o.material === this.tyre || mergedSurfaces.get(o.material)?.includes(this.tyre))) tyres.push(o) })
      this.wheelHandles.push({
        tyres,
        root: built.root, scaleNode: built.spinner, spinner: built.spinner, flipped: false,
        baseRadiusScale: 1, baseWidthScale: 1,
        trackRock: built.trackAnim?.rock,
        fallbackTrack: built.trackAnim,
      })
    }
    this.warmTread()
    this.mountLinkages()
    this.applyTyreScales()
    this.registerDetail()
  }

  /** Find each tyre or track belt's contact points now, at mounting, not on the first seated frame (issues 592, 639). */
  private warmTread(): void {
    for (const h of this.wheelHandles) {
      for (const mesh of h.tyres ?? []) treadPoints(mesh.geometry)
      for (const src of h.tyreSources ?? []) treadPoints(src.geometry)
      if (h.fallbackTrack) {
        treadPoints(h.fallbackTrack.belt.geometry)
        treadPoints(h.fallbackTrack.cleats.geometry)
      }
    }
  }

  /** Height above the drawing ground, with the same lift as the physical hub. */
  restHubY(): number {
    const lift = this.config === CYBER_CONFIG.knobby ? BAJA_LIFT
      : this.config === CYBER_CONFIG.tracks ? TRACK_CHASSIS_LIFT + TRACK_POD_LIFT : 0
    return this.shape.wheelRadius - lift
  }

  /** Shared kinematic linkage frame used by both dynamic `CyberLinkages` and static upper shock towers. */
  private linkageFrame(bajaHardware = false): LinkageFrame {
    const six = this.config === CYBER_CONFIG.leviathan
    const tracks = this.config === CYBER_CONFIG.tracks
    const knobby = this.config === CYBER_CONFIG.knobby
    return {
      wall: bajaHardware ? BAJA_TUB_X : tracks ? 0.498 : 0.54 * (six ? LEVIATHAN_CARRY.elements[0] : 1),
      restHubY: this.restHubY(),
      ground: this.shape.ground,
      joint: tracks ? 0.21 : bajaHardware ? 0.31 : knobby ? 0.14 : six ? this.shape.tyreHalfWidth + 0.07 : 0.11,
      steeredUpright: bajaHardware || six,
      bellyY: this.config === CYBER_CONFIG.standard
        ? 0.312 - this.shape.ground
        : six
          ? 0.425 * LEVIATHAN_CARRY.elements[5] - this.shape.ground
          : 0.425 - this.shape.ground,
      archTopY: this.config === CYBER_CONFIG.standard ? 0.963 - this.shape.ground : six ? 0.50 : 0.40,
      hubInset: tracks ? 0.16 : 0.04,
      hubZ: this.shape.hub.z,
      bajaHardware,
      isTracks: tracks,
    }
  }

  /** The running gear for every Cyber configuration (including Tracks, #1269), in the wheels' group so it shares their level of detail. */
  private mountLinkages(bajaHardware = false): void {
    this.linkages = new CyberLinkages(this.layout, this.linkageFrame(bajaHardware), {
      arm: bajaHardware ? this.forgedAlum : this.castAlum,
      shock: this.rotor,
      spring: this.springMat,
      shaft: this.darkAlloy,
      castAlum: this.castAlum,
      forgedAlum: this.forgedAlum,
      elastomer: this.elastomer,
      steelDark: this.steelDark,
      damperChrome: this.rotor,
    })
    this.wheelsGroup.add(this.linkages.object)
  }

  /** Sync live suspension lift/rest height to the articulated linkages and subframe cradle. */
  setSuspensionRestY(restY: number): void {
    this.linkages?.setRestY(restY)
  }

  private readonly glbTonneau: T.Mesh[] = []
  private readonly solarDraws: ReturnType<typeof solarDraw>[] = []

  private clearSolarDraws(): void {
    for (const draw of this.solarDraws) draw.dispose()
    this.solarDraws.length = 0
  }

  private mountSolarDraws(): void {
    if (!this.solar.isEnabled || !this.glbTonneau.length) return
    this.solar.object.removeFromParent()
    this.solarDraws.push(solarDraw(this.solar, this.body, this.liner))
    for (const group of [this.lod1, this.lod2]) {
      const panel = group.children.find((o): o is T.Mesh<T.BufferGeometry, T.Material> =>
        o instanceof T.Mesh && !Array.isArray(o.material) && mergedSurfaces.has(o.material))
      if (panel) this.solarDraws.push(solarDraw(this.solar, group, this.liner, panel))
    }
  }

  private setSolarEnabled(on: boolean): void {
    if (this.solar.isEnabled === on) return
    this.detach?.()
    this.clearSolarDraws()
    this.solar.setEnabled(on)
    this.mountSolarDraws()
    if (this.detach) this.applyShowroomSafe()
    this.syncCover()
  }

  /** Keep the continuous cover until the first slat rolls up. */
  private syncCover(): void {
    const moving = this.solar.isEnabled && this.solar.fold > 0
    this.solar.object.visible = moving && !this.solarDraws.length && this.detail === 0
    for (const m of this.glbTonneau) m.visible = !moving
    this.solarDraws[this.detail]?.update(moving)
  }

  setSolar(deploy: boolean, dt: number): void {
    const previous = this.solar.fold
    this.solar.update(deploy, dt)
    if (previous !== this.solar.fold) this.syncCover()
  }
  /** Current solar canopy fold progress, 0 stowed .. 1 deployed. */
  get solarFold(): number { return this.solar.fold }

  /** Apply showroom PBR without touching JetPlume's custom TSL plume material. */
  private applyShowroomSafe(): void {
    if (typeof window === 'undefined') return
    const plumeMesh = this.plume?.mesh
    if (plumeMesh) plumeMesh.removeFromParent()
    for (const jet of this.bumperPlumes) jet.mesh.removeFromParent()
    try {
      // The merged bodies' shared palette shader (sharedPlain.ts), as the jet's and the hover's.
      this.detach = applySharedPlainShowroom(this.object)
    } finally {
      if (plumeMesh) this.object.add(plumeMesh)
      for (const jet of this.bumperPlumes) this.object.add(jet.mesh)
    }
  }

  private registerDetail(): void {
    this.detachDetail = registerVehicleDetail(this.object, (distance, remote) => {
      const next = detailLevel(distance, remote, this.detail)
      if (next === this.detail) return
      this.detail = next
      this.body.visible = next === 0
      this.lod1.visible = next === 1
      this.lod2.visible = next === 2
      this.wheelsGroup.visible = next === 0
      this.syncCover()
    })
  }

  private updateBatchedWheel(index: number): void {
    const h = this.wheelHandles[index]
    if (!h?.sideFlip || (!this.batchedSpin && !this.batchedCaliper)) return
    h.root.updateMatrix()
    h.scaleNode.updateMatrix()
    h.sideFlip.updateMatrix()
    this.batchedMat.multiplyMatrices(h.root.matrix, h.scaleNode.matrix).multiply(h.sideFlip.matrix)
    if (this.batchedCaliper) {
      this.batchedCaliper.setMatrixAt(index, this.batchedMat)
      this.batchedCaliper.instanceMatrix.needsUpdate = true
    }
    if (this.batchedSpin && h.spinner) {
      h.spinner.updateMatrix()
      this.batchedMat.multiply(h.spinner.matrix)
      this.batchedSpin.setMatrixAt(index, this.batchedMat)
      this.batchedSpin.instanceMatrix.needsUpdate = true
    }
  }

  private applyTyreScales(): void {
    const [rScale, wScale] = this.lastTyreScale
    for (let i = 0; i < this.wheelHandles.length; i++) {
      const h = this.wheelHandles[i]
      h.scaleNode.scale.set(h.baseWidthScale * wScale, h.baseRadiusScale * rScale, h.baseRadiusScale * rScale)
      this.updateBatchedWheel(i)
      if (h.trackPod) this.trackBatches?.set(i, h.trackPod)
    }
    this.trackBatches?.commit()
  }

  /** Triangle count of the close-up LOD0 body + wheels. */
  triangles(): number {
    let n = 0
    const countRoot = (root: T.Object3D) => {
      root.traverse(o => {
        if (!(o instanceof T.Mesh) || !o.visible) return
        const g = o.geometry
        const tris = (g.index ? g.index.count : g.attributes.position.count) / 3
        const instancedGear = o === this.batchedSpin || o === this.batchedCaliper || this.trackBatches?.meshes.includes(o as T.InstancedMesh)
        n += instancedGear ? tris * (o as T.InstancedMesh).count : tris
      })
    }
    countRoot(this.body)
    countRoot(this.wheelsGroup)
    return n
  }

  /**
   * The highest each wheel's hub may be drawn (body frame) so its tyre never touches or passes
   * through its arch at full compression (issue 450). Worked out per wheel from the arch outline
   * over it and the tyre's drawn radius; cached until the tyre size or the hub's z changes.
   * Track pods ride open chamfered wells solved on their own (track_stance.py): not clamped.
   */
  private readonly arches: readonly ArchOutline[]
  private readonly hubCap: { z: number; r: number; y: number }[] = []
  maxHubY(index: number, z: number): number {
    if (this.config === CYBER_CONFIG.tracks) return Infinity
    const r = this.shape.wheelRadius * this.lastTyreScale[0]
    let c = this.hubCap[index]
    if (!c || Math.abs(c.z - z) > 1e-3 || c.r !== r) {
      // Never below the drawing's own rest hub: a tyre tuned bigger than its arch (cyber.tireScale)
      // then overlaps the fender rather than being pushed into the ground.
      c = { z, r, y: Math.max(cyberMaxHubY(this.arches, this.shape.ground, z, r), this.restHubY() - this.shape.ground) }
      this.hubCap[index] = c
    }
    return c.y
  }

  /**
   * The drawn tyre or track pod's reach from its hub toward the support plane (issues 592, 639),
   * read from the tyre or track belt meshes this skin mounted, at their current steer, rock pitch,
   * spin and size. Null while the wheels are not drawn at full detail (the far levels draw plain
   * wheels at rest).
   */
  private readonly reachMatrix = new T.Matrix4()
  private readonly cleatInstanceMatrix = new T.Matrix4()
  private readonly cleatReachMatrix = new T.Matrix4()
  treadReach(index: number, normal: T.Vector3): number | null {
    const h = this.wheelHandles[index]
    if (!h || !this.wheelsGroup.visible) return null
    let reach = -Infinity
    for (const mesh of h.tyres ?? []) {
      if (meshToHubMatrix(mesh, h.root, this.reachMatrix)) reach = Math.max(reach, reachOf(treadPoints(mesh.geometry), normal, this.reachMatrix))
    }
    if (h.tyreSources?.length && h.sideFlip && h.spinner) {
      h.scaleNode.updateMatrix()
      h.sideFlip.updateMatrix()
      h.spinner.updateMatrix()
      this.reachMatrix.multiplyMatrices(h.scaleNode.matrix, h.sideFlip.matrix).multiply(h.spinner.matrix)
      for (const src of h.tyreSources) {
        const m = src.local ? this.cleatReachMatrix.multiplyMatrices(this.reachMatrix, src.local) : this.reachMatrix
        reach = Math.max(reach, reachOf(treadPoints(src.geometry), normal, m))
      }
    }
    const anim = h.fallbackTrack
    if (anim) {
      if (meshToHubMatrix(anim.belt, h.root, this.reachMatrix)) {
        reach = Math.max(reach, reachOf(treadPoints(anim.belt.geometry), normal, this.reachMatrix))
      }
      if (meshToHubMatrix(anim.cleats, h.root, this.reachMatrix)) {
        const points = treadPoints(anim.cleats.geometry)
        const arr = anim.cleats.instanceMatrix.array
        for (let c = 0; c < anim.cleatCount; c++) {
          this.cleatReachMatrix.multiplyMatrices(this.reachMatrix, this.cleatInstanceMatrix.fromArray(arr, c * 16))
          reach = Math.max(reach, reachOf(points, normal, this.cleatReachMatrix))
        }
      }
    }
    return Number.isFinite(reach) ? reach : null
  }

  setWheel(index: number, position: T.Vector3, steerAngle: number, spinAngle: number): void {
    const h = this.wheelHandles[index]
    if (!h || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)
      || !Number.isFinite(steerAngle) || !Number.isFinite(spinAngle)) return
    h.root.position.copy(position)
    const cap = this.maxHubY(index, position.z)
    if (h.root.position.y > cap) h.root.position.y = cap
    this.linkages?.setWheel(index, h.root.position, steerAngle)
    h.root.rotation.y = steerAngle
    if (h.fallbackTrack) {
      const anim = h.fallbackTrack
      anim.sprocket.rotation.x = spinAngle
      const run = -spinAngle * this.wheelRadius
      anim.belt.userData.trackScroll = run
      const count = anim.cleatCount
      const dummy = this.cleatDummy
      for (let c = 0; c < count; c++) {
        const sample = sampleTrackLoop(anim.path, anim.segLengths, anim.perimeter, run + (c / count) * anim.perimeter)
        dummy.position.set(0, sample.y, sample.z)
        dummy.rotation.set(-sample.angle, 0, 0)
        dummy.updateMatrix()
        anim.cleats.setMatrixAt(c, dummy.matrix)
      }
      anim.cleats.instanceMatrix.needsUpdate = true
    } else if (h.trackPod) {
      updateTrackPodScroll(h.trackPod, -spinAngle * this.wheelRadius, this.wheelRadius)
      this.trackBatches?.set(index, h.trackPod)
      this.trackBatches?.commit()
    } else if (h.spinner) {
      h.spinner.rotation.x = h.flipped ? -spinAngle : spinAngle
      this.updateBatchedWheel(index)
    }
  }

  setPodRock(index: number, pitchAngle: number): void {
    const h = this.wheelHandles[index]
    if (h?.trackRock && Number.isFinite(pitchAngle) && h.trackRock.rotation.x !== pitchAngle) {
      h.trackRock.rotation.x = pitchAngle
      if (h.trackPod) {
        this.trackBatches?.set(index, h.trackPod)
        this.trackBatches?.commit()
      }
    }
  }

  setTyreScale(radiusScale: number, widthScale: number): void {
    if (!Number.isFinite(radiusScale) || !(radiusScale > 1e-4) || !Number.isFinite(widthScale) || !(widthScale > 1e-4)) return
    this.lastTyreScale = [radiusScale, widthScale]
    this.applyTyreScales()
  }

  setWings(): void {}

  private applyStainlessWrap(): void {
    const t = Math.max(0, Math.min(1, cyberWrapTint.value))
    this.steel.color.copy(RAW_STAINLESS).lerp(this.lastBodyColor, t)
    this.paint.color.copy(RAW_TONNEAU).lerp(this.lastBodyColor, t * 0.65)
  }

  /**
   * `trim` (issue 529): the black cladding (arch trims, bumpers, sills, belly) takes it whole; the
   * cabin, a detailed cockpit, takes only a faint tint of its hue (trimTint.ts).
   */
  setColors(body: T.ColorRepresentation, accent: T.ColorRepresentation, trim?: T.ColorRepresentation): void {
    this.lastBodyColor.set(body)
    this.hasBodyColor = true
    this.applyStainlessWrap()
    this.accent.color.set(accent)
    this.springMat.color.set(accent)
    if (trim !== undefined) {
      const c = this.trimColour.set(trim)
      this.frame.color.copy(c)
      for (const [m, base] of this.cabinBase) trimTint(m.color, base, c)
    }
  }
  private readonly trimColour = new T.Color()
  /** The cabin's own colours, which the trim only tints. */
  private readonly cabinBase = new Map<T.MeshStandardMaterial, T.Color>([
    [this.trim, this.trim.color.clone()], [this.seat, this.seat.color.clone()], [this.trimLight, this.trimLight.color.clone()],
  ])

  setLights(braking: boolean, headlights = false, night = 1, fade?: number): void {
    const safeNight = Number.isFinite(night) ? Math.max(0, Math.min(1, night)) : 1
    const safeFade = fade !== undefined && Number.isFinite(fade) ? Math.max(0, Math.min(1, fade)) : safeNight
    const drlParam = Math.max(0, headlightDrl.value)
    const dark = Math.max(safeNight, safeFade)
    if (headlights !== this.lastHead || dark !== this.lastHeadNight || drlParam !== this.lastHeadDrl) {
      this.lastHead = headlights
      this.lastHeadNight = dark
      this.lastHeadDrl = drlParam
      const drl = 13.5 * drlParam
      const strength = headlights ? drl + (16.5 - drl) * dark : 0.35
      this.head.emissive.set(0xeef6ff).multiplyScalar(strength)
    }
    const mode = braking ? 2 : headlights ? 1 : 0
    const tailDark = Math.round(Math.max(0, Math.min(1, dark)) * 100)
    const tailKey = mode * 1000 + tailDark + (headlights ? 200 : 0)
    if (tailKey !== this.lastTail) {
      this.lastTail = tailKey
      if (this.splitTail) {
        // Only the tall corner lenses and the short center stop lamp flare.
        // Keep the long running blade visible and expose the dark gaps.
        this.tail.emissive.set(0xff0008).multiplyScalar(braking ? 18 : headlights ? 0.22 : 0.04)
        this.running.emissive.set(0xff0208).multiplyScalar(headlights ? 0.4 + 0.4 * dark : 0.18)
      } else {
        this.tail.emissive.set(0xff1608).multiplyScalar(braking ? 16.0 : headlights ? 6.8 * (0.3 + 0.7 * dark) : 0.4)
      }
      this.amber.emissive.set(0xff7808).multiplyScalar(headlights ? 1.0 * (0.35 + 0.65 * dark) : 0)
    }
  }

  setThrusters(jets: Jets | null, dt: number, water?: PlumeWater): void {
    const plume = this.plume
    if (!plume) return
    const { pitch, roll, yaw, belly, boost, retro } = jets ?? IDLE_JETS
    // Positive torque about X lifts the nose, positive Z lifts the right side.
    // The four existing per-port uniforms control both cone length and light.
    const attitude = Math.max(Math.abs(pitch), Math.abs(roll))
    const base = Math.max(belly, attitude * 0.78)
    const gain = belly ? 0.75 : 1
    const frontLeft = (pitch - roll) * gain, frontRight = (pitch + roll) * gain
    // A zero-strength exhaust still submits both water halves and extends
    // the Lab bounds below the tires. Keep it out of the idle draw entirely.
    plume.mesh.visible = boost > 0 || base > 0
    plume.setPortPush(frontLeft, frontRight, -frontRight, -frontLeft, true)
    plume.setLevels(boost * 1.85, boost * 1.6, base * 1.65, base * 1.65, 0.95, 0.95)
    if (water) plume.setWater(water, dt)
    for (let i = 0; i < this.bumperPlumes.length; i++) {
      const jet = this.bumperPlumes[i], port = BUMPER_PORTS[i]
      // For left yaw, exhaust to the right at the front and left at the rear.
      const power = port.dir[0] ? yaw * Math.sign(port.dir[0] * port.z) : retro
      if (!(power > 0) && !jet.mesh.visible) continue
      jet.mesh.visible = power > 0
      jet.setLevels(power * 1.4, power * 1.85, 0, 0)
      jet.setWater(water, dt)
    }
  }

  drawCoveredParts(draw: () => void): void {
    const prevBody = this.body.visible, prevL1 = this.lod1.visible, prevL2 = this.lod2.visible, prevW = this.wheelsGroup.visible
    this.body.visible = true; this.lod1.visible = true; this.lod2.visible = true; this.wheelsGroup.visible = true
    const plume = this.plume
    const previous = plume?.levels
    const wasFiring = plume?.mesh.visible
    if (plume) plume.mesh.visible = true
    const active = this.bumperPlumes.map(jet => jet.mesh.visible)
    for (const jet of this.bumperPlumes) jet.mesh.visible = true
    if (plume) plume.setLevels(1, 1.2, 1.2, 1.4, 0.9, 0.95)
    // Config 0 is the only Cyber variant warmed during covered boot, so temporarily mount the
    // procedural solar tonneau here too when enabled on this channel: swapping to Leviathan and
    // unfolding the 3x3 canopy then compiles zero pipelines mid-play (#408).
    const tempSolar = !this.solar.isEnabled && cyberSolarArray.value >= 1
    let detachSolar: (() => void) | undefined
    if (tempSolar) {
      this.solar.setEnabled(true)
      if (typeof window !== 'undefined') detachSolar = applySharedPlainShowroom(this.solar.object)
    }
    const moving = this.solarDraws[0]
    if (moving) moving.update(true)
    try {
      this.solar.drawCoveredParts(draw)
    } finally {
      if (moving) moving.update(this.solar.fold > 0)
      detachSolar?.()
      if (tempSolar) this.solar.setEnabled(false)
      this.bumperPlumes.forEach((jet, i) => { jet.mesh.visible = active[i] })
      if (plume && previous) {
        plume.mesh.visible = !!wasFiring
        plume.setLevels(...previous, 0.95, 0.95)
      }
      this.body.visible = prevBody; this.lod1.visible = prevL1; this.lod2.visible = prevL2; this.wheelsGroup.visible = prevW
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unlistenWrap()
    this.clearGeometry()
    for (const jet of this.bumperPlumes) jet.dispose()
    this.bumperPlumes.length = 0
    this.plume?.dispose()
    this.plume = null
    this.solar.dispose()
    this.object.removeFromParent()
    retire(this.object)
    for (const m of this.sources) m.dispose()
  }
}
