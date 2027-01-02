/**
 * Everybody in a world somebody builds in meets the same animals (#542).
 *
 * The bug this catches: a family planned round a house by whoever arrives after it stands, and left on its old round for
 * those who saw it go up, or the other way about when the house is taken away. Two friends side by side then watch the
 * same fox in two places. So for each family one house goes up on its round and one at the rim of it: either the world is
 * made again for the house (`makesRoom`), or it changes nothing for somebody who arrives later. The same goes for
 * taking it away, for a cast that has lived through every house before.
 */
import * as THREE from 'three/webgpu'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapCoord } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { drain, type SliceStep } from '../../src/core/sliced'
import { CAST, createCast, reshapeCastSteps, type CastHandle, type CastMember } from '../../src/world/creatures/cast'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import type { FlightPlan } from '../../src/world/creatures/flight/plan'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { fireBaseGround, fireLaid, fireSites, FIRE_BANK_MARGIN } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { forestOccupancy, TREE_STRIDE } from '../../src/world/terrain/forest'
import type { TerrainData } from '../../src/world/terrain/generate'
import { NotingSampler, changedGround, movedThings } from '../../src/world/terrain/groundTiles'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { builtOn, makesRoom } from '../../src/world/terrain/madeGround'
import { mireLaid, mirePlants } from '../../src/world/terrain/mireFlora/planting'
import { treeInsideKeepOut, type KeepOut } from '../../src/world/terrain/scatter'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { openGround, shapeOpenGround } from './homeGround'
import { sharedTerrain } from '../world/sharedTerrain'
import { visitorGround } from '../world/visitorGround'

const NOON = 1_800_000_000
afterEach(() => setDayClock(() => Date.now() / 1000))

const planetCache = new Map<string, ReturnType<typeof buildPlanet>>()
async function buildPlanet(planet: string, seed: number) {
  setDayClock(() => NOON)
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const base = sharedTerrain(seed, currentTerrainSettings())
  const plain = await visitorGround(), sea = worldLavaAltitude.value, leads = new LeadKeeper()
  leads.sync(plain, 1, planet === 'ice')
  /** Every version of it holds the same made one, as in the game. */
  const shaped = (piece: KeepOut, made: TerrainData) => {
    const data = shapeOpenGround(base, { scatterKeepOut: [piece] }, made)
    finishRift(data, sea)
    return data
  }
  // Mars gives up its canyon landing once somebody has built there. Who was there before still holds the made world with the
  // landing. Who arrives now is sent one that never had it.
  const neverLanded = plain.riftStart && openGround(structuredClone(base)), arrivals = new Map<TerrainData, TerrainData>()
  const withPiece = (piece: KeepOut): TerrainData => {
    const data = shaped(piece, plain)
    if (neverLanded) arrivals.set(data, shaped(piece, neverLanded))
    return data
  }
  const water = (x: number, z: number, of: TerrainData) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea)
  const plantsOf = (sampler: NotingSampler): Partial<WorldFaunaContext> => {
    const { liquid, banks } = fireBaseGround(sampler)
    if (planet === 'volcanic') {
      const asMade = { plants: fireLaid(sampler).map(fireFootprint) }
      return { plants: sampler.data.made ? fireSites(sampler, liquid, banks, FIRE_BANK_MARGIN).map(fireFootprint) : asMade.plants, asMade }
    }
    if (planet !== 'swamp') return {}
    return { grove: { waterAt: water, grottos: [], ...mirePlants(sampler, water, []) }, asMade: { grove: { waterAt: water, grottos: [], ...mireLaid(sampler, water, []) } } }
  }
  const context = (sampler: NotingSampler, scene: THREE.Scene): WorldFaunaContext => {
    const { data } = sampler, forest = forestOccupancy(data)
    const solids = (free: (x: number, z: number, r: number) => boolean) => {
      const clear = (x: number, z: number, r: number) => { sampler.note(x, z, r); return !forest.overlaps(x, z, r) && free(x, z, r) }
      return { clear, open: clear, bare: clear }
    }
    return {
      data, sampler, leads: leads.plan,
      // Before the first view: the bodies wait, and a plan is all that is asked for here.
      game: { scene, camera: new THREE.PerspectiveCamera(), isPaused: false, worldInView: false, add() {}, remove() {} } as unknown as Game,
      liquidHeightAt: (x, z) => { sampler.note(x, z); return water(x, z, data) },
      ...solids((x, z, r) => !builtOn(data, x, z, r)), ...(data.built?.length && { unbuilt: solids(() => true) }),
      ...plantsOf(sampler),
    } as WorldFaunaContext
  }
  const built = { plain, withPiece, arrivals, context, first: undefined as Map<string, unknown> | undefined }
  return built
}

/** A planet, and its animals as somebody meets them who is there (`ground` follows the world) or who arrives now (a ground of their own). */
async function planetOf(planet: string, seed: number) {
  const key = `${planet}:${seed}`
  let entry = await planetCache.get(key)
  if (!entry) {
    const building = buildPlanet(planet, seed)
    planetCache.set(key, building)
    entry = await building
  } else {
    setDayClock(() => NOON)
    applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
    snapSeaLevel()
  }
  return entry
}

