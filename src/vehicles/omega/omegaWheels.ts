/**
 * The Omega's running gear, drawn (issue 451): every wheel of a build in two instanced draws,
 * the rubber and the metal, so four wheels or six cost the same. Each instance is placed once
 * a frame from the suspension: where its hub is, how far it is steered, how far it has turned.
 *
 *   road     smooth tire carcass on a five spoke wheel (unified procedural `tyre` shader supplies tread)
 *   offroad  the same wheel, drawn larger and wider, with macro 3D outer-shoulder buttress lugs only
 *            (Option A Hybrid: smooth crown driven by the unified `tyre` shader, zero double-stacking)
 *   tracks   a triangular pod on each hub: a rubber belt round a drive sprocket and two idlers.
 *            A pod does not spin; it rocks on its hub to lie along the ground, and its belt
 *            runs: the belt is BELT_LINKS rigid links, each with a cleat, carried round the
 *            pod's outline by how far the pod has travelled. No vertex moves and no texture
 *            scrolls; each link is an instance placed once a frame.
 *
 * Everything is built at the standard size, axle along X, and scaled per instance, so the live
 * tyre size setting moves no vertices.
 *
 * In the browser road and offroad wheels are swapped for the sculpted omega-wheel (adoptGlb),
 * one instanced draw a material. Track pods keep the shapes here, whose belt runs link by link.
 */
import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import { retainVehicleGeometry, releaseVehicleGeometry } from '../skins/geometryLifetime'
import { DynamicMeshBatch } from '../skins/dynamicBatch'
import { mergedMaterial, mergedSurfaces } from '../skins/mergeStatic'
import { meshToHubMatrix, treadPoints, treadReach } from '../skins/treadReach'
import { Batch, craftMaterial, disposeCraft } from './craftKit'
import { OMEGA, OMEGA_COLOURS } from './omegaBody'
import type { OmegaRunningGear } from './omegaChassis'
import { bakeGlbNode, outerRadius } from './omegaGlb'
import { OmegaTrackBatches } from './omegaTrackBatches'
import {
  TRACK_POD_HALF_WIDTH, TRACK_POD_TARGET_LENGTH,
  mountTrackPodCorner, updateTrackPodAnim, type TrackPodHandle,
} from '../trackPod'

interface WheelSurface {
  roles: readonly string[]
  geometry: T.BufferGeometry
}

const wheelTemplates = new WeakMap<T.Object3D, Map<string, WheelSurface[]>>()

/**
 * Find the contact points of the wheel a build mounts from `node` at `width` (adoptGlb's own
 * surfaces), so the first such truck in play finds them ready (issue 592, treadWarm.ts).
 */
export function warmOmegaTread(node: T.Object3D, width: number): void {
  for (const surface of wheelSurfaces(node, width, false)) treadPoints(surface.geometry)
}

