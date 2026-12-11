/**
 * Live world runtime system for Procedural Sci-Fi Space Bases & Biosphere Domes (#542 Phase 2).
 *
 * Each placed station draws in at most 4 draw calls total:
 *  1. Merged opaque architecture, guard railings, Buckminster struts & biosphere gardens (1 draw)
 *  2. Faceted Buckminster Fuller geodesic crystal glass (1 transparent draw, WATER_RENDER_ORDER)
 *  3. Gently swirling procedural interior biosphere atmosphere mist (1 transparent draw, WATER_RENDER_ORDER)
 *  4. GPU-instanced fluttering glowing butterflies (1 transparent instanced draw, WATER_RENDER_ORDER)
 *
 * Zero mid-play GPU shader builds (#408): all 4 shared materials are built once in the constructor
 * and yielded through `precompileMeshes()` / `precompileQualityMeshes()`.
 */
import * as THREE from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import type { System } from '../../core/Game'
import type { RAPIER } from '../../core/physics'
import { horizonState, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import type { HeightSampler } from '../terrain/sampler'
import { materializationPointOf, SPAWN_CLEARANCE } from '../terrain/spawn'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { generateWorldSpaceBase } from './archetypes'
import { ARRIVAL_COURT_RADIUS, buildArrivalCourtPlan } from './arrivalCourt'
import {
  buildBiosphereButterflyGeometry,
  buildBiosphereMistGeometry,
  createBiosphereButterflyMaterial,
  createBiosphereMistMaterial,
  createGeodesicGlassMaterial,
  createSpaceBaseSolidMaterial,
} from './biosphereFx'
import { paletteForLook } from './grammar'
import {
  attachSpaceBaseCollider,
  buildGlassBuffer,
  buildMergedSolidBuffer,
  buildSpaceBaseGeometry,
} from './meshBuilder'
import type { SpaceBasePlacement } from './spaceBaseLayout'

interface BaseEntry {
  readonly placement: SpaceBasePlacement
  readonly root: THREE.Group
  readonly solidMesh: THREE.Mesh
  readonly glassMesh: THREE.Mesh | null
  readonly mistMesh: THREE.Mesh | null
  readonly butterflyMesh: THREE.Mesh | null
  readonly collider: RAPIER.Collider
  readonly height: number
  readonly triangleCount: number
  colTileX: number
  colTileZ: number
  topAngle: number
  topAngleInvR: number
  horizBase: number
  readonly shDSq: number
}

export class SpaceBaseSystem implements System {
  private readonly group = new THREE.Group()
  private readonly clock = uniform(0).setGroup(renderGroup)
  private readonly glowGain = uniform(0.85).setGroup(renderGroup)
  private readonly glassTint = uniform(new THREE.Color(0x72d8ff)).setGroup(renderGroup)
  private readonly solidMaterial: THREE.MeshStandardNodeMaterial
  private readonly glassMaterial: THREE.MeshStandardNodeMaterial
  private readonly mistMaterial: THREE.MeshBasicNodeMaterial
  private readonly butterflyMaterial: THREE.MeshBasicNodeMaterial
  private readonly entries: BaseEntry[] = []
  private readonly colPos = { x: 0, y: 0, z: 0 }
  private drawDistance = 1800
  private syncX = Infinity
  private syncZ = Infinity
  private lastPlaceX = NaN
  private lastPlaceZ = NaN
  private lastPlaceDrawDist = NaN
  private lastPlaceInvR = NaN
  private lastPlaceHsX = NaN
  private lastPlaceHsZ = NaN
  private lastPlaceEyeM = NaN
  private lastPlaceSeaA = NaN

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'space-bases'
    this.solidMaterial = createSpaceBaseSolidMaterial(this.clock, this.glowGain)
    this.glassMaterial = createGeodesicGlassMaterial(this.glassTint, this.clock)
    this.mistMaterial = createBiosphereMistMaterial(this.clock)
    this.butterflyMaterial = createBiosphereButterflyMaterial(this.clock)
    this.scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(distance: number): void {
    this.drawDistance = Math.max(400, distance)
  }

  /**
   * Adapt sanctuary lantern, spire, and blossom emissive strength smoothly to world daylight
   * (`0` night/twilight -> rich warm `1.45` glow, `1` bright desert noon -> tasteful `0.62`).
   */
  setDaylight(daylight: number): void {
    const d = Math.max(0, Math.min(1, Number.isFinite(daylight) ? daylight : 0.5))
    this.glowGain.value = 1.45 - d * 0.83
  }

  /** Total draw calls emitted by currently active space bases. */
  drawCallCount(): number {
    let draws = 0
    for (const e of this.entries) {
      draws += 1
      if (e.glassMesh) draws += 1
      if (e.mistMesh) draws += 1
      if (e.butterflyMesh) draws += 1
    }
    return draws
  }

  /** Total visual triangles across active space base solid + glass meshes. */
  triangleCount(): number {
    let tris = 0
    for (const e of this.entries) tris += e.triangleCount
    return tris
  }

  private clear(): void {
    for (const entry of this.entries) {
      if (entry.glassMesh) {
        unregisterAcrossWater(entry.glassMesh)
        entry.glassMesh.geometry.dispose()
      }
      if (entry.mistMesh) {
        unregisterAcrossWater(entry.mistMesh)
        entry.mistMesh.geometry.dispose()
      }
      if (entry.butterflyMesh) {
        unregisterAcrossWater(entry.butterflyMesh)
        entry.butterflyMesh.geometry.dispose()
      }
      entry.solidMesh.geometry.dispose()
      this.group.remove(entry.root)
      if (entry.collider.isValid()) this.world.removeCollider(entry.collider, true)
    }
    this.entries.length = 0
    this.syncX = Infinity
    this.syncZ = Infinity
    this.lastPlaceX = NaN
  }

  rebuild(): void {
    this.clear()
    const secondary = this.sampler.data.spaceBases ?? []
    const arrival = this.arrivalPlacement()
    const placements = arrival ? [...secondary, arrival] : secondary
    if (placements.length === 0) {
      this.group.visible = false
      return
    }
    this.group.visible = true
    const look = this.sampler.data.settings.look
    this.glassTint.value.set(paletteForLook(look).glass)

    for (let i = 0; i < placements.length; i++) {
      const p = placements[i]
      const isArrival = p === arrival
      const plan = isArrival ? this.arrivalPlan(p) : generateWorldSpaceBase(p.archetype, p.look, p.seed)
      if (i === 0) this.glassTint.value.set(plan.palette.glass)
      const built = buildSpaceBaseGeometry(plan)

      const root = new THREE.Group()
      root.name = isArrival ? 'arrival-court' : `space-base-${p.archetype}-${i}`
      root.position.set(p.x, p.y, p.z)
      root.rotation.y = p.yaw
      root.userData.rigidCurveRoot = true

      // 1. Merged opaque architecture + guard railings + Buckminster struts + biosphere gardens (1 draw call)
      const solidGeom = buildMergedSolidBuffer(built)
      const solidMesh = new THREE.Mesh(solidGeom, this.solidMaterial)
      solidMesh.name = `${root.name}-solid`
      solidMesh.castShadow = true
      solidMesh.receiveShadow = true
      freezeMatrix(solidMesh)
      root.add(solidMesh)

      // 2. Faceted Buckminster Fuller geodesic glass panels (1 transparent draw call)
      let glassMesh: THREE.Mesh | null = null
      const glassGeom = buildGlassBuffer(built)
      if (glassGeom) {
        glassMesh = new THREE.Mesh(glassGeom, this.glassMaterial)
        glassMesh.name = `${root.name}-glass`
        glassMesh.castShadow = false
        glassMesh.receiveShadow = false
        glassMesh.renderOrder = 3
        registerAcrossWater(glassMesh, isArrival ? 'auto' : 'above')
        freezeMatrix(glassMesh)
        root.add(glassMesh)
      }

      // 3. Swirling procedural interior biosphere atmosphere mist (1 transparent draw call)
      let mistMesh: THREE.Mesh | null = null
      const mistGeom = buildBiosphereMistGeometry(built.biosphereDomes)
      if (mistGeom) {
        mistMesh = new THREE.Mesh(mistGeom, this.mistMaterial)
        mistMesh.name = `${root.name}-mist`
        mistMesh.castShadow = false
        mistMesh.receiveShadow = false
        mistMesh.renderOrder = 1
        registerAcrossWater(mistMesh, isArrival ? 'auto' : 'above')
        freezeMatrix(mistMesh)
        root.add(mistMesh)
      }

      // 4. GPU-instanced fluttering glowing butterflies inside every biosphere dome (1 draw call)
      let butterflyMesh: THREE.Mesh | null = null
      const butterflyGeom = buildBiosphereButterflyGeometry(built.biosphereDomes)
      if (butterflyGeom) {
        butterflyMesh = new THREE.Mesh(butterflyGeom, this.butterflyMaterial)
        butterflyMesh.name = `${root.name}-butterflies`
        butterflyMesh.castShadow = false
        butterflyMesh.receiveShadow = false
        butterflyMesh.frustumCulled = false
        butterflyMesh.renderOrder = 2
        registerAcrossWater(butterflyMesh, isArrival ? 'auto' : 'above')
        freezeMatrix(butterflyMesh)
        root.add(butterflyMesh)
      }

      root.updateMatrix()
      this.group.add(root)

      const collider = attachSpaceBaseCollider(this.world, built, { x: p.x, y: p.y, z: p.z }, p.yaw)
      const shD = 1040 + p.footprintRadius + 24
      const maxH = Math.max(24, built.bounds.max[1] + 4)

      this.entries.push({
        placement: p,
        root,
        solidMesh,
        glassMesh,
        mistMesh,
        butterflyMesh,
        collider,
        height: maxH,
        triangleCount: built.triangleCount,
        colTileX: p.x,
        colTileZ: p.z,
        topAngle: 0,
        topAngleInvR: -1,
        horizBase: 0,
        shDSq: shD * shD,
      })
    }

    markStaticCurveTree(this.group)
    this.place()
  }

  private arrivalPlacement(): SpaceBasePlacement | null {
    const { settings, seed } = this.sampler.data
    if (!settings.arrivalCourt) return null
    const pad = materializationPointOf(this.sampler)
    return {
      x: pad.x, y: pad.y - SPAWN_CLEARANCE, z: pad.z, yaw: pad.heading,
      archetype: 'geodesic-overpass', look: settings.look, seed,
      footprintRadius: ARRIVAL_COURT_RADIUS, plinthRadius: 0,
    }
  }

  private arrivalPlan(p: SpaceBasePlacement) {
    const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw)
    return buildArrivalCourtPlan(p.look, p.seed, (x, z) =>
      this.sampler.heightAt(p.x + x * cos + z * sin, p.z - x * sin + z * cos) - p.y,
    )
  }

  /** Shift Rapier colliders to the toroidal tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    if (this.entries.length === 0) return
    if (Math.abs(px - this.syncX) < 6 && Math.abs(pz - this.syncZ) < 6) return
    this.syncX = px
    this.syncZ = pz
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const pos = this.colPos
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]
      const p = entry.placement
      const dx = p.x - px, dz = p.z - pz
      const wx = dx > halfSize || dx < -halfSize ? p.x - size * Math.round(dx * invSize) : p.x
      const wz = dz > halfSize || dz < -halfSize ? p.z - size * Math.round(dz * invSize) : p.z
      if (wx === entry.colTileX && wz === entry.colTileZ) continue
      entry.colTileX = wx
      entry.colTileZ = wz
      if (entry.collider.isValid()) {
        pos.x = wx; pos.y = p.y; pos.z = wz
        entry.collider.setTranslation(pos)
      }
    }
  }

  private place(): void {
    const cam = this.camera?.position
    if (!cam || this.entries.length === 0) return
    const hs = horizonState()
    const hsInvR = hs.invR
    if (
      cam.x === this.lastPlaceX && cam.z === this.lastPlaceZ
      && this.drawDistance === this.lastPlaceDrawDist
      && hsInvR === this.lastPlaceInvR
      && (hsInvR <= 0 || (hs.x === this.lastPlaceHsX && hs.z === this.lastPlaceHsZ && hs.eyeAngleMargin === this.lastPlaceEyeM && hs.seaHorizonAngle === this.lastPlaceSeaA))
    ) return
    this.lastPlaceX = cam.x; this.lastPlaceZ = cam.z
    this.lastPlaceDrawDist = this.drawDistance
    this.lastPlaceInvR = hsInvR; this.lastPlaceHsX = hs.x; this.lastPlaceHsZ = hs.z
    this.lastPlaceEyeM = hs.eyeAngleMargin; this.lastPlaceSeaA = hs.seaHorizonAngle

    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const camX = cam.x, camZ = cam.z
    const hsR = hs.R
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR : 0
    const hsX = hs.x, hsZ = hs.z
    const drawDist = this.drawDistance

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]
      const p = entry.placement
      const dax = p.x - camX, daz = p.z - camZ
      const wx = dax > halfSize || dax < -halfSize ? p.x - size * Math.round(dax * invSize) : p.x
      const wz = daz > halfSize || daz < -halfSize ? p.z - size * Math.round(daz * invSize) : p.z
      if (entry.root.position.x !== wx || entry.root.position.z !== wz || entry.root.position.y !== p.y) {
        entry.root.position.set(wx, p.y, wz)
        entry.root.updateMatrix()
      }
      const dx = wx - camX, dz = wz - camZ, distSq = dx * dx + dz * dz
      const maxD = drawDist + p.footprintRadius + 24
      let visible = distSq <= maxD * maxD
      if (visible && hsInvR > 0) {
        const top = p.y + entry.height + 6
        let maxDist: number
        if (top > 0) {
          if (entry.topAngleInvR !== hsInvR) {
            entry.topAngleInvR = hsInvR
            entry.topAngle = Math.acos(hsR / (hsR + top + 2))
            entry.horizBase = entry.topAngle * hsR + p.footprintRadius + 10
          }
          maxDist = eyeDist + entry.horizBase
        } else {
          maxDist = seaDist + p.footprintRadius + 10
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        if (hdx * hdx + hdz * hdz > maxDist * maxDist) visible = false
      }
      entry.root.visible = visible
      entry.solidMesh.castShadow = distSq <= entry.shDSq
      // 0.3 m butterflies inside biosphere domes are sub-pixel beyond 260 m: skip their draw at range.
      if (entry.butterflyMesh) entry.butterflyMesh.visible = distSq <= 260 * 260
    }
  }

  /** Covered entry warm-up (#408): yield one representative mesh per unique material. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.entries.length === 0) return
    const first = this.entries[0]
    yield first.solidMesh
    const glass = this.entries.find(e => e.glassMesh)?.glassMesh
    if (glass) yield glass
    const mist = this.entries.find(e => e.mistMesh)?.mistMesh
    if (mist) yield mist
    const butterflies = this.entries.find(e => e.butterflyMesh)?.butterflyMesh
    if (butterflies) yield butterflies
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    if (this.entries.length === 0) return
    this.clock.value += dt
    this.place()
  }

  dispose(): void {
    this.clear()
    this.solidMaterial.dispose()
    this.glassMaterial.dispose()
    this.mistMaterial.dispose()
    this.butterflyMaterial.dispose()
    this.scene.remove(this.group)
  }
}
