/**
 * Ash plates standing in the Fire world's glass country (issue 1095).
 *
 * A site is one word: three plates that each write one of its notes, and a fourth that writes
 * the word itself, the three notes sung together. The word loops on the room's clock, so every
 * player sees the same ash at the same moment. The plates are silent in the world until the song
 * engine sings them (src/audio/song, issue 1087).
 *
 * Sites are found from the world's own data: level obsidian glass, dry, clear of lava and water,
 * a short way off a road where a driver will pass, and away from the world's seam.
 *
 * Cost: one draw a plate (glass and stand are one shape), one more for the grains of the nearest
 * few. How many grains and how many plates carry them are PRESET_TABLE rows (chime.ashGrains,
 * chime.grainPlates). Plates and stands are solid; nothing about them moves a vehicle.
 */
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import type { Terrain } from '../Terrain'
import type { TerrainData } from '../terrain/generate'
import { pitchOf, plateTuning, wordFor, type PlateNote } from './figure'
import { PIVOT_HEIGHT, PLATE_HALF, PLATE_RISE, PLATE_THICK, STEM_RADIUS, buildPlateGeometry, createChimeLook, type ChimeLook } from './look'
import { chimeAshGrains, chimeGlow, chimeGrainPlates, chimePlateLook, chimePlateTilt, chimePlates } from './params'
import { AshPlate } from './plate'

/** The Fire world's look index (regionalGeology.ts LOOK_KALRAITH). */
const LOOK_FIRE = 0
/** Sites a world holds at most, and the least distance between two. */
export const SITES_MOST = 3, SITE_SPACING = 250
/** Plates a site: three notes and the word. */
export const SITE_PLATES = 4
/** Metres between neighbouring plates in a row. */
const ROW_STEP = 3.3
/** Metres a site keeps from the world's seam, so its colliders never need re-seating. */
const SEAM_MARGIN = 160
/** Metres within which a plate is drawn at all, drawn in full, and carries grains. */
const DRAW_REACH = 420, NEAR_REACH = 70, GRAIN_REACH = 45
/** The word's loop in seconds: a note every STEP, the whole word held, then the ash let go. */
const STEP = 4, HOLD = 10, REST = 8
export const WORD_SECONDS = (SITE_PLATES - 1) * STEP + HOLD + REST

export type ChimeTerrain = Pick<Terrain, 'heightAt' | 'surfaceAt' | 'liquidLevelAt' | 'lookIndex' | 'onRegenerate'> & { readonly data?: TerrainData }

export interface ChimeSite { x: number; z: number; yaw: number; plates: { x: number; y: number; z: number }[] }

export interface ChimePlatesHooks {
  /** Shared room seconds, once the room's clock is known. */
  roomTime?: () => number | undefined
}

