/**
 * Which parts of what a player built are solid to a vehicle (#542, src/build/builtSolid.ts),
 * asked of the real colliders.
 *
 * The bug this catches: a guest who joins a room parked inside the host's hangar, under a terrace
 * or on a pad being moved out of it (the game moving a player who is somewhere a vehicle can be),
 * and a guest whose saved spot is now inside a wall, a column, a tower or a foundation being left
 * there, wedged in geometry with no way out. And a deck stacked on another one hanging in the air, or a column of it
 * standing where a ramp arrives, in front of a door or in a pool. And a dome whose doorways point another way as soon
 * as the piece beside it makes them one base. And a bridge that walls off the valley under it.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initPhysics, createWorld, type RAPIER } from '../../src/core/physics'
import { builtSolidAt } from '../../src/build/builtSolid'
import { PlacementCache, STOREY, type BuildPiece, type BuildSave } from '../../src/build/playerBase'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, solidParts } from '../../src/world/architecture/meshBuilder'

beforeAll(initPhysics)

/** A buggy's: its body centre rides this far above what its wheels stand on. */
const REST = 0.69
const ground = () => 0
const piece = (id: number, k: string, x: number, y: number, z: number, g: 0 | 1 = 1): BuildPiece => ({ id, k, x, y, z, r: 0, s: 1, g })
const save = (...pieces: BuildPiece[]): BuildSave => ({ v: 1, n: pieces.length + 1, pieces })

/** The colliders the game makes for these pieces on flat ground at 0, as SpaceBaseSystem attaches them. */
const built = (...pieces: BuildPiece[]): RAPIER.Collider[] => builtOn(ground, ...pieces)
function builtOn(ground: (x: number) => number, ...pieces: BuildPiece[]): RAPIER.Collider[] {
  const world = createWorld(-9.81)
  return new PlacementCache().placements(save(...pieces), { look: 0, ground }).flatMap(p => {
    const geometry = buildSpaceBaseGeometry(p.plan!, 1, true, (x, z) => ground(p.x + x * Math.cos(p.yaw) + z * Math.sin(p.yaw)) - p.y)
    return solidParts(attachSpaceBaseCollider(world, geometry, { x: p.x, y: p.y, z: p.z }, p.yaw))
  })
}
/** A vehicle standing on a floor at height `floor`. */
const on = (colliders: RAPIER.Collider[], x: number, floor: number, z: number) => builtSolidAt(colliders, x, floor + REST, z, REST)

