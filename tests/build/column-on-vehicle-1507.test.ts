/**
 * A deck's columns step aside for the end of a ramp, and step back when the ramp goes (#1507), asked of the base
 * system a player drives into.
 *
 * The bugs this catches: a column that comes back lands on somebody parked where the ramp arrived, and the vehicle is
 * wedged in it or thrown; the change that waited for them never happens, or happens while they are still there; what
 * waits is already solid, so an invisible column stands in the way; a base nobody is near waits as well; and a change
 * of mind while one waits leaves both sets of walls in the world.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { builtSolidAt } from '../../src/build/builtSolid'
import { PlacementCache, STOREY, type BuildPiece } from '../../src/build/playerBase'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { SpaceBaseSystem, type Occupant } from '../../src/world/architecture/SpaceBaseSystem'

/** A buggy's: its body centre rides this far above what its wheels stand on. */
const REST = 0.69
const piece = (id: number, k: string, x: number, y: number, z: number, g: 0 | 1 = 1): BuildPiece => ({ id, k, x, y, z, r: 0, s: 1, g })
const LOW = 0.25, DECK = LOW + STOREY
/** A pad, a deck over it and a deck over that, with a ramp up to the lower deck: a column of the upper one stands where it arrives. */
const TOWER = [piece(1, 'pad', 0, 0, 0), piece(2, 'terrace', 0, LOW, 0, 0), piece(3, 'terrace', 0, DECK, 0, 0)]
const RAMP: BuildPiece = { ...piece(4, 'span', -80, 0, 0), x2: -12.5, y2: DECK, z2: 0, g2: 0 }, TOP = { x: -13 * 0.72, y: DECK + REST, z: 0 }

let world: RAPIER.World, system: SpaceBaseSystem, cache: PlacementCache, vehicles: Occupant[]
const show = (...pieces: BuildPiece[]) => {
  const now = cache.placements({ v: 1, n: 90, pieces }, { look: 0, ground: () => 0 })
  system.setPlayerBases(now, undefined, () => vehicles)
  return now
}
const solid = ({ x, y, z }: { x: number; y: number; z: number }) => builtSolidAt(system.playerColliders(), x, y, z, REST)
/** Whether something moving past the spot meets a column, 2 m over the deck and straight along the ramp. */
const stopped = () => { world.step(); return world.castRay(new RAPIER.Ray({ x: TOP.x - 3, y: DECK + 2, z: 0 }, { x: 1, y: 0, z: 0 }), 6, false) !== null }
const pass = () => { for (let i = 0; i < 12; i++) system.update(1 / 60) }

beforeAll(initPhysics)
beforeEach(() => {
  world = createWorld(-9.81); cache = new PlacementCache(); vehicles = []
  const ground = { data: { size: 4096, spaceBases: [], settings: { look: 0, arrivalCourt: 0 } }, heightAt: () => 0 }
  system = new SpaceBaseSystem(new THREE.Scene(), world, ground as never)
  return () => system.dispose()
})

describe('a change of a base that would put a column on somebody', () => {
  // A bot's height over its wheels is not known here.
  it.each([['a driver', REST], ['a bot', 0]])('waits for %s parked where the ramp arrived, and goes through once they have left', (_, rest) => {
    const before = show(...TOWER, RAMP)
    expect([solid(TOP), stopped()], 'the top of the ramp').toEqual([false, false])
    vehicles = [{ ...TOP, rest }]
    const after = show(...TOWER)
    pass()
    expect([solid(TOP), stopped(), system.waits], 'parked there').toEqual([false, false, true])
    expect(system.built, 'what stands').toEqual(before)
    // On up the deck, out of the column's way.
    vehicles = [{ x: 0, y: DECK + REST, z: 0, rest }]
    pass()
    expect([solid(TOP), stopped(), system.waits], 'driven on').toEqual([true, true, false])
    expect(system.built, 'what stands').toEqual(after)
  })

  it('waits for somebody on a plaza that a bridge now needs a pillar on', () => {
    // The plaza touches the tower's pad, and the bridge leaves the tower's deck: one base. The plaza keeps the pillars off it.
    const plaza = piece(5, 'plaza', 40, 0, 0), bridge = [TOWER[0], TOWER[1], { ...piece(6, 'span', 12.5, DECK, 0, 0), x2: 90, y2: DECK, z2: 0, g2: 0 as const }]
    const line = Array.from({ length: 97 }, (_, i) => ({ x: 16 + i / 2, y: LOW + REST, z: 0 }))
    show(...bridge)
    const pillars = line.filter(solid)
    show(...bridge, plaza)
    const spot = pillars.find(p => !solid(p))
    expect(spot, 'a pillar that ends on nothing of the plaza').toBeDefined()
    vehicles = [{ ...spot!, rest: REST }]
    show(...bridge); pass()
    expect([solid(spot!), system.waits]).toEqual([false, true])
    vehicles = []; pass()
    expect([solid(spot!), system.waits]).toEqual([true, false])
  })

  it('goes through at once with nobody there, for another base, and round somebody who is in a wall already', () => {
    const other = piece(5, 'pad', 400, 0, 0), beside = piece(6, 'pad', 400, 0, 30)
    show(...TOWER, RAMP, other)
    vehicles = [{ x: 0, y: DECK + REST, z: 0, rest: REST }]
    expect(show(...TOWER, other)).toEqual(system.built)
    expect([solid(TOP), system.waits], 'on the deck, clear of it').toEqual([true, false])
    // In the column now, however they came there: nothing gets worse for them, and they cannot hold the builder up.
    vehicles = [{ ...TOP, rest: REST }]
    show(...TOWER, other, beside)
    expect(system.waits).toBe(false)
    show(...TOWER, RAMP, other)
    expect([solid(TOP), system.waits], 'the ramp back').toEqual([false, false])
    // The tower waits for them now. The pad far away does not.
    const now = show(...TOWER, other, beside), pads = now.filter(p => p.x > 200)
    expect(pads.length).toBeGreaterThan(0)
    expect(system.waits).toBe(true)
    for (const p of pads) expect(system.built).toContain(p)
  })

  it('leaves nothing of what waited behind when the builder thinks again', () => {
    show(...TOWER, RAMP)
    const solids = world.colliders.len()
    vehicles = [{ ...TOP, rest: REST }]
    for (let i = 0; i < 3; i++) { show(...TOWER); pass(); expect(system.waits).toBe(true); show(...TOWER, RAMP); pass() }
    expect([world.colliders.len(), system.waits, solid(TOP), stopped()]).toEqual([solids, false, false, false])
    show(...TOWER); show()
    expect([world.colliders.len(), system.waits], 'all of it taken away').toEqual([0, false])
  })
})