function wheelSurfaces(node: T.Object3D, width: number, fitWidth: boolean): WheelSurface[] {
  let variants = wheelTemplates.get(node)
  const key = `${fitWidth ? "fit" : "stock"}:${width}`
  const cached = variants?.get(key)
  if (cached) return cached

  const baked = bakeGlbNode(node, null, 'omega-wheel')
  const radius = outerRadius(baked)
  if (!(radius > 0 && Number.isFinite(radius))) throw new Error('Omega wheel has no usable tread')
  const radialScale = OMEGA.wheelRadius / radius
  let axialScale = 1 / width
  if (fitWidth) {
    const box = new T.Box3().setFromObject(baked)
    const measured = box.max.x - box.min.x
    if (measured > 1e-4) axialScale = OMEGA.wheelWidth / measured
  }
  const raw: { role: string; geometry: T.BufferGeometry }[] = []
  for (const mesh of baked.children) {
    if (mesh instanceof T.Mesh) raw.push({
      role: mesh.material.name,
      geometry: mesh.geometry.scale(axialScale, radialScale, radialScale),
    })
  }
  // Merge <= 4 wheel surfaces with 'tyre' sorted to slot 0 into one surfaceId-packed geometry
  // so sculpted Omega wheels draw in ONE InstancedMesh hitting the existing tyre4 pipeline (#445).
  const distinctRoles: string[] = []
  for (const entry of raw) if (!distinctRoles.includes(entry.role)) distinctRoles.push(entry.role)
  const tyreIdx = distinctRoles.indexOf('tyre')
  if (!fitWidth && tyreIdx < 0) throw new Error('Omega wheel has no tyre')
  let surfaces: WheelSurface[] = []
  if (tyreIdx >= 0 && distinctRoles.length >= 2 && distinctRoles.length <= 4) {
    const orderedRoles = ['tyre', ...distinctRoles.filter(r => r !== 'tyre')]
    const parts = raw.map(entry => {
      const slot = orderedRoles.indexOf(entry.role)
      const g = entry.geometry.index ? entry.geometry.toNonIndexed() : entry.geometry.clone()
      for (const attr of Object.keys(g.attributes)) {
        if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') g.deleteAttribute(attr)
      }
      if (!g.attributes.normal) g.computeVertexNormals()
      const count = g.attributes.position.count
      if (!g.attributes.uv) g.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2))
      g.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(count).fill(slot), 1))
      g.clearGroups()
      return g
    })
    const merged = mergeGeometries(parts, false)
    for (const p of parts) p.dispose()
    if (merged) {
      merged.computeBoundingBox()
      merged.computeBoundingSphere()
      for (const entry of raw) entry.geometry.dispose()
      surfaces = [{ roles: orderedRoles, geometry: merged }]
    }
  }
  if (surfaces.length === 0) {
    surfaces = raw.map(({ role, geometry }) => ({ roles: [role], geometry }))
  }
  if (!variants) wheelTemplates.set(node, variants = new Map())
  variants.set(key, surfaces)
  return surfaces
}

/** A pod's belt runs round these three centres (z along the body, y up from the hub), at POD_CORNER. */
const POD_CENTRES: readonly (readonly [number, number])[] = [[0, 0.02], [-0.5, -0.34], [0.5, -0.34]]
const POD_CORNER = 0.15
/** From a pod's hub down to the bottom of its belt, at size 1: what stands in for a wheel's radius. */
export const POD_RADIUS = 0.34 + POD_CORNER
const POD_WIDTH = 0.4
/** The belt's thickness, and how many links carry it round. */
const BELT_THICK = 0.045
export const BELT_LINKS = 28

/** The outline of a belt round `centres` at distance `r`, counter-clockwise, as shape points. */
function beltOutline(centres: readonly (readonly [number, number])[], r: number, steps = 6): T.Vector2[] {
  const points: T.Vector2[] = [], n = centres.length
  // Signed area decides which way round the centres run, so the arcs always bulge outward.
  let area = 0
  for (let i = 0; i < n; i++) { const a = centres[i], b = centres[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1] }
  const order = area > 0 ? [...centres] : [...centres].reverse()
  for (let i = 0; i < n; i++) {
    const before = order[(i + n - 1) % n], at = order[i], after = order[(i + 1) % n]
    // Outward normals of the edge arriving and the edge leaving this corner.
    let from = Math.atan2(at[1] - before[1], at[0] - before[0]) - Math.PI / 2
    let to = Math.atan2(after[1] - at[1], after[0] - at[0]) - Math.PI / 2
    while (to < from) to += Math.PI * 2
    for (let s = 0; s <= steps; s++) {
      const angle = from + (to - from) * s / steps
      points.push(new T.Vector2(at[0] + Math.cos(angle) * r, at[1] + Math.sin(angle) * r))
    }
  }
  return points
}

/** The belt's centre line as a closed run of points with the distance to each, and its whole length. */
function beltPath(): { points: T.Vector2[]; at: number[]; length: number } {
  const points = beltOutline(POD_CENTRES, POD_CORNER - BELT_THICK / 2, 8), at = [0]
  for (let i = 1; i <= points.length; i++) at.push(at[i - 1] + points[i % points.length].distanceTo(points[i - 1]))
  return { points, at, length: at[points.length] }
}
const BELT = beltPath()
/** A link's length along the belt. */
const LINK = BELT.length / BELT_LINKS

