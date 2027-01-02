/**
 * The cast: every family of animals a world can hold (issue #863).
 *
 * A family is a small recipe: an id, a test for whether a world suits it, and a `create` that
 * returns something to update each frame and dispose on world change. The Alpine valley animals
 * (`worldFauna`) are one family. A world mounts every family that matches it, so the sky, the sea
 * and the ground can each be peopled by a module of its own with no shared edits beyond one
 * entry in `CAST` below.
 *
 * Biome creature families load lazily via dynamic `import()` keyed by world look/biome so first
 * load never downloads unused wildlife chunks. Covered entry/rebuild awaits `loadCastForWorld`
 * before mounting so zero meshes or shaders ever build in view.
 *
 * Families draw and animate only. Where each animal is comes from the world seed and the room
 * clock inside the family, the same for every player.
 */
import { wrapDelta } from '../../../shared/wrap'
import { drain, finished, type SliceStep } from '../../core/sliced'
import { acquireZorbShieldShared, releaseZorbShieldShared } from '../../vehicles/zorb'
import { alpineRevision } from '../terrain/settings'
import { forestOccupancy } from '../terrain/forest'
import type { TerrainData } from '../terrain/generate'
import { NotingSampler, pieceTouches, sameValue, type GroundTiles } from '../terrain/groundTiles'
import { keepInView } from '../terrain/madeGround'
import { hasAlpineFaunaHabitat, hasGlacialBasin } from '../terrain/worldTraits'

