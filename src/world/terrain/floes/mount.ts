/**
 * Ice floes in the game (issue #1019): the plan for the world in play and the system that runs it.
 *
 * The plan is rebuilt when the lead planner's open water is (a new world, a new sea level, a
 * `sea.leads.*` setting; watched through `seaLeadRevision()`), or a `sea.floes.*` setting changes.
 * Every input is the room's, so every client plans the same floes. With the world in view it takes a few
 * milliseconds a frame, and the old slabs stand until the new ones are planned.
 */
import * as THREE from 'three/webgpu'
import { worldGravity } from '../../../../shared/params'
import { wrapDistance } from '../../../../shared/wrap'
import {
  seaFloeDamping, seaFloeDrift, seaFloeGiant, seaFloeMassShare, seaFloeMoored, seaFloePeriod, seaFloeRefMass, seaFloesPerBasin, seaFloesPerLead, seaFloeTipAtRim, seaFloeTipMoored, seaFloeTipSmall,
} from '../../../../shared/seaFloeParams'
import { FarGroup } from '../../../core/farGroup'
import { flashSwitches } from '../../../core/flashSwitches'
import type { Game, System } from '../../../core/Game'
import { LateJob, drain, type SliceStep } from '../../../core/sliced'
import { CrossingWork, type CrossingGround } from '../../crossingWork'
import { lowestHeight } from '../../curve'
import { MEET, meetAnimal } from '../../meetLinks'
import { waterTime } from '../../water/seaWaves'
import { COVER_CELL, registerSunCover, type SunCoverSource } from '../../water/sunCover'
import { COVER_BLOCK } from '../caves/skyAccessNodes'
import { seaLevel } from '../../seaLevel'
import { seaLeadRevision } from '../seaIce'
import { LEAD_KIND, leadEdgeAt, leadOpenAt, type LeadPlan } from '../seaLeads'
import { HeightSampler } from '../sampler'
import type { TerrainData } from '../generate'
import { penguinsCross } from '../../creatures/iceFauna/leadPenguins'
import { planBelugaSteps } from '../../creatures/iceFauna/belugas'
import { planNarwhalsSteps, type NarwhalPod } from '../../creatures/iceFauna/narwhals'
import type { IceWorld } from '../../creatures/iceFauna/plan'
import { Floes, type FloeRider, type FloeView } from './Floes'
import { floeBuildSteps, type FloeMeshData } from './geometry'
import { FLOE_FREEBOARD, FLOE_THICKNESS, emptyFloePlan, planFloesSteps, type FloePlan, type FloeSite } from './plan'
import { floeOutline } from './shape'

/** The world the slabs are planned for. */
export interface FloeWorld {
  /** The frozen sea's open water (ProceduralTerrain.seaLeads), or null with no terrain yet. */
  leads(): LeadPlan | null
  /** The world's seed. */
  seed(): number
  /** The world's terrain, to find the narwhals' water and keep slabs off it; null with none yet. */
  data(): TerrainData | null
}

export interface FloeGameHooks extends FloeWorld {
  /** The terrain, whose crossings the next world's slabs are planned with. */
  ground?: CrossingGround
  /** Every vehicle in the world, and whether this client runs its physics. */
  riders(): Iterable<FloeRider>
  /** See FloeHooks.carried. */
  carried?(vehicle: FloeRider['vehicle'], dx: number, dz: number): void
}

let active: Floes | null = null
/** The plan being made anew, or the last that was. */
let late: LateJob | undefined
/** Whether the slabs of changed water or settings are still being planned. Who plans by the slabs waits for them, or would plan them all in one frame. */
export function floesUnderWay(): boolean { active?.view(); return !!late && !late.done }
/** The floes in play, for the terrain's `seaFloes()` and the room's sync; null with none mounted. */
export function activeFloes(): Floes | null { return active }
/** A start on the widest floe in play, or null with none (Floes.arrival): for a link that starts a visit there. */
export function floeArrival(): { x: number; y: number; z: number; heading: number } | null { return active?.arrival() ?? null }
/** The minimap's view of the floes in play, or null (Terrain.seaFloes). */
export function activeFloeView(): FloeView | null { return active && active.count > 0 ? active.view() : null }

