/**
 * A house on the one place a family lives asks for the world by itself (#542, #863).
 *
 * The bug this catches: a player builds on the walruses' bank or on the goats' ledge, nothing else stands near enough to be in the
 * way, so nobody is asked and the herd lies on in the walls, while a friend who joins later finds it on another bank. Both families
 * choose from a list of homes, best first, so the same goes for the bank they are about to return to, and for taking a house away.
 */
import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { BIGFOOT_CAST } from '../../src/world/creatures/bigfootAlpine'
import { createCast, reshapeCast, type CastFamily, type CastHandle, type CastMember } from '../../src/world/creatures/cast'
import { activeIceFauna, ICE_FAMILY } from '../../src/world/creatures/iceFauna'
import { WALRUS_ROOM } from '../../src/world/creatures/iceFauna/walrus/site'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { MOUNTAIN_GOATS_CAST } from '../../src/world/creatures/worldFauna/goats'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { changedGround, NotingSampler } from '../../src/world/terrain/groundTiles'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { builtOn, makesRoom } from '../../src/world/terrain/madeGround'
import { pieceGap, treeInsideKeepOut, type KeepOut } from '../../src/world/terrain/scatter'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { openGround } from './homeGround'

const house = ({ x, z }: { x: number; z: number }): KeepOut => ({ x, z, x2: x, z2: z, r: 7 })