export interface BeltPlace { y: number; z: number; turn: number }
/**
 * Where the belt is `s` metres round its run, in a pod's own frame at size 1: `y` up from the
 * hub, `z` along the body (-Z is forward), and the turn about X that lays a link along the
 * belt there with its cleat outward. Travelling forward, the links on the ground run back.
 */
export function beltAt(s: number, out: BeltPlace): BeltPlace {
  const { points, at, length } = BELT, n = points.length
  const safeS = Number.isFinite(s) ? s : 0
  const d = ((safeS % length) + length) % length
  let i = 0
  while (i < n - 1 && at[i + 1] <= d) i++
  const a = points[i], b = points[(i + 1) % n], span = at[i + 1] - at[i], t = span > 0 ? (d - at[i]) / span : 0
  const ta = b.x - a.x, ty = b.y - a.y
  // The outline was drawn with x along the body; the pod's z runs the other way.
  out.y = a.y + ty * t
  out.z = -(a.x + ta * t) + 0
  out.turn = Math.atan2(-ty, -ta)
  return out
}

export class OmegaWheels {
  readonly object = new T.Group()
  /** The rubber (InstancedMesh), then the metal (plain DynamicMeshBatch sharing merged16|s). */
  readonly meshes: (T.InstancedMesh | DynamicMeshBatch)[] = []
  private readonly matrix = new T.Matrix4()
  private readonly place = new T.Vector3()
  private readonly turn = new T.Quaternion()
  private readonly size = new T.Vector3()
  private readonly euler = new T.Euler(0, 0, 0, 'YXZ')
  private readonly link = new T.Matrix4()
  private readonly linkTurn = new T.Quaternion()
  private readonly beltPlace: BeltPlace = { y: 0, z: 0, turn: 0 }
  /** The sculpted wheel is a left-hand one (hub face toward -X): right-hand instances turn half round. */
  private mirrored = false
  /** Shared track pod handles when mounted in place of the headless fallback links. */
  private readonly glbPods: TrackPodHandle[] = []
  private readonly ownedPodGeos: T.BufferGeometry[] = []
  private trackBatches: OmegaTrackBatches | null = null
  private static readonly X = new T.Vector3(1, 0, 0)
  private static readonly ONE = new T.Vector3(1, 1, 1)

  /** True once the shared industrial track-pod GLB has replaced the headless fallback links. */
  get hasGlbPods(): boolean { return this.glbPods.length > 0 }
  get mounted(): boolean {
    return this.gear === 'tracks' ? this.glbPods.length === this.count : this.mirrored && this.meshes.length > 0
  }

  /**
   * Find each wheel surface's contact points now, at mounting, not on the first seated frame. Only
   * for the mounted stock wheel (shared, and found by the loading cover): the stand-in each truck
   * builds is replaced in a browser before it is seated, so it is left to the first seat.
   */
  private warmTread(): void {
    if (this.seatsTyres) {
      for (const mesh of this.meshes) if (mesh instanceof T.InstancedMesh) treadPoints(mesh.geometry)
    }
  }

  /** True when this running gear seats its drawn tyres or track pods on the drawn ground (issues 592, 639). */
  get seatsTyres(): boolean { return true }

