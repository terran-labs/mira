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
 */
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import type { TerrainData } from '../terrain/generate'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { drain } from '../../core/sliced'
import { markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { pitchOf, plateTuning, wordFor, type PlateNote } from './figure'
import { FOOT, PIVOT_HEIGHT, PLATE_HALF, PLATE_RISE, PLATE_THICK, buildPlateGeometry, createChimeLook, type ChimeLook } from './look'
import { chimeAshGrains, chimeGlow, chimeGrainPlates, chimePlateTilt, chimePlates } from './params'
import { AshPlate } from './plate'
import { SITE_PLATES, chimeSites } from './sites'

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

/** The land the plates stand on. Behind a crossing's picture (#993) `unseen` keeps solids asleep until they are seen. */
type ChimeGround = Pick<Terrain, 'onRegenerate' | 'buildsWithGround'> & { readonly data?: TerrainData; readonly unseen?: { during(make: () => void): void } | null }

interface Standing { plate: AshPlate; x: number; y: number; z: number; site: number; index: number; near: boolean; distance: number; said: number; colliders: RAPIER.Collider[] }

export class ChimePlates implements System {
  private readonly root = new THREE.Group()
  private look: ChimeLook | null = null
  private geometries: { near: THREE.BufferGeometry; far: THREE.BufferGeometry }[] = []
  private standing: Standing[] = []
  private words: number[][] = []
  private size = 0
  /** Counts the times the plates were asked for: only the last is stood. */
  private asked = 0
  private ownTime = 0
  private readonly byDistance: Standing[] = []
  private readonly schedule = { notes: [] as PlateNote[], offset: 0 }
  private readonly unsubscribeTerrain: (() => void) | undefined
  private readonly unsubscribeParam: () => void

  constructor(private readonly game: Game, private readonly terrain: ChimeGround, private readonly hooks: ChimePlatesHooks = {}) {
    this.root.name = 'chime-plates'
    freezeMatrix(this.root)
    game.scene.add(this.root)
    // A step of the world's rebuild where it takes one: the eight shapes would otherwise all fall in the frame that brings the ground.
    this.unsubscribeTerrain = terrain.buildsWithGround?.('chimePlates', () => this.buildSteps()) ?? terrain.onRegenerate?.(() => this.rebuild())
    this.unsubscribeParam = params.onChange((id) => {
      if (id === chimePlates.def.id || id === chimePlateTilt.def.id) this.rebuild()
    })
    this.rebuild()
  }

  /** The plates now standing, for diagnostics and captures. */
  get sites(): readonly { x: number; y: number; z: number; site: number; index: number }[] { return this.standing }

  rebuild(): void {
    const { unseen } = this.terrain
    // The picture over a crossing does not have the plates: a driver would hit glass that is not there.
    if (unseen) unseen.during(() => drain(this.buildSteps()))
    else drain(this.buildSteps())
  }

  /** A shape a piece, then all of them stood at once. Until then the old world's stand, as its rocks do. */
  private *buildSteps(): Generator<undefined> {
    const asked = ++this.asked, data = this.terrain.data
    const sites = chimePlates.value && data ? chimeSites(data) : []
    if (!data || !sites.length) { this.clear(); return }
    const tilt = (Math.min(45, Math.max(0, Number(chimePlateTilt.value) || 0)) * Math.PI) / 180
    // Kept across rebuilds: a host's change of setting must build no material in anybody's view.
    this.look ??= createChimeLook(true)
    // One poured edge for each place in a row, its own in every world.
    const shapes: THREE.BufferGeometry[] = []
    for (let i = 0; i < SITE_PLATES; i++) for (const detail of ['near', 'far'] as const) {
      yield
      // A setting changed between two pieces, and the plates were made for it at once.
      if (asked !== this.asked) return
      shapes.push(buildPlateGeometry(detail, tilt, (Math.abs(Math.round(data.seed)) % 97) * SITE_PLATES + i))
    }
    yield
    if (asked !== this.asked) return
    this.clear()
    this.size = data.size
    this.geometries = Array.from({ length: SITE_PLATES }, (_, i) => ({ near: shapes[i * 2], far: shapes[i * 2 + 1] }))
    const tuning = plateTuning(data.seed)
    const world: RAPIER.World | undefined = this.game.world
    const yawQ = new THREE.Quaternion(), tiltQ = new THREE.Quaternion(), q = new THREE.Quaternion()
    const up = new THREE.Vector3(0, 1, 0), across = new THREE.Vector3(1, 0, 0), centre = new THREE.Vector3()
    sites.forEach((site, s) => {
      this.words.push(wordFor(data.seed, s))
      yawQ.setFromAxisAngle(up, site.yaw)
      q.copy(yawQ).multiply(tiltQ.setFromAxisAngle(across, tilt))
      site.plates.forEach((at, index) => {
        const plate = new AshPlate(this.look!, tuning, this.geometries[index], tilt, s * SITE_PLATES + index)
        plate.group.position.set(at.x, at.y, at.z)
        plate.group.rotation.y = site.yaw
        freezeMatrix(plate.group)
        this.root.add(plate.group)
        const colliders: RAPIER.Collider[] = []
        if (world) {
          // The slab, leaning as it is drawn, and the foot under it.
          centre.set(0, PLATE_RISE - PLATE_THICK * 0.5, 0).applyQuaternion(q)
          colliders.push(world.createCollider(RAPIER.ColliderDesc.cuboid(PLATE_HALF * 0.95, PLATE_THICK * 0.5, PLATE_HALF * 0.95)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.4)
            .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
            .setTranslation(at.x + centre.x, at.y + PIVOT_HEIGHT + centre.y, at.z + centre.z)))
          colliders.push(world.createCollider(RAPIER.ColliderDesc.cylinder(FOOT.height * 0.5, FOOT.radius)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.4)
            .setTranslation(at.x + Math.sin(site.yaw) * FOOT.forward, at.y + FOOT.height * 0.5, at.z + Math.cos(site.yaw) * FOOT.forward)))
        }
        this.standing.push({ plate, x: at.x, y: at.y, z: at.z, site: s, index, near: false, distance: Infinity, said: NaN, colliders })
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
    for (const g of this.geometries) { g.near.dispose(); g.far.dispose() }
    this.geometries = []
  }

  dispose(): void {
    this.unsubscribeTerrain?.()
    this.unsubscribeParam()
    this.asked++
    this.clear()
    this.look?.dispose()
    this.look = null
    this.root.parent?.remove(this.root)
  }
}