type World = Awaited<ReturnType<typeof buildPlanet>>

/** What each family does for somebody who arrives in this world now. */
function arrive({ context, arrivals }: World, standing: TerrainData) {
  const data = arrivals.get(standing) ?? standing
  const cast = createCast(context(new NotingSampler(data), new THREE.Scene()))!, theirs = rounds(cast)
  cast.dispose()
  return theirs
}

/** Somebody who is there while others build. */
function watcher({ plain, context }: World) {
  const plants = (ctx: WorldFaunaContext) => (ctx.grove?.plants?.map(p => [p.x, p.y, p.z, p.scale]) ?? ctx.plants?.map(p => [p.x, p.reach, p.z, p.trunkRadius]) ?? []).flat()
  const scene = new THREE.Scene(), keep = new Keepsakes(), ground = new NotingSampler(plain)
  /** The world all of them were last asked about. */
  let whole = context(ground, scene), cast = createCast(whole, undefined, keep)!
  return {
    get cast() { return cast },
    get data() { return ground.data },
    /** The world is made again as it now stands, as ProceduralTerrain does it. Closed early, somebody built again before it was done. */
    *steps(next: TerrainData): Generator<SliceStep, void> {
      const moved = changedGround(whole.data, next)!, before = whole
      ground.data = next
      const now = context(ground, scene)
      moved.add(movedThings(before.data.trees, next.trees, TREE_STRIDE, next.size)).add(movedThings(plants(before), plants(now), 4, next.size))
      cast = (yield* reshapeCastSteps(cast, now, asked => !moved.meets(asked), keep))!
      whole = now
    },
  }
}

/** Two families look for their home in play, or when somebody asks after them. */
const SEEKERS = ['bigfoot', 'booby']
/** What each family does. */
const rounds = (cast: CastHandle) => {
  for (const animal of SEEKERS) cast.whereabouts(animal, NOON)
  return new Map(cast.living.map(({ family, member }) => [family.id, member.round()]))
}