  /**
   * How far wheel or track pod `index`'s drawn contact geometry reaches from its hub along
   * `-normal` (the support plane's normal in the body's frame) at this steer, spin (rock angle for
   * a pod), size, width and belt run, read from the drawn geometry itself, as `set` would place it
   * (issues 592, 639).
   */
  treadReach(index: number, normal: T.Vector3, x: number, steer: number, spin: number, size: number, width: number, run = 0): number | null {
    if (this.glbPods.length > 0) {
      const pod = this.glbPods[index]
      if (!pod || pod.belts.length === 0) return null
      pod.root.rotation.y = steer
      pod.scaleNode.scale.set(pod.baseWidthScale * width, pod.baseRadiusScale * size, pod.baseRadiusScale * size)
      pod.rock.rotation.x = spin
      let reach = -Infinity
      for (const belt of pod.belts) {
        if (meshToHubMatrix(belt, pod.root, this.matrix)) {
          reach = Math.max(reach, treadReach(treadPoints(belt.geometry), normal, this.matrix))
        }
      }
      return Number.isFinite(reach) ? reach : null
    }
    if (this.gear === 'tracks') {
      const belt = this.meshes[0]
      if (!belt || !Number.isFinite(size) || !(size > 1e-6) || !Number.isFinite(width) || !(width > 1e-6)) return null
      const safeSteer = Number.isFinite(steer) ? steer : 0
      const safeSpin = Number.isFinite(spin) ? spin : 0
      const safeRun = Number.isFinite(run) ? run : 0
      this.euler.set(safeSpin, safeSteer, 0)
      this.matrix.compose(this.place.set(0, 0, 0), this.turn.setFromEuler(this.euler), this.size.set(width, size, size))
      const points = treadPoints(belt.geometry)
      let reach = -Infinity
      for (let k = 0; k < BELT_LINKS; k++) {
        const at = beltAt(k * LINK - safeRun / size, this.beltPlace)
        this.link.compose(this.place.set(0, at.y, at.z), this.linkTurn.setFromAxisAngle(OmegaWheels.X, at.turn), OmegaWheels.ONE).premultiply(this.matrix)
        reach = Math.max(reach, treadReach(points, normal, this.link))
      }
      return Number.isFinite(reach) ? reach : null
    }
    if (this.mirrored && x > 0) this.euler.set(-spin, steer + Math.PI, 0)
    else this.euler.set(spin, steer, 0)
    this.matrix.compose(this.place.set(0, 0, 0), this.turn.setFromEuler(this.euler), this.size.set(width, size, size))
    let reach = -Infinity
    for (const mesh of this.meshes) {
      if (!(mesh instanceof T.InstancedMesh)) continue
      reach = Math.max(reach, treadReach(treadPoints(mesh.geometry), normal, this.matrix))
    }
    return reach
  }

