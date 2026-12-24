import * as THREE from 'three/webgpu'
import type { System } from '../../core/Game'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { ARCHIPELAGO_LOOK } from './archipelagoCascades'
import { nearEnclosurePlan } from './caves/enclosurePlan'
import { lavaSurfaceAt } from './lava'
import { rng, subSeed } from './noise'
import { distanceToPolyline } from './raster'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import type { RAPIER } from '../../core/physics'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { SpringFlora } from './springFlora'
import { chainShape, geometryPoints, plantChain, plantChainContact, type ChainShape } from './plantChain'
import { stationaryHistory } from './chainSlots'
import { addPartingPlants, landPartKey, landPartPatch, landPartingPosition, type PartingPlant } from './landParting'

/**
 * Procedural giant fern rosette geometry with two discrete LODs (#571, reshaped for #864).
 * Uses position, normal, and botanical vertex colour attributes (plus instanced matrix/colour
 * = 5 vertex buffers, strictly within WebGPU/mobile limits).
 *
 * Near: each frond is a rachis that rises, arches over and droops, carrying paired pinnae. A pinna
 * is two half blades folded in a shallow V along its own midrib, swept toward the frond's tip,
 * bowed up and then drooping at its point. The halves share no vertices across the fold, so the
 * crease shades as a crease while each half shades smoothly along its length.
 * Far: the same arch as one folded lance blade a frond, for stands past the near range.
 * Budgets: 1,408 triangles near and at most 150 far, the counts this plant has always had.
 */
