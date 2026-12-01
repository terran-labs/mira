/**
 * Draws the liquids and fire the generator planned: the sea out to the horizon, the lake at
 * the centre, the rivers and their pools, and the flame, ember and smoke vents.
 *
 * Everything is read from `data.lava` and `data.vents`, so what is drawn is exactly what
 * `liquidHeightAt` reports and what vehicles float in. Rebuilt whenever the terrain
 * regenerates. The sea is lava or water by `world.seaKind`; the lake and rivers are lava on
 * volcanic worlds and water elsewhere. The lava look and the particles live in src/fx.
 *
 * The world wraps. Like the terrain chunks, each sea chunk, lake, pool and river is drawn at
 * the image of it nearest the camera, and the apron to the horizon follows the window those
 * chunks make, so the sea never ends. Vents are re-placed at their nearest images whenever
 * the camera has moved an eighth of a tile.
 */
import * as THREE from 'three/webgpu'
import { worldGravity } from '../../../shared/params'
import { seaLevel, seaSettled } from '../seaLevel'
import { nearestImage, wrapCoord } from '../../../shared/wrap'
import type { System } from '../../core/Game'
import { Emitters } from '../../fx/Emitters'
import { LavaAmbient } from '../../fx/LavaAmbient'
import { windDrift } from '../weather'
import { buildRibbonGeometry } from '../../fx/LavaFlow'
import { createLavaMaterial, getLavaContacts } from '../../fx/material'
import type { TerrainData } from './generate'
import { createSeaIceMaterial, seaFrozen } from './seaIce'
import type { HeightSampler } from './sampler'
import { KIND_VOLCANIC, worldSeaKind } from './settings'
import { type RiverDrop, riverSpeed } from './lava'
import { waterRiverMaxSpeed, waterSeaFrozen } from '../water/params'
import { waterUnderwater } from '../water/underwater'
import { CLIPMAP_LAYOUTS, Clipmap, clipmapReach } from '../water/clipmap'
import { qualityLevel } from '../../core/quality'
import { liquidWaves, type LiquidBody } from '../water/liquidWaves'
import { VISUAL_DETAIL_MAX, buildBedTexture, buildRiverSurface, buildStillSurface, createWaterSurface, shoal, type WaterBed } from '../water/surface'
import { LENS_BAND, updateDrawnSea } from '../water/drawnSurface'
import { WaterfallMist, fallsFromRivers } from '../water/mist'
import { createFallMaterial, drapedRivers, receivingWater, riverPieces } from '../water/falls'
import { paletteFor } from './palettes'
import { retire } from '../../core/retire'

/**
 * Draw order for water surfaces among transparent things. Water writes no depth, so whatever
 * transparent thing is drawn before it and lies in front of it (a buggy's wings, spray, smoke)
 * would be painted over. Distance sorting cannot settle it: the clipmap's rings all centre on
 * the camera. So water goes first, before the wings' tint layer (-1) and everything at 0 and
 * up; lava, which writes depth, goes before that (fx/material.ts).
 */
export const WATER_RENDER_ORDER = -2

/** The bodies each surface draws the waves of (liquidWaves.ts). */
const SEA_BODY: LiquidBody = { kind: 'sea', liquid: 'water', frozen: false }
const INLAND_BODY: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }
const LAVA_BODY: LiquidBody = { kind: 'sea', liquid: 'lava', frozen: false }

/** How far past the simulated square the sea is drawn. Beyond the fog in every direction. */
const SEA_REACH = 24000

type Ground = { size: number; heightAt(x: number, z: number): number }

/**
 * Apron: a square ring from the edge of a hole (tile-sized, or the clipmap's reach) out to the
 * horizon. Deep everywhere.
 */
export function apronGeometry(ground: Ground, hole = ground.size / 2): THREE.BufferGeometry {
  const half = hole
  const far = half + SEA_REACH
  const positions: number[] = []
  const depth: number[] = []
  const index: number[] = []
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  for (let k = 0; k < 4; k++) {
    const [ax, az] = corners[k]
    const [bx, bz] = corners[(k + 1) % 4]
    const base = positions.length / 3
    positions.push(ax * half, 0, az * half, bx * half, 0, bz * half, bx * far, 0, bz * far, ax * far, 0, az * far)
    depth.push(-100, -100, -100, -100)
    const [a, b, c, d] = [base, base + 1, base + 2, base + 3]
    // Match the upward-facing sea tiles. Reversed winding gives the underwater apron
    // top-side sky reflection and culls the horizon on front-sided lava materials.
    index.push(a, b, d, b, c, d)
  }
  return finishSea(positions, depth, index)
}

