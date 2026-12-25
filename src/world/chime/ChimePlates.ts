/**
 * Ash plates standing in the Fire world's glass country (issue 1095).
 *
 * A site is one word: three plates that each write one of its notes, and a fourth that writes
 * the word itself, the three notes sung together. The word loops on the room's clock, so every
 * player sees the same ash at the same moment. The plates are silent in the world until the song
 * engine sings them (src/audio/song, issue 1087).
 *
 * Sites are read from the generated world (sites.ts), the same for every player.
 *
 * Cost: one draw a plate (glass and stand are one shape), one more for the grains of the nearest
 * few. How many grains and how many plates carry them are PRESET_TABLE rows (chime.ashGrains,
 * chime.grainPlates). Plates and stands are solid; nothing about them moves a vehicle.
 *
 * Known limit: the glass is drawn at the image nearest the camera but is solid only where it
 * stands, as all fixed scenery is. Across the world's seam a player can watch a bot pass through
 * a plate. Nobody can drive through one: a vehicle that crosses the seam is carried to its side.
 * Turning the plates on puts solid glass where a parked vehicle may be; physics pushes it out.
 *
 * A brush stroke (#542) makes no mesh here: one made while somebody plays builds its shaders in view. The plates stay, ride
 * up or down with their ground, and are put away while it no longer takes their row.
 */
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import type { TerrainData } from '../terrain/generate'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { pitchOf, plateTuning, wordFor, type PlateNote } from './figure'
import { FOOT, PIVOT_HEIGHT, PLATE_HALF, PLATE_RISE, PLATE_THICK, buildPlateGeometry, createChimeLook, type ChimeLook } from './look'
import { chimeAshGrains, chimeGlow, chimeGrainPlates, chimePlateTilt, chimePlates } from './params'
import { AshPlate } from './plate'
import { SITE_PLATES, chimeSites, type ChimeSite } from './sites'
import { sameValue } from '../terrain/groundTiles'

/** Metres within which a plate is drawn at all, drawn in full, and carries grains. */
const DRAW_REACH = 420, NEAR_REACH = 70, GRAIN_REACH = 45
/** The word's loop in seconds: a note every STEP, the whole word held, then the ash let go. */
const STEP = 4, HOLD = 10, REST = 8
export const WORD_SECONDS = (SITE_PLATES - 1) * STEP + HOLD + REST

export interface ChimePlatesHooks {
  /** Shared room seconds, once the room's clock is known. */
  roomTime?: () => number | undefined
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

/** `up`: its ground takes it. One that is not up is neither drawn nor solid. */
interface Standing { plate: AshPlate; x: number; y: number; z: number; site: number; index: number; up: boolean; near: boolean; distance: number; said: number; colliders: RAPIER.Collider[] }

export class ChimePlates implements System {
  private readonly root = new THREE.Group()
  private look: ChimeLook | null = null
  private geometries: { near: THREE.BufferGeometry; far: THREE.BufferGeometry }[] = []
  private standing: Standing[] = []
  private words: number[][] = []
  private size = 0
  private seed = NaN
  private tilt = 0
  /** The rows the plates were made for: the world's own, before anybody shaped it. */
  private laid: readonly ChimeSite[] = []
  private ownTime = 0
  private readonly byDistance: Standing[] = []
  private readonly schedule = { notes: [] as PlateNote[], offset: 0 }
  private readonly unsubscribeTerrain: (() => void) | undefined
  private readonly unsubscribeParam: () => void

  constructor(private readonly game: Game, private readonly terrain: Pick<Terrain, 'onRegenerate'> & { readonly data?: TerrainData }, private readonly hooks: ChimePlatesHooks = {}) {
    this.root.name = 'chime-plates'
    freezeMatrix(this.root)
    game.scene.add(this.root)
    this.unsubscribeTerrain = terrain.onRegenerate?.(() => this.regenerated())
    this.unsubscribeParam = params.onChange((id) => {
      if (id === chimePlates.def.id || id === chimePlateTilt.def.id) this.rebuild()
    })
    this.rebuild()
  }

  /** The plates now standing, for diagnostics and captures. */
  get sites(): readonly { x: number; y: number; z: number; site: number; index: number }[] { return this.standing.filter(s => s.up) }

  private regenerated(): void {
    const data = this.terrain.data
    if (!data || !this.standing.length || data.seed !== this.seed || data.size !== this.size || !sameValue(this.laid, chimeSites(data.made ?? data))) this.rebuild()
    else this.settle(chimeSites(data))
  }