export function buildFernGeometry(near: boolean): THREE.BufferGeometry {
  const positions: number[] = []
  const colors: number[] = []
  const indices: number[] = []
  type V3 = [number, number, number]
  const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const unit = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
  /** A vertex. `light` runs 0 at the mossy crown and midribs to 1 at sunlit blade edges and tips. */
  const vertex = (p: V3, light: number): number => {
    positions.push(p[0], p[1], p[2])
    const g = Math.min(1, Math.max(0, light))
    colors.push(0.58 + 0.44 * g, 0.72 + 0.40 * g, 0.50 + 0.34 * g)
    return positions.length / 3 - 1
  }
  const at = (i: number): V3 => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]
  /** A triangle wound so its face normal sides with `up`, the leaf's upper surface. */
  const tri = (a: number, b: number, c: number, up: V3) => {
    const pa = at(a), n = cross(add(at(b), pa, -1), add(at(c), pa, -1))
    if (dot(n, up) >= 0) indices.push(a, b, c)
    else indices.push(a, c, b)
  }
  const fronds = near ? 8 : 6
  const steps = near ? 10 : 6
  const pairs = 13
  for (let f = 0; f < fronds; f++) {
    // Two whorls: long outer fronds that arch right over, and shorter younger ones standing inside them.
    const inner = f % 2 === 1
    const angle = (f * Math.PI * 2) / fronds + (inner ? 0.21 : -0.06) + 0.11 * Math.sin(f * 2.4)
    const out: V3 = [Math.cos(angle), 0, Math.sin(angle)]
    const side: V3 = [-out[2], 0, out[0]]
    const length = (inner ? 2.05 : 2.75) + (f % 3) * 0.2
    const rise = inner ? 1.34 : 1.12, fall = inner ? -0.28 : -0.78
    // The rachis, by integrating its elevation angle from `rise` at the crown down to `fall` at the tip.
    const FINE = 40
    const spine: { p: V3; t: V3; n: V3 }[] = []
    let p: V3 = [0, 0, 0]
    for (let i = 0; i <= FINE; i++) {
      const u = i / FINE
      const el = rise + (fall - rise) * Math.pow(u, 1.25)
      const t: V3 = [out[0] * Math.cos(el), Math.sin(el), out[2] * Math.cos(el)]
      spine.push({ p, t, n: unit(cross(side, t)) })
      p = add(p, t, length / FINE)
    }
    const frame = (u: number) => {
      const x = Math.min(FINE - 1e-6, Math.max(0, u * FINE)), i = Math.floor(x), k = x - i
      const a = spine[i], b = spine[i + 1]
      return {
        p: add(a.p, add(b.p, a.p, -1), k),
        t: unit(add(a.t, add(b.t, a.t, -1), k)),
        n: unit(add(a.n, add(b.n, a.n, -1), k)),
      }
    }
    if (!near) {
      // One folded lance blade: a keel along the rachis and two edges raised off it.
      const rows: number[][] = []
      for (let i = 0; i <= steps; i++) {
        const u = i / steps, fr = frame(u)
        // Never quite a point: a blade that closes to nothing leaves its last edge vertices without a normal.
        const half = 0.62 * Math.pow(Math.sin(Math.PI * (0.07 + 0.89 * u)), 0.8) * (1 - 0.25 * u)
        const edge = (s: number) => add(add(fr.p, side, s * half), fr.n, half * 0.34)
        // Each half keeps its own keel vertex so the fold shades as a fold.
        rows.push([vertex(edge(-1), 0.55 + 0.45 * u), vertex(fr.p, 0.25 * u), vertex(edge(1), 0.55 + 0.45 * u), vertex(fr.p, 0.25 * u)])
        if (i === 0) continue
        const a = rows[i - 1], b = rows[i]
        const upL = unit(add(fr.n, side, -0.34)), upR = unit(add(fr.n, side, 0.34))
        tri(a[0], a[1], b[1], upL); tri(a[0], b[1], b[0], upL)
        tri(a[3], a[2], b[2], upR); tri(a[3], b[2], b[3], upR)
      }
      continue
    }
    // A slim rachis ribbon, tapering to the tip.
    let last: [number, number] | undefined
    for (let i = 0; i <= steps; i++) {
      const u = i / steps, fr = frame(u), w = 0.05 * (1 - 0.82 * u)
      const row: [number, number] = [vertex(add(fr.p, side, -w), 0.1 * u), vertex(add(fr.p, side, w), 0.1 * u)]
      if (last) { tri(last[0], row[0], last[1], fr.n); tri(last[1], row[0], row[1], fr.n) }
      last = row
    }
    // Paired pinnae, longest two fifths of the way out, crowding and sweeping forward toward the tip.
    for (let i = 0; i < pairs; i++) {
      const u = 0.1 + 0.88 * (i + 0.5) / pairs
      const fr = frame(u)
      const reach = (inner ? 0.62 : 0.78) * Math.pow(Math.sin(Math.PI * (0.1 + 0.88 * u)), 0.75) * (1 - 0.3 * u) + 0.05
      const sweep = 0.3 + 0.75 * u * u
      const width = Math.min(0.105, 0.05 + reach * 0.11)
      for (const s of [-1, 1]) {
        // Along the pinna, across it in its own plane, and its upper side.
        const d = unit([side[0] * s * Math.cos(sweep) + fr.t[0] * Math.sin(sweep), fr.t[1] * Math.sin(sweep), side[2] * s * Math.cos(sweep) + fr.t[2] * Math.sin(sweep)])
        const lifted = unit(add(d, fr.n, 0.3))
        const across = unit(cross(lifted, fr.n))
        const upper = unit(cross(across, lifted))
        const root = add(fr.p, side, s * 0.03)
        // A lance leaflet, widest near its base and blunt at the end: the midrib runs four fifths of the way
        // out before the short tip, so the outline never draws out into a long needle point.
        const belly = add(add(root, lifted, reach * 0.8), upper, reach * 0.06)
        // The point hangs: gravity, not the leaf's own frame, pulls it down.
        const tip = add(add(add(root, lifted, reach), upper, -reach * 0.02), [0, -1, 0], reach * 0.1)
        for (const h of [-1, 1]) {
          const fold = unit(add(upper, across, -h * 0.42))
          const m0 = vertex(root, 0.12 + 0.3 * u)
          const m1 = vertex(belly, 0.4 + 0.3 * u)
          const e0 = vertex(add(add(add(root, lifted, reach * 0.2), across, h * width), upper, width * 0.42), 0.6 + 0.3 * u)
          const e1 = vertex(add(add(belly, across, h * width * 0.62), upper, width * 0.26), 0.82 + 0.18 * u)
          const pt = vertex(tip, 1)
          tri(m0, e0, e1, fold); tri(m0, e1, m1, fold); tri(m1, e1, pt, fold)
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.name = near ? 'archipelago-fern-near' : 'archipelago-fern-far'
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export interface FernSite { x: number; y: number; z: number; scale: number; yaw: number }

/**
 * Compute deterministic giant fern grove stands flanking Archipelago cascade shelf banks.
 * Keeps every fern dry above shelf/river water, clear of roads and drivable corridors, and
 * outside the open waterfall channel so sightlines stay unobstructed.
 */
export function fernSites(ground: HeightSampler): FernSite[][] {
  const data = ground.data
  if (data.settings.look !== ARCHIPELAGO_LOOK || !data.settings.archipelagoCascades) return []
  const river = data.lava.rivers.find(r => r.cascade)
  if (!river) return []
  const next = rng(subSeed(data.seed, 572))
  const channelClear = river.width * 0.5 + 2.2
  return data.lava.pools.filter(p => p.cascadeShelf).map(pool => {
    const near = [...river.points].sort((a, b) => Math.hypot(a.x - pool.x, a.z - pool.z) - Math.hypot(b.x - pool.x, b.z - pool.z))[0]
    const i = river.points.indexOf(near)
    const a = river.points[Math.max(0, i - 1)], b = river.points[Math.min(river.points.length - 1, i + 1)]
    const angle = Math.atan2(b.z - a.z, b.x - a.x)
    const sites: FernSite[] = []
    for (let n = 0; n < 56 && sites.length < 14; n++) {
      const side = n % 2 ? -1 : 1
      const az = angle + side * (Math.PI / 2 + (next() - 0.5) * 1.35)
      const radius = pool.radius * (0.96 + next() * 0.58)
      const x = pool.x + Math.cos(az) * radius, z = pool.z + Math.sin(az) * radius
      const y = ground.heightAt(x, z), scale = 1.35 + next() * 1.02
      const water = lavaSurfaceAt(data.lava, x, z, 0)
      if (y < Math.max(pool.surface + 0.22, water + 0.22) || y > pool.surface + 6.5) continue
      if (distanceToPolyline(river.points, false, x, z) < channelClear) continue
      if (sampleGrid(data, data.roadDist, x, z) < 18 || sites.some(q => Math.hypot(q.x - x, q.z - z) < 3.4)) continue
      // Never in a cave's mouth or lane (#705), nor under a spring hood's vault (#724).
      if (nearEnclosurePlan(data, x, z, 6, y)) continue
      sites.push({ x, y, z, scale, yaw: next() * Math.PI * 2 })
    }
    return sites
  }).filter(sites => sites.length > 0)
}

interface Stand { x: number; z: number; meshes: [THREE.InstancedMesh, THREE.InstancedMesh] }

/** Two discrete frond meshes, each instanced once per cascade bank stand and warmed under the entry veil. */
export class ArchipelagoFerns implements System {
  private readonly group = new THREE.Group()
  private geometry?: readonly [THREE.BufferGeometry, THREE.BufferGeometry]
  private material?: THREE.MeshStandardNodeMaterial
  private readonly stands: Stand[] = []
  /** Ferns on soft springs (issue 710): a drag on what drives through them, by their size. */
  private springs?: SpringFlora
  private chain?: ChainShape
  /** Each fern's root and key, for its fronds to part round a hull (landParting.ts). */
  private partList: PartingPlant[] = []
  private readonly stopParting = addPartingPlants(() => this.partList)

  constructor(private readonly scene: THREE.Scene, private readonly ground: HeightSampler, private readonly camera: THREE.Camera, private readonly world?: RAPIER.World) {
    this.group.name = 'archipelago-ferns'
    freezeMatrix(this.group)
    scene.add(this.group)
    this.rebuild()
  }

  /** One physics step of the ferns' springs, for the player's body and every other vehicle. */
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.springs?.step(body, dt, extraBodies)
  }

  /** The ferns' springs, for gear, blasts, gusts and the grapple. */
  get floraSprings(): SpringFlora | undefined {
    return this.springs
  }

  private clear(): void {
    this.springs?.dispose()
    this.springs = undefined
    this.partList = []
    for (const stand of this.stands) for (const mesh of stand.meshes) {
      this.group.remove(mesh)
      retire(mesh)
    }
    this.stands.length = 0
  }

  rebuild(): void {
    this.clear()
    const groups = fernSites(this.ground)
    if (!groups.length) return
    const mobile = resolvedQualityProfile() === 'mobile'
    const geometry = this.geometry ??= [buildFernGeometry(true), buildFernGeometry(false)]
    if (!this.material) {
      this.material = new THREE.MeshStandardNodeMaterial({
        side: THREE.DoubleSide,
        roughness: 0.74,
        metalness: 0.02,
        vertexColors: true,
      })
      this.material.name = 'archipelago-ferns'
      if (mobile) this.material.userData.leanFog = 'fx'
      useAdaptiveRoughEnvironment(this.material, 0.78)
      // Fronds are laid down under a hull, as grass is, instead of standing in its bodywork (issue 710).
      this.material.positionNode = landPartingPosition('press')
      Object.assign(this.material, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(this.material)
    } else if (mobile) {
      this.material.userData.leanFog = 'fx'
    } else {
      delete this.material.userData.leanFog
    }
    const pose = new THREE.Object3D()
    const color = new THREE.Color()
    if (this.world && scenerySpringPhysics.value > 0 && plantChainContact.value > 0) {
      this.springs = new SpringFlora(this.world, this.ground.data.size)
      if (!this.chain) {
        const { position, top } = geometryPoints(geometry[0])
        this.chain = chainShape(position, top)
      }
    }
    // A fern's reach: its longest frond, at unit size.
    let reach = 0
    { const pos = geometryPoints(geometry[0]).position
      for (let i = 0; i < pos.length; i += 3) reach = Math.max(reach, Math.hypot(pos[i], pos[i + 2])) }
    for (const sites of groups) {
      const { x, z } = sites[0]
      const meshes: Stand['meshes'] = [
        new THREE.InstancedMesh(geometry[0], this.material, sites.length),
        new THREE.InstancedMesh(geometry[1], this.material, sites.length),
      ]
      const patches = meshes.map(mesh => { const patch = landPartPatch(); mesh.userData.partPatch = patch; return patch })
      for (const [i, p] of sites.entries()) {
        for (const patch of patches) this.partList.push({ x: p.x, y: p.y - 0.08, z: p.z, key: landPartKey(patch, i), reach: reach * p.scale })
        if (this.springs && this.chain) {
          const chain = plantChain(this.chain, p.scale, p.scale, p.yaw)
          this.springs.register({ x: p.x, y: p.y - 0.08, z: p.z, yaw: p.yaw, radius: reach * p.scale, chain, wake: reach * p.scale + 16,
            visible: () => true, shapes: () => [], draw: () => {} })
        }
        pose.position.set(p.x - x, p.y - 0.08, p.z - z)
        pose.rotation.y = p.yaw
        pose.scale.setScalar(p.scale)
        pose.updateMatrix()
        color.setHSL(0.27 + 0.06 * (p.yaw / (2 * Math.PI)), 0.58, 0.24 + (i % 3) * 0.04)
        for (const mesh of meshes) { mesh.setMatrixAt(i, pose.matrix); mesh.setColorAt(i, color) }
      }
      for (const [lod, mesh] of meshes.entries()) {
        mesh.name = lod === 0 ? 'cascade-fern-stand-near' : 'cascade-fern-stand-far'
        mesh.castShadow = !mobile && lod === 0
        mesh.receiveShadow = !mobile
        mesh.position.set(x, 0, z)
        freezeMatrix(mesh)
        mesh.computeBoundingSphere()
        this.group.add(mesh)
      }
      this.stands.push({ x, z, meshes })
    }
    markStaticCurveTree(this.group)
    this.update()
  }

  update(): void {
    const cam = this.camera.position, size = this.ground.data.size
    for (const { x, z, meshes } of this.stands) {
      // Nearest toroidal image of the stand relative to the camera.
      const wx = nearestImage(x, cam.x, size), wz = nearestImage(z, cam.z, size)
      const d2 = (wx - cam.x) ** 2 + (wz - cam.z) ** 2
      for (const [i, mesh] of meshes.entries()) {
        mesh.visible = d2 < 380 ** 2 && (i === 0 ? d2 < 95 ** 2 : d2 >= 95 ** 2)
        if (mesh.position.x === wx && mesh.position.z === wz) continue
        mesh.position.set(wx, 0, wz)
        mesh.updateMatrix()
        mesh.matrixWorld.copy(mesh.matrix)
      }
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const stand of this.stands) yield* stand.meshes
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  dispose(): void {
    this.clear()
    this.stopParting()
    for (const geometry of this.geometry ?? []) geometry.dispose()
    this.geometry = undefined
    this.material?.dispose()
    this.material = undefined
    this.scene.remove(this.group)
  }
}