/** No column within these bounds, so a vehicle can pass. */
function free(colliders: RAPIER.Collider[], floor: number, xs: [number, number], zs: [number, number], what: string): void {
  const met: string[] = []
  for (let x = xs[0]; x <= xs[1]; x += 0.5) for (let z = zs[0]; z <= zs[1]; z += 0.5) if (on(colliders, x, floor, z)) met.push(`${x}, ${z}`)
  expect(met, `in the way of ${what}`).toEqual([])
}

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

  it.each(['pad', 'plaza'])('a deck on a %s, and another on that, stand on columns on the floor below, clear of where a ramp arrives', k => {
    // 10 m above its ground, as on a hillside: the columns begin on its paving and not in the soil.
    const floors = [10.25, 10.25 + STOREY], r = 13 * 0.72
    const tower = [piece(1, k, 0, 10, 0), piece(2, 'terrace', 0, floors[0], 0, 0), piece(3, 'terrace', 0, floors[1], 0, 0)]
    const ramp: BuildPiece = { ...piece(4, 'span', -80, 0, 0), x2: -12.5, y2: floors[1], z2: 0, g2: 0 }
    const plain = built(...tower), reached = built(...tower, ramp)
    for (const floor of floors) {
      for (let i = 0; i < 5; i++) {
        const a = (i + 0.5) * Math.PI * 2 / 5
        expect(on(plain, Math.cos(a) * r, floor, Math.sin(a) * r), `in column ${i} on the floor at ${floor}`).toBe(true)
      }
      expect(on(plain, 0, floor, 0), 'between them').toBe(false)
    }
    expect(on(reached, -r, floors[1], 0), 'where the ramp arrives').toBe(false)
    expect(on(reached, -r, floors[0], 0), 'under it').toBe(true)
    // Two lanes side by side: the way in from the second is as free as from the first.
    const second: BuildPiece = { ...ramp, id: 5, z: 9.6, x2: -8.5, z2: 9.6 }
    free(built(...tower, ramp, second), floors[1], [-12, -7.5], [-3, 3], 'where the first of two ramps arrives')
    free(built(...tower, ramp, second), floors[1], [-7.5, -3], [7, 9], 'where the second arrives')
  })

  it('a bridge: the ground under it is open from side to side, but for its pillars', () => {
    const span = (y: number, x2: number, y2: number, g: 0 | 1): BuildPiece => ({ ...piece(9, 'span', -60, y, 0, g), x2, y2, z2: 0, g2: 0 })
    const open = (solids: RAPIER.Collider[], what: string) => {
      for (const x of [-45, -38, -22, -15, 15, 22, 38, 45]) free(solids, 0, [x, x], [-12, 12], `somebody driving through under ${what} at ${x}`)
      expect(on(solids, 0, 0, 0), `the pillar in the middle of ${what}`).toBe(true)
    }
    open(built(span(12, 60, 12, 0)), 'a bridge that stands alone')
    // From a pad on one hill to a pad on another, over a valley 12 m deep.
    const hills = (x: number) => Math.abs(x) > 50 ? 12 : 0
    open(builtOn(hills, piece(1, 'pad', -70, 12, 0), piece(2, 'pad', 70, 12, 0), span(12.25, 60, 12.25, 0)), 'one from hill to hill')
    // A ramp off the ground still goes all the way down at its sides, where its road is 3.3 m up.
    expect(on(built(span(0, 0, 18, 1)), -49, 0, 4.4), 'beside the foot of a ramp').toBe(true)
  })

  // Both on one plaza, the deck reaching over the door or the water: a column of it would stand just there.
  it.each<[string, at: number, deck: [number, number], xs: [number, number], zs: [number, number]]>([
    ['hangar', -9, [0, 19], [-4, 4], [7, 11]], ['dome', -10, [0, 15], [-3, 3], [5, 7]], ['pool', 0, [9, 0], [-1, 1], [3, 6]],
  ])('a deck beside a %s on one floor: its columns leave the way in, or the water, free', (k, at, [x, z], xs, zs) => {
    const floor = 10.25
    free(built(piece(1, 'plaza', 0, 10, 0), piece(2, k, 0, floor, at, 0), piece(3, 'terrace', x, floor, z, 0)), floor, xs, zs, `the ${k}`)
  })

  it('a dome keeps the turn it was given when the piece beside it makes them one base', () => {
    const dome = { ...piece(2, 'dome', 24, 0, 0), r: Math.PI / 4 }
    const low = (...pieces: BuildPiece[]): string[] => {
      const placed = new PlacementCache().placements(save(...pieces), { look: 0, ground })
      expect(placed).toHaveLength(1)
      const p = placed[0], at = buildSpaceBaseGeometry(p.plan!, 1, true, () => -p.y).meshes.glass.positions, cos = Math.cos(p.yaw), sin = Math.sin(p.yaw), out = new Set<string>()
      for (let i = 0; i < at.length; i += 3) {
        if (at[i + 1] + p.y > 4) continue
        const x = p.x + at[i] * cos + at[i + 2] * sin - dome.x, z = p.z - at[i] * sin + at[i + 2] * cos - dome.z
        out.add(`${Math.round(x * 10) / 10 + 0}, ${Math.round(z * 10) / 10 + 0}`)
      }
      return [...out].sort()
    }
    const alone = low(dome)
    expect(alone.length).toBeGreaterThan(4)
    expect(low(piece(1, 'pad', 0, 0, 0), dome)).toEqual(alone)
  })

  it.each([['alone', 0], ['on a plaza', 10.25]])('a turned terrace has its columns turned the same way %s', (_, floor) => {
    const r = Math.PI / 2, low = { ...piece(2, 'terrace', 0, floor, 0, floor ? 0 : 1), r }, solid = built(...(floor ? [piece(1, 'plaza', 0, 10, 0)] : []), low)
    for (let i = 0; i < 5; i++) {
      const a = (i + 0.5) * Math.PI * 2 / 5, x = Math.cos(a) * 13 * 0.72, z = Math.sin(a) * 13 * 0.72
      expect(on(solid, x * Math.cos(r) + z * Math.sin(r), floor, z * Math.cos(r) - x * Math.sin(r)), `column ${i}`).toBe(true)
    }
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