function seeded(seed: number): () => number {
  let a = (Math.round(seed) ^ 0x1095c41e) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Where this world's words stand. Deterministic from the world's data, so every player in a room
 * finds the same plates. Empty on any world but Fire, and on a Fire world with no level glass.
 */
export function chimeSites(terrain: ChimeTerrain, most = SITES_MOST): ChimeSite[] {
  const data = terrain.data
  const sites: ChimeSite[] = []
  if (!data || !terrain.surfaceAt || data.settings.look !== LOOK_FIRE) return sites
  const size = data.size, half = size * 0.5 - SEAM_MARGIN
  if (!(half > 0)) return sites
  const next = seeded(data.seed)
  const liquid = (x: number, z: number): number => {
    const level = terrain.liquidLevelAt?.(x, z)
    return level === undefined || !Number.isFinite(level) ? -Infinity : level
  }
  const roadDistance = (x: number, z: number): number => {
    const ix = Math.round((x + size * 0.5) / data.cell), iz = Math.round((z + size * 0.5) / data.cell)
    if (ix < 0 || iz < 0 || ix >= data.resolution || iz >= data.resolution) return 64
    const d = data.roadDist?.[iz * data.resolution + ix]
    return Number.isFinite(d) ? d : 64
  }
  // Two passes: first beside a road, where a driver will pass; then anywhere the glass is level.
  for (let pass = 0; pass < 2 && sites.length < most; pass++) {
    for (let tries = 0; tries < 5000 && sites.length < most; tries++) {
      const x = (next() * 2 - 1) * half, z = (next() * 2 - 1) * half, spin = next() * Math.PI * 2
      const road = roadDistance(x, z)
      if (road < 12 || (pass === 0 && road > 45)) continue
      if (terrain.surfaceAt(x, z) !== 'glass') continue
      if (sites.some(s => Math.hypot(nearestImage(x, s.x, size) - s.x, nearestImage(z, s.z, size) - s.z) < SITE_SPACING)) continue
      // Face the road if one is near: toward where its distance falls fastest.
      let fx = roadDistance(x - 8, z) - roadDistance(x + 8, z), fz = roadDistance(x, z - 8) - roadDistance(x, z + 8)
      if (Math.hypot(fx, fz) < 0.5) { fx = Math.sin(spin); fz = Math.cos(spin) }
      const fl = Math.hypot(fx, fz)
      fx /= fl; fz /= fl
      // The row runs across the way the plates face.
      const rx = fz, rz = -fx
      const plates: ChimeSite['plates'] = []
      let low = Infinity, high = -Infinity, ok = true
      for (let i = 0; i < SITE_PLATES && ok; i++) {
        const off = (i - (SITE_PLATES - 1) / 2) * ROW_STEP
        const px = x + rx * off, pz = z + rz * off, py = terrain.heightAt(px, pz)
        if (!Number.isFinite(py) || terrain.surfaceAt(px, pz) !== 'glass' || roadDistance(px, pz) < 9) ok = false
        // Level under the whole plate, and dry: no lava or water under it or lapping its foot.
        for (let k = 0; k < 8 && ok; k++) {
          const a = (k / 8) * Math.PI * 2
          const sx = px + Math.cos(a) * PLATE_HALF * 1.3, sz = pz + Math.sin(a) * PLATE_HALF * 1.3, sy = terrain.heightAt(sx, sz)
          if (!Number.isFinite(sy) || Math.abs(sy - py) > 0.3 || liquid(sx, sz) > sy - 1) ok = false
        }
        low = Math.min(low, py); high = Math.max(high, py)
        plates.push({ x: px, y: py, z: pz })
      }
      if (!ok || high - low > 1.2) continue
      // Nothing molten or wet within a few plates' width either.
      for (let k = 0; k < 12 && ok; k++) {
        const a = (k / 12) * Math.PI * 2, sx = x + Math.cos(a) * 14, sz = z + Math.sin(a) * 14
        if (liquid(sx, sz) > terrain.heightAt(sx, sz) - 0.4) ok = false
      }
      if (ok) sites.push({ x, z, yaw: Math.atan2(fx, fz), plates })
    }
  }
  return sites
}

/** What plate `index` of a site writes at `phase` seconds into the word's loop: its notes, and when they began. */
export function wordSchedule(word: readonly number[], index: number, phase: number, out: { notes: PlateNote[]; offset: number }): void {
  out.notes.length = 0
  const start = index * STEP, end = (SITE_PLATES - 1) * STEP + HOLD
  if (!(phase >= start) || phase >= end) {
    // Loose: since the last word let go, or (before this plate's turn) since the one before.
    out.offset = phase >= end ? end : end - WORD_SECONDS
    return
  }
  out.offset = start
  if (index < SITE_PLATES - 1) out.notes.push({ hz: pitchOf(word[index % word.length]), gain: 1 })
  else for (const semitone of word) out.notes.push({ hz: pitchOf(semitone), gain: 1 })
}

interface Standing { plate: AshPlate; x: number; y: number; z: number; site: number; index: number; near: boolean; distance: number; colliders: RAPIER.Collider[] }

export class ChimePlates implements System {
  private readonly root = new THREE.Group()
  private look: ChimeLook | null = null
  private geometries: { near: THREE.BufferGeometry; far: THREE.BufferGeometry } | null = null
  private standing: Standing[] = []
  private words: number[][] = []
  private size = 0
  private ownTime = 0
  private readonly byDistance: Standing[] = []
  private readonly schedule = { notes: [] as PlateNote[], offset: 0 }
  private readonly unsubscribeTerrain: (() => void) | undefined
  private readonly unsubscribeParam: () => void

  constructor(private readonly game: Game, private readonly terrain: ChimeTerrain, private readonly hooks: ChimePlatesHooks = {}) {
    this.root.name = 'chime-plates'
    freezeMatrix(this.root)
    game.scene.add(this.root)
    this.unsubscribeTerrain = terrain.onRegenerate?.(() => this.rebuild())
    this.unsubscribeParam = params.onChange((id) => {
      if (id === chimePlates.def.id || id === chimePlateLook.def.id || id === chimePlateTilt.def.id) this.rebuild()
    })
    this.rebuild()
  }

  /** The plates now standing, for diagnostics and captures. */
  get sites(): readonly { x: number; y: number; z: number; site: number; index: number }[] { return this.standing }

  rebuild(): void {
    this.clear()
    if (!chimePlates.value) return
    const data = this.terrain.data
    if (!data) return
    const sites = chimeSites(this.terrain)
    if (!sites.length) return
    this.size = data.size
    const tilt = (Math.min(45, Math.max(0, Number(chimePlateTilt.value) || 0)) * Math.PI) / 180
    this.look = createChimeLook(chimePlateLook.value, true)
    this.geometries = { near: buildPlateGeometry('near', tilt), far: buildPlateGeometry('far', tilt) }
    const tuning = plateTuning(data.seed)
    const world: RAPIER.World | undefined = this.game.world
    const yawQ = new THREE.Quaternion(), tiltQ = new THREE.Quaternion(), q = new THREE.Quaternion()
    const up = new THREE.Vector3(0, 1, 0), across = new THREE.Vector3(1, 0, 0), centre = new THREE.Vector3()
    sites.forEach((site, s) => {
      this.words.push(wordFor(data.seed, s))
      yawQ.setFromAxisAngle(up, site.yaw)
      q.copy(yawQ).multiply(tiltQ.setFromAxisAngle(across, tilt))
      site.plates.forEach((at, index) => {
        const plate = new AshPlate(this.look!, tuning, this.geometries!, tilt, s * SITE_PLATES + index)
        plate.group.position.set(at.x, at.y, at.z)
        plate.group.rotation.y = site.yaw
        freezeMatrix(plate.group)
        this.root.add(plate.group)
        const colliders: RAPIER.Collider[] = []
        if (world) {
          // The slab, leaning as it is drawn, and the stem under it.
          centre.set(0, PLATE_RISE - PLATE_THICK * 0.5, 0).applyQuaternion(q)
          colliders.push(world.createCollider(RAPIER.ColliderDesc.cuboid(PLATE_HALF * 0.95, PLATE_THICK * 0.5, PLATE_HALF * 0.95)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.4)
            .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
            .setTranslation(at.x + centre.x, at.y + PIVOT_HEIGHT + centre.y, at.z + centre.z)))
          colliders.push(world.createCollider(RAPIER.ColliderDesc.cylinder(PIVOT_HEIGHT * 0.5, STEM_RADIUS)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.4)
            .setTranslation(at.x, at.y + PIVOT_HEIGHT * 0.5, at.z)))
        }
        this.standing.push({ plate, x: at.x, y: at.y, z: at.z, site: s, index, near: false, distance: Infinity, colliders })
      })
    })
    markStaticCurveTree(this.root)
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const s of this.standing) yield* s.plate.meshes()
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  /** Before a covered draw: every draw of every plate has something in it, so no shader is left to build in view. */
  prepareCoveredDraw(): void {
    for (const s of this.standing) {
      s.plate.group.visible = true
      s.plate.prepareCovered()
    }
  }

  update(dt: number): void {
    if (!this.standing.length || !this.look) return
    this.ownTime += Number.isFinite(dt) && dt > 0 ? dt : 0
    const room = this.hooks.roomTime?.()
    const now = room !== undefined && Number.isFinite(room) ? room : this.ownTime
    this.look.setFrame(Number(chimeGlow.value), now)
    const cam = this.game.camera.position
    const byDistance = this.byDistance
    byDistance.length = 0
    for (const s of this.standing) {
      // The nearest image of the plate: a camera across the seam still sees it where it stands.
      const x = nearestImage(s.x, cam.x, this.size), z = nearestImage(s.z, cam.z, this.size)
      const group = s.plate.group
      if (group.position.x !== x || group.position.z !== z) {
        group.position.x = x; group.position.z = z
        group.updateMatrix()
      }
      s.distance = Math.hypot(x - cam.x, s.y - cam.y, z - cam.z)
      group.visible = s.distance < DRAW_REACH
      // A little slack either side, so a camera hovering at the reach does not flip the shape.
      s.near = s.distance < (s.near ? NEAR_REACH + 6 : NEAR_REACH)
      if (s.distance < GRAIN_REACH) byDistance.push(s)
    }
    byDistance.sort((a, b) => a.distance - b.distance)
    const grainPlates = Math.max(0, Math.round(Number(chimeGrainPlates.value) || 0))
    const grains = Math.max(0, Math.round(Number(chimeAshGrains.value) || 0))
    const cycle = Math.floor(now / WORD_SECONDS), phase = now - cycle * WORD_SECONDS
    for (const s of this.standing) {
      wordSchedule(this.words[s.site], s.index, phase, this.schedule)
      s.plate.setNotes(this.schedule.notes, cycle * WORD_SECONDS + this.schedule.offset)
      const rank = byDistance.indexOf(s)
      const carries = rank >= 0 && rank < grainPlates
      const t = Math.min(1, Math.max(0, (GRAIN_REACH - s.distance) / (GRAIN_REACH * 0.3)))
      s.plate.update({ now, grains: carries ? grains : 0, fade: carries ? t * t * (3 - 2 * t) : 0, near: s.near })
    }
  }

  private clear(): void {
    const world: RAPIER.World | undefined = this.game.world
    for (const s of this.standing) {
      for (const collider of s.colliders) {
        try { if (world && collider.isValid()) world.removeCollider(collider, true) } catch { /* the physics world was rebuilt: its colliders went with it */ }
      }
      s.plate.dispose()
    }
    this.standing = []
    this.words = []
    this.byDistance.length = 0
    this.geometries?.near.dispose()
    this.geometries?.far.dispose()
    this.geometries = null
    this.look?.dispose()
    this.look = null
  }

  dispose(): void {
    this.unsubscribeTerrain?.()
    this.unsubscribeParam()
    this.clear()
    this.root.parent?.remove(this.root)
  }
}