/**
 * The stretches of open water that take floes, from the lead plan. A basin takes a spread of
 * sizes, a great lead a few calved slabs, a pool one small floe where one fits, an ordinary lead
 * none (it is too narrow to float one clear of its shelf). Nor does a pool that penguins may swim
 * across, wherever they do: which pools they cross depends on what stands beside them. One slab of a
 * basin is moored to its shore, unless `moor` says not in this one.
 */
export function floeSites(leads: LeadPlan, perBasin: number, perLead: number, moor: (basin: number) => boolean = () => true): FloeSite[] {
  const sites: FloeSite[] = []
  for (let s = 0; s + 1 < leads.shapes.length; s++) {
    const a = leads.shapes[s], b = leads.shapes[s + 1], kind = leads.kinds[s]
    const birds = penguinsCross(kind, leads.caps[a * 5 + 4] - leads.shelf)
    const count = kind === LEAD_KIND.basin ? perBasin : kind === LEAD_KIND.great ? perLead : kind === LEAD_KIND.pool && !birds ? Math.min(1, perBasin) : 0
    if (count > 0) sites.push({ caps: leads.caps.subarray(a * 5, b * 5), kind: kind === LEAD_KIND.great ? 'lead' : 'basin', count, moor: kind === LEAD_KIND.basin && moor(s) })
  }
  return sites
}

/** Metres a floe's rim stays from where the narwhal pod swims, on top of the planner's own FLOE_CLEAR: its lanes, a body and a tusk. */
export const FLOE_POD_CLEAR = 6

/** One in so many points of the pod's lines is taken, 2 m apart as they are: near enough beside the 14 m kept from them. */
const POD_STEP = 4

/**
 * Where the narwhal pod swims, as line segments (x, z, x, z runs), or null with no pod: its middle
 * line, each shore it could come to for its breaths, and the way over from the one to the other,
 * so no slab floats between them. The pod's home is a pure function of the lead plan, the seed and
 * the bed (creatures/iceFauna/narwhals.ts), so it is worked out here again, not read from the
 * animals: a client that draws no animals still plans the same floes as one that does.
 */
export function narwhalWater(data: TerrainData, leads: LeadPlan): Float64Array | null {
  return drain(narwhalWaterSteps(data, leads))
}

function narwhalWaterFromPod(pod: NarwhalPod | null): Float64Array | null {
  if (!pod) return null
  const runs: number[] = [], { line, shores } = pod, last = line.length / 2 - 1
  const points: number[] = []
  for (let i = 0; i < last; i += POD_STEP) points.push(i)
  points.push(last)
  const join = (from: Float64Array, i: number, to: Float64Array, j: number): void => { runs.push(from[i * 2], from[i * 2 + 1], to[j * 2], to[j * 2 + 1]) }
  for (const along of [line, ...shores]) for (let k = 1; k < points.length; k++) join(along, points[k - 1], along, points[k])
  for (const shore of shores) for (const i of points) join(line, i, shore, i)
  return Float64Array.from(runs)
}

/** The frozen sea as its animals plan on it. */
function iceWorld(data: TerrainData, leads: LeadPlan): IceWorld {
  const sampler = new HeightSampler(data)
  // The same ground the animals plan on (iceFauna/index.ts iceWorldOf): the bed under open water, else ice or land.
  const ground = (x: number, z: number): number => leadEdgeAt(leads, x, z) < 0 ? sampler.heightAt(x, z) : Math.max(sampler.heightAt(x, z), leads.sea)
  return { seed: data.seed, size: data.size, ice: leads.sea, clear: undefined, ground, leads, cell: data.cell }
}

function* narwhalWaterSteps(data: TerrainData, leads: LeadPlan): Generator<SliceStep, Float64Array | null> {
  return leads.count ? narwhalWaterFromPod(yield* planNarwhalsSteps(iceWorld(data, leads), leads, data.cell)) : null
}

/**
 * The plan of a world, with a moored slab in each basin unless that takes the belugas' last home: then the slab gives
 * way, in the one basin that does it or, failing that, in all of them.
 */
