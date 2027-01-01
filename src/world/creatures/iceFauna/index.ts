/**
 * Glacial cast (issue #863): the family, mounted.
 *
 * `ICE_FAMILY` is what the cast list mounts on the Glacial world: penguin files that waddle up a
 * slope off the frozen sea, dither at the brow and toboggan down in a cascade; Weddell seals lounging
 * on the ice; and a pair of arctic foxes on a playful round near the shore (plan.ts).
 *
 * Draws: two FaunaBatches. The penguins and seals wear the ice skin (skin.ts: the land coat with no
 * hair texture), the foxes the land animals' fur coat; both share one polished material for eyes. So
 * the family adds one material, the skin. The whales' breath is one more draw, only while one of
 * them breathes out in range (`WhaleBreath`, shared with the great whales). Everything is built and
 * added under the loading cover.
 *
 * Time: every pose is read at `shown`, which follows the room clock (`dayNow()`) and stops with the
 * game. While the game is paused or an Ultra Shot is capturing nothing moves (#796).
 *
 * Contact: the seals and foxes wear the shared tight invisible force field (`creatures/shield.ts`). The
 * penguins are too small to stop a hull and wear it too, so a fast pass is turned aside off the file.
 *
 * People: someone who comes up slowly and stops is looked at. A milling penguin turns and gives the
 * head-up display, a seal lifts its head for a long look and a yawn, a fox pricks its ears and tilts
 * its head. Nothing here has a way to show fear: the only things a person can cause are an approach
 * and a look.
 */
import * as THREE from 'three/webgpu'
import { sunSpatialScale, worldLavaAltitude } from '../../../../shared/params'
import { faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { FarGroup } from '../../../core/farGroup'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, orTakenBack, type SliceStep } from '../../../core/sliced'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { markStaticCurveTree, overHorizon } from '../../curve'
import { currentPlanet } from '../../planets'
import { dayNow } from '../../sky/dayCycle'
import { surfaceSky } from '../../sky/ephemeris'
import { hourWhere } from '../../sky/hourWhere'
import { solarCoordinates, type Vec3 } from '../../sky/skyMath'
import { sunAzimuth, sunTilt } from '../../sky/skyParams'
import type { TerrainData } from '../../terrain/generate'
import { subSeed } from '../../terrain/noise'
import type { HeightSampler } from '../../terrain/sampler'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { registerInteraction } from '../../../core/interaction'
import { createCreatureShieldState, createShieldBounce, stepCreatureShield, type CreatureShieldState, type ShieldActor } from '../shield'
import { BREATH_BURST, breathLife, WhaleBreath } from '../seaFauna/whaleBreath'
import { CreatureShieldVisual } from '../shieldVisual'
import { FaunaBatch } from '../worldFauna/batch'
import { materials, randomStream, type Coat } from '../worldFauna/sculpt'
import { sealTrail } from './sealTrail'
import { meetWalrus, walrusLife, type IceShield } from './walrus'
import { haulOut, walrusRecipe, WALRUS_ROOM, type Bank, type HaulOut } from './walrus/site'
import { smallLife } from './smallLife'
import { approach, forget, glance, newAttention, type Attention } from './attention'
import { iceSkin } from './skin'
import { LEAD_FILES, crossingPenguinAt, crossingWays, planLeadCrossings, type LeadCrossing } from './leadPenguins'
import { leadDepthAt, narwhalAt, narwhalBreath, narwhalShoreward, narwhalVisit, NARWHAL_SPEED, nextNarwhalBlow, nextNarwhalMeeting, planNarwhalsSteps, type NarwhalPod } from './narwhals'
import { currentSeaLeads, seaFrozen, seaLeadRevision } from '../../terrain/seaIce'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { currentFloeHomes, floeHomesSteps, type FloeHomes } from '../../terrain/floes/mount'
import { BELUGA_BLOW, BELUGA_CALF, BELUGA_NOTICE, BELUGA_SURFACE, belugaAt, belugaTime, planBelugaSteps, type BelugaHome } from './belugas'
import { BelugaRings } from './belugaRings'
import { rippleField } from '../../water/ripples'
import { belugaSteps, buildBeluga, buildBelugaCalf } from './models/beluga'
import type { IceModelBuild } from './models/types'
import { leadEdgeAt, nearestLead, type LeadPlan } from '../../terrain/seaLeads'
import { seaLevel } from '../../seaLevel'
import { laidHomes } from '../home'
import { canReturn } from '../returnHome'
import { GroundTiles } from '../../terrain/groundTiles'
import type { WorldFaunaContext } from '../worldFauna'
import { MEET_BIG, memberOf, type Whereabouts } from '../meet'
import { roundThePieces, type Way } from '../ways'
import { buildFox, buildNarwhal, buildPenguin, buildSeal, type FoxPose, type IceModel, type PenguinPose, type SealPose, type WhalePose } from './models'
import { FOXES, NEAR_PENGUINS, PENGUIN_FILES, PENGUIN_FILE_MOST, SEALS, iceWays, planIceSteps, type IcePlan, type IceWorld } from './plan'
import { FOX_OUT, newBody, newFoxPose, newPenguinPose, newSealPose, newWhalePose, penguinAt, sealAt, type IceBody } from './pose'
import { FoxPassage, standing } from './foxPassage'

/** How deep a beluga's body is, metres. */
const BELUGA_TALL = 1.3

export type IceFaunaContext = Pick<WorldFaunaContext, 'data' | 'game' | 'sampler' | 'clear' | 'arrival' | 'plants' | 'asMade'>

export interface IceFaunaHandle {
  update(seconds: number): void
  dispose(): void
  /** After somebody shaped the world (cast.ts): their bodies fit any plan, so they plan again where they are, and are never made again. */
  stays(ctx: WorldFaunaContext, spared: () => boolean, untouched?: (asked: GroundTiles) => boolean): boolean
  reseat(ctx: WorldFaunaContext): void
  /** The ground they walk and lie on, for a player who builds there (ways.ts). */
  ways(): Iterable<Way>
  readonly displaced: boolean
  round(): unknown
  /** The plan as it stands, for tools, the lab and tests. */
  plan(): IcePlan
  /** Where the first penguin, seal or fox is at room time `t`, and where the narwhals next show themselves (`cast.ts`). */
  whereabouts(animal: string, t: number): Whereabouts | undefined
  /** Open water and the bank facing the spyhop, where they fit. */
  belugaHome(): Readonly<BelugaHome> | null
  walrusHome(): Readonly<HaulOut> | null
  /** Where and when the pod next crosses tusks, even outside the camera's draw range. */
  nextNarwhalMeeting(now: number): ReturnType<typeof nextNarwhalMeeting>
  /** Triangles in the batched animals at the near, middle and far levels. */
  triangles(): readonly number[]
  /** Every animal as last drawn: name, what it is doing, where, and whether it is shown. For tools and capture scripts. */
  animals(): { name: string; act: string; x: number; y: number; z: number; shown: boolean }[]
}

/** Distances (metres, before fauna.range) each kind is drawn near, middle and at all (#1738: >= 25 m on hero mammals). */
export const PENGUIN_LEVELS = [12, 34, 150] as const
export const SEAL_LEVELS = [28, 56, 220] as const
export const FOX_LEVELS = [12, 34, 140] as const
export const NARWHAL_LEVELS = [28, 60, 240] as const
/** Room round an animal's middle, sideways and up, before the planet's curve is taken to hide it, metres: more than any of them measures. */
const HORIZON_ROOM = 3
/** How close and how slow a person must be before an animal takes an interest. */
const CURIOUS_RANGE = 14
const CURIOUS_SPEED = 1.6

