/**
 * Which parts of what a player built are solid to a vehicle (#542, src/build/builtSolid.ts),
 * asked of the real colliders.
 *
 * The bug this catches: a guest who joins a room parked inside the host's hangar, under a terrace
 * or on a pad being moved out of it (the game moving a player who is somewhere a vehicle can be),
 * and a guest whose saved spot is now inside a wall, a column, a tower or a foundation being left
 * there, wedged in geometry with no way out.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initPhysics, createWorld, type RAPIER } from '../../src/core/physics'
import { builtSolidAt } from '../../src/build/builtSolid'
import { PlacementCache, STOREY, type BuildPiece, type BuildSave } from '../../src/build/playerBase'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, spaceBaseStructure } from '../../src/world/architecture/meshBuilder'

beforeAll(initPhysics)

/** A buggy's: its body centre rides this far above what its wheels stand on. */
const REST = 0.69
const ground = () => 0
const piece = (id: number, k: string, x: number, y: number, z: number, g: 0 | 1 = 1): BuildPiece => ({ id, k, x, y, z, r: 0, s: 1, g })
const save = (...pieces: BuildPiece[]): BuildSave => ({ v: 1, n: pieces.length + 1, pieces })

/** The colliders the game makes for these pieces on flat ground at 0, as SpaceBaseSystem attaches them. */
function built(...pieces: BuildPiece[]): RAPIER.Collider[] {
  const world = createWorld(-9.81)
  return new PlacementCache().placements(save(...pieces), { look: 0, ground }).flatMap(p => {
    const geometry = buildSpaceBaseGeometry(p.plan!, 1, true, () => -p.y)
    return spaceBaseStructure(attachSpaceBaseCollider(world, geometry, { x: p.x, y: p.y, z: p.z }, p.yaw))
  })
}
/** A vehicle standing on a floor at height `floor`. */
const on = (colliders: RAPIER.Collider[], x: number, floor: number, z: number) => builtSolidAt(colliders, x, floor + REST, z, REST)

describe('what is solid in what a player built', () => {
  it('a hangar: its hall and its roof are places to be, its wall is not', () => {
    const hangar = built(piece(1, 'hangar', 0, 0, 0))
    expect(on(hangar, 0, 0.35, 0), 'middle of the hall').toBe(false)
    expect(on(hangar, 5, 0.35, 8), 'off to one side of the hall').toBe(false)
    expect(on(hangar, 0, STOREY, 0), 'on the roof terrace').toBe(false)
    expect(on(hangar, 11.6, 0.35, 0), 'in the side wall').toBe(true)
    expect(on(hangar, 200, 0, 0), 'far away').toBe(false)
  })

  it('a dome: inside it is a place to be', () => {
    expect(on(built(piece(1, 'dome', 0, 0, 0)), 0, 0.35, 0)).toBe(false)
  })

  it('a terrace: the ground under it and its deck are places to be, its column is not', () => {
    const terrace = built(piece(1, 'terrace', 0, 0, 0))
    expect(on(terrace, 0, 0, 0), 'under the deck').toBe(false)
    expect(on(terrace, 0, STOREY, 0), 'on the deck').toBe(false)
    // Five columns on a circle of 0.72 of the 13 m radius, the first at 36 degrees.
    const a = Math.PI / 5, r = 13 * 0.72
    expect(on(terrace, Math.cos(a) * r, 0, Math.sin(a) * r), 'in a column').toBe(true)
  })

  it('a pad on a foundation: on it is a place to be, the ground it buried is not', () => {
    // A pad 10 m above the ground it stands on: its foundation skirt closes in that ground.
    const pad = built(piece(1, 'pad', 0, 10, 0))
    expect(on(pad, 2, 10.25, 2), 'on the pad').toBe(false)
    expect(on(pad, 2, 0, 2), 'on the old ground under its floor').toBe(true)
    expect(on(pad, 200, 0, 0), 'on the ground beyond the skirt').toBe(false)
  })

  it('a spire on a plaza: the plaza is a place to be, the inside of the spire is not', () => {
    const court = built(piece(1, 'plaza', 0, 0, 0), piece(2, 'spire', 0, 0.25, 0, 0))
    expect(on(court, 15, 0.25, 0), 'on the plaza').toBe(false)
    expect(on(court, 0.6, 0.25, 0.3), 'inside the spire').toBe(true)
  })
})
