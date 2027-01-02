/**
 * The animals of Alpine and Glacial go round what a player builds (#542).
 *
 * The bug this catches: a plaza set down on open snow was in no plant's way, so the world was not made again for it,
 * and the Yeti family, the penguins and the deer went on walking their old rounds in through one wall and out
 * through the other.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapCoord } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { createCast, type CastHandle } from '../../src/world/creatures/cast'
import { SEAT, type FlightPlan } from '../../src/world/creatures/flight/plan'
import { GLACIAL_RESIDENTS_RECIPE } from '../../src/world/creatures/glacialFauna'
import { CAMP } from '../../src/world/creatures/glacialFauna/residents'
import { buildGrid, legOn, prepareReturns, sideTrip, type CreatureGroup } from '../../src/world/creatures/plan'
import { drain } from '../../src/core/sliced'
import { crossesWay, pathWays, piecesChanged, type Way } from '../../src/world/creatures/ways'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sharedTerrain } from '../world/sharedTerrain'
import { NotingSampler, sameValue } from '../../src/world/terrain/groundTiles'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { builtOn, makesRoom } from '../../src/world/terrain/madeGround'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { setScatterKeepOutSource, type KeepOut } from '../../src/world/terrain/scatter'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { openGround } from './homeGround'

const NOON = 1_800_000_000
afterEach(() => setDayClock(() => Date.now() / 1000))

/** A world with `pieces` built in it, and the animals somebody who arrives now meets there. `residents`: the Yetis and bears alone, who
 * plan as if nothing were built first (ways.ts), with the ground they ask about noted as in the game or not. */
function world(planet: string, seed: number, made?: TerrainData, pieces: KeepOut[] = [], residents?: 'noted' | 'unnoted'): { data: TerrainData; cast: CastHandle } {
  setDayClock(() => NOON)
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const data = pieces.length
    ? generateTerrain(seed, currentTerrainSettings(), { scatterKeepOut: pieces })
    : structuredClone(sharedTerrain(seed, currentTerrainSettings()))
  openGround(data)
  if (made) data.made = made
  const sampler = residents === 'noted' ? new NotingSampler(data) : new HeightSampler(data), forest = forestOccupancy(data), leads = new LeadKeeper(), sea = worldLavaAltitude.value
  leads.sync(data, 1, planet === 'ice')
  const context = {
    data, sampler, leads: leads.plan, game: { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game,
    clear: (x, z, r) => !forest.overlaps(x, z, r) && !builtOn(data, x, z, r),
    ...(residents && { unbuilt: { clear: (x: number, z: number, r: number) => !forest.overlaps(x, z, r) } }),
    liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, wrapCoord(x, data.size), wrapCoord(z, data.size), sea),
  } as WorldFaunaContext
  return { data, cast: createCast(context, residents && [GLACIAL_RESIDENTS_RECIPE])! }
}

const pieceAt = ({ x, z }: Way, size: number, r: number): KeepOut => ({ x: wrapCoord(x, size), z: wrapCoord(z, size), x2: wrapCoord(x, size), z2: wrapCoord(z, size), r })
const walkers = (cast: CastHandle) => cast.living.flatMap(({ family: { id }, member }) => {
  // The eagles' ways are every seat they ever had, since one comes back once the house on it is gone. These are the seats they use.
  const ways = id === 'alpine-sky' ? (member.round() as FlightPlan).perches.map(({ x, z }) => ({ x, z, radius: SEAT })) : member.ways?.()
  return ways ? [{ id, ways: [...ways] }] : []
})

it.each([['alpine', 6], ['ice', 6]] as const)('goes round a plaza on every family\'s way on %s', (planet, seed) => {
  const { data, cast } = world(planet, seed), { size } = data, families = walkers(cast)
  expect(families.length, 'families that walk').toBeGreaterThan(planet === 'ice' ? 1 : 0)
  // Early on their round and late on it.
  const plazas = families.flatMap(({ id, ways }) => [.15, .7].map(share => {
    // The eagles land on tops and on nothing else. The others walk.
    expect(ways.length, id).toBeGreaterThan(id === 'alpine-sky' ? 0 : 100)
    const piece = pieceAt(ways[Math.floor(ways.length * share)], size, 7)
    return { piece, where: `${id}, a plaza at ${piece.x.toFixed(0)}, ${piece.z.toFixed(0)}` }
  }))
  // Asked of them all while the first animals live there: whoever plans round a plaza answers for the ways they walk from then on.
  for (const { piece, where } of plazas) expect(makesRoom(data, piece), where).toBe(true)
  for (const { piece, where } of plazas) {
    const next = world(planet, seed, data, [piece]).cast
    // A path is drawn smoothly between places that were looked at, so its side may come a little nearer than they do.
    for (const now of walkers(next)) expect(crossesWay({ ...piece, r: piece.r - .5 }, now.ways, size), `${now.id} walks through it: ${where}`).toBe(false)
    expect(walkers(next).map(now => now.id), where).toEqual(families.map(f => f.id))
    next.dispose()
  }
  cast.dispose()
}, 120_000)