/** The first place two rounds differ, or undefined. A function both have says nothing of what an animal does. */
function differs(a: unknown, b: unknown, at = ''): string | undefined {
  if (Object.is(a, b) || a === b || (typeof a === 'function' && typeof b === 'function')) return undefined
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return `${at}: ${String(a)}, not ${String(b)}`
  if (a instanceof Map || a instanceof Set) return b instanceof Map || b instanceof Set ? differs([...a], [...b], at) : `${at}: another kind`
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const found = differs((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${at}.${key}`)
    if (found) return found
  }
  return undefined
}
const strangers = (there: CastHandle, arriving: Map<string, unknown>) => {
  const mine = rounds(there)
  return [...new Set([...mine.keys(), ...arriving.keys()])].flatMap(id => {
    const how = !mine.has(id) || !arriving.has(id) ? 'is there for one of them only' : differs(mine.get(id), arriving.get(id))
    return how ? [`${id}${how}`] : []
  })
}

type Spot = { x: number; z: number }
/** Every place a round names, however deep: a home, a stop, each step of a path. */
function placesIn(round: unknown, out: Spot[] = [], seen = new Set<unknown>()): Spot[] {
  if (typeof round !== 'object' || !round || seen.has(round)) return out
  seen.add(round)
  if (ArrayBuffer.isView(round)) return out
  const { x, z } = round as { x?: unknown; z?: unknown }
  if (typeof x === 'number' && typeof z === 'number' && Number.isFinite(x + z)) out.push({ x, z })
  // The ground of a home (home.ts `Grounds`): x, z and how far it reaches.
  else if (Array.isArray(round) && round.length === 3 && round.every(n => typeof n === 'number' && Number.isFinite(n))) out.push({ x: round[0], z: round[1] })
  else if (ArrayBuffer.isView(x) && ArrayBuffer.isView(z)) {
    const xs = x as unknown as ArrayLike<number>, zs = z as unknown as ArrayLike<number>
    for (let i = 0; i < xs.length; i += 8) out.push({ x: xs[i], z: zs[i] })
  }
  for (const value of round instanceof Map ? round.values() : Object.values(round)) placesIn(value, out, seen)
  return out
}

/** A house in the middle of a round, and one that stands a stride outside the place farthest from there. */
function houses(places: Spot[], size: number): [string, KeepOut][] {
  const r = 7, mid = places[places.length >> 1], reach = (p: Spot) => Math.hypot(wrapCoord(p.x - mid.x, size), wrapCoord(p.z - mid.z, size))
  const far = places.reduce((a, b) => reach(b) > reach(a) ? b : a), d = reach(far), out = d ? 1 + (r + 2) / d : 1
  const at = (x: number, z: number): KeepOut => ({ x: wrapCoord(x, size), z: wrapCoord(z, size), x2: wrapCoord(x, size), z2: wrapCoord(z, size), r })
  return [['on it', at(mid.x, mid.z)], ['at its rim', at(mid.x + wrapCoord(far.x - mid.x, size) * out, mid.z + wrapCoord(far.z - mid.z, size) * out)]]
}

/** The public planets. No family lives on Kalraith or the Moon. */
const WORLDS = [['alpine', 373048], ['ice', 526290], ['volcanic', 982014], ['desert', 558900], ['badlands', 45190], ['swamp', 562949], ['archipelago', 8526], ['ares', 102488]] as const
const met = new Set<string>()

describe('a house among the animals', () => {
  it.each(WORLDS)('gives everybody the same animals on %s %i, once it stands and once it is gone', async (planet, seed) => {
    const world = await planetOf(planet, seed), { plain, withPiece } = world, me = watcher(world), first = (world.first ??= arrive(world, plain)), wrong: string[] = []
    expect(strangers(me.cast, first), 'before anything is built').toEqual([])
    for (const [id, round] of first) {
      // Some name the ledge or the line they go by, and not the places on it: then it is the ground they walk.
      // A bird's way through the air is over every house: what counts for the eagles is where they sit.
      const named = placesIn(id === 'alpine-sky' ? (round as FlightPlan).perches : round), { member } = me.cast.living.find(one => one.family.id === id)!
      const places = named.length ? named : [...(member.ways?.() ?? member.grounds?.() ?? [])]
      if (!places.length) continue
      met.add(id)
      for (const [where, piece] of houses(places, plain.size)) {
        const say = (when: string) => (who: string) => `a house ${where} of ${id}, ${when}: ${who}`
        const built = withPiece(piece), theirs = arrive(world, built)
        // Nothing asked: those who are there go on as they were. The next stroke anywhere makes the world again with the house in it.
        const asks = () => treeInsideKeepOut(me.data, piece) || makesRoom(me.data, piece)
        if (!asks()) wrong.push(...strangers(me.cast, theirs).map(say('unasked')))
        drain(me.steps(built))
        wrong.push(...strangers(me.cast, theirs).map(say('standing')))
        if (!asks()) wrong.push(...strangers(me.cast, first).map(say('gone, unasked')))
        drain(me.steps(plain))
        wrong.push(...strangers(me.cast, first).map(say('gone')))
      }
    }
    me.cast.dispose()
    expect(wrong).toEqual([])
  }, 240_000)

  it.each(WORLDS)('leaves nobody away while they plan again, and begins afresh for the next house, on %s %i', async (planet, seed) => {
    const world = await planetOf(planet, seed), { plain, withPiece } = world, me = watcher(world), gone = new Set<CastMember>(), seen = new Set<CastMember>()
    const ids = me.cast.living.map(one => one.family.id)
    /** Each of them is on show at every step, and none that was taken away. */
    const look = () => {
      expect(me.cast.living.map(one => one.family.id)).toEqual(ids)
      expect(me.cast.living.filter(one => gone.has(one.member)).map(one => one.family.id), 'taken away with nobody in their place').toEqual([])
      for (const { member } of me.cast.living) if (!seen.has(member)) {
        const { dispose } = member
        seen.add(member)
        // The manatees are kept whole for their next making (keepsakes.ts): put away, they are as they were, and the same ones come back.
        if (!Object.getOwnPropertyDescriptor(member, 'dispose')?.enumerable) continue
        member.dispose = () => { gone.add(member); dispose.call(member) }
      }
    }
    const reshape = (next: TerrainData, until = Infinity) => {
      const steps = me.steps(next)
      let n = 0
      look()
      for (; n < until && !steps.next().done; n++) look()
      steps.return()
      look()
      return n
    }
    // On those who are made again if there are any, and on the last of the others.
    const places = [...rounds(me.cast)].flatMap(([id, round]) => {
      const spots = placesIn(id === 'alpine-sky' ? (round as FlightPlan).perches : round), { member } = me.cast.living.find(one => one.family.id === id)!
      return spots.length ? [{ again: !member.reseat, spots }] : []
    }).sort((a, b) => Number(b.again) - Number(a.again))
    if (!places.length) return
    const [one, other] = [places[0], places[places.length - 1]].map(({ spots }, i) => withPiece(houses(spots, plain.size)[i][1]))
    const steps = reshape(one)
    expect(strangers(me.cast, arrive(world, one)), 'the first house').toEqual([])
    for (const share of [.25, .6]) {
      reshape(plain, Math.floor(steps * share))
      reshape(other)
      expect(strangers(me.cast, arrive(world, other)), `another house, ${share} of the way back`).toEqual([])
      reshape(one)
    }
    reshape(plain)
    expect(strangers(me.cast, world.first ?? arrive(world, plain)), 'all of them gone').toEqual([])
    me.cast.dispose()
  }, 240_000)

  // The gardeners of the marsh work in a grove that only the drawn world has; their home is asked about in gardeners-stay-home.test.ts.
  afterAll(() => { expect(CAST.map(family => family.id).filter(id => !met.has(id)), 'families nobody met').toEqual(['waft']) })
})