const LOOK_DESERT = 1
const LOOK_GLACIAL = 4
import { CANON_CAST_FEATURES, isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import type { createAlpineBig } from './alpineBig'
import { Arrival } from './arrival'
import type { GlacialResidentsHandle } from './glacialFauna'
import type { Keepsakes } from './keepsakes'
import type { Whereabouts } from './meet'
import type { MonkFamily } from './monkSeals'
import type { CreatureGroup } from './plan'
import { crossesWay, type Way } from './ways'
import type { WorldFaunaContext, WorldFaunaHandle } from './worldFauna'
import type { MountainGoatsHandle } from './worldFauna/goats'

export interface CastMember {
  update(seconds: number): void
  dispose(): void
  /** Finish a cut-short warm-up while the world is still covered. */
  finishEntry?(): void
  /** Where one of its animals is at room time `t`, for a family a `?meet=` link can open beside (meet.ts). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  /**
   * After somebody shaped the world: true when it lives on as it does, false when it cannot, undefined when only the ground it
   * planned from can tell (home.ts). `spared` answers that, for a family that would rather plan again than be made again, and
   * `untouched` the same of any part of that ground, for one whose plan has parts that can be kept. One that takes long to say answers in
   * pieces. Closed early it has said nothing, and lives on as it did.
   */
  stays?(ctx: WorldFaunaContext, spared: () => boolean, untouched: (asked: GroundTiles) => boolean): boolean | undefined | Generator<SliceStep, boolean | undefined>
  /** Plan again on the world as it now is, for a family whose bodies fit any plan: false where they do not fit this one. A family without this is made again when it cannot stay. */
  reseat?(ctx: WorldFaunaContext): void | false
  /**
   * What its animals do, by the room clock: the plan in plain values, without a pose and without anybody's arrival. Away, with no
   * place left, is a round too, and so is a home somebody's vehicle keeps them from for a while. Everybody in a world has to get the
   * same one, whether they watched it being built or came later (tests/build/animals-same-for-all.test.ts); the game never asks.
   */
  round(): unknown
  /**
   * Which pieces are in their way, in one of three manners. A family with a home rule (home.ts) needs none of them.
   * `ways`: the ground its animals walk and rest on, for a family that plans round the pieces (ways.ts `roundThePieces`), and
   * `displaced` once it does: from then on it is asked again for every piece on the ground its plan read.
   * `grounds`: the ground that decides between the homes it can have (returnHome.ts).
   */
  ways?(): Iterable<Way>
  readonly displaced?: boolean
  grounds?(): Iterable<Way>
}

/** A family that is mounted, the ground its plan asked about, where that was noted (groundTiles.ts), and the neighbours it was planned beside. */
interface Living {
  readonly family: CastFamily
  readonly member: CastMember
  asked?: GroundTiles
  beside?: WorldFaunaContext['beside']
}

export interface CastFamily {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  /** A family that takes long is made in pieces (#866). Closed early, it takes back what it had made. */
  create(ctx: WorldFaunaContext): CastMember | Generator<SliceStep, CastMember>
  /** The long part of its planning, for a family made again in view: run first, with the context `create` is given next (ahead.ts). */
  ahead?(ctx: WorldFaunaContext): Generator<SliceStep, void>
  /** For a family that can live in sight of the start (arrival.ts): the length or height of its largest animal, metres. */
  readonly arrival?: number
}

type CastCreateWithNeighbour = (ctx: WorldFaunaContext, neighbour?: unknown) => CastMember | Generator<SliceStep, CastMember>

type BundleKey = 'alpineValley' | 'alpineRest' | 'glacial' | 'volcanic' | 'drylands' | 'mire' | 'tropic' | 'ares'
type BundleModule = { readonly FAMILIES: Readonly<Record<string, CastFamily>> }

const BUNDLE_LOADERS: Readonly<Record<BundleKey, () => Promise<BundleModule>>> = {
  alpineValley: () => import('./bundles/alpineValley'),
  alpineRest: () => import('./bundles/alpineRest'),
  glacial: () => import('./bundles/glacial'),
  volcanic: () => import('./bundles/volcanic'),
  drylands: () => import('./bundles/drylands'),
  mire: () => import('./bundles/mire'),
  tropic: () => import('./bundles/tropic'),
  ares: () => import('./bundles/ares'),
}

const loadedBundles = new Set<BundleKey>()
const pendingBundles = new Map<BundleKey, Promise<void>>()
const resolvedFamilies = new Map<string, CastFamily>()
const familyBundle = new Map<string, BundleKey>()

function loadBundle(key: BundleKey): Promise<void> {
  if (loadedBundles.has(key)) return Promise.resolve()
  let pending = pendingBundles.get(key)
  if (!pending) {
    pending = BUNDLE_LOADERS[key]().then(mod => {
      for (const [id, family] of Object.entries(mod.FAMILIES)) resolvedFamilies.set(id, family)
      loadedBundles.add(key)
    }).finally(() => {
      pendingBundles.delete(key)
    })
    pendingBundles.set(key, pending)
  }
  return pending
}

/** Shared lightweight Alpine valley fauna predicate (also used by ProceduralTerrain reshape without importing worldFauna). */
export function matchesAlpineFauna(data: Pick<TerrainData, 'settings'>): boolean {
  return isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:alpine-valley-fauna')
    && (hasAlpineFaunaHabitat(data) || (hasGlacialBasin(data) && alpineRevision(data.settings) >= 2))
}

const matchesMire = (data: Pick<TerrainData, 'settings'>): boolean =>
  isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:mire-cast')

const matchesTropicSea = (data: Pick<TerrainData, 'settings'>): boolean =>
  isFeaturePermitted(resolveBiomeContext({ settings: data.settings, seaKind: 1, seaFrozen: false }), 'fauna:tropic-sea')

const matchesDrylandsLight = (data: Pick<TerrainData, 'settings'>): boolean =>
  isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:drylands-cast')

function lazyFamily(
  id: string,
  bundle: BundleKey,
  matches: (data: Pick<TerrainData, 'settings'>) => boolean,
  options?: { arrival?: number; hasAhead?: boolean },
): CastFamily {
  familyBundle.set(id, bundle)
  const family: CastFamily = {
    id,
    matches: data => {
      const real = resolvedFamilies.get(id)
      return real ? real.matches(data) : matches(data)
    },
    create: ((ctx: WorldFaunaContext, neighbour?: unknown) => {
      const real = resolvedFamilies.get(id)
      if (!real) throw new Error(`[cast] ${id} created before biome bundle '${bundle}' finished loading`)
      return (real.create as CastCreateWithNeighbour)(ctx, neighbour)
    }) as CastFamily['create'],
    ...(options?.arrival !== undefined ? { arrival: options.arrival } : {}),
    ...(options?.hasAhead ? {
      *ahead(ctx: WorldFaunaContext): Generator<SliceStep, void> {
        const real = resolvedFamilies.get(id)
        if (!real) throw new Error(`[cast] ${id}.ahead called before biome bundle '${bundle}' finished loading`)
        if (real.ahead) yield* real.ahead(ctx)
      },
    } : {}),
  }
  return family
}

/** Every family, in mount order. A new family adds its bundle entry and one descriptor here. The ice animals come after the Yeti
 * and the bears, whose homes they keep off. */
export const CAST: readonly CastFamily[] = [
  lazyFamily('alpine-valley-fauna', 'alpineValley', matchesAlpineFauna, { hasAhead: true }),
  lazyFamily('alpine-goats', 'alpineValley', matchesAlpineFauna),
  lazyFamily('glacial-residents', 'glacial',
    data => isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:glacial-residents') && data.settings.look === LOOK_GLACIAL,
    { hasAhead: true }),
  lazyFamily('glacial-ice', 'glacial',
    data => isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:glacial-ice')),
  lazyFamily('volcanic-cast', 'volcanic',
    ({ settings }) => isFeaturePermitted(resolveBiomeContext({ settings }), 'fauna:volcanic-cast'),
    { arrival: 1.7, hasAhead: true }),
  lazyFamily('drylands-cast', 'drylands', matchesDrylandsLight, { arrival: 0.9, hasAhead: true }),
  lazyFamily('desert-lizards', 'drylands', data => data.settings.look === LOOK_DESERT && matchesDrylandsLight(data)),
  lazyFamily('desert-flamingos', 'drylands',
    data => isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:desert-flamingos')),
  lazyFamily('mire-cast', 'mire', matchesMire, { arrival: 1.3, hasAhead: true }),
  lazyFamily('dew-carriers', 'drylands',
    data => isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:dew-carriers')),
  lazyFamily('chime', 'volcanic',
    data => isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:chime')),
  lazyFamily('fire-glass-birds', 'volcanic',
    data => isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:fire-glass-birds')),
  lazyFamily('waft', 'mire', matchesMire, { hasAhead: true }),
  lazyFamily('manatees', 'mire', matchesMire),
  lazyFamily('mire-water-life', 'mire', matchesMire),
  lazyFamily('tropic-sea', 'tropic', matchesTropicSea),
  lazyFamily('monk-seals', 'tropic', matchesTropicSea),
  lazyFamily('tropic-shore-birds', 'tropic', matchesTropicSea),
  lazyFamily('alpine-sky', 'alpineValley',
    data => hasAlpineFaunaHabitat(data) || (hasGlacialBasin(data) && alpineRevision(data.settings) >= 2)),
  lazyFamily('alpine-elk', 'alpineRest',
    ({ settings }) => isFeaturePermitted(resolveBiomeContext({ settings }), 'fauna:alpine-elk')),
  lazyFamily('alpine-bigfoot', 'alpineRest', hasAlpineFaunaHabitat),
  lazyFamily('golden-trout', 'alpineRest', data => hasAlpineFaunaHabitat(data) && alpineRevision(data.settings) >= 2),
  lazyFamily('ares-cast', 'ares', data => data.settings.look === 9),
]

const CAST_BY_ID = new Map(CAST.map(family => [family.id, family]))

function bundlesNeededFor(families: readonly CastFamily[]): BundleKey[] {
  const needed = new Set<BundleKey>()
  for (let i = 0; i < families.length; i++) {
    const family = families[i]
    // Custom mock families passed by tests are not lazy proxies and need no bundle load.
    if (CAST_BY_ID.get(family.id) !== family) continue
    const bundle = familyBundle.get(family.id)
    if (bundle && !loadedBundles.has(bundle)) needed.add(bundle)
  }
  return [...needed]
}

/** True when every creature bundle needed for `data` is already loaded in memory. */
export function isCastLoadedForWorld(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): boolean {
  const suited = cast.filter(family => familyPermitted(family, data))
  return bundlesNeededFor(suited).length === 0
}

/** Load only the biome creature bundle(s) matching `data`. Safe to call multiple times in parallel. */
export async function loadCastForWorld(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): Promise<void> {
  const suited = cast.filter(family => familyPermitted(family, data))
  const bundles = bundlesNeededFor(suited)
  if (bundles.length) await Promise.all(bundles.map(loadBundle))
}

/** Non-blocking prefetch of the biome creature bundle(s) matching `data`. */
export function prefetchCastForWorld(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): void {
  const suited = cast.filter(family => familyPermitted(family, data))
  for (const bundle of bundlesNeededFor(suited)) void loadBundle(bundle).catch(() => {})
}

/** Preload every biome creature bundle (used by headless tests and SolarForge). */
export async function loadAllCastFamilies(): Promise<void> {
  await Promise.all((Object.keys(BUNDLE_LOADERS) as BundleKey[]).map(loadBundle))
}

// Headless Vitest tests invoke `createCast` and `drain(faunaSteps())` synchronously.
// Vite statically replaces `import.meta.env.MODE` with "production" in browser builds, so this
// branch is completely dead-code-eliminated from production chunks.
if (import.meta.env.MODE === 'test') {
  await loadAllCastFamilies()
} else if (typeof location !== 'undefined' && /\/(?:lab|forge)(?:\.html|\/|$)/.test(location.pathname)) {
  // SolarForge animal stands load families on demand without awaiting `loadCastForWorld`.
  void loadAllCastFamilies().catch(() => {})
}

export interface CastHandle extends Omit<CastMember, 'round'> {
  /** The mounted families' ids, in mount order, for tools and tests. */
  readonly ids: readonly string[]
  /** The Alpine valley family's handle when it is mounted (its plans, for tools and the lab). */
  readonly alpine?: WorldFaunaHandle
  readonly elk?: ReturnType<typeof createAlpineBig>
  readonly forest?: ReturnType<typeof import('./bigfootAlpine').createForestWalker>
  /** Glacial's Yeti family and polar bears when they are mounted (#1012), for tools. */
  readonly glacial?: GlacialResidentsHandle
  /** Alpine's mountain goats when they are mounted (#820): their bands wear the trails on the hillside. */
  readonly goats?: MountainGoatsHandle
  /** The first view, and which family lives in it (#863), for tools and tests. */
  readonly arrival: Arrival
  /** The families, for `reshapeCast`: while it runs, those that are there at that moment. */
  readonly living: readonly Living[]
  /** One of its families was made or planned again and the rest were not come to: another stroke came first. */
  halfway?: boolean
  whereabouts(animal: string, t: number): Whereabouts | undefined
}

/** Check both Biome Canon permission and the family's own habitat predicate (#1296). */
function familyPermitted(family: CastFamily, data: Pick<TerrainData, 'settings'>): boolean {
  const feature = CANON_CAST_FEATURES[family.id]
  if (feature && !isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), feature)) return false
  return family.matches(data)
}

/** True when any family suits this world. */
export function hasCast(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): boolean {
  for (let i = 0; i < cast.length; i++) if (familyPermitted(cast[i], data)) return true
  return false
}

/** A late arrival also surveys the original terrain. Reserve the neighbours' ground in both searches. */
function reserve(ctx: WorldFaunaContext, free: NonNullable<WorldFaunaContext['clear']>): WorldFaunaContext {
  const { clear, unbuilt, asMade, data: { made } } = ctx
  const before = asMade?.clear
  return {
    ...ctx,
    clear: (x, z, r) => (clear?.(x, z, r) ?? true) && free(x, z, r),
    unbuilt: unbuilt && { ...unbuilt, clear: (x, z, r) => (unbuilt.clear?.(x, z, r) ?? true) && free(x, z, r) },
    asMade: made ? {
      ...asMade,
      clear: (x, z, r) => free(x, z, r) && (before?.(x, z, r) ?? !forestOccupancy(made).overlaps(x, z, r)),
    } : asMade,
  }
}

/** The world as the families after the Yeti and the bears are given it: the ground those two live on, camp and all, is taken. */
export function besideResidents(ctx: WorldFaunaContext, { plans }: GlacialResidentsHandle): WorldFaunaContext {
  const beside = [plans.yeti, ...plans.bears].flatMap(home => home ? [{ x: home.x, z: home.z, radius: home.spec.home.radius }] : [])
  return { ...reserve(ctx, offGrounds(beside, ctx.data.size)), beside }
}

const offGrounds = (homes: NonNullable<WorldFaunaContext['beside']>, size: number) => (x: number, z: number, r: number): boolean =>
  !homes.some(h => Math.hypot(wrapDelta(x, h.x, size), wrapDelta(z, h.z, size)) < h.radius + r)

/** Keep the forest walk, including detours, outside the valley animals' walking
 * grounds. Their visits use the same grids. Current poses depend on arrival time. */
export function besideValley(ctx: Pick<WorldFaunaContext, 'data' | 'clear'>, groups: CreatureGroup[]): NonNullable<WorldFaunaContext['clear']> {
  const { data } = ctx
  const clear = ctx.clear ?? ((x, z, r) => !forestOccupancy(data).overlaps(x, z, r)), free = offGrounds(walkingGrounds(groups), data.size)
  return (x, z, r) => clear(x, z, r) && free(x, z, r)
}

function walkingGrounds(groups: CreatureGroup[]): NonNullable<WorldFaunaContext['beside']> {
  return groups.flatMap(({ grid, members }) => {
    // Include the reach of a lowered muzzle beyond the body centre.
    const reach = (m: typeof members[number]) => Math.max(1.15, m.spec.species.radius) * m.spec.scale
    // A fixed itinerary without a search grid still owns its whole walk.
    // In particular the bears' den is ten metres beyond the rubbing tree.
    if (!grid) return members.map(m => {
      let radius = 0
      for (const { path } of m.legs) for (let k = 0; k < path.n; k++) {
        radius = Math.max(radius, Math.hypot(path.x[k] - m.x, path.z[k] - m.z))
      }
      return { x: m.x, z: m.z, radius: radius + reach(m) }
    })
    const half = grid.n * grid.cell / 2
    return [{ x: grid.corner[0] + half, z: grid.corner[1] + half, radius: half + Math.max(...members.map(reach)) }]
  })
}

/** The world as one family is given it: each keeps off the whole walking ground, detours too, of those mounted before it. */
function besideTheValley(world: WorldFaunaContext, family: CastFamily, alpine: WorldFaunaHandle | undefined, elk: CastHandle['elk'], seals?: MonkFamily): WorldFaunaContext {
  // The birds keep this context for their next beach search, even when stays returns true.
  if (family.id === 'tropic-shore-birds' && seals) return reserve(world, seals.clear)
  if (family.id !== 'alpine-elk' && family.id !== 'alpine-bigfoot') return world
  const taken = alpine ? [...alpine.creatures.groups, ...alpine.smallCreatures.groups] : []
  if (elk && family.id === 'alpine-bigfoot') taken.push(...elk.valley.plan.groups)
  const { data, asMade, unbuilt } = world
  return {
    ...world, beside: walkingGrounds(taken), clear: besideValley(world, taken),
    unbuilt: unbuilt && { ...unbuilt, clear: besideValley({ data, clear: unbuilt.clear }, taken) },
    asMade: asMade && { ...asMade, clear: besideValley({ data: data.made ?? data, clear: asMade.clear }, taken) },
  }
}

/**
 * Mount every family that suits the world. One family failing to build must not cost the world
 * its other animals, so a throw is logged and that family is skipped.
 *
 * One of them lives in sight of the start (arrival.ts). Those that could are built first, the largest
 * animal leading, since it is the one seen best from there. The rest follow in mount order. The Yeti and the
 * bears come before them all: whoever else lives in Glacial is told what ground is theirs.
 */
export function createCast(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST, keep?: Keepsakes): CastHandle | undefined {
  return drain(castSteps(ctx, cast, keep))
}

/** `createCast`, a piece at a time (#866). Closed early, it takes back the families it had mounted. */
export function* castSteps(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST, keep?: Keepsakes): Generator<SliceStep, CastHandle | undefined> {
  const suited = cast.filter(family => familyPermitted(family, ctx.data))
  const bundles = bundlesNeededFor(suited)
  if (bundles.length) yield Promise.all(bundles.map(loadBundle))
  return yield* mount(ctx, suited, keep, new Map(), new Map(), () => false)
}

/**
 * The same cast on a world somebody has shaped (#542). Whoever still has their home as it was lives on, and nothing of
 * theirs is touched. The others plan again where they stand if they can, or are made again out of what they left (keepsakes.ts).
 * `spared`: whether all the ground a plan asked about, and what stands on it, is as it was.
 */
export function reshapeCast(old: CastHandle, ctx: WorldFaunaContext, spared: (asked: GroundTiles) => boolean, keep?: Keepsakes): CastHandle | undefined {
  // On a list of its own: `old` still says who was there before.
  const was = { ...old, living: [...old.living] }, now = drain(reshapeCastSteps(was, ctx, spared, keep))
  return now === was ? old : now
}

/**
 * `reshapeCast`, a family at a time: each goes in the step its next one comes, and until then it lives on in `old`, which is the
 * cast to update and to dispose of up to the end. Closed early, `old` holds whoever is there. Once the first has gone or moved, the next
 * reshape makes them all again.
 */
export function* reshapeCastSteps(old: CastHandle, ctx: WorldFaunaContext, asked: (asked: GroundTiles) => boolean, keep?: Keepsakes): Generator<SliceStep, CastHandle | undefined> {
  // Two halves planned on two worlds: which ground has changed since is not one question any more.
  const spared = old.halfway ? () => false : asked
  const moved = new Set<Living>(), ground = noted(ctx), looked = new Map<CastFamily, GroundTiles>(), world = { ...ctx, arrival: old.arrival }
  const seals = old.living.find(one => one.family.id === 'monk-seals')?.member as MonkFamily | undefined
  // All of them are asked: each may keep the world it is shown. One that planned again to answer read other ground than before, and
  // what the rest ask for between two pieces of that is not on its list.
  ground?.settle()
  for (const one of old.living) {
    const { family, member } = one, here = () => !!one.asked && spared(one.asked)
    const current = family.id === 'glacial-ice' && old.glacial ? besideResidents(world, old.glacial) : world
    // Asked inside the job: what one that answers at once asks of the ground is noted like the rest.
    const answer = function* () { return yield* finished(member.stays?.(besideTheValley(current, family, old.alpine, old.elk, seals), here, spared)) }
    const { made: stays, asked: now } = ground ? yield* ground.during(answer, true) : { made: yield* answer(), asked: undefined }
    if (!(stays ?? here())) moved.add(one)
    if (now && !now.empty) {
      looked.set(family, now)
      one.asked?.add(now)
    }
  }
  if (!moved.size) {
    // Each has answered for this world.
    old.halfway = false
    keepWays(old.living, ctx.data)
    return old
  }
  // Those who are made again share the first view out between them, in the order they were mounted: one goes, all go.
  const again = !!old.halfway || [...moved].some(({ member }) => !member.reseat)
  const here = new Map<CastFamily, Living>(), leaving = new Map<CastFamily, Living>()
  // Every animal's shield is drawn with one material, which goes with the last of them. Hold it while there may be none.
  acquireZorbShieldShared()
  const goes = (one: Living) => again && !one.member.reseat
  const replaceReef = old.living.some(one => one.family.id === 'tropic-sea' && goes(one))
  for (const one of old.living) (goes(one) || (replaceReef && one.family.id === 'monk-seals') ? leaving : here).set(one.family, one)
  const suited = old.living.map(one => one.family)
  try {
    const making = mount(ctx, suited, keep, here, looked, one => moved.has(one), again ? undefined : old.arrival.taken, { old, leaving })
    // The seals borrow the reef's coat and turtle plan, and are away until the new reef is there: all of it at once.
    return replaceReef ? drain(making) : yield* making
  } finally { releaseZorbShieldShared() }
}

/** A piece set down in somebody's way has the world made again, and they plan round it. Those a piece left without a place walk nowhere,
 * and are asked all the same: when it goes, they come home. */
function keepWays(living: readonly Living[], data: TerrainData): void {
  for (const one of living) {
    const { family, member } = one
    keepInView(data, `${family.id} ways`, !member.ways && !member.grounds && !member.displaced ? undefined
      : piece => member.displaced && one.asked ? pieceTouches(one.asked, piece)
        : [member.ways, member.grounds].some(ground => ground && crossesWay(piece, ground.call(member), data.size)))
  }
}

const noted = ({ sampler }: WorldFaunaContext) => sampler instanceof NotingSampler ? sampler : undefined

/**
 * Mount `suited`, all but those `here` already. `looked`: ground that was asked about before a family is made, and that its plan
 * hangs on too. `unsettled`: whether one that is here has to plan again. One does as well when a neighbour it keeps off lives somewhere
 * else now. `taken`: the place in the first view, where whoever has it lives on. `reshape`: the cast that is on show meanwhile, and those
 * of it who go, each when its family's turn has come.
 */
function* mount(ctx: WorldFaunaContext, suited: readonly CastFamily[], keep: Keepsakes | undefined, here: ReadonlyMap<CastFamily, Living>,
  looked: ReadonlyMap<CastFamily, GroundTiles>, unsettled: (one: Living) => boolean, taken?: Arrival['taken'],
  reshape?: { old: CastHandle; leaving: ReadonlyMap<CastFamily, Living> }): Generator<SliceStep, CastHandle | undefined> {
  if (!suited.length) return undefined
  const shown = reshape?.old.living as Living[] | undefined
  /** Whoever lived there goes, and `next`, if there is one, is the one on show. */
  const swap = (gone: Living, next?: Living) => {
    const i = shown?.indexOf(gone) ?? -1
    if (i >= 0) shown!.splice(i, 1, ...(next ? [next] : []))
  }
  const mounted = new Map<CastFamily, Living>(), mountedById = new Map<string, Living>(), away = new Set<Living>(), ground = noted(ctx), first = ground?.ask()
  // As if nothing were built: a piece in the first view counts once it stands in somebody's way (ways.ts), and for that family alone.
  const arrival = ctx.arrival ?? new Arrival(ctx.data, ctx.sampler, (ctx.unbuilt ?? ctx).clear, ctx.plants)
  arrival.taken ??= taken
  let world: WorldFaunaContext = { ...ctx, arrival }
  let alpine: WorldFaunaHandle | undefined, elk: CastHandle['elk'], glacial: GlacialResidentsHandle | undefined, whole = false
  const habitatOf = (family: CastFamily) =>
    besideTheValley(world, family, alpine, elk, mountedById.get('monk-seals')?.member as MonkFamily | undefined)
  const made = (family: CastFamily, habitat: WorldFaunaContext) => {
    const createWithNeighbour = family.create as CastCreateWithNeighbour
    // The tortoises chose their bank first. The glass flock must not land on their walk.
    if (family.id === 'fire-glass-birds') return createWithNeighbour(habitat, mountedById.get('volcanic-cast')?.member)
    if (family.id === 'manatees') return createWithNeighbour(habitat, mountedById.get('waft')?.member)
    if (family.id === 'monk-seals') return createWithNeighbour(habitat, mountedById.get('tropic-sea')?.member)
    return family.create(habitat)
  }
  const turn = (family: CastFamily) => family.id === 'glacial-residents' ? 1e9 : family.arrival ?? 0
  try {
    for (const family of suited.slice().sort((a, b) => turn(b) - turn(a))) {
      // Those who live on walk about between two steps. What they ask of the ground is on nobody's list.
      if (reshape) ground?.settle()
      yield
      let one = here.get(family), gone = reshape?.leaving.get(family)
      try {
        const habitat = habitatOf(family), { beside } = habitat
        if (one?.member.reseat && (unsettled(one) || !sameValue(one.beside, beside))) {
          if (reshape) reshape.old.halfway = true
          one.asked = ground?.ask()
          one.beside = beside
          if (one.member.reseat(habitat) === false) {
            gone = one
            one = undefined
          } else if (first) one.asked?.add(first)
        }
        if (!one) {
          if (gone && family.ahead) {
            ground?.settle()
            yield* keep ? keep.aheadSteps(family.id, () => family.ahead!(habitat)) : family.ahead(habitat)
          }
          if (gone) {
            if (reshape) reshape.old.halfway = true
            const seals = family.id === 'tropic-sea'
              ? [...reshape!.leaving.values()].find(entry => entry.family.id === 'monk-seals')
              : undefined
            if (seals && !away.has(seals)) { away.add(seals); seals.member.dispose() }
            if (!away.has(gone)) { away.add(gone); gone.member.dispose() }
          }
          const asked = ground?.ask(), before = looked.get(family), make = () => made(family, habitat)
          const making = keep ? keep.makeSteps(family.id, make) : finished(make())
          // Nobody is to see the world without them.
          one = { family, asked, beside, member: gone ? drain(making) : yield* making }
          if (first) asked?.add(first)
          if (before) asked?.add(before)
          if (gone) {
            swap(gone, one)
            keepWays([one], ctx.data)
          }
        }
        mounted.set(family, one)
        mountedById.set(family.id, one)
        if (family.id === 'alpine-elk') elk = one.member as CastHandle['elk']
        if (family.id === 'alpine-valley-fauna') alpine = one.member as WorldFaunaHandle
        if (family.id === 'glacial-residents') world = besideResidents(world, glacial = one.member as GlacialResidentsHandle)
      } catch (error) {
        console.error(`[cast] ${family.id} failed to mount`, error)
        one?.member.dispose()
        if (gone && !away.has(gone)) gone.member.dispose()
        for (const lost of [one, gone]) if (lost) swap(lost)
      }
    }
    whole = true
  } finally {
    if (!whole && !reshape) for (const { member } of [...mounted.values()].reverse()) member.dispose()
  }
  ground?.settle()
  const living = suited.flatMap(family => mounted.get(family) ?? []), ids = living.map(one => one.family.id)
  if (!living.length) return undefined
  keepWays(living, ctx.data)
  // The next reshape puts others in the place of some of them, so each is looked up when it is asked for.
  const member = <T>(id: string) => living.find(one => one.family.id === id)?.member as T | undefined
  return {
    ids, arrival, living,
    get alpine() { return member<WorldFaunaHandle>('alpine-valley-fauna') },
    get elk() { return member<NonNullable<CastHandle['elk']>>('alpine-elk') },
    get glacial() { return member<GlacialResidentsHandle>('glacial-residents') },
    get goats() { return member<MountainGoatsHandle>('alpine-goats') },
    get forest() { return member<NonNullable<CastHandle['forest']>>('alpine-bigfoot') },
    update(seconds) { for (let i = 0; i < living.length; i++) living[i].member.update(seconds) },
    dispose() { for (let i = living.length - 1; i >= 0; i--) living[i].member.dispose() },
    whereabouts(animal, t) {
      for (const { member } of living) {
        const at = member.whereabouts?.(animal, t)
        if (at) return at
      }
      return undefined
    },
  }
}