function finishSea(positions: number[], depth: number[], index: number[]): THREE.BufferGeometry {
  const uvs: number[] = []
  // The lava pattern is in world metres, so it does not swim when the sea level moves.
  for (let i = 0; i < positions.length; i += 3) uvs.push(positions[i], positions[i + 2])
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setAttribute('groundHeight', new THREE.Float32BufferAttribute(depth, 1))
  geometry.setIndex(index)
  geometry.computeBoundingSphere()
  return geometry
}

/** Shift a mesh by whole tiles in x and z, keeping its world-metre uvs continuous. */
function shiftTo(mesh: THREE.Mesh, ox: number, oz: number, worldUv: boolean): void {
  const dx = ox - mesh.position.x
  const dz = oz - mesh.position.z
  if (dx === 0 && dz === 0) return
  mesh.position.x = ox
  mesh.position.z = oz
  if (!worldUv) return
  const uv = mesh.geometry.getAttribute('uv') as THREE.BufferAttribute
  const a = uv.array as Float32Array
  for (let i = 0; i < a.length; i += 2) {
    a[i] += dx
    a[i + 1] += dz
  }
  uv.needsUpdate = true
}

export class Volcanics implements System {
  private readonly group = new THREE.Group()
  // Both looks of the sea are built once and swapped, so changing the sea is instant.
  private readonly lavaSea = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
  private readonly lavaStill = createLavaMaterial({ shoreline: true })
  private readonly lavaRiver = createLavaMaterial({ river: true, shoreline: true })
  // The sea/still/river water material in three modes.
  private readonly newSea = createWaterSurface('sea')
  private readonly newStill = createWaterSurface('still')
  private readonly newRiver = createWaterSurface('river')
  /** The height field under every water surface, rebuilt with the terrain. */
  private bed: WaterBed | null = null
  private builtGravity = worldGravity.value
  /** Quality level the clipmap and the lake, pool and river meshes were built for. */
  private bodyLevel = -1
  private builtRiverSpeed = waterRiverMaxSpeed.value
  /** The sea level the bed texture and river mouths were built for. */
  private builtSea = 0
  private readonly mist = new WaterfallMist(this.group)
  private readonly fallMaterial = createFallMaterial()
  /** The sea near the camera: clipmap rings that follow the camera (clipmap.ts). */
  private clip: Clipmap | null = null
  private clipLevel = -1
  private apron: THREE.Mesh | null = null
  private readonly seaIce = createSeaIceMaterial()
  /** The same ice on the clipmap's rings. */
  private readonly seaIceClip = createSeaIceMaterial({ clipmap: true })
  /** Lake, pools and rivers, with their canonical centres and whether their uvs are world metres. */
  private readonly meshes: { mesh: THREE.Mesh; x: number; z: number; worldUv: boolean }[] = []
  private readonly emitters: Emitters
  /** Flames, embers, shore sparks and wisps over a lava sea. */
  readonly ambient: LavaAmbient
  private readonly wind = { x: 0, y: 0, z: 0 }
  /** Where each vent is drawn now; empty forces a placement. */
  private placedVents: { x: number; z: number }[] = []
  private cameraLed = false

  /**
   * `exposure` reports the camera exposure in use (it rises at night) and `dayExposure` the
   * daytime value, so the lava can hold its brightness on screen as the exposure climbs.
   */
  constructor(
    private readonly scene: THREE.Scene, private readonly sampler: HeightSampler,
    private readonly exposure: () => number = () => 1, private readonly dayExposure: () => number = () => 1,
    /** Wrapping follows this camera; without one everything stays in the canonical tile. */
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'volcanics'
    scene.add(this.group)
    this.emitters = new Emitters(scene)
    this.ambient = new LavaAmbient(scene)
    this.rebuild()
  }

  /** True when the sea is lava (world.seaKind 0). */
  get seaIsLava(): boolean {
    return worldSeaKind.value === 0
  }