// The bug this catches: a walk kept from the search before the house counted, though the house reaches it. Whoever is there and whoever
// joins would both keep it, so comparing the two (animals-same-for-all.test.ts) shows nothing.
it('finds the same walks for the Yetis and bears whether it keeps those no house comes near or looks for every one afresh', () => {
  const { data, cast } = world('ice', 6), ways = [...cast.glacial!.ways!()]
  cast.dispose()
  // On the Yetis' round, and on the bears', whose ways are named after theirs.
  for (const share of [.1, .5, .9]) {
    const piece = pieceAt(ways[Math.floor(ways.length * share)], data.size, 7), where = `a house at ${piece.x.toFixed(0)}, ${piece.z.toFixed(0)}`
    const [kept, afresh] = (['noted', 'unnoted'] as const).map(how => {
      const { cast } = world('ice', 6, data, [piece], how), { member } = cast.living[0], round = member.round()
      expect(member.displaced, where).toBe(true)
      cast.dispose()
      return round
    })
    expect(sameValue(kept, afresh), where).toBe(true)
  }
}, 120_000)

// The bug this catches: three Yetis on their way to the cave hall walked straight through a house in front of it. Their walk there is
// no round, and asked about water a player poured and never about what they built. A house over the hall stands on its roof.
it('goes round a house on the way to the cave hall, or stays in it where there is no way round', () => {
  const { data, cast } = world('ice', 526290), { size } = data, { gathering, hall } = cast.glacial!.plans, { trip, access } = hall!
  // Where they walk in the open, clear of the door. A house at the camp moves the camp, and is another matter.
  const open = [...pathWays(trip.lanes[0].path, 0)].filter(({ x, z }) => !access.inside(x, z)
    && Math.hypot(x - access.sill.x, z - access.sill.z) > 9 && Math.hypot(x - gathering!.hearth.x, z - gathering!.hearth.z) > CAMP + 5)
  cast.dispose()
  expect(open.length, 'steps in the open').toBeGreaterThan(5)
  for (const share of [.1, .5, .9]) {
    const piece = pieceAt(open[Math.floor(open.length * share)], size, 4), where = `a house at ${piece.x.toFixed(0)}, ${piece.z.toFixed(0)}`
    const { cast: next } = world('ice', 526290, data, [piece], 'noted'), { hall } = next.glacial!.plans
    expect(next.living[0].member.displaced, where).toBe(true)
    expect(crossesWay({ ...piece, r: piece.r - .5 }, next.glacial!.ways!(), size), `somebody walks through ${where}`).toBe(false)
    expect(hall && (hall.trip.blocked || hall.trip.lanes.length === trip.lanes.length), `nobody visits the hall for ${where}`).toBe(true)
    next.dispose()
  }
}, 120_000)

it('walks round a house on its way to somebody, though no round of theirs passes it', () => {
  const { data, cast } = world('alpine', 6), { size } = data, stand = (pieces: KeepOut[]) => { setScatterKeepOutSource(() => pieces); piecesChanged(size) }
  let straight = 0, round = 0
  try {
    for (const group of [...cast.alpine!.creatures.groups, ...cast.alpine!.smallCreatures.groups, ...cast.elk!.valley.plan.groups]) {
      const [a, b] = group.stops, { spec } = group.members[0]
      if (!a || !b || Math.hypot(a.x - b.x, a.z - b.z) < 8) continue
      const go = () => sideTrip(group, 0, a.x, a.z, 1, 0, b.x, b.z), was = go()
      if (!was) continue
      straight++
      const mid = was.n >> 1, piece = pieceAt({ x: was.x[mid], z: was.z[mid], radius: 0 }, size, 2)
      stand([piece])
      const now = go()
      if (now) {
        round++
        expect(crossesWay({ ...piece, r: piece.r - .3 }, pathWays(now, spec.species.radius * spec.scale), size), `group ${group.id} walks through it`).toBe(false)
      }
      stand([])
      expect(go(), 'the old way once it is gone').toEqual(was)
    }
  } finally { stand([]); setScatterKeepOutSource(null); cast.dispose() }
  expect(straight, 'ways through the place').toBeGreaterThan(1)
  expect(round, 'ways found round it').toBeGreaterThan(0)
}, 60_000)