/** A family in a world of its own, one of whose players builds. `standing`: what stood in it when they came. */
function watching(planet: string, seed: number, family: CastFamily, frozen: boolean, standing: readonly KeepOut[] = []) {
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const settings = currentTerrainSettings(), made = openGround(generateTerrain(seed, settings)), keeper = new LeadKeeper()
  keeper.sync(made, 1, frozen)
  const world = (pieces: readonly KeepOut[]): TerrainData => {
    if (!pieces.length) return made
    const data = openGround(generateTerrain(seed, settings, { scatterKeepOut: [...pieces] }))
    data.made = made
    return data
  }
  const leads = keeper.plan, ground = new NotingSampler(world(standing)), scene = new THREE.Scene(), keep = new Keepsakes()
  if (frozen) setSeaLeads(true, (x, z) => leadEdgeAt(leads, x, z), null, leads)
  const context = (sampler: NotingSampler, stage: THREE.Scene): WorldFaunaContext => {
    const { data } = sampler, woods = forestOccupancy(data), { stillWater } = faunaGround(sampler, seaLevel())
    const free = (x: number, z: number, r: number) => !woods.overlaps(x, z, r)
    return {
      data, sampler, leads, clear: (x, z, r) => free(x, z, r) && !builtOn(data, x, z, r), ...(data.built?.length && { unbuilt: { clear: free } }),
      game: { scene: stage, camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game,
      ...(frozen ? { liquidHeightAt: (x: number, z: number) => leadEdgeAt(leads, x, z) < 0 ? leads.sea : -Infinity } : { stillWater, liquidHeightAt: stillWater }),
    } as WorldFaunaContext
  }
  let cast = createCast(context(ground, scene), [family], keep)!
  return {
    made, size: made.size, here: () => context(ground, scene),
    get member() { return cast.living[0].member },
    get cast() { return cast },
    /** Put one up or take it away. Only a family can have asked for the world: no tree stands in any of these. */
    change(piece: KeepOut, pieces: readonly KeepOut[], what: string) {
      expect(treeInsideKeepOut(ground.data, piece), `${what}: a tree in the way as well`).toBe(false)
      expect(makesRoom(ground.data, piece), `${what}: nobody asks for the world`).toBe(true)
      const next = world(pieces), moved = changedGround(ground.data, next)!
      ground.data = next
      cast = reshapeCast(cast, context(ground, scene), asked => !moved.meets(asked), keep)!
    },
    /** What somebody meets who joins now. */
    joining<T>(see: (member: CastMember, cast: CastHandle) => T): T {
      const theirs = createCast(context(new NotingSampler(ground.data), new THREE.Scene()), [family])!
      try { return see(theirs.living[0].member, theirs) } finally { theirs.dispose() }
    },
    close() { cast.dispose(); keep.dispose(); if (frozen) setSeaLeads(false, () => Infinity, null) },
  }
}

it('gives the walruses another bank for a house on theirs, and another again before they are back', () => {
  const w = watching('ice', 526290, ICE_FAMILY, true), NOON = 1_800_000_000
  // Theirs from here on: somebody who joins and leaves takes the name of the active one along.
  const ice = activeIceFauna()!
  const bankOf = (member: CastMember) => (member.round() as { walruses?: number[] }).walruses
  try {
    const first = bankOf(w.member)!, a = house({ x: first[0], z: first[1] })
    expect(first, 'the public herd').toBeTruthy()

    w.change(a, [a], 'a house on the bank')
    const second = bankOf(w.member)!
    expect(second, 'another bank').toBeTruthy()
    expect(pieceGap(a, second[0], second[1], w.size), 'clear of the house').toBeGreaterThanOrEqual(a.r + WALRUS_ROOM)
    expect(ice.walrusHome(), 'not there yet').toBeNull()
    expect(w.joining(bankOf), 'somebody who joins now').toEqual(second)

    // The herd is still on its way: nobody lies there, and the bank is theirs all the same.
    const b = house({ x: second[0], z: second[1] })
    w.change(b, [a, b], 'a house on the bank they wait for')
    const third = bankOf(w.member)
    if (third) for (const piece of [a, b]) expect(pieceGap(piece, third[0], third[1], w.size)).toBeGreaterThanOrEqual(piece.r + WALRUS_ROOM)
    expect(w.joining(bankOf), 'somebody who joins then').toEqual(third)
    w.cast.update(1)
    if (third) expect(w.cast.whereabouts('walrus', NOON), 'the herd is back').toBeTruthy()

    w.change(b, [a], 'the second house gone')
    expect(bankOf(w.member)).toEqual(second)
    expect(w.joining(bankOf)).toEqual(second)
    w.change(a, [], 'both gone')
    expect(bankOf(w.member)).toEqual(first)
    expect(w.joining(bankOf)).toEqual(first)
    w.cast.update(2)
    expect(ice.walrusHome(), 'home again').toMatchObject({ x: first[0], z: first[1] })
  } finally { w.close() }
}, 120_000)

it('clears the goats off a ledge somebody builds on, and brings them back when the house goes', () => {
  const w = watching('alpine', 373048, MOUNTAIN_GOATS_CAST, false)
  const goats = () => w.cast.goats!.bands()
  try {
    const before = goats(), round = w.member.round()
    expect(before.homes.length, 'bands on their ledges').toBeGreaterThan(0)
    const { stops } = before.plan.groups[0]
    // The first of their stops with no tree by it, so that the house alone does the asking.
    const ledge = stops.map(house).find(piece => !treeInsideKeepOut(w.made, piece)) ?? house(stops[0])

    w.change(ledge, [ledge], 'a house on the ledge')
    expect(goats().homes, 'the band that lived there').not.toContain(before.homes[0])
    for (const { stops } of goats().plan.groups) for (const { x, z } of stops) expect(pieceGap(ledge, x, z, w.size)).toBeGreaterThan(ledge.r)
    expect(w.joining((_, cast) => cast.goats!.bands().homes), 'somebody who joins now').toEqual(goats().homes)
    expect(w.joining(member => member.round())).toEqual(w.member.round())

    w.change(ledge, [], 'the house gone')
    w.cast.update(1)
    expect(goats().homes).toEqual(before.homes)
    expect(w.member.round()).toEqual(round)
    expect(w.joining(member => member.round())).toEqual(round)
  } finally { w.close() }
}, 120_000)

// The bug this catches: the glass birds stay away from a visitor who came while a house stood on their only bank, and never come back
// for them when it goes, though everybody else sees them land.
it('asks for the world when a house goes that had left a family nowhere to live, for somebody who came while it stood', () => {
  const at = { x: 40, z: 60 }, there = house(at)
  const shy: CastFamily = {
    id: 'shy', matches: () => true,
    create: ({ clear, sampler }) => {
      sampler.heightAt(at.x, at.z)
      return clear!(at.x, at.z, 3) ? { update() {}, dispose() {}, ways: () => [{ ...at, radius: 3 }], round: () => at }
        : { update() {}, dispose() {}, displaced: true, round: () => undefined }
    },
  }
  const w = watching('moon', 594610, shy, false, [there])
  try {
    expect(w.member.round(), 'nowhere to live').toBeUndefined()
    w.change(there, [], 'the house gone')
    expect(w.member.round(), 'home again').toEqual(at)
  } finally { w.close() }
}, 60_000)

// The bug this catches: a neighbour moves next door, and the whole search for Bigfoot's walk runs in the one frame that seats the others.
it('has Bigfoot look for his walk again in play when a neighbour has moved, and not at once', () => {
  const w = watching('alpine', 373048, BIGFOOT_CAST, false), NOON = 1_800_000_000
  try {
    expect(w.cast.whereabouts('bigfoot', NOON), 'he lives there').toBeTruthy()
    const before = w.member.round()
    w.member.reseat!({ ...w.here(), beside: [{ x: 1, z: 2, radius: 3 }] })
    expect(w.member.round(), 'he has not looked yet').toBeUndefined()
    // The neighbour is nowhere near him, so it is the same walk.
    expect(w.cast.whereabouts('bigfoot', NOON)).toBeTruthy()
    expect(w.member.round()).toEqual(before)
  } finally { w.close() }
}, 120_000)