const SEAL_FIELD = { radius: 1.1, rx: 1.6, ry: 0.5, rz: 0.6 } as const
const FOX_FIELD = { radius: 0.45, rx: 0.55, ry: 0.32, rz: 0.22 } as const
const PENGUIN_FIELD = { radius: 0.3, rx: 0.25, ry: 0.42, rz: 0.24 } as const
const NARWHAL_FIELD = { radius: 1.4, rx: 2.4, ry: 0.65, rz: 0.75 } as const
const MAX_POOLED_FIELDS = 2
/** The nearest a visit may start to a penguin or a fox, metres: nearer than to a seal or a bear. */
const SMALL_KEEP = 5
/**
 * For `whereabouts`, metres at size 1, measured on the drawn animals (25 December 2026): how tall a penguin stands and a seal
 * lies, and the seal from its nose to the tips of its hind flippers.
 */
const PENGUIN_TALL = .7, SEAL_TALL = .76, SEAL_LONG = 2.85
/** How long a parked visitor is kept off the way the penguins walk, seconds, and how often that way is asked. */
const FILE_WAY = 60, FILE_WAY_STEP = 2
/**
 * For `whereabouts`: a tusk crossing this near in time, seconds, is where the narwhals are met; how
 * long the tusks stay crossed; and how far into a breath the blowhole opens (`narwhalAt`, narwhals.ts).
 */
const NARWHAL_SOON = 60, NARWHAL_CROSSING = 18, NARWHAL_OPEN = 2.78
/**
 * A narwhal's breath, metres high at scale 1: the great whales' cloud (`WhaleBreath`) at a narwhal's size. And where its
 * one blowhole is on the body, metres at scale 1.
 */
const BELUGA_PUFF = 1.15, PUFF_HEIGHT = 1.8, PUFF_MOST = 3, BLOWHOLE = new THREE.Vector3(1.12, .37, 0)

/** The Glacial world. */
export function isGlacial(data: Pick<TerrainData, 'settings'>): boolean {
  return isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:glacial-ice')
}

/**
 * The world the plan reads: the land, or the frozen sea's top, whichever is higher.
 * When `hasPhysicalIce` is false (thawed sea, #1296 P1), terrain is never raised to the sea datum
 * and `ice` is `-Infinity` so sea-ice haul-outs do not float over liquid water.
 */
export function iceWorldOf(data: TerrainData, sampler: Pick<HeightSampler, 'heightAt'>, ice: number,
  clear?: (x: number, z: number, r: number) => boolean, leads: LeadPlan | null = null, hasPhysicalIce = true): IceWorld {
  if (!hasPhysicalIce) {
    return { seed: data.seed, size: data.size, ice: -Infinity, clear, ground: (x, z) => sampler.heightAt(x, z), leads: null, cell: data.cell }
  }
  // In an open lead (#892) the ground is the bed under the water; everywhere else, the ice or the land.
  const ground = leads && leads.count
    ? (x: number, z: number) => leadEdgeAt(leads, x, z) < 0 ? sampler.heightAt(x, z) : Math.max(sampler.heightAt(x, z), ice)
    : (x: number, z: number) => Math.max(sampler.heightAt(x, z), ice)
  return { seed: data.seed, size: data.size, ice, clear, ground, leads, cell: data.cell }
}

interface Animal<P> {
  root: THREE.Group
  model: IceModel<P>
  pose: P
  body: IceBody
  shield: CreatureShieldState
  field?: CreatureShieldVisual
  pulse: number
  /** Where it was last drawn (the image nearest the camera). */
  x: number
  z: number
  /** Its notice of a nearby slow visitor (attention.ts). */
  notice: Attention
}

export function createIceFauna(ctx: IceFaunaContext): IceFaunaHandle {
  return drain(iceFaunaSteps({ liquidHeightAt: seaLevel, ...ctx }))
}

/** `createIceFauna`, an animal at a time (#866). Closed early, it takes back what it had made. */
const iceFaunaSteps = (ctx: WorldFaunaContext): Generator<SliceStep, IceFaunaHandle> => orTakenBack(made => build(made, ctx))