  /** True when the lake, rivers and pools are lava: only on volcanic worlds. */
  get flowsAreLava(): boolean {
    return this.sampler.data.settings.kind === KIND_VOLCANIC
  }

  /** Throw away and rebuild everything for the terrain data the sampler now holds. */
  rebuild(): void {
    this.clear()
    const data: TerrainData = this.sampler.data
    const ground: Ground = { size: data.size, heightAt: (x, z) => this.sampler.heightAt(x, z) }

    this.builtGravity = worldGravity.value
    this.builtRiverSpeed = waterRiverMaxSpeed.value
    const palette = paletteFor(data.settings.look)
    this.fallMaterial.color.set(palette.seaShallow)
    this.bed?.texture.dispose()
    this.builtSea = seaLevel()
    this.bed = buildBedTexture(data, this.builtSea)
    for (const w of [this.newSea, this.newStill, this.newRiver]) { w.setColours(palette.seaShallow, palette.seaDeep); w.setBed(this.bed) }
    this.ambient.setBed(this.bed)
    // Every surface shows the shared field for its body (liquidWaves.ts): what floats and what is
    // drawn are the same surface. Lava has one field everywhere.
    for (const l of [this.lavaSea, this.lavaStill, this.lavaRiver]) { l.setBed(this.bed); l.setWaveSource(() => liquidWaves(LAVA_BODY)) }
    this.newSea.setWaveSource(() => { SEA_BODY.frozen = waterSeaFrozen.value; return liquidWaves(SEA_BODY) })
    for (const w of [this.newStill, this.newRiver]) w.setWaveSource(() => liquidWaves(INLAND_BODY))
    const seaMaterial = this.seaMaterial()
    // A dry world (the Moon) drains its sea below every valley: draw none of it.
    if (!data.settings.dry) {
      this.clipLevel = Math.round(qualityLevel.value)
      const layout = CLIPMAP_LAYOUTS[Math.max(0, Math.min(5, this.clipLevel))]
      this.clip = new Clipmap(layout, seaMaterial === this.seaIce ? this.seaIceClip : seaMaterial)
      this.group.add(this.clip.group)
      this.apron = new THREE.Mesh(apronGeometry(ground, clipmapReach(layout)), seaMaterial)
      this.apron.frustumCulled = false
      this.group.add(this.apron)
    }

    const lava = data.lava
    const hot = this.flowsAreLava
    // Mesh spacing for lakes, pools and rivers: fine enough near the player's level of detail to
    // carry their waves (see surface.ts WaveSource). Quality 0 Minimal .. 5 Cinematic.
    const level = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const stillSpacing = [4, 3, 2, 1.5, 1, 0.75][level]
    const riverStep = [4, 3, 2.5, 2, 1.5, 1][level]
    this.bodyLevel = level
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, worldUv: boolean, spacing = stillSpacing) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.userData.spacing = spacing
      mesh.renderOrder = hot ? this.lavaStill.renderOrder : WATER_RENDER_ORDER
      geometry.computeBoundingSphere()
      const c = geometry.boundingSphere!.center
      this.meshes.push({ mesh, x: c.x, z: c.z, worldUv })
      this.group.add(mesh)
    }
    if (!hot) {
      // Water: still surfaces with the bed under them, rivers at their true surface.
      const still = this.newStill.material
      if (lava.lake) add(buildStillSurface(ground, lava.lake.x, lava.lake.surface, lava.lake.z, lava.lake.radius, stillSpacing), still, true)
      for (const p of lava.pools) add(buildStillSurface(ground, p.x, p.surface, p.z, p.radius, stillSpacing), still, true)
      // Receiving water for a river's mouth: the lake, a pool or the sea, never a river.
      const seaLevel = data.settings.dry ? -Infinity : this.builtSea
      const waterAt = receivingWater(lava, seaLevel)
      const drawn: { points: { x: number; y: number; z: number }[]; drops: RiverDrop[] }[] = []
      // The drape physics floats on (ProceduralTerrain.waterRivers): one line for both.
      const lines = drapedRivers(lava, this.sampler, seaLevel)
      for (const [ri, r] of lava.rivers.entries()) {
        if (r.points.length < 2) continue
        // Drawn where the water is held up; off a lip it falls (falls.ts drapeRiver).
        const pieces = riverPieces(ground, r.points, r.width, waterAt, worldGravity.value, waterRiverMaxSpeed.value, lines[ri])
        if (pieces.points.length < 2) continue
        add(buildRiverSurface(ground, pieces.points, r.width + 1.5, (slope) => riverSpeed(slope, waterRiverMaxSpeed.value), riverStep), this.newRiver.material, false, riverStep)
        for (const sheet of pieces.sheets) add(sheet, this.fallMaterial, false)
        drawn.push(pieces)
      }
      this.mist.set(fallsFromRivers(drawn), data.size)
      this.placedVents = []
      this.place()
      return
    }
    this.mist.clear()
    const still = this.lavaStill.material
    // Lava lakes and pools use the same rings as water, so they can carry a slow swell too.
    if (lava.lake) add(buildStillSurface(ground, lava.lake.x, lava.lake.surface, lava.lake.z, lava.lake.radius, stillSpacing * 1.5), still, true, stillSpacing * 1.5)
    for (const p of lava.pools) add(buildStillSurface(ground, p.x, p.surface, p.z, p.radius, stillSpacing * 1.5), still, true, stillSpacing * 1.5)
    for (const r of lava.rivers) {
      if (r.points.length < 2) continue
      // A little wider than the planned surface so the ribbon tucks into the channel banks.
      add(buildRibbonGeometry(ground, r.points, r.width + 1.5), this.lavaRiver.material, false)
    }
    this.placedVents = []
    this.place()
  }

  /** Move everything to the images nearest the camera. Cheap when nothing changes. */
  private place(): void {
    const size = this.sampler.data.size
    const half = size / 2
    const near = (x: number, cam: number) => nearestImage(x, cam, size) - x
    const cam = this.camera?.position
    const camX = cam?.x ?? 0
    const camZ = cam?.z ?? 0
    if (this.clip) {
      const outer = this.clip.update(camX, camZ, seaLevel())
      this.apron!.position.set(outer.x, seaLevel(), outer.z)
    }
    for (const m of this.meshes) shiftTo(m.mesh, near(m.x, camX), near(m.z, camZ), m.worldUv)
    // Re-adding restarts every vent's particles, so only do it once some vent is an eighth
    // of a tile past its nearest image: the restart then happens rarely and the vent that
    // forced it is far away.
    const limit = half + size / 8
    const vents = this.sampler.data.vents
    let stale = this.placedVents.length !== vents.length
    for (const v of this.placedVents) {
      if (Math.abs(v.x - camX) > limit || Math.abs(v.z - camZ) > limit) stale = true
    }
    if (stale) this.placeVents(camX, camZ)
  }

  /** Re-add every vent at its image nearest (x, z). */
  private placeVents(camX: number, camZ: number): void {
    this.emitters.clear()
    this.placedVents = []
    const size = this.sampler.data.size
    for (const v of this.sampler.data.vents) {
      const x = nearestImage(v.x, camX, size)
      const z = nearestImage(v.z, camZ, size)
      this.placedVents.push({ x, z })
      this.emitters.addVent(
        { x, y: v.y + 0.3, z },
        {
          kind: v.kind,
          radius: v.kind === 'embers' ? Math.max(0.6, v.size * 0.4) : v.size * 0.5,
          height: v.kind === 'smoke' ? 14 + v.size * 3 : 6 + v.size * 1.5,
          intensity: 1,
        },
      )
    }
  }

  /** The sea's material for the current sliders. */
  private seaMaterial(): THREE.Material {
    if (this.seaIsLava) return this.lavaSea.material
    // A frozen sea is a sheet of ice on the same meshes (seaIce.ts).
    if (seaFrozen()) return this.seaIce
    return this.newSea.material
  }

  /** Place the sea clipmap and drawn-sea lens band after the camera moves so both stay on the current frame. */
  afterCamera(): void {
    this.cameraLed = true
    this.place()
    this.syncDrawnSea(seaLevel())
  }

  private syncDrawnSea(level: number): void {
    const cam = this.camera?.position
    if (cam && this.clip && !this.seaIsLava) {
      const field = liquidWaves(SEA_BODY)
      const depth = level - this.sampler.heightAt(wrapCoord(cam.x, this.sampler.data.size), wrapCoord(cam.z, this.sampler.data.size))
      let reach = VISUAL_DETAIL_MAX
      for (const c of field.components) reach += Math.abs(c.amplitude)
      updateDrawnSea({
        level, components: field.components, shoal: shoal(depth, field),
        cell: CLIPMAP_LAYOUTS[Math.max(0, Math.min(5, this.clipLevel))].base,
        near: waterUnderwater.value && !SEA_BODY.frozen && depth > 0 && Math.abs(cam.y - level) < LENS_BAND + reach,
        camX: cam.x, camZ: cam.z,
        nearReach: ((this.camera as THREE.PerspectiveCamera)?.near ?? 0.5) * 2.5,
      })
    } else updateDrawnSea({ level, components: [], shoal: 0, cell: 1, near: false })
  }

  update(dt: number): void {
    // The sea glides to a new level (world/seaLevel.ts); the surfaces below follow it every
    // frame. The bed texture and the river mouths bake the level in, so they rebuild once,
    // when it has settled.
    const level = seaLevel()
    // Gravity, river speed and a settled sea level are baked into the rivers and pools; the
    // clipmap's layout follows the quality level.
    if (worldGravity.value !== this.builtGravity || waterRiverMaxSpeed.value !== this.builtRiverSpeed ||
      (level !== this.builtSea && seaSettled()) || Math.round(qualityLevel.value) !== this.bodyLevel) this.rebuild()
    if (!this.cameraLed) this.place()
    // The sea kind is a live slider: swap the look the moment it changes.
    const want = this.seaMaterial()
    if (this.clip) {
      this.clip.material = want === this.seaIce ? this.seaIceClip : want
      this.clip.renderOrder = this.seaIsLava ? this.lavaSea.renderOrder : WATER_RENDER_ORDER
    }
    if (this.apron) {
      this.apron.position.y = level
      this.apron.renderOrder = this.seaIsLava ? this.lavaSea.renderOrder : WATER_RENDER_ORDER
      if (this.apron.material !== want) this.apron.material = want
    }
    // Hold lava at roughly its daytime brightness on screen, letting a little of the extra
    // exposure through so it still reads as the brightest thing at night.
    const over = this.exposure() / Math.max(1e-3, this.dayExposure())
    const dim = over > 1 ? 1 / (over * 0.8 + 0.2) : 1
    this.lavaSea.update(dt, level, dim)
    this.mist.update(dt, this.camera?.position.x ?? 0, this.camera?.position.z ?? 0, this.camera?.position.y ?? 0)
    for (const w of [this.newSea, this.newStill, this.newRiver]) w.setEnvironment(this.scene.environment)
    this.newSea.update(level)
    this.newStill.update(0)
    this.newRiver.update(0)
    if (!this.cameraLed) this.syncDrawnSea(level)
    this.lavaStill.update(dt, 0, dim)
    this.lavaRiver.update(dt, 0, dim)
    if (this.camera) { this.emitters.listener.x = this.camera.position.x; this.emitters.listener.y = this.camera.position.y; this.emitters.listener.z = this.camera.position.z }
    this.emitters.update(dt)
    this.ambient.on = (this.seaIsLava || getLavaContacts().length > 0) && !this.sampler.data.settings.dry
    const cam = this.camera?.position
    if (cam) windDrift(cam.x, cam.y, cam.z, this.wind)
    this.ambient.update(dt, level, dim, this.wind, liquidWaves(LAVA_BODY), this.seaIsLava && !this.sampler.data.settings.dry)
  }

  private clear(): void {
    this.clip?.dispose()
    this.clip = null
    if (this.apron) {
      this.group.remove(this.apron)
      this.apron.geometry.dispose()
      retire(this.apron)
      this.apron = null
    }
    for (const { mesh } of this.meshes) {
      this.group.remove(mesh)
      mesh.geometry.dispose()
      retire(mesh)
    }
    this.meshes.length = 0
    this.emitters.clear()
  }

  dispose(): void {
    this.clear()
    this.mist.clear()
    this.fallMaterial.dispose()
    this.bed?.texture.dispose()
    this.emitters.dispose()
    this.ambient.dispose()
    this.scene.remove(this.group)
    for (const l of [this.lavaSea, this.lavaStill, this.lavaRiver, this.newSea, this.newStill, this.newRiver]) l.material.dispose()
    this.seaIce.dispose()
    this.seaIceClip.dispose()
  }
}
