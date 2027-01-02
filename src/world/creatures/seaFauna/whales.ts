import { flashSwitches } from '../../../core/flashSwitches'
import { meetAnimal } from '../../meetLinks'
import { FarGroup } from '../../../core/farGroup'
import { buildResident, nearArrival } from '../residentBuild'
import * as THREE from 'three/webgpu'
import { positionWorld, uniform } from 'three/tsl'
import { faunaRange, tropicWhaleLength } from '../../../../shared/faunaParams'
import { nearestImage, wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { Game } from '../../../core/Game'
import { drain, LateJob, orTakenBack, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import { worldVehicles, type WorldPerson } from '../../people'
import { GLIDE_SECONDS, seaSettled } from '../../seaLevel'
import { dayNow } from '../../sky/dayCycle'
import type { TerrainData } from '../../terrain/generate'
import { subSeed } from '../../terrain/noise'
import { liquidWaveOffset } from '../../water/liquidWaves'
import { SEA_BODY } from '../../water/localSurface'
import { surfaceOffsetNode } from '../../water/sideOfSurface'
import { bodyFoam, bodySplash } from '../../water/splash'
import type { WildlifeVisitor } from '../../wildlifeRegistry'
import type { Whereabouts } from '../meet'
import type { SwimSea } from '../swim/plan'
import { FaunaBatch, HORIZON_ROOM } from '../worldFauna/batch'
import { randomStream, smooth } from '../worldFauna/sculpt'
import { activeTropicWhales, setActiveTropicWhales } from './activeWhales'
import { tropicWhaleSteps } from './models/tropicWhale'
import { whaleLight } from './models/tropicWhaleLight'
import { seaSkin } from './skin'
import { findWhaleSite, findWhaleSiteSteps, WHALE_REACH, type WhaleSite } from './whaleSite'
import { whaleSeat } from './whaleSeat'
import { WhaleVisitor } from './whaleVisitor'
import { WHALE_NOTICE, WhaleSky, WhaleWatch, watchClock } from './whaleWatch'
import { WhaleBreath, breathLife } from './whaleBreath'
import { WhaleSong } from './whaleSong'
import { illuminateSong, prepareSongRings, quietSea } from './songRings'
import type { SeaCast, SeaStage } from './family'
import type { TropicSeaPlan } from './world'

/** Borrowed until the next update. Coordinates are in the camera's world
 * tile. Breath is the actual paired vent opening, zero under a wave. */
export interface WhaleVoice {
  seed: number
  seconds: number
  mouth: THREE.Vector3
  vent: THREE.Vector3
  breath: number
}

/** The bones of a whale, adult or calf: the spine, the fins, the lids, the eyes and the vents. */
export const WHALE_BONES = 28

type WhaleSkin = ReturnType<typeof skinOf>

/** One whale's skin, and the speck of it that is drawn under the cover. Her body is sculpted later. */
function skinOf(top: THREE.Group, mobile: boolean, seed: number, index: number, sun: THREE.Node<'vec3'>) {
  const batch = new FaunaBatch(), palette = seaSkin(mobile), age = index === 2 ? 'calf' : 'adult'
  const runoff = uniform(0), water = { height: surfaceOffsetNode(positionWorld).y, runoff, sun, song: uniform(0) }
  const light = whaleLight(palette.fur, palette.polished, seed, age, water)
  batch.standIn(top, palette.fur, palette.polished, false, WHALE_BONES)
  return { batch, palette, seed, index, age, runoff, water, light } as const
}

function* animal(top: THREE.Group, mobile: boolean, { batch, palette, seed, index, age, runoff, water, light }: WhaleSkin) {
  const model = yield* tropicWhaleSteps({ mobile, batch, palette, random: randomStream(seed) }, seed, age, water, light)
  // The batch tests the horizon six metres above the root. Put its
  // anchor high enough that a submerged chest cannot hide a raised head.
  const root = new THREE.Group()
  root.add(model.root)
  root.name = index === 2 ? 'Tropic calf' : 'Tropic whale ' + index
  top.add(root)

  // Opaque skin writes depth before the water on either side. Only
  // reflectance changes at the moving seam. No transparent second skin.
  yield
  yield* batch.buildSteps(top, palette.fur, palette.polished, false)
  root.visible = false
  const voice: WhaleVoice = { ...model.landmarks(), seconds: 0, seed }
  return { batch, palette, root, model, voice, runoff, watch: new WhaleWatch(index), visitor: new WhaleVisitor(index), aim: new THREE.Vector3(),
    previousHeight: NaN, lastWash: -Infinity, wasVisible: false, posedAt: NaN }
}

// Where they live, and their skins. Cancelling a world here must also
// release the mist and the unfinished skin.
function familySteps(data: TerrainData, top: THREE.Group, mobile: boolean, water: SwimSea) {
  return orTakenBack(function* (taken) {
    const length = tropicWhaleLength.value
    const site = yield* findWhaleSiteSteps(data, water, length)
    yield
    yield* prepareSongRings()
    const sun = uniform(new THREE.Vector3())
    const mist = new WhaleBreath(top, mobile, subSeed(data.seed, 10894), true)
    const skins: WhaleSkin[] = []
    taken.drop = () => {
      mist.dispose()
      for (const a of skins) { a.batch.dispose(); a.palette.dispose() }
    }
    for (let i = 0; i < 3; i++) {
      yield
      skins.push(skinOf(top, mobile, subSeed(data.seed, 10891 + i), i, sun))
    }
    return { length, site, sun, mist, skins }
  })
}

type Whale = ReturnType<typeof animal> extends Generator<SliceStep, infer T> ? T : never

export class GreatWhales {
  /** Empty until they are sculpted. */
  private family: readonly Whale[] = []
  private readonly skins
  /** Their bodies. Sculpting three of them takes a phone a tenth of a second, so it is done while the entry's shaders compile (#1113). */
  readonly bodies: LateJob
  private sky = new WhaleSky()
  private readonly phrase = new WhaleSong()
  song: WhaleSong | null = null
  private readonly sun
  private readonly mist: WhaleBreath
  private readonly head = new THREE.Vector3()
  private readonly at = new THREE.Vector3()
  private readonly velocity = new THREE.Vector3()
  private water?: SwimSea
  private length = 0
  // Search can ask before the first frame. Once hidden, report nothing.
  private planned: boolean | undefined
  private marked?: WhaleWatch
  site: WhaleSite | null = null

  constructor(private readonly data: TerrainData, top: THREE.Group, mobile: boolean, water: SwimSea,
    private readonly game?: object, built = drain(familySteps(data, top, mobile, water))) {
    this.water = water
    this.length = built.length
    this.site = built.site
    this.sun = built.sun
    this.mist = built.mist
    const { skins } = built
    this.skins = skins
    this.bodies = new LateJob((function* (whales: GreatWhales): Generator<SliceStep, void> {
      const family: Whale[] = []
      for (const skin of skins) {
        family.push(yield* animal(top, mobile, skin))
        yield
      }
      markStaticCurveTree(top)
      whales.family = family
    })(this))
    // Nobody will open a cover for a family without a game.
    if (typeof (game as Partial<Game> | undefined)?.add !== 'function') this.bodies.now()
  }

  get triangles(): readonly number[] {
    return [0, 1, 2].map(level => this.skins.reduce((sum, a) => sum + a.batch.triangles[level], 0))
  }

  private forgetWatch() {
    this.sky = new WhaleSky()
    this.marked = undefined
    for (const a of this.family) {
      a.watch = new WhaleWatch(a.watch.index)
      a.visitor = new WhaleVisitor(a.watch.index)
      a.previousHeight = NaN
      a.lastWash = a.voice.seconds = -Infinity
      a.posedAt = NaN
    }
  }

  /** Normally warmCpuDuringBatch has finished. On a slow entry allow one
   * sea glide and a little room to finish the last few sculpting steps.
   * A stopped clock or a second change of sea cannot hold the cover open. */
  async prepareVisit() {
    const until = performance.now() + GLIDE_SECONDS * 1000 + 250
    while (activeTropicWhales() === this && performance.now() < until) {
      const start = performance.now()
      while (!this.bodies.done && performance.now() - start < 4) this.bodies.advanceOnce()
      if (this.bodies.done && seaSettled()) return
      await new Promise<void>(resolve => setTimeout(resolve, this.bodies.done ? 16 : 0))
    }
  }

  /** A warm draw can precede the link's change of hour at the very same
   * room tick. Start as a fresh observer of that tick, as the seat forecast
   * does. Waiting for the old pose to turn would take seconds in play. */
  showVisit(eye: THREE.Vector3, t = dayNow()) {
    if (!this.water || !this.bodies.done || !seaSettled() || faunaRange.value <= 0) return
    this.forgetWatch()
    this.update(this.water, t, 0, eye, faunaRange.value, worldVehicles())
  }

  private settle(water: SwimSea) {
    if (water === this.water && this.length === tropicWhaleLength.value) return
    // A new sea can put the family on the opposite side of the world,
    // even at the same paused instant. Leave the old gaze, drift and
    // splash history there. The model and its batches stay in service.
    if (this.water) this.forgetWatch()
    this.water = water
    this.length = tropicWhaleLength.value
    this.site = findWhaleSite(this.data, water, this.length)
  }

  *warmMeshes(camera: THREE.Camera) {
    for (const a of this.skins) yield* a.batch.warmMeshes(camera)
    yield this.mist.mesh
  }

  hide() {
    this.planned = false
    this.song = null
    if (activeTropicWhales() === this) quietSea()
    this.mist.clear()
    for (const a of this.family) { a.root.visible = false; a.wasVisible = false; a.posedAt = NaN; a.batch.sync() }
  }

  update(water: SwimSea, t: number, dt: number, eye: THREE.Vector3, range: number, vehicles: readonly WorldPerson[], canDraw = true) {
    this.settle(water)
    const game = this.game as Partial<Game> | undefined
    if (!this.bodies.done && game?.worldInView) {
      const home = this.site
      if (home && range > 0) {
        buildResident(this.bodies, game, p => wrapDistance(home.x, home.z, p.x, p.z, this.data.size),
          eye, 360 * range + WHALE_REACH * home.scale, { canDraw })
      }
    }
    if (!this.bodies.done) return
    const site = this.site, size = this.data.size
    if (!site || !seaSettled()) { this.hide(); return }
    const continuing = this.planned
    this.planned = true
    this.mist.clear()
    const sea = water.sea, sky = this.sky.at(site, size, t)
    this.song = this.phrase.at(site, size, t)
    if (this.song) this.song.y = this.song.other.y = sea
    let glow = 0
    if (activeTropicWhales() === this) {
      if (this.song) glow = illuminateSong(this.song, eye, sea, size, vehicles)
      else quietSea()
    }
    this.sun.value.fromArray(this.sky.sun)
    for (const a of this.family) {
      const { root, model, watch, batch, voice, aim, runoff } = a
      const scale = site.scale * (watch.index === 2 ? .25 : 1)
      const clock = watchClock(t + site.bearing * 13 + 43 * watch.index)
      const guest = continuing && dt > 0
        ? a.visitor.pick(vehicles, watch.position, size, sea, t, clock, sky.dark >= .63) : undefined
      watch.update(site, size, sea, t, dt, sky, guest, vehicles)
      const p = watch.position, pos = root.position
      pos.set(nearestImage(p.x, eye.x, size), p.y, nearestImage(p.z, eye.z, size))
      const distance = pos.distanceTo(eye)
      // A raised eye can be close while the chest is eight metres down.
      // On a phone the chest alone selected the middle nape at 12 m.
      const head = this.head.set(9.64 * scale, 0, 0).applyQuaternion(watch.turn).add(pos)
      const detail = THREE.MathUtils.lerp(distance, Math.min(distance, head.distanceTo(eye)), watch.lift)
      const lift = Math.max(0, WHALE_REACH * scale - HORIZON_ROOM)
      pos.y += lift
      root.visible = canDraw && watch.clear && distance < 360 * range
      if (root.visible) {
        a.wasVisible = true
        this.skins[watch.index].water.song.value = this.song?.singer === watch.index ? glow : 0
        runoff.value = watch.runoff
        model.root.position.y = -lift
        model.root.scale.setScalar(scale)
        model.root.quaternion.copy(watch.turn)
        // Keep both adults and the calf (scale 0.25) at full LOD 0 past 25 m (#1738).
        const level = detail < Math.max(25, 21 * scale) * range ? 0 : detail < Math.max(55, 63 * scale) * range ? 1 : 2
        root.userData.level = level
        const breathSec = watch.breathSeconds + 1
        const breathHeight = 10 * scale
        const breathActive = watch.breath > 0 || (breathSec > 0 && breathSec < breathLife(breathHeight))
        const nearFx = distance < 90 || detail < 18
        // Near/middle whales and any breathing/splashing whale pose every frame; far LOD 2 silhouettes pose at 30 Hz.
        if (level < 2 || breathActive || nearFx || !Number.isFinite(a.posedAt) || Math.abs(t - a.posedAt) >= 1 / 30) {
          aim.copy(watch.look).sub(p)
          aim.y -= lift
          const bend = .39 * watch.lift
          model.pose(t, aim, bend, 1 - sky.dark, 0, sky.target)
          a.posedAt = t
          if (nearFx || breathActive) {
            let cue = model.landmarks()
            const { vent } = cue
            const surface = sea + liquidWaveOffset(SEA_BODY, vent.x, vent.z, site.depth)
            // The same foam and surface impulse as a breaching whale shark,
            // once per crossing. Never replay a splash on a cut, pause or load.
            const above = vent.y - surface
            const elapsed = t - voice.seconds
            if (this.game && dt > 0 && elapsed > 0 && elapsed < .5 && t - a.lastWash > 4
              && distance < 90 && a.previousHeight * above < 0) {
              const speed = THREE.MathUtils.clamp((above - a.previousHeight) / elapsed, -3, 3)
              bodySplash(this.game, this.at.set(vent.x, surface, vent.z), this.velocity.set(0, speed, 0),
                2.35 * scale, 82000 * scale ** 3)
              a.lastWash = t
            }
            // The entry rings have already dispersed by the long hold. Let
            // the moving water leave small separate patches around the neck.
            // Distribute them in time, skipping missed beats after a cut.
            if (this.game && dt > 0 && elapsed > 0 && elapsed < .5 && detail < 18 && watch.lift > .75) {
              const now = Math.floor(t * 18)
              const from = Math.max(now - 3, Math.floor(voice.seconds * 18))
              const speed = Math.abs(above - a.previousHeight) / elapsed
              for (let i = from + 1; i <= now; i++) {
                const angle = (i % 233) * (89 * 2 * Math.PI / 233)
                if (!model.waterline(this.at, angle, sea)) continue
                const wave = sea + liquidWaveOffset(SEA_BODY, this.at.x, this.at.z, site.depth)
                if (!model.waterline(this.at, angle, wave)) continue
                this.at.y = wave
                // A flat patch moves with the skin. Only a wave washing
                // across it or a rising animal leaves a broad fleck of foam.
                const wash = smooth(Math.abs(wave - surface) + .15 * speed, .016, .18)
                bodyFoam(this.game, this.at, scale * smooth(watch.lift, .75, .84) * (.07 + .79 * wash))
              }
            }
            a.previousHeight = above
            const clearance = smooth(vent.y - surface, 0, .22)
            const breath = watch.breath * clearance
            if (breath > 0) {
              model.pose(t, aim, bend, 1 - sky.dark, breath, sky.target)
              cue = model.landmarks()
            }
            voice.mouth = cue.mouth
            voice.vent = cue.vent
            voice.breath = cue.breath
            voice.seconds = t
            // The watch clock reaches zero at full breath. The first droplets
            // leave a second earlier and drift on after the slits close.
            this.mist.add(voice.vent, eye, watch.turn, this.sky.sun, breathSec, clearance, breathHeight)
          } else {
            const cue = model.landmarks()
            voice.mouth = cue.mouth
            voice.vent = cue.vent
            voice.breath = cue.breath
            voice.seconds = t
          }
        }
        batch.sync()
      } else if (a.wasVisible) {
        a.wasVisible = false
        a.posedAt = NaN
        batch.sync()
      }
    }
    this.mist.draw()
  }

  // Never wind the live animal's clock forward for a map or a meeting.
  private forecast(index: number, site: WhaleSite, sea: number, t: number) {
    const watch = new WhaleWatch(index)
    const sky = new WhaleSky().at(site, this.data.size, t)
    watch.update(site, this.data.size, sea, t, 0, sky, undefined, [])
    return watch
  }

  whereabouts(animal: string, t: number, water: SwimSea): Whereabouts | undefined {
    const index = animal === 'great-whales' || animal === 'great-whale' ? 0 : animal === 'great-whale-calf' ? 2 : -1
    if (index < 0 || !Number.isFinite(t)) return
    const site = water === this.water && this.length === tropicWhaleLength.value
      ? this.site : findWhaleSite(this.data, water, tropicWhaleLength.value)
    if (!site) return
    const { position, turn } = this.forecast(index, site, water.sea, t)
    const h = new THREE.Vector3(1, 0, 0).applyQuaternion(turn).setY(0).normalize()
    const size = this.data.size
    return {
      x: wrapCoord(position.x, size), y: position.y, z: wrapCoord(position.z, size), hx: h.x, hz: h.z,
      // The link's own name: at night one of the two adults is always up, and by day they rise only to a visitor.
      ...(animal === 'great-whale' ? { about: () => ({ home: site.x, hour: 23, way: [], seat: (at: number) => whaleSeat(site, size, water.sea, at) }) } : {}),
    }
  }

  /** The map, Search and a pinned guide share one adult. Near the
   * midpoint, a few metres of swell must not move the mark 84 m. */
  readonly nearestAdult = (x: number, z: number): Readonly<THREE.Vector3> | undefined => {
    if (!this.planned || !seaSettled()) return
    let nearest: WhaleWatch | undefined, best = Infinity
    for (const { watch } of this.family) {
      if (watch.index === 2 || !watch.clear) continue
      const p = watch.position
      const d = wrapDistance(x, z, p.x, p.z, this.data.size) - (watch === this.marked ? 15 : 0)
      if (d < best || d === best && watch === this.marked) { best = d; nearest = watch }
    }
    this.marked = nearest
    return nearest?.position
  }

  wildlife(visit: WildlifeVisitor) {
    if (this.planned === false || !this.site || !this.water || !seaSettled()) return
    // The watch follows the plan even beyond draw range. Search wants
    // the chest on the planet, independent of the camera's world tile.
    const size = this.data.size
    const t = this.planned ? 0 : dayNow()
    for (let i = 0; i < 3; i++) {
      const watch = this.planned ? this.family[i].watch : this.forecast(i, this.site, this.water.sea, t)
      if (!watch.clear) continue
      const { x, y, z } = watch.position
      const calf = watch.index === 2
      const radius = WHALE_REACH * this.site.scale * (calf ? .25 : 1)
      visit(wrapCoord(x, size), y, wrapCoord(z, size), radius, radius + 4, calf ? 'great-whale-calf' : 'great-whales',
        calf ? 'a great whale calf' : 'a great whale', true, calf ? 0 : WHALE_NOTICE, calf ? undefined : this.nearestAdult)
    }
  }

  voices(emit: (voice: WhaleVoice, member: number) => void) {
    for (const a of this.family) if (a.root.visible) emit(a.voice, a.watch.index)
  }

  dispose() {
    this.planned = false
    this.song = null
    if (activeTropicWhales() === this) {
      quietSea()
      setActiveTropicWhales(null)
    }
    this.bodies.drop()
    this.mist.dispose()
    for (const a of this.skins) { a.batch.dispose(); a.palette.dispose() }
  }
}

/** The sound stage borrows the live mouth and vent through voices(). */
export { activeTropicWhales }

export function* greatWhales(stage: SeaStage, plan: TropicSeaPlan): Generator<SliceStep, SeaCast<TropicSeaPlan>> {
  const built = yield* familySteps(stage.data, stage.group, stage.mobile, plan.sea)
  const family = new GreatWhales(stage.data, stage.group, stage.mobile, plan.sea, stage.game, built)
  const eye = new THREE.Vector3()
  quietSea()
  setActiveTropicWhales(family)
  const away = (p: { x: number; z: number }) => family.site
    ? wrapDistance(family.site.x, family.site.z, p.x, p.z, stage.data.size) : Infinity
  const sight = () => 360 * faunaRange.value + WHALE_REACH * (family.site?.scale ?? 0)
  const meshes = () => family.warmMeshes(stage.game.camera)
  // Offline the camera may still be at the pad when the entry asks.
  // Keep the whale coats, eyes and breath in the covered batch on this link.
  const inSight = () => meetAnimal(flashSwitches.meet) === 'great-whale' || nearArrival(stage.game, away, sight())
  const far = new FarGroup('Great whales', meshes, away, p => away(p) < sight(), 'there', undefined,
    { inSight, sight })
  return {
    update({ t, dt, view, vehicles }, current) {
      eye.set(view.x, view.y, view.z)
      family.update(current.sea, t, dt, eye, view.reach, vehicles, far.mayDraw(eye))
    },
    visit: visit => family.wildlife(visit),
    whereabouts: (animal, t, current) => family.whereabouts(animal, t, current.sea),
    meshes,
    later: [{ job: family.bodies, far }],
    hide: () => family.hide(),
    dispose() { far.dispose(); family.dispose() },
  }
}
