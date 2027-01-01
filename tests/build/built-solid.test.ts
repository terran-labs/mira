/**
 * Which parts of what a player built are solid to a vehicle (#542, src/build/builtSolid.ts),
 * asked of the real colliders.
 *
 * The bug this catches: a guest who joins a room parked inside the host's hangar, under a terrace
 * or on a pad being moved out of it (the game moving a player who is somewhere a vehicle can be),
 * and a guest whose saved spot is now inside a wall, a column, a tower or a foundation being left
 * there, wedged in geometry with no way out. And a deck stacked on another one hanging in the air, or a column of it
 * standing where a ramp arrives, in front of a door or in a pool. And a dome whose doorways point another way as soon
 * as the piece beside it makes them one base. And a bridge that walls off the valley under it. And a village built up a
 * slope whose upper floors have an open ring round them to drop a wheel into, whose bridge has no rails where it leaves
 * the hill, whose ramp hangs over the slope it starts on, and whose towers end above the ground. And rails that come up
 * through the paving of the lowest pad where a ramp starts on it, and a rim with nothing to see from below.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, createWorld, RAPIER } from '../../src/core/physics'
import { builtSolidAt } from '../../src/build/builtSolid'
import { MIN_SCALE, PlacementCache, STOREY, pieceRadius, type BuildPiece, type BuildSave } from '../../src/build/playerBase'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, solidParts } from '../../src/world/architecture/meshBuilder'

beforeAll(initPhysics)

/** A buggy's: its body centre rides this far above what its wheels stand on. */
const REST = 0.69
const ground = () => 0
const piece = (id: number, k: string, x: number, y: number, z: number, g: 0 | 1 = 1): BuildPiece => ({ id, k, x, y, z, r: 0, s: 1, g })
const save = (...pieces: BuildPiece[]): BuildSave => ({ v: 1, n: pieces.length + 1, pieces })

/** The colliders the game makes for these pieces on flat ground at 0, as SpaceBaseSystem attaches them. */
const built = (...pieces: BuildPiece[]): RAPIER.Collider[] => builtOn(ground, ...pieces)
const builtOn = (ground: (x: number) => number, ...pieces: BuildPiece[]) => builtIn(createWorld(-9.81), ground, ...pieces)
function builtIn(world: RAPIER.World, ground: (x: number) => number, ...pieces: BuildPiece[]): RAPIER.Collider[] {
  return new PlacementCache().placements(save(...pieces), { look: 0, ground }).flatMap(p => {
    const geometry = buildSpaceBaseGeometry(p.plan!, 1, true, (x, z) => ground(p.x + x * Math.cos(p.yaw) + z * Math.sin(p.yaw)) - p.y)
    return solidParts(attachSpaceBaseCollider(world, geometry, { x: p.x, y: p.y, z: p.z }, p.yaw))
  })
}
/** A vehicle standing on a floor at height `floor`. */
const on = (colliders: RAPIER.Collider[], x: number, floor: number, z: number) => builtSolidAt(colliders, x, floor + REST, z, REST)