function* build(made: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, IceFaunaHandle> {
  const { game } = ctx
  let { data, sampler, clear } = ctx
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const group = new THREE.Group()
  group.name = 'Glacial fauna'
  scene.add(group)
  made.drop = () => { scene.remove(group) }

  // The ice top follows the settled sea level: a changed level replans once.
  let plan!: IcePlan
  let world!: IceWorld
  let key = NaN, leadKey = -1, frozenKey: boolean | undefined
  let crossings: LeadCrossing[] = []
  let pod: NarwhalPod | null = null
  let family: BelugaHome | null = null
  let haul: HaulOut | null = null
  let slabs: FloeHomes | undefined
  let leadsNow: LeadPlan | null = null
  let banks: Bank[] = []
  let waiting: Bank | undefined
  // A replacement bank may have been found after the cast stopped noting
  // terrain reads. Ask about that ground explicitly on the next stroke.
  let bankGround = new GroundTiles(data.size)
  /** They go round a piece somebody built (ways.ts). */
  let displaced = false
  type Rounds = { plan: IcePlan; crossings: LeadCrossing[]; pod: NarwhalPod | null }
  type Shore = { slabs?: FloeHomes; family: BelugaHome | null; bank?: Bank; watched: GroundTiles }
  /** The whales' water and the walruses' bank, by the rounds of the others. `now`: the world, with or without what is built in it. */
  function* seekShore(now: WorldFaunaContext, ice: IceWorld, { plan, crossings, pod }: Rounds, reshaped: boolean): Generator<SliceStep, Shore> {
    const slabs = leadsNow?.count ? yield* floeHomesSteps(leadsNow, data.seed, data, pod) : undefined
    const family = yield* planBelugaSteps(data, ice, leadsNow, pod, slabs?.plan, ctx.arrival), watched = new GroundTiles(data.size)
    if (!leadsNow?.count) return { slabs, family, watched }
    const recipe = walrusRecipe(plan, crossings, pod, slabs?.plan, family)
    const here = { ...now, arrival: undefined, leads: leadsNow }
    if (!reshaped) banks = (yield* laidHomes(here, recipe)) ?? []
    // Watch the rejected banks too. Undo may make an earlier one usable again.
    const bank = banks.find(b => {
      watched.cover(b.x, b.z, WALRUS_ROOM)
      return recipe.fits(b, here)
    })
    return { slabs, family, bank, watched }
  }
  function takeShore({ bank, ...shore }: Shore, reshaped: boolean): void {
    ({ slabs, family, watched: bankGround } = shore)
    waiting = undefined
    const here = { ...ctx, arrival: undefined, leads: leadsNow }
    if (!leadsNow?.count) haul = null
    else if (bank && haul && haul.x === bank.x && haul.z === bank.z) {
      Object.assign(haul, haulOut(here, bank))
    } else if (reshaped) {
      haul = null
      waiting = bank
    } else haul = bank ? haulOut(here, bank) : null
  }
  function* waysIn({ files, seals, foxes }: IcePlan, crossings: readonly LeadCrossing[], bank?: Pick<Bank, 'x' | 'z'>): Generator<Way> {
    yield* iceWays({ files, seals, foxes })
    for (const crossing of crossings) yield* crossingWays(crossing)
    if (bank) yield { x: bank.x, z: bank.z, radius: WALRUS_ROOM }
  }
  const settled = () => (seaFrozen() ? (currentSeaLeads()?.sea ?? worldLavaAltitude.value) : -Infinity)
  function* replan(reshaped = false): Generator<SliceStep, void> {
    // Should the leads move between two pieces, `current` finds it and plans once more.
    const frozen = seaFrozen()
    const leads = leadsNow = frozen ? currentSeaLeads() : null
    key = frozen ? (leads?.sea ?? worldLavaAltitude.value) : -Infinity
    leadKey = seaLeadRevision()
    frozenKey = frozen
    const settled = yield* roundThePieces(ctx, function* (now) {
      const ice = iceWorldOf(data, sampler, key, now.clear, leads, frozen)
      // Penguins that cross the open leads (leadPenguins.ts), planned from the leads by query.
      const crossings = frozen ? planLeadCrossings(ice, leads) : []
      yield
      const plan = yield* planIceSteps(ice, crossings, now.arrival, now.plants)
      yield
      // The narwhal pod: its home found in the plan by query; none when no water is wide and deep enough.
      const pod = frozen ? (yield* planNarwhalsSteps(ice, leads, data.cell)) : null
      yield
      return { plan, crossings, pod, shore: yield* seekShore(now, ice, { plan, crossings, pod }, reshaped) }
    }, ({ plan, crossings, shore }) => waysIn(plan, crossings, shore.bank))
    // Whoever they meet in play is met on the ground as it is, pieces and all.
    world = iceWorldOf(data, sampler, key, clear, leads, frozen)
    ;({ plan, crossings, pod } = settled.plan)
    displaced = settled.displaced
    takeShore(settled.plan.shore, reshaped)
  }
  /** They planned again by themselves, so the ground their mounting asked about is no longer all of it. */
  let loose = false
  const current = (): IcePlan => {
    if (settled() !== key || seaLeadRevision() !== leadKey || seaFrozen() !== frozenKey) { drain(replan()); loose = true }
    else if (slabs && !currentFloeHomes(slabs)) {
      // Another bank can lie under a piece, or an earlier one come free of it: that is for everybody's rounds together.
      if (data.built?.length) drain(replan())
      else takeShore(drain(seekShore(ctx, world, { plan, crossings, pod }, false)), false)
      loose = true
    }
    return plan
  }
  yield* replan()
  loose = false
  yield

  // Two batches: the smooth animals on the ice skin (skin.ts), the foxes on the fur coat. Both share
  // the skin palette's polished material for eyes, so the family adds exactly one material (the
  // skin) to what the land animals use; both are built here, under the loading cover.
  const skin = iceSkin(mobile)
  const fur = materials(mobile, true)
  const smoothBatch = new FaunaBatch(), furBatch = new FaunaBatch()
  made.drop = () => { smoothBatch.dispose(); furBatch.dispose(); skin.dispose(); fur.dispose(); scene.remove(group) }
  const random = randomStream(data.seed ^ 0x1ce)
  const smooth: Coat = { mobile, batch: smoothBatch, palette: skin, random }
  const furred: Coat = { mobile, batch: furBatch, palette: fur, random }
  const mount = <P>({ model, root }: IceModelBuild<P>, name: string, pose: P): Animal<P> => {
    const holder = new THREE.Group()
    holder.name = name
    holder.visible = false
    holder.add(root)
    group.add(holder)
    model.fade?.turns.push(holder) // its pitch and roll change with the pose
    return { root: holder, model, pose, body: newBody(), shield: createCreatureShieldState(), pulse: 0, x: 0, z: 0, notice: newAttention() }
  }
  // Share a shape for a colony at several sizes. A fox's fur is its own, and a seal reads its own hide to lie on the ice.
  const make = <P>(build: (c: Coat, s: number) => IceModelBuild<P>, scale: number, name: string, pose: P, shared = false, coat: Coat = smooth): Animal<P> =>
    mount(shared ? smoothBatch.alike(build, () => build(coat, scale)) : build(coat, scale), name, pose)
  const each = function* <T>(count: number, one: (i: number) => T): Generator<SliceStep, T[]> {
    const all: T[] = []
    for (let i = 0; i < count; i++) { all.push(one(i)); yield }
    return all
  }
  // Built once for the most the plan can hold, so a replanned world never builds in view.
  // Built for the most a crossing can hold, so leads planned anew never build in view.
  const crossers: Animal<PenguinPose>[][] = yield* each(LEAD_FILES, i =>
    Array.from({ length: 8 }, (_, k) => make(buildPenguin, crossings[i]?.members[k]?.scale ?? 1, `Lead penguin ${i}.${k}`, newPenguinPose(), true)))
  // The narwhal pod: three adults and a calf, on the ice skin.
  const narwhals: Animal<WhalePose>[] = yield* each(4, m => make(buildNarwhal, pod?.members[m]?.scale ?? (m === 3 ? 0.55 : 1), `Narwhal ${m}`, newWhalePose(), true))
  // The slope files, seals and foxes likewise: a lead that opens or closes, or a settled sea, can
  // replan more of them than the first plan held (#1019). Sizes come from the first plan where it
  // has the animal; a later plan's own sizes do not rebuild anything. The budget test counts the maximum.
  const penguins: Animal<PenguinPose>[][] = yield* each(PENGUIN_FILES, i =>
    Array.from({ length: PENGUIN_FILE_MOST }, (_, k) => make(buildPenguin, plan.files[i]?.members[k]?.scale ?? 1, `Penguin ${i}.${k}`, newPenguinPose(), true)))
  const seals = yield* each(SEALS, i => make(buildSeal, plan.seals[i]?.scale ?? 1, `Weddell seal ${i}`, newSealPose()))
  for (const seal of seals) seal.root.userData.bellyShade = true
  const foxes = yield* each(FOXES * 2, k => { const i = k >> 1, w = k & 1; return make(buildFox, plan.foxes[i]?.scales[w] ?? 1, `Arctic fox ${i}.${w}`, newFoxPose(), false, furred) })
  for (const { root } of foxes) root.userData.onLegs = true
  const ways = Array.from({ length: FOXES }, () => new FoxPassage())
  const passing: WorldPerson[] = []
  // Last in the stream so the shapes and colours of the other families stay put.
  const belugas: Animal<WhalePose>[] = []
  for (let m = 0; m < 3; m++) {
    const calf = m === 2
    const built = yield* smoothBatch.alikeSteps(calf ? buildBelugaCalf : buildBeluga,
      () => belugaSteps(smooth, calf ? BELUGA_CALF : 1, calf))
    belugas.push(mount(built, 'Beluga ' + m, newWhalePose()))
    yield
  }
  // Warm poses while the cover is still up, before registering any live
  // sources. A cancelled build at this step leaves nothing in Search.
  if (family) {
    const t = dayNow()
    for (let m = 0; m < belugas.length; m++) {
      const a = belugas[m]
      belugaAt(family, m, t, a.body, a.pose)
      a.model.pose(a.pose, t)
    }
    yield
  }
  const track = sealTrail(mobile)
  group.add(track)
  // A crossing can be cancelled while either batch is still being built.
  const dropAnimals = made.drop
  made.drop = () => { track.geometry.dispose(); track.material.dispose(); dropAnimals() }
  const footing = (x: number, z: number) => world.ground(x, z) // read late: the ice is planned anew with the sea
  yield
  yield* smoothBatch.buildSteps(group, skin.fur, skin.polished, !mobile, footing)
  yield* furBatch.buildSteps(group, fur.fur, skin.polished, !mobile, footing)
  yield
  // The pod swims under the ice, where the sun's shadows never fall: none of it is drawn into them (#1019).
  for (const part of group.children) if (part.name.startsWith('Narwhal') || part.name.startsWith('Beluga')) part.castShadow = false
  markStaticCurveTree(group)
  // The great whales' own breath, one copy of it for both seas.
  const mist = new WhaleBreath(group, mobile, subSeed(data.seed, 0x1019b))
  mist.mesh.name = 'Narwhal breath'
  const rings = new BelugaRings(group, mobile)
  const vent = new THREE.Vector3(), glide = new THREE.Vector3(), blowTurn = new THREE.Quaternion(), blowAngles = new THREE.Euler(0, 0, 0, 'YZX')
  const blew = { body: newBody(), pose: newWhalePose() }, sun: Vec3 = [0, 1, 0], sunPlace = { latitude: 0, longitude: 0 }
  /** The sun over a place on the sea, by the room's clock. */
  const sunOver = (x: number, z: number): Vec3 => {
    solarCoordinates(x, z, data.size, sunSpatialScale.value, sunTilt.value, sunPlace)
    surfaceSky(currentPlanet().id, shown, hourWhere(x, data.size, shown), sunPlace.latitude * 180 / Math.PI, sunAzimuth.value, sun)
    return sun
  }

  // Force fields, as the other families keep them.
  const fieldPool: CreatureShieldVisual[] = [new CreatureShieldVisual(scene)]
  fieldPool[0].resetForPool()
  let fieldWarming = false
  let disposed = false
  const releaseField = (a: IceShield): void => {
    if (!a.field) return
    if (fieldPool.length < MAX_POOLED_FIELDS) { a.field.resetForPool(); fieldPool.push(a.field) }
    else a.field.dispose()
    a.field = undefined
  }
  const actor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const bounce = createShieldBounce()
  const cooldowns = new Map<number, number>()
  const syncField = (a: IceShield, fit: { radius: number; rx: number; ry: number; rz: number }, y: number,
    dt: number, now: number, vehicles: readonly WorldPerson[], cheap: boolean): void => {
    if (!(faunaShield.value > 0)) { releaseField(a); return }
    actor.x = a.x; actor.y = y; actor.z = a.z; actor.radius = fit.radius
    if (stepCreatureShield(a.shield, actor, vehicles, now, faunaShieldBounce.value, bounce, undefined, cooldowns, data.size)) {
      deflectVehicle(bounce.vehicleId, bounce.vx, bounce.vy, bounce.vz, bounce.wx, bounce.wy, bounce.wz)
    }
    const fresh = a.shield.pulseSeq > a.pulse
    if (!fresh && !a.field) return
    if (fresh) a.pulse = a.shield.pulseSeq
    if (!a.field) {
      const pooled = fieldPool.pop()
      if (pooled) pooled.activateFromPool()
      a.field = pooled ?? new CreatureShieldVisual(scene)
    }
    a.field.update(dt, now, a.shield, a.x, y, a.z, fit.rx, fit.ry, fit.rz, a.body.yaw, cheap)
    if (!a.field.mesh.visible) releaseField(a)
  }
  const warmMeshes = function* (): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* smoothBatch.warmMeshes(camera)
    yield* furBatch.warmMeshes(camera)
    yield mist.mesh
    yield* rings.meshes
    track.frustumCulled = false
    yield track
    const field = fieldPool[0]
    if (field) { field.prepareForWarm(camera); fieldWarming = true; yield field.mesh }
  }
  /** Metres to the nearest place where a seal has polished the ice. */
  const awayFromTrail = (from: { x: number; z: number }) => Math.min(Infinity, ...current().seals.filter(seal => seal.haulOut)
    .map(({ a }) => Math.hypot(nearestImage(a[0], from.x, data.size) - from.x, nearestImage(a[1], from.z, data.size) - from.z)))
  const farTrail = new FarGroup('Seal trail', () => [track], awayFromTrail, from => awayFromTrail(from) < SEAL_LEVELS[1] * faunaRange.value + 10, 'hidden', SEAL_LEVELS[1])
  // Removed with the family (#1019): one left behind per world build would pile up in the game.
  const warmUp = { precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes, farGroups: () => [farTrail], dispose() {} }
  if (typeof game.add === 'function') game.add(warmUp, 'Glacial fauna warm-up')

  const eye = new THREE.Vector3()
  let shown = Number.NaN
  // Only the fox actually greeted turns and tips its head. Use the same
  // local clock as the rest of its pose so pausing freezes the reply.
  const replies = foxes.map(() => ({ at: -Infinity, x: 0, z: 0 }))
  const stopGreetings = foxes.map((fox, i) => registerInteraction(scene, {
    root: fox.root, range: 4,
    prompt: () => shown - replies[i].at > 2 && !fox.pose.curl ? 'Greet fox' : undefined,
    use(driver) {
      const { x, z } = driver.object.position
      replies[i] = { at: shown, x, z }
    },
  }))
  /** The plan every animal was last placed by, or none while they are switched off. */
  let placedPlan: IcePlan | undefined
  let last = Number.NaN

  const hide = (a: Animal<unknown>): void => { a.root.visible = false; releaseField(a); forget(a.notice) }
  const hideAll = (): void => {
    placedPlan = undefined
    track.visible = false
    for (const file of [...penguins, ...crossers]) for (const a of file) hide(a)
    for (const a of narwhals) hide(a)
    for (const a of belugas) hide(a)
    for (const a of seals) hide(a)
    for (const a of foxes) hide(a)
    smoothBatch.sync(); furBatch.sync()
  }

  /** The nearest slow person within range of (x, z): their position, or undefined. */
  const slowVisitor = (people: readonly WorldPerson[], x: number, z: number): WorldPerson | undefined => {
    let best: WorldPerson | undefined, bestD = CURIOUS_RANGE * CURIOUS_RANGE
    for (const p of people) {
      const sp = (p.vx ?? 0) ** 2 + (p.vz ?? 0) ** 2
      if (sp > CURIOUS_SPEED * CURIOUS_SPEED) continue
      const dx = p.x - x, dz = p.z - z, d = dx * dx + dz * dz
      if (d < bestD) { bestD = d; best = p }
    }
    return best
  }
  /** Who the pod is looking at this frame, on the pod's own image of the world. */
  const lookAt = { x: 0, z: 0 }
  const airHole = { x: 0, z: 0, hx: 0, hz: 0, edge: 0, open: 0 }
  /** Deep enough for a narwhal to come over to. */
  const deepWater = (x: number, z: number): boolean => leadsNow !== null && leadDepthAt(leadsNow, world, x, z, data.cell) > 3.5
  /** Head yaw that turns an animal at `yaw` toward (tx, tz), within its neck's reach. */
  const lookYaw = (a: Animal<unknown>, tx: number, tz: number, reach: number): number => {
    const want = Math.atan2(-(tz - a.z), tx - a.x)
    const d = Math.atan2(Math.sin(want - a.body.yaw), Math.cos(want - a.body.yaw))
    return Math.max(-reach, Math.min(reach, -d)) // + is to the animal's right
  }

  /** Metres the ice stands above the level the plan was made for: 0 except while the sea glides (leadKeeper.ts). */
  let lift = 0
  /** Place, level and show one animal; false when it is out of range. */
  const place = (a: Animal<unknown>, levels: readonly number[], reach: number, size: number, least = 0): boolean => {
    const b = a.body
    // While the sea glides the animals on the ice and in the leads go with it; those on land stay on the land.
    if (lift !== 0) {
      const land = sampler.heightAt(b.x, b.z)
      b.y += Math.max(land, world.ice + lift) - Math.max(land, world.ice)
    }
    a.x = b.x + Math.round((eye.x - b.x) / size) * size
    a.z = b.z + Math.round((eye.z - b.z) / size) * size
    const dx = a.x - eye.x, dy = b.y - eye.y, dz = a.z - eye.z
    const d2 = dx * dx + dy * dy + dz * dz
    // Out of range, or down behind the planet's curve: from a driver's seat that hides the seals and narwhals past
    // about 170 m. Penguins and foxes are out of range before that.
    a.root.visible = d2 < Math.max(levels[2] * reach, least) ** 2 && !overHorizon(a.x, a.z, HORIZON_ROOM, b.y + HORIZON_ROOM)
    if (!a.root.visible) { releaseField(a); forget(a.notice); return false }
    a.root.userData.level = d2 > (levels[1] * reach) ** 2 ? 2 : d2 > (levels[0] * reach) ** 2 ? 1 : 0
    const stand = a.model.stand * a.root.children[0].scale.x
    a.root.position.set(a.x, b.y + stand, a.z)
    // Keep the heading in rotation.y for the ground shade, even halfway through a roll.
    a.root.rotation.set(b.roll, b.yaw, b.pitch, 'YZX')
    return true
  }

  const update = (seconds: number): void => {
    const p = current()
    if (waiting && canReturn(ctx, [[waiting.x, waiting.z, WALRUS_ROOM]])) {
      haul = haulOut({ ...ctx, leads: leadsNow }, waiting)
      waiting = undefined
    }
    track.frustumCulled = true
    lift = seaLevel() - world.ice
    camera.getWorldPosition(eye)
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    if (fieldWarming) { fieldWarming = false; for (const field of fieldPool) field.resetForPool() }
    const previous = shown
    const initialized = Number.isFinite(shown)
    const rawDt = seconds - last
    const paused = Boolean(game.isPaused)
    // Pause and Ultra Shot redraws come with no time passing: hold every pose (#796).
    const frozen = initialized && (paused || !(rawDt > 0))
    const dt = frozen ? 0 : Number.isFinite(rawDt) ? rawDt : 0
    if (!frozen) {
      last = seconds
      const room = dayNow()
      if (!initialized || !(Math.abs(room - shown) < 20) || !(dt > 0 && dt < 0.6)) shown = room
      else shown += dt * (1 + Math.max(-0.5, Math.min(0.5, (room - shown - dt) * 0.5)))
    }
    const reach = faunaRange.value
    small.update(shown, dt, eye, reach)
    walruses.update(shown, dt, last, eye, reach, lift)
    mist.clear()
    rings.hide()
    if (!(reach > 0)) { hideAll(); return }
    const size = data.size
    const vehicles = worldVehicles()
    const people = worldPeople()

    // Penguins: one slow visitor near a milling or dithering file gets looked at; one of the milling
    // birds gives the head-up display.
    for (let f = 0; f < penguins.length; f++) {
      const file = p.files[f], least = file?.near ? ctx.arrival?.firstSight(NEAR_PENGUINS) : 0
      for (let m = 0; m < penguins[f].length; m++) {
        const a = penguins[f][m]
        if (!file || !file.members[m]) { hide(a); continue }
        penguinAt(file, m, world, shown, a.body, a.pose)
        if (!place(a, PENGUIN_LEVELS, reach, size, least)) continue
        const calm = a.body.act === 'mill' || a.body.act === 'dither' || a.body.act === 'wait'
        const who = calm ? slowVisitor(people, a.x, a.z) : undefined
        glance(a.notice, who && lookYaw(a, who.x, who.z, 1.2), dt)
        const interest = a.notice.interest
        a.pose.headYaw += (a.notice.yaw - a.pose.headYaw) * interest
        // The bird nearest the front of the group greets with the display, the others just look.
        if (m === 0) a.pose.display = Math.max(a.pose.display, 0.8 * interest * Math.max(0, Math.sin(shown * 0.7)))
        if (!paused) syncField(a, PENGUIN_FIELD, a.body.y + 0.35, dt, last, vehicles, true)
        a.model.pose(a.pose, shown)
      }
    }
    for (let m = 0; m < belugas.length; m++) {
      const a = belugas[m]
      if (!family) { hide(a); continue }
      const strength = belugaAt(family, m, shown, a.body, a.pose, people, vehicles)
      if (!place(a, NARWHAL_LEVELS, reach, size)) continue
      a.model.pose(a.pose, shown)
      if (m === 0) rings.draw(family, shown, a.model.nose, a.x, a.z, lift, strength)
      // A ring as each back clears the water and a second as the
      // watcher bows. Never replay a missed rise on a clock jump.
      const elapsed = shown - previous
      if (placedPlan === p && elapsed > 0 && elapsed < .5 && (eye.x - a.x)**2 + (eye.z - a.z)**2 < 32**2) {
        const s = belugaTime(family, shown), at = BELUGA_SURFACE[m]
        const surfaced = s >= at && s - elapsed < at
        if (m === 0 && (a.pose.shelfRise ?? 0) > .8) {
          if (surfaced) rippleField.splash(a.x, a.z, 1.02, .41*strength)
          if (s >= 3.05 && s - elapsed < 3.05) rippleField.splash(a.x, a.z, .86, .32*strength)
        } else if (surfaced && a.body.act === 'breathe' && a.pose.blowhole > .8) {
          const scale = m === 2 ? BELUGA_CALF : 1
          rippleField.splash(a.x, a.z, 1.1*scale, .32*scale*strength)
        }
      }
    }
    // Narwhals (#1019): the pod's round, and one adult that turns to look at someone waiting quietly
    // nearby, stops short and holds, and eases back into the round when they go.
    let looker = -1, lookD = Infinity
    if (pod && leadsNow) for (let m = 0; m < narwhals.length; m++) {
      if (!pod.members[m]) continue
      const a = narwhals[m]
      narwhalAt(pod, m, leadsNow, world, data.cell, shown, a.body, a.pose)
      if (m > 2) continue // the calf keeps to its mother
      // People are near the camera, which may be on another image of the wrapped world.
      const ox = Math.round((eye.x - a.body.x) / size) * size, oz = Math.round((eye.z - a.body.z) / size) * size
      const who = slowVisitor(people, a.body.x + ox, a.body.z + oz)
      if (!who) continue
      const x = who.x - ox, z = who.z - oz, d = (x - a.body.x) ** 2 + (z - a.body.z) ** 2
      if (d < lookD) { lookD = d; looker = m; lookAt.x = x; lookAt.z = z }
    }
    let puffs = 0
    for (let m = 0; m < narwhals.length; m++) {
      const a = narwhals[m]
      if (!pod || !leadsNow || !pod.members[m]) { hide(a); continue }
      const n = a.notice, planX = a.body.x, planZ = a.body.z
      approach(n, a.body.x, a.body.z, a.body.yaw, m === looker ? lookAt : undefined, deepWater, dt)
      narwhalVisit(pod, m, shown, a.body, a.pose, n)
      if (!place(a, NARWHAL_LEVELS, reach, size)) continue
      if (!paused) syncField(a, NARWHAL_FIELD, a.body.y, dt, last, vehicles, mobile)
      a.model.pose(a.pose, shown)
      const { scale } = pod.members[m], high = scale * PUFF_HEIGHT, since = narwhalBreath(pod, m, shown) - NARWHAL_OPEN
      if (since > 0 && since < breathLife(high) && puffs < PUFF_MOST) {
        // The cloud stays where it was breathed, while the narwhal swims on: its place half way through the exhale.
        const half = BREATH_BURST * breathLife(high) / 2, { body, pose } = blew
        narwhalAt(pod, m, leadsNow, world, data.cell, shown - since + half, body, pose)
        blowTurn.setFromEuler(blowAngles.set(body.roll, body.yaw, body.pitch, 'YZX'))
        const { x, y, z } = a.root.position
        vent.copy(BLOWHOLE).multiplyScalar(scale).applyQuaternion(blowTurn)
        vent.x += x + body.x - planX; vent.y += y + body.y - a.body.y + lift; vent.z += z + body.z - planZ
        // At its shore the pod lies still to breathe.
        glide.set(pod.edge ? 0 : NARWHAL_SPEED, 0, 0).applyQuaternion(blowTurn)
        if (!puffs) sunOver(a.body.x, a.body.z)
        mist.add(vent, eye, blowTurn, sun, since, pose.blowhole, high, 1, glide)
        puffs++
      }
    }
    // Use a free slot in the narwhals' cloud. Reconstruct the vent
    // before the nod, so the puff does not follow the turning head.
    if (family && belugas[0].root.visible && puffs < PUFF_MOST) {
      const since = belugaTime(family, shown) - BELUGA_BLOW
      if (since > 0 && since < breathLife(BELUGA_PUFF)) {
        const { body, pose } = blew, half = BREATH_BURST * breathLife(BELUGA_PUFF) / 2
        belugaAt(family, 0, shown - since + half, body, pose, people, vehicles)
        blowTurn.setFromEuler(blowAngles.set(body.roll, body.yaw, body.pitch, 'YZX'))
        vent.set(1.12, .344, 0).applyQuaternion(blowTurn)
        vent.x += body.x + Math.round((eye.x - body.x)/size)*size
        vent.z += body.z + Math.round((eye.z - body.z)/size)*size
        vent.y += body.y + lift
        if (vent.y > family.sea + lift && pose.blowhole > 0) {
          sunOver(body.x, body.z)
          mist.add(vent, eye, blowTurn, sun, since, pose.blowhole, BELUGA_PUFF, 1)
        }
      }
    }
    mist.draw()
    // Penguins crossing the leads (#1019): to the edge, queue, in, across, out.
    for (let f = 0; f < crossers.length; f++) {
      const cr = crossings[f]
      for (let m = 0; m < crossers[f].length; m++) {
        const a = crossers[f][m]
        if (!cr || !cr.members[m]) { hide(a); continue }
        crossingPenguinAt(cr, m, world, shown, a.body, a.pose)
        if (!place(a, PENGUIN_LEVELS, reach, size)) continue
        if (!paused) syncField(a, PENGUIN_FIELD, a.body.y + 0.35, dt, last, vehicles, true)
        a.model.pose(a.pose, shown)
      }
    }
    // Seals: watch penguins sliding past, and a slow visitor for longer.
    track.visible = false
    for (let i = 0; i < seals.length; i++) {
      const a = seals[i], member = p.seals[i]
      if (!member) { hide(a); continue }
      sealAt(member, i, world, shown, a.body, a.pose)
      if (!place(a, SEAL_LEVELS, reach, size)) continue
      if (member.haulOut && a.root.userData.level < 2 && farTrail.mayDraw(eye)) {
        track.visible = true
        track.position.set(member.a[0] + (a.x - a.body.x), world.ice + lift, member.a[1] + (a.z - a.body.z))
        track.rotation.y = Math.atan2(-member.ha[1], member.ha[0])
      }
      let tx = NaN, tz = NaN
      if (a.body.act !== 'roll' && a.body.act !== 'hitch') {
        const who = slowVisitor(people, a.x, a.z)
        if (who) { tx = who.x; tz = who.z }
        else {
          // Any penguin sliding by within twenty metres is worth lifting a head for.
          for (const file of penguins) for (const pg of file) {
            if (pg.body.act === 'slide' && (pg.x - a.x) ** 2 + (pg.z - a.z) ** 2 < 400) { tx = pg.x; tz = pg.z }
          }
          // During the stretch, look towards open water if no visitor or passing bird has caught the eye.
          if (!Number.isFinite(tx) && a.body.act === 'arch' && leadsNow && nearestLead(leadsNow, a.x, a.z, 20, airHole)
            && leadDepthAt(leadsNow, world, airHole.x, airHole.z, data.cell) > 0) {
            tx = airHole.x
            tz = airHole.z
          }
        }
      }
      glance(a.notice, Number.isFinite(tx) ? lookYaw(a, tx, tz, 0.9) : undefined, dt)
      a.pose.headYaw += (a.notice.yaw - a.pose.headYaw) * a.notice.interest
      a.pose.headPitch -= 0.35 * a.notice.interest
      a.pose.blink *= 1 - a.notice.interest
      if (!paused) syncField(a, SEAL_FIELD, a.body.y + 0.4, dt, last, vehicles, mobile)
      a.model.pose(a.pose, shown)
    }
    // Foxes: ears up and a head tilt at a slow visitor, between their games.
    passing.length = 0
    for (const car of vehicles) if (!standing(car)) passing.push(car)
    for (let i = 0; i < foxes.length; i++) {
      const a = foxes[i], round = p.foxes[i >> 1]
      if (!round) { hide(a); continue }
      const way = ways[i >> 1], file = p.files[round.file]
      if (!(i & 1)) way.update(round, file, world, vehicles, frozen)
      way.sample(file, (i & 1) as 0 | 1, world, shown, a.body, a.pose)
      // It walks, trots or bounds, and nothing between.
      a.model.fade?.begin(shown, a.body.act, a.pose.gait, a.body.act === 'shake' ? FOX_OUT : undefined)
      if (!place(a, FOX_LEVELS, reach, size)) continue
      const calm = a.body.act === 'rest' || a.body.act === 'shake' || a.body.act === 'listen' || a.body.act === 'trail' || a.body.act === 'wait'
      const who = calm ? slowVisitor(people, a.x, a.z) : undefined
      const reply = replies[i], age = shown - reply.at
      const visitor = age >= 0 && age < 1.6 ? reply : who
      glance(a.notice, visitor && lookYaw(a, visitor.x, visitor.z, 1.1), dt)
      if (visitor === reply) a.pose.headRoll += .38 * Math.sin(Math.PI * age / 1.6) ** 2
      const interest = a.notice.interest
      a.pose.headYaw += (a.notice.yaw - a.pose.headYaw) * interest
      a.pose.ears = Math.max(a.pose.ears, interest)
      a.pose.headRoll += 0.3 * interest * Math.sin(shown * 1.3)
      // A few short sniffs when a wheel is within reach. Leave the ears up.
      const wheel = who && !a.pose.gait && !a.pose.curl && vehicles.find(v => v.id === who.id && v.beam && standing(v))
      if (wheel) {
        const gap = Math.hypot(wheel.x-a.x, wheel.z-a.z) - Math.hypot(wheel.beam!, wheel.long ?? 0)
        const sniff = Math.max(0, Math.min(1, (1.3-gap)*2)) * interest
        a.pose.headPitch += (.75 + .09*Math.sin(12*shown) - a.pose.headPitch)*sniff
      }
      if (!frozen) syncField(a, FOX_FIELD, a.body.y + 0.3, dt, last, passing, true)
      a.model.pose(a.pose, shown)
    }
    placedPlan = p
    smoothBatch.sync(); furBatch.sync()
  }

  // Search and the arrow need every member of the plan, even beyond the
  // horizon. The update already places them before culling. Only a query
  // before the first frame of a new plan needs to read the routes here.
  // Map and pinned Search hits follow the adult watching the bank.
  // Asking for her beyond the horizon must never advance the drawn pose.
  const guideBody = newBody(), guidePose = newWhalePose()
  const belugaMark = (): IceBody | undefined => {
    current()
    if (!family || !(faunaRange.value > 0)) return
    const t = Number.isFinite(shown) ? shown : dayNow()
    belugaAt(family, 0, t, guideBody, guidePose, worldPeople(), worldVehicles())
    return guideBody
  }
  const unregisterWildlife = registerWildlifeSource(visit => {
    if (!(faunaRange.value > 0)) return
    const p = current(), ready = placedPlan === p, t = Number.isFinite(shown) ? shown : dayNow()
    small.visit(t, visit)
    walruses.visit(t, visit)
    for (let f = 0; f < p.files.length; f++) for (let m = 0; m < p.files[f].members.length; m++) {
      const a = penguins[f][m]
      if (!ready) penguinAt(p.files[f], m, world, t, a.body, a.pose)
      visit(a.body.x, a.body.y, a.body.z, 0.3, 2.5, 'penguins', 'penguins', true, CURIOUS_RANGE)
    }
    for (let f = 0; f < crossings.length; f++) for (let m = 0; m < crossings[f].members.length; m++) {
      const a = crossers[f][m]
      if (!ready) crossingPenguinAt(crossings[f], m, world, t, a.body, a.pose)
      visit(a.body.x, a.body.y, a.body.z, 0.3, 2.5, 'penguins', 'penguins', true, CURIOUS_RANGE)
    }
    for (let i = 0; i < p.seals.length; i++) {
      const a = seals[i]
      if (!ready) sealAt(p.seals[i], i, world, t, a.body, a.pose)
      visit(a.body.x, a.body.y, a.body.z, 1.4, 4, 'weddell-seals', 'a Weddell seal', true, CURIOUS_RANGE)
    }
    for (let i = 0; i < p.foxes.length * 2; i++) {
      const a = foxes[i], round = p.foxes[i >> 1]
      if (!ready) {
        const way = ways[i >> 1], file = p.files[round.file]
        if (!(i & 1)) way.update(round, file, world, worldVehicles())
        way.sample(file, (i & 1) as 0 | 1, world, t, a.body, a.pose, false)
      }
      visit(a.body.x, a.body.y, a.body.z, 0.45, 3, 'arctic-foxes', 'an arctic fox', true, CURIOUS_RANGE)
    }
    if (family) for (let m = 0; m < belugas.length; m++) {
      belugaAt(family, m, t, guideBody, guidePose, worldPeople(), worldVehicles())
      visit(guideBody.x, guideBody.y, guideBody.z, m === 2 ? 1.4 : 2.1, 5, 'belugas', 'a beluga', true, m === 0 ? BELUGA_NOTICE : 0, belugaMark)
    }
    if (pod && leadsNow) for (let m = 0; m < pod.members.length; m++) {
      const a = narwhals[m]
      if (!ready) narwhalAt(pod, m, leadsNow, world, data.cell, t, a.body, a.pose)
      visit(a.body.x, a.body.y, a.body.z, 2.1, 5, 'narwhals', 'a narwhal', true, CURIOUS_RANGE)
    }
  })
  // The seals on the minimap, where they were last drawn or, out of range, where the plan has them.
  const mark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'seal', groupId: 0x1ce }
  const whiteWhale: WildlifeMark = { x: 0, z: 0, kind: 'beluga', groupId: 1298 }
  const tusks: WildlifeMark = { x: 0, z: 0, kind: 'walrus', groupId: 0x1298 }
  const markBody = newBody(), markPose = newSealPose()
  const unregisterMarks = registerWildlifeMarkSource(emit => {
    if (!(faunaRange.value > 0)) return
    const p = current(), t = Number.isFinite(shown) ? shown : dayNow()
    for (let i = 0; i < seals.length && i < p.seals.length; i++) {
      const a = seals[i]
      if (a.root.visible) { mark.x = a.x; mark.z = a.z; mark.heading = a.body.yaw }
      else { sealAt(p.seals[i], i, world, t, markBody, markPose); mark.x = markBody.x; mark.z = markBody.z; mark.heading = markBody.yaw }
      emit(mark)
    }
    const cow = walruses.mark(t)
    if (cow) { tusks.x = cow.x; tusks.z = cow.z; emit(tusks) }
    const at = belugaMark()
    if (at) { whiteWhale.x = at.x; whiteWhale.z = at.z; whiteWhale.heading = at.yaw; emit(whiteWhale) }
  })

  const handle: IceFaunaHandle = {
    update,
    plan: current,
    belugaHome() { current(); return family },
    walrusHome() { current(); return haul },
    // The first of each kind, placed by the same pose functions that draw it, at any room time.
    whereabouts(animal, t) {
      const p = current(), body = newBody(), file = p.files[0]
      if (animal.startsWith('walrus')) return meetWalrus(haul, animal, t)
      // `penguin` is the leader, and `penguin:1` the next in its file: a link may meet one that stands before another.
      const bird = animal === 'penguin' ? 0 : animal.startsWith('penguin:') ? Number(animal.slice(8)) : -1
      if (file?.members[bird]) {
        const pose = newPenguinPose(), place = (m: number, at: number) => {
          penguinAt(file, m, world, at, body, pose)
          return { x: body.x, y: body.y, z: body.z, hx: Math.cos(body.yaw), hz: -Math.sin(body.yaw) }
        }
        const here = place(bird, t), birds = file.members.map((_, m) => m)
        if (!Number.isFinite(here.x + here.y + here.z)) return undefined
        return {
          ...here, keep: SMALL_KEEP, tall: PENGUIN_TALL * file.members[bird].scale, herd: birds.filter(m => m !== bird).map(m => place(m, t)),
          about: () => ({ home: here.x, way: birds.flatMap(m => Array.from({ length: FILE_WAY / FILE_WAY_STEP + 1 }, (_, i) => place(m, t + i * FILE_WAY_STEP))) }),
        }
      }
      // The seal that rests beside open water, where there is one.
      const which = Math.max(0, p.seals.findIndex(one => one.haulOut)), seal = p.seals[which]
      if (animal === 'seal' && seal) {
        sealAt(seal, which, world, t, body, newSealPose())
        const { x, y, z, yaw } = body, { a, b, scale } = seal
        if (!Number.isFinite(x + y + z)) return undefined
        // It hitches from one of its two places to the other.
        const way = [0, .5, 1].map(k => ({ x: a[0] + (b[0] - a[0]) * k, z: a[1] + (b[1] - a[1]) * k }))
        return { x, y, z, hx: Math.cos(yaw), hz: -Math.sin(yaw), keep: MEET_BIG, tall: SEAL_TALL * scale, long: SEAL_LONG * scale, about: () => ({ home: x, way }) }
      }
      if (animal === 'arctic-fox' && p.foxes[0] && p.files[p.foxes[0].file]) {
        const round = p.foxes[0], file = p.files[round.file]
        ways[0].update(round, file, world, worldVehicles())
        ways[0].sample(file, 0, world, t, body, newFoxPose(), false)
      } else if (family && memberOf(animal, 'beluga') === 1) {
        // The mother, who swims round the lead with her calf inside her, for the lens that goes with her.
        const home = family, place = (m: number, when = t) => {
          belugaAt(home, m, when, body, newWhalePose(), worldPeople(), worldVehicles())
          return { x: body.x, y: body.y, z: body.z, hx: Math.cos(body.yaw), hz: -Math.sin(body.yaw) }
        }
        const at = place(1), herd = [place(2), place(0)]
        if (!Number.isFinite(at.x + at.y + at.z)) return undefined
        // Drawn a little behind the room's clock where frames are slow: the lens goes with her as she is drawn, or she leaves its picture.
        const drawn = () => { const now = Number.isFinite(shown) ? place(1, shown) : undefined; return now && { ...now, y: now.y - BELUGA_TALL / 2 } }
        return { ...at, y: at.y - BELUGA_TALL / 2, tall: BELUGA_TALL, long: 4, herd, drawn }
      }
      else if (animal === 'beluga' && family) {
        belugaAt(family, 0, t, body, newWhalePose(), worldPeople(), worldVehicles())
        return { x: body.x, y: body.y, z: body.z, hx: family.nx, hz: family.nz, long: 4, tall: BELUGA_TALL, within: BELUGA_NOTICE,
          // Whoever opens the link sees the mother and calf at once, while their vehicle waits on the bank the third one looks up to.
          film: { of: 'beluga:1', back: aspect => aspect < 1 ? 7.4 : 4.8, sides: [-.9, .9, -1.2, 1.2, -.6, .6], up: .3, shore: { x: family.bankX, z: family.bankZ } },
          about: () => ({ home: body.x, hour: 12, way: [] }) }
      } else if (animal === 'narwhal' && pod?.members[0] && leadsNow) {
        // A pod shows itself when its two adults cross tusks at the far end of their loop, and when one comes up to breathe. So they
        // are met at the crossing when that is on or near in time, and at the next breath of any of the adults when it is not.
        // Nothing is moved: these are the plan's own places.
        const meeting = nextNarwhalMeeting(pod, data.size, t), wait = meeting ? meeting.t - t : Infinity
        // From the ice across the pod, never along it: a start is looked for first on the side these point to, the pod's own shore.
        if (meeting && (wait <= NARWHAL_SOON || pod.period - wait < NARWHAL_CROSSING / 2)) return { x: meeting.x, y: meeting.y, z: meeting.z, hx: -meeting.hz * pod.hand, hz: meeting.hx * pod.hand }
        const { m, t: blow } = nextNarwhalBlow(pod, t)
        narwhalAt(pod, m, leadsNow, world, data.cell, blow, body, newWhalePose())
        if (Number.isFinite(body.x + body.y + body.z)) return { x: body.x, y: body.y, z: body.z, ...narwhalShoreward(pod, blow) }
      } else return undefined
      if (!Number.isFinite(body.x + body.y + body.z)) return undefined
      // rotation.y turns local +X onto the heading, as for every animal here.
      return { x: body.x, y: body.y, z: body.z, hx: Math.cos(body.yaw), hz: -Math.sin(body.yaw), ...(animal === 'arctic-fox' ? { keep: SMALL_KEEP } : {}) }
    },
    nextNarwhalMeeting(now) {
      current()
      return nextNarwhalMeeting(pod, data.size, now)
    },
    triangles: () => smoothBatch.triangles.map((t, i) => t + furBatch.triangles[i] + small.triangles(i)
      + walruses.triangles(i) + (i < 2 ? track.geometry.index!.count / 3 : 0)),
    // The stand needs a separate name for sleep. In the world both sitting and sleeping are rest.
    animals: () => [...penguins.flat(), ...crossers.flat(), ...narwhals, ...belugas, ...seals, ...foxes].map(a => ({
      name: a.root.name, act: 'curl' in a.pose && a.pose.curl > 0.95 ? 'curl' : a.body.act,
      x: a.x, y: a.body.y, z: a.z, shown: a.root.visible,
    })).concat(small.animals(), walruses.animals()),
    stays(now, spared, untouched): boolean {
      if (loose || !spared() || (untouched && !untouched(bankGround))) return false
      if (haul && (displaced ? now : now.unbuilt ?? now).clear?.(haul.x, haul.z, WALRUS_ROOM) === false) return false
      ctx = now
      ;({ data, sampler, clear } = now)
      world = iceWorldOf(data, sampler, world.ice, clear, leadsNow)
      return true
    },
    reseat(now): void {
      ctx = now
      ;({ data, sampler, clear } = now)
      drain(replan(true))
      if (!haul) walruses.update(shown, 0, last, eye, 0, lift)
      small.replan()
      loose = false
    },
    ways: () => waysIn(current(), crossings, haul ?? waiting),
    get displaced() { return displaced },
    round() {
      const { files, seals, foxes } = current(), bank = haul ?? waiting
      return { files, seals, foxes, crossings, pod, belugas: family, walruses: bank && [bank.x, bank.z, bank.nx, bank.nz] }
    },
    dispose(): void {
      if (active === handle) active = null
      small.dispose()
      walruses.dispose()
      disposed = true
      unregisterWildlife()
      for (const stop of stopGreetings) stop()
      unregisterMarks()
      if (typeof game.remove === 'function') game.remove(warmUp, false)
      for (const file of [...penguins, ...crossers]) for (const a of file) { a.field?.dispose(); a.field = undefined }
      for (const a of [...seals, ...foxes, ...narwhals]) { a.field?.dispose(); a.field = undefined }
      for (const field of fieldPool) field.dispose()
      fieldPool.length = 0
      rings.dispose()
      mist.dispose()
      farTrail.dispose()
      track.removeFromParent()
      track.geometry.dispose()
      track.material.dispose()
      retire(track)
      smoothBatch.dispose()
      furBatch.dispose()
      skin.dispose()
      fur.dispose()
      scene.remove(group)
    },
  }
  const walruses = walrusLife(ctx, group, () => haul, mobile, SEAL_LEVELS, syncField, releaseField)
  const small = smallLife({ ...ctx, get data() { return data } }, group, () => leadsNow, () => pod, () => family)
  active = handle
  return handle
}

let active: IceFaunaHandle | null = null
/** The Glacial family of the world in play, or null: for tools and capture scripts. */
export function activeIceFauna(): IceFaunaHandle | null { return active }

/** The Glacial family, for the cast list (`creatures/cast.ts`). */
export const ICE_FAMILY = {
  id: 'glacial-ice',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => isGlacial(data),
  create: iceFaunaSteps,
} as const