function* sharedFloesSteps(leads: LeadPlan, seed: number, avoid: Float64Array | null, data: TerrainData | null, pod: NarwhalPod | null): Generator<SliceStep, FloePlan> {
  const plan = yield* planWorldFloesSteps(leads, seed, avoid), moored = plan.moorings?.length ?? 0
  if (!data || !moored) return plan
  const world = iceWorld(data, leads)
  const home = function* (floes: FloePlan) { return (yield* planBelugaSteps(data, world, leads, pod, floes, undefined, true)) !== null }
  if (yield* home(plan)) return plan
  const without = yield* planWorldFloesSteps(leads, seed, avoid, () => false)
  if (!(yield* home(without))) return plan
  for (let left = 0; left < leads.kinds.length; left++) {
    if (leads.kinds[left] !== LEAD_KIND.basin) continue
    const fewer = yield* planWorldFloesSteps(leads, seed, avoid, basin => basin !== left)
    if (yield* home(fewer)) return fewer
  }
  return without
}

/** Metres from (x, z) to the nearest of a run of line segments (narwhalWater) on a wrapping tile. */
function lineDistance(line: Float64Array, x: number, z: number, size: number): number {
  const wrap = (d: number): number => d - size * Math.round(d / size)
  let best = Infinity
  for (let i = 0; i + 3 < line.length; i += 4) {
    const ax = wrap(line[i] - x), az = wrap(line[i + 1] - z), bx = ax + wrap(line[i + 2] - line[i]), bz = az + wrap(line[i + 3] - line[i + 1])
    const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz
    const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + az * dz) / len2)) : 0
    const d = Math.hypot(ax + dx * t, az + dz * t)
    if (d < best) best = d
  }
  return best
}

/**
 * Plan the floes of the world in play. Deep water is the lead planner's own answer (`leadOpenAt`);
 * `avoid` is where no slab may drift (narwhalWater), counted as a shore.
 */
export function planWorldFloes(leads: LeadPlan, seed: number, avoid: Float64Array | null = null): FloePlan {
  return drain(planWorldFloesSteps(leads, seed, avoid))
}

function* planWorldFloesSteps(leads: LeadPlan, seed: number, avoid: Float64Array | null, moor?: (basin: number) => boolean): Generator<SliceStep, FloePlan> {
  if (leads.count === 0) return emptyFloePlan(leads.size, leads.sea)
  const deep = avoid && avoid.length >= 4
    ? (x: number, z: number, depth: number): number => {
      // Most tries land outside the water: only a point in it is measured against the line.
      const open = leadOpenAt(leads, x, z, depth)
      return open > 0 ? Math.min(open, lineDistance(avoid, x, z, leads.size) - FLOE_POD_CLEAR) : open
    }
    : (x: number, z: number, depth: number): number => leadOpenAt(leads, x, z, depth)
  const shore = {
    edge: (x: number, z: number): number => leadEdgeAt(leads, x, z),
    free: (x: number, z: number): number => avoid && avoid.length >= 4 ? lineDistance(avoid, x, z, leads.size) - FLOE_POD_CLEAR : Infinity,
  }
  return yield* planFloesSteps(seed, leads.size, leads.sea, floeSites(leads, seaFloesPerBasin.value, seaFloesPerLead.value, moor), deep,
    { giant: seaFloeGiant.value, drift: seaFloeDrift.value, moored: seaFloeMoored.value, shore })
}

/** Settings that change where the slabs are, and those that change only how they tip. */
const PLANNED_BY = [seaFloesPerBasin, seaFloesPerLead, seaFloeGiant, seaFloeDrift, seaFloeMoored]

// An ice-edge visit can be placed before the physical slabs are mounted.
// Share the placement, including the narwhals' reserved water, so neither
// start order nor a late arrival can choose a different stretch of bank.
export interface FloeHomes {
  data: TerrainData | null
  seed: number
  settings: number[]
  plan: FloePlan
}
const homes = new WeakMap<LeadPlan, FloeHomes>()

export function currentFloeHomes(entry: FloeHomes): boolean {
  for (let i = 0; i < PLANNED_BY.length; i++) if (entry.settings[i] !== PLANNED_BY[i].value) return false
  return true
}

export function* floeHomesSteps(leads: LeadPlan, seed: number, data: TerrainData | null, knownPod?: NarwhalPod | null): Generator<SliceStep, FloeHomes> {
  const old = homes.get(leads)
  if (old && old.data === data && old.seed === seed && currentFloeHomes(old)) return old
  const settings = PLANNED_BY.map(p => p.value)
  const pod = knownPod !== undefined ? knownPod : data && leads.count ? yield* planNarwhalsSteps(iceWorld(data, leads), leads, data.cell) : null
  yield
  const plan = yield* sharedFloesSteps(leads, seed, narwhalWaterFromPod(pod), data, pod)
  const entry = { data, seed, settings, plan }
  if (currentFloeHomes(entry)) homes.set(leads, entry)
  return entry
}