  rebuild(): void {
    this.clear()
    if (!chimePlates.value) return
    const data = this.terrain.data
    if (!data) return
    const sites = chimeSites(data.made ?? data)
    if (!sites.length) return
    this.laid = sites
    this.size = data.size
    this.seed = data.seed
    const tilt = this.tilt = (Math.min(45, Math.max(0, Number(chimePlateTilt.value) || 0)) * Math.PI) / 180
    // Kept across rebuilds: a host's change of setting must build no material in anybody's view.
    this.look ??= createChimeLook(true)
    // One poured edge for each place in a row, its own in every world.
    this.geometries = Array.from({ length: SITE_PLATES }, (_, i) => {
      const variant = (Math.abs(Math.round(data.seed)) % 97) * SITE_PLATES + i
      return { near: buildPlateGeometry('near', tilt, variant), far: buildPlateGeometry('far', tilt, variant) }
    })
    const tuning = plateTuning(data.seed)
    sites.forEach((site, s) => {
      this.words.push(wordFor(data.seed, s))
      site.plates.forEach((at, index) => {
        const plate = new AshPlate(this.look!, tuning, this.geometries[index], tilt, s * SITE_PLATES + index)
        plate.group.position.set(at.x, at.y, at.z)
        plate.group.rotation.y = site.yaw
        freezeMatrix(plate.group)
        this.root.add(plate.group)
        this.standing.push({ plate, x: at.x, y: at.y, z: at.z, site: s, index, up: false, near: false, distance: Infinity, said: NaN, colliders: [] })
      })
    })
    markStaticCurveTree(this.root)
    this.settle(chimeSites(data))
  }

  /** Put every plate on the ground as it now is, and put those away that have none. */
  private settle(sites: readonly ChimeSite[]): void {
    for (const s of this.standing) {
      const site = sites[s.site], at = site?.plates[s.index]
      if (at ? s.up && at.y === s.y : !s.up) continue
      this.soften(s)
      s.up = !!at
      if (!at) { s.plate.group.visible = false; continue }
      s.y = s.plate.group.position.y = at.y
      s.plate.group.updateMatrix()
      s.colliders = this.solid(at, site.yaw)
    }
  }

  /** The slab, leaning as it is drawn, and the foot under it. */
  private solid(at: ChimeSite['plates'][number], yaw: number): RAPIER.Collider[] {
    const world: RAPIER.World | undefined = this.game.world
    if (!world) return []
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.tilt))
    const centre = new THREE.Vector3(0, PLATE_RISE - PLATE_THICK * 0.5, 0).applyQuaternion(q)
    return [
      world.createCollider(RAPIER.ColliderDesc.cuboid(PLATE_HALF * 0.95, PLATE_THICK * 0.5, PLATE_HALF * 0.95)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.4)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setTranslation(at.x + centre.x, at.y + PIVOT_HEIGHT + centre.y, at.z + centre.z)),
      world.createCollider(RAPIER.ColliderDesc.cylinder(FOOT.height * 0.5, FOOT.radius)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.4)
        .setTranslation(at.x + Math.sin(yaw) * FOOT.forward, at.y + FOOT.height * 0.5, at.z + Math.cos(yaw) * FOOT.forward)),
    ]
  }

  private soften(s: Standing): void {
    const world: RAPIER.World | undefined = this.game.world
    for (const collider of s.colliders) {
      try { if (world && collider.isValid()) world.removeCollider(collider, true) } catch { /* the physics world was rebuilt: its colliders went with it */ }
    }
    s.colliders = []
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
      if (!s.up) { s.plate.group.visible = s.near = false; continue }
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
      // Out of reach nothing is drawn, so nothing is worked out: it catches up when it is near.
      if (!s.plate.group.visible) continue
      wordSchedule(this.words[s.site], s.index, phase, this.schedule)
      // Told once a change, not once a frame.
      const said = cycle * WORD_SECONDS + this.schedule.offset
      if (said !== s.said) {
        s.said = said
        s.plate.setNotes(this.schedule.notes, said)
      }
      const rank = byDistance.indexOf(s)
      const carries = rank >= 0 && rank < grainPlates
      const t = Math.min(1, Math.max(0, (GRAIN_REACH - s.distance) / (GRAIN_REACH * 0.3)))
      s.plate.update({ now, grains: carries ? grains : 0, fade: carries ? t * t * (3 - 2 * t) : 0, near: s.near })
    }
  }

  private clear(): void {
    for (const s of this.standing) {
      this.soften(s)
      s.plate.dispose()
    }
    this.standing = []
    this.laid = []
    this.words = []
    this.byDistance.length = 0
    for (const g of this.geometries) { g.near.dispose(); g.far.dispose() }
    this.geometries = []
  }

  dispose(): void {
    this.unsubscribeTerrain?.()
    this.unsubscribeParam()
    this.clear()
    this.look?.dispose()
    this.look = null
    this.root.parent?.remove(this.root)
  }
}
