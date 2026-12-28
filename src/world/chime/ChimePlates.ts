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
 * Cost: one draw a plate (drum and plinth are one shape), one more for the grains of the nearest
 * few. How many grains and how many plates carry them are PRESET_TABLE rows (chime.ashGrains,
 * chime.grainPlates). Plates and stands are solid; nothing about them moves a vehicle.
 *
 * Known limit: the glass is drawn at the image nearest the camera but is solid only where it
 * stands, as all fixed scenery is. Across the world's seam a player can watch a bot pass through
 * a plate. Nobody can drive through one: a vehicle that crosses the seam is carried to its side.
 * Turning the plates on puts solid glass where a parked vehicle may be; physics pushes it out.
 *
 * A brush stroke (#542) makes no mesh here: one made while somebody plays builds its shaders in view. The plates and the
 * court stay, ride up or down with their ground, and are put away while it no longer takes them.
 */
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import { LateJob, type SliceStep } from '../../core/sliced'
import { nearChime } from './arrival'
import type { Game, System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import type { TerrainData } from '../terrain/generate'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { pitchOf, plateTuning, wordFor, type PlateNote } from './figure'
import { choirChord } from './choir'
import { chimeStage } from '../../audio/song/chimeStage'
import { resonanceStones, stoneMaterials, stoneSolids } from './stone'
import { bindCourtView } from './courtView'
import { PLATE_HALF, buildPlateGeometry, createChimeLook, type ChimeLook } from './look'
import { chimeAshGrains, chimeGlow, chimeGrainPlates, chimePlates } from './params'
import { CHIME_INTAKE } from './singer'
import { AshPlate } from './plate'
import { SITE_PLATES, SKIRT_DEPTH, TABLE_HEIGHT, chimeSites, type ChimeSite } from './sites'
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
interface Place { x: number; y: number; z: number; site: number; index: number; up: boolean }
interface Standing extends Place { plate: AshPlate; pitch?: number; near: boolean; distance: number; said: number }

export class ChimePlates implements System {
  private readonly root = new THREE.Group()
  private look: ChimeLook | null = null
  private geometries: { near: THREE.BufferGeometry; far: THREE.BufferGeometry }[] = []
  private readonly places: Place[] = []
  /** What is solid of each site, and the ground each was last put on. */
  private readonly solids: RAPIER.Collider[][] = []
  private readonly ground: ChimeSite[] = []
  private build?: LateJob
  private cancelWarm?: () => void
  private standing: Standing[] = []
  private words: number[][] = []
  private stoneLook?: ReturnType<typeof stoneMaterials>
  private court?: ReturnType<typeof resonanceStones>
  private courtSite = -1
  private size = 0
  private seed = NaN
  /** The sites the plates were made for: the world's own, before anybody shaped it. */
  private laid: readonly ChimeSite[] = []
  private ownTime = 0
  private readonly byDistance: Standing[] = []
  private readonly schedule = { notes: [] as PlateNote[], offset: 0 }
  private readonly unsubscribeTerrain: (() => void) | undefined
  private readonly unsubscribeParam: () => void

  constructor(private readonly game: Game, private readonly terrain: Pick<Terrain, 'onRegenerate' | 'buildsWithGround'> & { readonly data?: TerrainData; readonly unseen?: { during(make: () => void): void } | null; readonly spreadsSlowWork?: boolean }, private readonly hooks: ChimePlatesHooks = {}) {
    this.root.name = 'chime-plates'
    freezeMatrix(this.root)
    game.scene.add(this.root)
    const off = terrain.onRegenerate?.(() => this.withSolids(() => this.regenerated()))
    const steps = terrain.buildsWithGround?.('chimePlates', () => terrain.spreadsSlowWork && this.build ? this.build.steps() : [][Symbol.iterator]())
    this.unsubscribeTerrain = () => { off?.(); steps?.() }
    this.unsubscribeParam = params.onChange((id) => {
      if (id === chimePlates.def.id) this.withSolids(() => this.rebuild())
    })
    this.rebuild()
  }

  /** The plates now standing, for diagnostics and captures. */
  get sites(): readonly Place[] { return this.places.filter(p => p.up) }

  private withSolids(make: () => void): void {
    if (this.terrain.unseen) this.terrain.unseen.during(make)
    else make()
  }

  private regenerated(): void {
    const data = this.terrain.data
    if (!data || !this.build || data.seed !== this.seed || data.size !== this.size || !sameValue(this.laid, chimeSites(data.made ?? data))) this.rebuild()
    else this.settle(chimeSites(data))
  }

  rebuild(): void {
    this.clear()
    if (!chimePlates.value) return
    const data = this.terrain.data
    if (!data) return
    // Every plate is made, those too whose ground somebody has spoiled: it may be mended in play.
    const sites = chimeSites(data.made ?? data)
    if (!sites.length) return
    this.laid = sites
    this.size = data.size
    this.seed = data.seed
    for (const [s, site] of sites.entries()) {
      this.words.push(wordFor(data.seed, s))
      for (const [index, at] of site.plates.entries()) this.places.push({ x: at.x, y: at.y, z: at.z, site: s, index, up: false })
    }
    // Route planning, collisions and visits work before a single mesh exists.
    this.settle(chimeSites(data))
    this.build = new LateJob(this.sculpt(sites, data.seed))
    // WebGL may lack parallel pipeline requests. Keep its covered entry.
    if (this.game.backend !== 'webgpu' && !this.terrain.spreadsSlowWork) this.build.now()
  }

  /** Put every site on the ground as it now is, and those away that have none. Only a site whose ground changed is touched. */
  private settle(sites: readonly ChimeSite[]): void {
    for (const [s, site] of sites.entries()) {
      const before = this.ground[s]
      this.ground[s] = site
      if (before && sameValue(before, site)) continue
      this.soften(s)
      this.solids[s] = this.solid(site)
      for (const place of this.places) {
        if (place.site !== s) continue
        const at = site.plates[place.index]
        place.up = !!at
        if (at) place.y = at.y
      }
    }
    this.seat()
  }

  /** The meshes made so far, where their places are now. `standing` is `places` in its order, as far as it is built. */
  private seat(): void {
    for (const [i, s] of this.standing.entries()) {
      const { y, up } = this.places[i]
      s.up = up
      if (s.y === y) continue
      s.y = s.plate.group.position.y = y
      s.plate.group.updateMatrix()
    }
    const court = this.ground[this.courtSite]
    if (this.court && court?.sanctuary) this.court.group.position.y = court.y
  }

  private solid(site: ChimeSite): RAPIER.Collider[] {
    const world: RAPIER.World | undefined = this.game.world, solids: RAPIER.Collider[] = []
    if (!world) return solids
    for (const at of site.plates) solids.push(world.createCollider(RAPIER.ColliderDesc.cylinder((TABLE_HEIGHT + SKIRT_DEPTH)/2, at.radius)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(.4)
      .setTranslation(at.x, at.y + (TABLE_HEIGHT - SKIRT_DEPTH)/2, at.z)))
    if (site.sanctuary) stoneSolids(site, ({ centre, turn, radius, height }) => {
      solids.push(world.createCollider(RAPIER.ColliderDesc.cylinder(height/2, radius)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(.35)
        .setRotation(turn).setTranslation(centre.x, centre.y, centre.z)))
    })
    return solids
  }

  private soften(s: number): void {
    const world: RAPIER.World | undefined = this.game.world
    for (const collider of this.solids[s] ?? []) {
      try { if (world && collider.isValid()) world.removeCollider(collider, true) } catch { /* the physics world was rebuilt: its colliders went with it */ }
    }
    this.solids[s] = []
  }

  private *sculpt(sites: readonly ChimeSite[], seed: number): Generator<SliceStep, void> {
    // Keep both looks across host setting changes.
    this.look ??= createChimeLook(true)
    const tuning = plateTuning(seed)
    for (let i = 0; i < SITE_PLATES; i++) {
      yield
      const variant = (Math.abs(Math.round(seed)) % 97) * SITE_PLATES + i
      const near = buildPlateGeometry('near', variant)
      try {
        yield
        this.geometries.push({ near, far: buildPlateGeometry('far', variant) })
      } finally {
        if (this.geometries[i]?.near !== near) near.dispose()
      }
    }
    for (const place of this.places) {
      yield
      const { site: s, index } = place, site = sites[s], at = site.plates[index]
      const master = site.sanctuary && index === SITE_PLATES - 1
      // Even a horn at the start of a rest must find loose ash by the end of the intake.
      const drum = site.sanctuary && !master ? { index, pitch: choirChord(this.words[s])[index] } : undefined
      const plate = new AshPlate(this.look, drum ? { ...tuning, drum } : tuning, this.geometries[index], s * SITE_PLATES + index,
        master ? CHIME_INTAKE : undefined)
      plate.group.position.set(at.x, at.y, at.z)
      plate.group.rotation.y = site.yaw
      plate.group.scale.set(at.radius / PLATE_HALF, 1, at.radius / PLATE_HALF)
      plate.group.visible = false
      freezeMatrix(plate.group)
      if (site.sanctuary) bindCourtView(this.game, site, plate.group, at)
      this.root.add(plate.group)
      // Start at the drawn height so seat can move the plate onto the edited ground.
      this.standing.push({ ...place, y: at.y, plate, pitch: drum?.pitch, near: false, distance: Infinity, said: NaN })
      if (master) {
        yield
        this.stoneLook ??= stoneMaterials()
        this.court = resonanceStones(site, this.stoneLook)
        bindCourtView(this.game, site, this.court.group, site)
        this.court.group.visible = false
        this.courtSite = s
        this.root.add(this.court.group)
      }
    }
    // The ground may have been shaped while they were being made.
    this.seat()
    markStaticCurveTree(this.root)
    if (this.game.backend === 'webgpu' && this.game.worldInView) {
      // All plates use the same materials. Only one needs a populated grain buffer.
      const one = this.standing[0].plate
      one.prepareCovered()
      this.cancelWarm = this.game.warmHiddenMeshes([...one.meshes(), ...(this.court?.meshes ?? [])])
    }
  }

  // The vault was often the last pipeline to finish on a cold Fire entry.
  // Both stone and brass use it. Start one with the ground before the fleet.
  *precompileLongestMeshes(): Iterable<THREE.Mesh> {
    if (this.court) yield this.court.meshes[0]
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.court) yield* this.court.meshes
    for (const s of this.standing) yield* s.plate.meshes()
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  /** Before a covered draw: every draw of every plate has something in it, so no shader is left to build in view. */
  prepareCoveredDraw(): void {
    // Stone silhouettes appear well before the singers. Include the full
    // draw radius so an arrival overlooking a drum never sees it pop in.
    if (this.build && !this.build.done && this.places.some(p => nearChime(this.game, p, this.size, DRAW_REACH))) {
      this.build.now()
    }
    for (const s of this.standing) {
      s.plate.group.visible = true
      s.plate.prepareCovered()
    }
  }

  update(dt: number): void {
    if (!this.build) return
    if (!this.build.done) {
      if (this.game.worldInView && !this.terrain.spreadsSlowWork) void this.build.sliced()
      return
    }
    if (!this.look) return
    dt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.ownTime += dt
    const room = this.hooks.roomTime?.()
    const now = room !== undefined && Number.isFinite(room) ? room : this.ownTime
    this.look.setFrame(Number(chimeGlow.value), now)
    const cam = this.game.camera.position
    const choir = chimeStage.part?.choir
    this.court?.update(cam, this.size, now, choir?.pulse ?? 0, dt)
    if (this.court && !this.ground[this.courtSite]?.sanctuary) this.court.group.visible = false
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
      let said = cycle * WORD_SECONDS + this.schedule.offset
      const { x, z } = this.ground[s.site]
      // The outer skins can be seen beyond earshot, before the choir registers.
      if (s.pitch && this.schedule.notes.length) this.schedule.notes[0].hz = s.pitch
      if (s.index === SITE_PLATES - 1 && choir && x === choir.site.x && z === choir.site.z) {
        const figure = choir.writing(now)
        said = figure.at
        if (said !== s.said) {
          this.schedule.notes.length = 0
          for (const hz of figure.notes) this.schedule.notes.push({ hz, gain: 1 })
        }
      }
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
    this.build?.drop()
    this.build = undefined
    this.cancelWarm?.()
    this.cancelWarm = undefined
    for (const s of this.solids.keys()) this.soften(s)
    this.solids.length = this.ground.length = this.places.length = 0
    this.laid = []
    this.courtSite = -1
    for (const s of this.standing) s.plate.dispose()
    this.court?.dispose()
    this.court = undefined
    this.standing = []
    this.words = []
    this.byDistance.length = 0
    for (const g of this.geometries) { g.near.dispose(); g.far.dispose() }
    this.geometries = []
  }

  dispose(): void {
    this.unsubscribeTerrain?.()
    this.unsubscribeParam()
    this.clear()
    this.stoneLook?.dispose()
    this.stoneLook = undefined
    this.look?.dispose()
    this.look = null
    this.root.parent?.remove(this.root)
  }
}