const TUNED_BY = [seaFloeTipAtRim, seaFloeTipSmall, seaFloeRefMass, seaFloePeriod, seaFloeDamping, worldGravity, seaFloeMassShare, seaFloeTipMoored]

/** What mountFloes needs that takes long to make: the slabs' builds, and the plan of one world with what it was made for.
 * No builds on a world without open water: it has no slab to draw (#1113). */
export interface FloeStart { builds?: FloeMeshData[]; planned: number[]; plan: FloePlan }

/**
 * That work in pieces, for the start behind a lobby that keeps moving (#866). Done at the mount and
 * in the first frame after it, it held the page 14 ms and 24 ms (Nexus under load, 25 December 2026).
 */
export function* floeStartSteps(world: FloeWorld): Generator<SliceStep, FloeStart> {
  const leads = world.leads(), seed = world.seed(), data = world.data()
  const planned = [leads ? seaLeadRevision() : -1, leads?.count ?? 0, seed, ...PLANNED_BY.map(p => p.value)]
  if (!leads?.count) return { planned, plan: emptyFloePlan(leads?.size, leads?.sea) }
  const builds = yield* floeBuildSteps()
  // Only the mount changes the live height. The placement arrays stay shared.
  const entry = yield* floeHomesSteps(leads, seed, data)
  return { builds, planned, plan: { ...entry.plan } }
}

/** Whether number `k` of `was` is other than `now`, which it then is. */
function changed(was: number[], k: number, now: number): boolean {
  if (Object.is(was[k], now)) return false
  was[k] = now
  return true
}