/** How far it is to the first solid thing of these pieces, on ground at 0 unless told otherwise, up to `far`. */
function sight(pieces: BuildPiece[], over: (x: number) => number = ground): (from: [number, number, number], to: [number, number, number], far: number) => number {
  const world = createWorld(-9.81)
  builtIn(world, over, ...pieces)
  world.step()
  return ([x, y, z], [dx, dy, dz], far) => world.castRay(new RAPIER.Ray({ x, y, z }, { x: dx, y: dy, z: dz }), far, true)?.timeOfImpact ?? Infinity
}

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
  })

  // What a piece is must not depend on which one of its base was laid first, or lies lowest.
  it.each([['pad', 14], ['plaza', 26], ['dome', 16], ['garden', 14], ['hangar', 22], ['onion', 15]])('a %s uphill of the first pad has the rim it has alone', (k, r) => {
    const up = piece(2, k, 14 + r, 0.5, 0), alone = sight([up]), joined = sight([piece(1, 'pad', 0, 0, 0), up])
    for (const a of [-1, -0.5, 0, 0.5, 1]) for (const out of [0.3, 0.9, 1.5]) {
      const from: [number, number, number] = [up.x + Math.cos(a) * (r + out), 3, Math.sin(a) * (r + out)]
      const floor = 3 - joined(from, [0, -1, 0], 10)
      expect(floor, `${out} m past the edge, at ${a}`).toBeCloseTo(3 - alone(from, [0, -1, 0], 10), 3)
      expect(floor, `${out} m past the edge, at ${a}`).toBeGreaterThan(0.75 - 0.71)
    }
  })

  it('a small pad on a terrace has a rim to drive on by, as on a plaza', () => {
    // Clear of the star in the plaza's middle.
    for (const [k, floor, x] of [['plaza', 0.25, 15], ['terrace', STOREY, 0]] as const) {
      const pad: BuildPiece = { ...piece(2, 'pad', x, floor, 0, 0), s: MIN_SCALE }
      const step = 3 - sight([piece(1, k, 0, 0, 0), pad])([x + pieceRadius(pad) + 0.4, floor + 3, 0], [0, -1, 0], 10)
      expect(step, `on a ${k}`).toBeGreaterThan(0.05)
      expect(step, `on a ${k}`).toBeLessThan(0.22)
    }
  })

  it('a bridge from hill to hill has rails from end to end', () => {
    const hills = (x: number) => Math.abs(x) > 50 ? 12 : 0
    const bridge: BuildPiece = { ...piece(3, 'span', -56, 12.25, 0, 0), x2: 56, y2: 12.25, z2: 0, g2: 0 }
    const look = sight([piece(1, 'pad', -70, 12, 0), piece(2, 'pad', 70, 12, 0), bridge], hills)
    for (const x of [-52, -46, -30, 30, 46, 52]) for (const side of [-1, 1]) {
      expect(look([x, 13.1, 0], [0, 0, side], 12), `at ${x}, side ${side}`).toBeLessThan(8)
    }
  })

  it('a ramp up from the lowest pad brings nothing up through its floor', () => {
    // The ground falls 2 m across the pad, and the ramp leaves it on the low side.
    const ramp: BuildPiece = { ...piece(2, 'span', 13.4, 0.25, 0, 0), x2: 60, y2: 12, z2: 0, g2: 0 }
    const look = sight([piece(1, 'pad', 0, 0, 0), ramp], x => -(x + 14) / 7)
    for (let x = 5; x <= 11; x += 0.5) for (const side of [-1, 1]) {
      expect(look([x, 0.6, 0], [0, 0, side], 6), `across the pad at ${x}, side ${side}`).toBe(Infinity)
      expect(3 - look([x, 3, side * 4.8], [0, -1, 0], 6), `the floor at ${x}, side ${side}`).toBeCloseTo(0.25, 2)
    }
  })

  it('the rim of a pad that reaches out over the deck it is on can be seen from below', () => {
    const [p] = new PlacementCache().placements(save(piece(1, 'terrace', 0, 0, 0), piece(2, 'pad', 0, STOREY, 0, 0)), { look: 0, ground })
    const { shell } = buildSpaceBaseGeometry(p.plan!, 0, false, () => -p.y).meshes
    const drawn = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(shell.positions, 3)).setIndex([...shell.indices]), new THREE.MeshBasicMaterial())
    for (let i = 0; i < 24; i++) for (const r of [14.4, 15, 15.5]) {
      const a = (i + 0.3) * Math.PI / 12, up = new THREE.Raycaster(new THREE.Vector3(Math.cos(a) * r, 4 - p.y, Math.sin(a) * r), new THREE.Vector3(0, 1, 0))
      expect(up.intersectObject(drawn).length, `${r} m out at ${a}`).toBeGreaterThan(0)
    }
  })

  it.each([['by itself', 0], ['behind a tower', 2]])('a ramp up from a cross slope, %s, has no gap under its low side', (_, storeys) => {
    const tower = [piece(1, 'terrace', 0, 0, 0), piece(2, 'terrace', 0, STOREY, 0, 0)].slice(0, storeys)
    const ramp: BuildPiece = { ...piece(3, 'span', 0, 5, -60), x2: 0, y2: STOREY * 2, z2: -12.5, g2: 0 }
    // The ground is 5 m up in the middle of the ramp's foot and 3.1 m at its low edge, 4.8 m out.
    expect(sight([...tower, ramp], x => 5 - x * 0.4)([10, 3.6, -58.5], [-1, 0, 0], 20)).toBeLessThan(7)
  })

  it.each([['spire', 6], ['minaret', 5], ['ogee', 10]])('a %s at the top of a row of pads goes down to the ground', (k, r) => {
    const row = [0, 1, 2, 3].map(i => piece(i + 1, 'pad', i * 20, i * 0.5, 0)), at = 60 + 14 + r + 0.9
    expect(sight([...row, piece(5, k, at, 2, 0)])([at + 15, 0.5, 0], [-1, 0, 0], 13)).toBeLessThan(13)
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