/**
 * The bug this catches: a stutter whenever Bigfoot steps off his line with a house anywhere in his wood. His ways home are worked
 * out beforehand because there are a dozen to choose from at once; one house, wherever it stood, threw them all away.
 */
it('goes home by the way worked out beforehand, unless a house stands on it', () => {
  const { cast } = world('alpine', 6), deer = cast.alpine!.creatures.groups[0].members[0], size = 2048
  const { walk } = deer.spec.species, { scale } = deer.spec, stand = (pieces: KeepOut[]) => { setScatterKeepOutSource(() => pieces); piecesChanged(size) }
  const meadow = (built: KeepOut[]) => {
    const grid = buildGrid({ seed: 1, water: -100, ground: () => 0, clear: (x: number, z: number, r: number) => !builtOn({ built, size }, x, z, r) } as never, { home: { x: 0, z: 0, radius: 60 }, cell: 1, maxSlope: .4 })
    const group = { id: 0, stops: [], cycle: 100, phase: 0, grid, members: [{ ...deer, legs: [], returns: undefined }] } as unknown as CreatureGroup
    const line = sideTrip(group, 0, -40, 0, 1, 0, 40, 0)!
    group.members[0].legs = [legOn(line, walk, scale, walk.speed, 0)]
    drain(prepareReturns(group, 0))
    return group
  }
  const home = (group: CreatureGroup) => sideTrip(group, 0, 0, 20, 1, 0, 40, 0)
  const far = pieceAt({ x: -30, z: -30, radius: 0 }, size, 6), across = pieceAt({ x: 20, z: 10, radius: 0 }, size, 6)
  try {
    const group = meadow([]), was = home(group)!, field = [...group.members[0].returns!.values()][0]
    expect(was, 'a way home over an open meadow').toBeDefined()
    stand([far])
    expect(home(group), 'a house elsewhere in the wood').toEqual(was)
    // With no way left in what was worked out, whoever finds one has searched the ground for it.
    field.cost.fill(Infinity)
    expect(home(group), 'a search of the whole wood').toBeUndefined()
    stand([across])
    expect(home(meadow([])), 'a house on the way').toBeUndefined()
    // Planned with the house there, the ways worked out go round it.
    const round = home(meadow([across]))!
    expect(round, 'a way round it').toBeDefined()
    expect(crossesWay({ ...across, r: across.r - .5 }, pathWays(round, deer.spec.species.radius * scale), size)).toBe(false)
  } finally { stand([]); setScatterKeepOutSource(null); cast.dispose() }
}, 60_000)

it('finds a home next door for an Alpine animal whose whole home is built over', () => {
  const { data, cast } = world('alpine', 6), { size } = data, small = cast.alpine!.smallCreatures.groups, mine = small.map(g => g.members.some(m => m.legs.length))
  expect(mine.filter(Boolean).length, 'small animals with a round').toBeGreaterThan(1)
  for (const [g, { stops: [home] }] of small.entries()) {
    if (!mine[g]) continue
    const piece = pieceAt({ ...home, radius: 0 }, size, 14), { cast: next } = world('alpine', 6, data, [piece])
    const [{ ways }] = walkers(next)
    expect(crossesWay({ ...piece, r: piece.r - .5 }, ways, size), `somebody stands in the walls over home ${g}`).toBe(false)
    // The beaver, last of them, goes to another bank of its lake, and need not find a walk there.
    if (g < small.length - 1) expect(next.alpine!.smallCreatures.groups[g].members.some(m => m.legs.length), `group ${g} walks`).toBe(true)
    next.dispose()
  }
  cast.dispose()
}, 120_000)