  constructor(readonly gear: OmegaRunningGear, readonly count: number) {
    this.object.name = `omega-${gear}`
    const rubber = gear === 'tracks'
      ? craftMaterial('track', 0x17191d, { roughness: 0.90, metalness: 0.02 })
      : craftMaterial('tyre', 0x0a0a0b, { roughness: 0.95 })
    if (gear === 'tracks') rubber.userData.trackWidth = TRACK_POD_HALF_WIDTH * 2
    const steel = craftMaterial('chrome', OMEGA_COLOURS.steel, { roughness: 0.35, metalness: 0.9 })
    const b = new Batch()
    if (gear === 'tracks') this.pod(b, rubber, steel)
    else this.wheel(b, rubber, steel, gear === 'offroad')
    const holder = new T.Group()
    for (const part of b.build(holder, this.object.name)) {
      const isSteel = part.material === steel
      // A pod's rubber is its belt: one instance a link. Steel hub/frame uses plain DynamicMeshBatch
      // so it shares the non-instanced merged16|s showroom PBR pipeline instead of compiling a duplicate
      // instanced shader during stageFleet / drawCoveredGear (#151).
      const mesh: T.InstancedMesh | DynamicMeshBatch = isSteel
        ? new DynamicMeshBatch(part.geometry, steel, count)
        : new T.InstancedMesh(part.geometry, part.material, gear === 'tracks' && part.material === rubber ? count * BELT_LINKS : count)
      if (isSteel) part.geometry.dispose()
      mesh.name = part.name
      mesh.castShadow = mesh.receiveShadow = true
      // The wheels never leave the body: one fixed sphere round it, so no bounds scan runs each frame.
      const sphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 5.5)
      if (mesh instanceof T.InstancedMesh) mesh.boundingSphere = sphere
      else mesh.geometry.boundingSphere = sphere
      this.meshes.push(mesh)
      this.object.add(mesh)
    }
    for (let i = 0; i < count; i++) this.set(i, 0, 0, 0, 0, 0, 1, 1)
    this.commit()
  }

  /** A wheel at the standard size (Option A Hybrid): smooth crown for the unified `tyre` shader, macro outer-shoulder lugs on offroad only, dark rim, steel hub and five spokes. */
  private wheel(b: Batch, rubber: T.Material, steel: T.Material, knobbly: boolean): void {
    const r = OMEGA.wheelRadius, w = OMEGA.wheelWidth, side: [number, number, number] = [0, 0, Math.PI / 2]
    b.add(rubber, new T.CylinderGeometry(r, r, w, 24, 1, true), [0, 0, 0], side)
    // Inward-facing inner rim barrel sealing the recess between the two sidewall rings (#1280).
    const innerBarrel = new T.CylinderGeometry(r * 0.6, r * 0.6, w, 24, 1, true)
    const idx = innerBarrel.index!
    for (let i = 0; i < idx.count; i += 3) {
      const b1 = idx.getX(i + 1)
      idx.setX(i + 1, idx.getX(i + 2))
      idx.setX(i + 2, b1)
    }
    innerBarrel.computeVertexNormals()
    b.add(rubber, innerBarrel, [0, 0, 0], side)
    for (const end of [-1, 1]) {
      b.add(rubber, new T.RingGeometry(r * 0.6, r, 24), [end * w / 2, 0, 0], [0, end * Math.PI / 2, 0])
      // The rim's dark backing disc, set in from the sidewall.
      b.add(rubber, new T.CylinderGeometry(r * 0.6, r * 0.6, 0.02, 16), [end * (w / 2 - 0.05), 0, 0], side)
      b.add(steel, new T.CylinderGeometry(0.1, 0.1, 0.04, 10), [end * (w / 2 - 0.03), 0, 0], side)
      for (let s = 0; s < 5; s++) {
        const a = s / 5 * Math.PI * 2
        b.box(steel, [0.02, r * 0.5, 0.06], [end * (w / 2 - 0.04), Math.cos(a) * r * 0.35, Math.sin(a) * r * 0.35], [a, 0, 0])
      }
    }
    // Option A Hybrid (PATTERN.md Rule 10): road tyres stay 100% smooth; off-road adds macro 3D
    // outer-shoulder buttress lugs strictly on the sidewall edge (never on the crown!).
    if (knobbly) {
      const count = 16, pitch = (Math.PI * 2 * r) / count
      for (const sgn of [-1, 1]) {
        const half = sgn < 0 ? 0 : 0.5
        for (let k = 0; k < count; k++) {
          const a = ((k + half) / count) * Math.PI * 2
          const deep = r * (k % 2 === 0 ? 0.14 : 0.09)
          const rc = r * 0.96 - deep * 0.45
          b.box(rubber, [0.028, deep, pitch * 0.44], [sgn * w * 0.495, Math.cos(a) * rc, Math.sin(a) * rc], [a, 0, 0])
        }
      }
    }
  }

  /** A track pod at size 1: one belt link with its cleat (the belt is BELT_LINKS of them), and the pod's wheels and frame in steel. */
  private pod(b: Batch, rubber: T.Material, steel: T.Material): void {
    // The link lies along Z with its outer face up; a little long, so neighbours overlap round the corners.
    b.box(rubber, [POD_WIDTH, BELT_THICK, LINK * 1.12], [0, 0, 0])
    b.box(rubber, [POD_WIDTH, 0.03, LINK * 0.42], [0, BELT_THICK / 2 + 0.015, 0])
    const side: [number, number, number] = [0, 0, Math.PI / 2]
    // The drive sprocket on the hub and an idler at each foot, inside the belt.
    b.add(steel, new T.CylinderGeometry(0.1, 0.1, POD_WIDTH * 0.8, 10), [0, POD_CENTRES[0][1], 0], side)
    for (const [z, y] of POD_CENTRES.slice(1)) b.add(steel, new T.CylinderGeometry(0.1, 0.1, POD_WIDTH * 0.8, 10), [0, y, z], side)
    // The frame that joins them: two struts down from the hub and a beam along the foot.
    for (const sign of [-1, 1]) b.box(steel, [0.06, 0.04, 0.62], [0, -0.16, sign * 0.25], [sign * 0.62, 0, 0])
    b.box(steel, [0.06, 0.05, 1], [0, -0.34, 0])
  }

  /**
   * Place wheel `i`: its hub in the body's frame, its steering angle about +Y, how far it has
   * turned about its axle (for a pod, how far it rocks), its size and width as multiples of
   * the standard, and for a pod how far it has travelled, metres, which runs its belt.
   */
  set(i: number, x: number, y: number, z: number, steer: number, spin: number, size: number, width: number, run = 0): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
      || !Number.isFinite(steer) || !Number.isFinite(spin)
      || !Number.isFinite(size) || !(size > 1e-6)
      || !Number.isFinite(width) || !(width > 1e-6)) return
    const safeRun = Number.isFinite(run) ? run : 0
    if (this.glbPods.length > 0) {
      const pod = this.glbPods[i]
      if (!pod) return
      pod.root.position.set(x, y, z)
      pod.root.rotation.y = steer
      pod.scaleNode.scale.set(pod.baseWidthScale * width, pod.baseRadiusScale * size, pod.baseRadiusScale * size)
      updateTrackPodAnim(pod, spin, safeRun, POD_RADIUS)
      this.trackBatches?.set(i, pod)
      return
    }
    // Turned half round about +Y, the same roll needs the opposite turn about the wheel's own axle.
    if (this.mirrored && x > 0) this.euler.set(-spin, steer + Math.PI, 0)
    else this.euler.set(spin, steer, 0)
    this.matrix.compose(this.place.set(x, y, z), this.turn.setFromEuler(this.euler), this.size.set(width, size, size))
    if (this.gear !== 'tracks') {
      for (const mesh of this.meshes) {
        if (mesh instanceof DynamicMeshBatch) mesh.setMatrixAt(i, this.matrix, false)
        else mesh.setMatrixAt(i, this.matrix)
      }
      return
    }
    const [belt, frame] = this.meshes
    if (frame instanceof DynamicMeshBatch) frame.setMatrixAt(i, this.matrix, false)
    else frame.setMatrixAt(i, this.matrix)
    for (let k = 0; k < BELT_LINKS; k++) {
      const at = beltAt(k * LINK - safeRun / size, this.beltPlace)
      this.link.compose(this.place.set(0, at.y, at.z), this.linkTurn.setFromAxisAngle(OmegaWheels.X, at.turn), OmegaWheels.ONE).premultiply(this.matrix)
      belt.setMatrixAt(i * BELT_LINKS + k, this.link)
    }
  }

  /**
   * Mount the generated track pod in place of the
   * headless fallback links so Cyber and Omega run identical industrial Mattracks pods with
   * spinning Track_Sprocket and scrolling Track_Belt. Call with showroom detached.
   */
  adoptTrackPodGlb(
    podScene: T.Object3D,
    map: (name: string) => T.Material,
    sides?: readonly number[],
    isBeltMaterial?: (mat: T.Material, meshName: string) => boolean,
  ): void {
    if (this.gear !== 'tracks' || this.glbPods.length > 0) return
    const removed = this.meshes.slice()
    for (const mesh of removed) {
      mesh.removeFromParent()
      releaseVehicleGeometry(mesh.geometry)
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.dispose()
      if (mesh instanceof T.InstancedMesh) mesh.dispose()
    }
    this.meshes.length = 0
    if (removed.length) retire(...removed)
    for (let i = 0; i < this.count; i++) {
      const side = sides?.[i] ?? (i % 2 === 0 ? -1 : 1)
      const pod = mountTrackPodCorner({
        podScene,
        side,
        targetRadius: POD_RADIUS,
        targetLength: TRACK_POD_TARGET_LENGTH,
        targetHalfWidth: TRACK_POD_HALF_WIDTH,
        namePrefix: `omega-track-pod-${i}`,
        mapMaterial: map,
        isBeltMaterial,
        owned: this.ownedPodGeos,
      })
      this.glbPods.push(pod)
    }
    const template = this.glbPods[0]
    if (podScene.userData.compactTrackHardware === true && template?.belts.length === 1 && template.sprocket?.children.length) {
      this.trackBatches = new OmegaTrackBatches(template, this.count)
      this.object.add(...this.trackBatches.meshes)
    } else {
      for (const pod of this.glbPods) this.object.add(pod.root)
    }
    for (const pod of this.glbPods) for (const belt of pod.belts) treadPoints(belt.geometry)
    for (let i = 0; i < this.count; i++) this.set(i, 0, 0, 0, 0, 0, 1, 1, 0)
    this.commit()
  }

  /**
   * Draw the sculpted omega-wheel in place of the shapes above: road and offroad gear only. The
   * file's wheel is baked at the build's size (`tyre` and `width` times the standard); it is
   * brought back to the standard size, its outer radius OMEGA.wheelRadius so the tread meets the
   * ground where the suspension's ray does, and `set` scales it as before. Call with the
   * showroom detached, then place every wheel again.
   */
  adoptGlb(node: T.Object3D, width: number, map: (name: string) => T.Material, replace = false): void {
    if (this.gear === 'tracks' || (this.mirrored && !replace)) return
    const surfaces = wheelSurfaces(node, width, replace)
    const keepSharedMaterials = this.mirrored
    const removed = this.meshes.slice()
    for (const mesh of removed) {
      mesh.removeFromParent()
      releaseVehicleGeometry(mesh.geometry)
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!keepSharedMaterials || mergedSurfaces.has(m)) m.dispose()
      }
      if (mesh instanceof T.InstancedMesh) mesh.dispose()
    }
    this.meshes.length = 0
    if (removed.length) retire(...removed)
    for (const { geometry, roles } of surfaces) {
      let material: T.Material
      if (roles.length > 1) {
        const mapped = roles.map(r => map(r))
        material = mapped.every(m => m instanceof T.MeshStandardMaterial)
          ? mergedMaterial(mapped as T.MeshStandardMaterial[])
          : mapped[0]
      } else {
        material = map(roles[0])
      }
      const mesh = new T.InstancedMesh(retainVehicleGeometry(geometry), material, this.count)
      mesh.name = roles.length > 1 ? `${this.object.name}:wheel` : `${this.object.name}:${roles[0]}`
      mesh.castShadow = mesh.receiveShadow = true
      mesh.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 5.5)
      this.meshes.push(mesh)
      this.object.add(mesh)
    }
    this.mirrored = true
    this.warmTread()
    for (let i = 0; i < this.count; i++) this.set(i, 0, 0, 0, 0, 0, 1, 1)
    this.commit()
  }

  /** Send this frame's placements to the renderer. */
  commit(): void {
    this.trackBatches?.commit()
    for (const mesh of this.meshes) {
      if (mesh instanceof DynamicMeshBatch) mesh.commit()
      else mesh.instanceMatrix.needsUpdate = true
    }
  }

  /** Triangles drawn: each instanced mesh times its instances, plus any plain batch or mounted GLB track pods. */
  get triangles(): number {
    let n = 0
    for (const mesh of this.meshes) {
      const mult = mesh instanceof T.InstancedMesh ? mesh.count : 1
      n += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3 * mult
    }
    if (this.trackBatches) {
      for (const mesh of this.trackBatches.meshes) {
        n += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3 * mesh.count
      }
      return n
    }
    for (const pod of this.glbPods) {
      pod.root.traverse(o => {
        if (o instanceof T.Mesh) n += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3
      })
    }
    return n
  }

  dispose(): { geometries: number; materials: number } {
    for (const mesh of this.meshes) if (mesh instanceof T.InstancedMesh) mesh.dispose()
    this.trackBatches?.dispose()
    this.trackBatches = null
    // Body materials belong to OmegaBody. Each pod corner retained its own geometry reference.
    const podRoots = this.glbPods.map(pod => pod.root)
    for (const root of podRoots) root.removeFromParent()
    if (podRoots.length) retire(...podRoots)
    for (const geo of this.ownedPodGeos) releaseVehicleGeometry(geo)
    this.ownedPodGeos.length = 0
    this.glbPods.length = 0
    return disposeCraft(this.object)
  }
}