/** `start`: that work, made ahead of time. A plan made for another world or other settings than those in play is made again. */
export function mountFloes(game: Game, hooks: FloeGameHooks, start?: FloeStart): System & { floes: Floes } {
  let plan: FloePlan = start?.plan ?? emptyFloePlan()
  let coveredPlan: FloePlan | undefined
  let releaseCover: (() => void) | undefined
  const cover: SunCoverSource = {
    pieces(add) {
      const eye = game.camera.position
      const bottom = plan.sea + FLOE_FREEBOARD - FLOE_THICKNESS
      // Wake the 4 Hz redraw only where a slab can drift into the lit area, even
      // if the camera stays still. Allow for refraction and the camera's cell.
      const reach = COVER_BLOCK * COVER_CELL / 2 + FLOE_THICKNESS + COVER_CELL
      cover.moves = false
      let view: FloeView | undefined
      for (let i = 0; i < plan.count; i++) {
        if (wrapDistance(eye.x, eye.z, plan.homeX[i], plan.homeZ[i], plan.size) > reach + plan.radius[i] + plan.amp[i]) continue
        cover.moves = true
        view ??= floes.view()
        add(floeOutline(view.shape[i]), 0, bottom, view.x[i], view.z[i], view.heading[i], view.radius[i])
      }
    },
  }
  let revision = 0
  // Whether the last covered preparation built the slabs' shader, and whether one has been asked for.
  let prepared = false, asked = false
  // The terrain the slabs were last planned on.
  let ground = hooks.data()
  const planned: number[] = start?.planned ?? [], tuned: number[] = []
  // A ring leads to other water (#993): no slab until its own are planned with that world's ground.
  let held = false
  const crossing = new CrossingWork(hooks.ground, 'iceFloes', function* () {
    refresh()
    if (late && !late.done) yield* late.steps()
  })
  // Asked many times a step (every wheel's grip, every slab's top), so it compares numbers and makes nothing.
  const refresh = (): number => {
    const leads = hooks.leads()
    let anew = changed(planned, 0, leads ? seaLeadRevision() : -1)
    if (changed(planned, 1, leads?.count ?? 0)) anew = true
    if (changed(planned, 2, hooks.seed())) anew = true
    for (let k = 0; k < PLANNED_BY.length; k++) if (changed(planned, k + 3, PLANNED_BY[k].value)) anew = true
    if (anew) {
      const data = hooks.data(), seed = hooks.seed(), here = data === ground
      ground = data
      late?.drop()
      late = new LateJob((function* () {
        plan = leads ? { ...(yield* floeHomesSteps(leads, seed, data)).plan } : emptyFloePlan()
        revision++
      })())
      // A world just made is planned at once: somebody is about to be set down in it.
      if (leads?.count && here && game.worldInView) void late.sliced()
      else if (leads?.count && crossing.under) {
        held = true
        plan = emptyFloePlan(leads.size, leads.sea)
        revision++
      } else late.now()
    }
    if (held && (!late || late.done)) held = false
    else if (held && !crossing.waits()) { held = false; void late!.sliced() }
    // The slabs ride the sea as it is now. While the level glides the lead plan keeps its old water
    // (it is planned again once the sea settles), so the height is taken live, never from the plan's making.
    if (plan.count) plan.sea = seaLevel()
    // A sliced replan leaves the old ice in play. Change its shade only when
    // the replacement actually arrives, including when the last slab goes.
    if (coveredPlan !== plan) {
      coveredPlan = plan
      releaseCover?.()
      releaseCover = plan.count ? registerSunCover(cover) : undefined
    }
    let retuned = false
    for (let k = 0; k < TUNED_BY.length; k++) if (changed(tuned, k, TUNED_BY[k].value)) retuned = true
    if (retuned) revision++
    return revision
  }
  const floes = new Floes(game.scene, {
    plan: () => plan,
    tuning: () => ({
      tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, tipMoored: seaFloeTipMoored.value, refMass: seaFloeRefMass.value, period: seaFloePeriod.value,
      damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: Math.abs(worldGravity.value) || 9.81, massShare: seaFloeMassShare.value,
    }),
    revision: refresh,
    roomTime: () => waterTime(),
    riders: () => hooks.riders(),
    carried: (vehicle, dx, dz) => { hooks.carried?.(vehicle, dx, dz) },
    view: (out: THREE.Vector3) => out.copy(game.camera.position),
    /**
     * A host who freezes the sea while people drive brings the first slabs of the visit into play. The settings veil
     * covers that one build, as it does the lead water's (Volcanics.syncLeadWater). They are solid at once and drawn when it is done.
     */
    drawable: () => {
      if (!far.mayDraw(game.camera.position)) return false
      if (prepared || !plan.count || !game.quality) return true
      if (!asked && game.worldInView) {
        asked = true
        game.quality.preparePostChange('Floating the ice', () => { asked = false; prepared = true })
      }
      return prepared
    },
  }, game.world, start?.builds)
  active = floes
  // No slab in sight from the landing and none near it: the entry asks for their shader last (#1477). They are solid all the while.
  const far = new FarGroup('Ice floes', () => floes.precompileMeshes(), eye => floes.awayFrom(eye), eye => {
    const ground = hooks.data()?.heights
    return floes.drawnFrom(eye, ground ? lowestHeight(ground) : 0)
  }, 'there')
  /** The slabs for a covered preparation: all of them on a world with open water, none on any other. */
  const prepare = (): Iterable<THREE.Mesh> => {
    // The cover hides what is left of a plan under way: no slab may come up after it has gone.
    refresh()
    if (!held) late?.now()
    prepared = !!hooks.leads()?.count
    return prepared ? floes.precompileMeshes() : []
  }
  return {
    floes,
    // Plan under the covered entry: a few hundred hashed tries, but not in the first frame of play.
    warmCpuDuringBatch: async (yieldFrame: (label: string) => Promise<void>) => {
      await yieldFrame('ice floes')
      refresh()
    },
    // A world with open water prepares the slabs' one shader under its entry cover, and again behind the
    // veil of a change of graphics level, shown or not. Any other world has no slab and prepares nothing (#1113).
    precompileMeshes: prepare,
    precompileQualityMeshes: prepare,
    // Never defer Ice floes when landing via a Glacial ?meet= link (walrus, beluga, polar-bear, #1738).
    farGroups: () => {
      const meet = meetAnimal(flashSwitches.meet)
      return hooks.leads()?.count && !(meet && MEET[meet].planet === 'ice') ? [far] : []
    },
    fixedUpdate: (dt: number) => { if (!game.isPaused) floes.fixedUpdate(dt) },
    renderUpdate: () => { floes.update() },
    dispose: () => {
      if (active === floes) { active = null; late?.drop() }
      crossing.dispose()
      releaseCover?.()
      far.dispose()
      floes.dispose()
    },
  }
}
