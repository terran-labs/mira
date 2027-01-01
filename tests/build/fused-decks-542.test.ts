/**
 * Level decks a player overlaps become one floor (#542, deckFuse.ts). What must stay true:
 *  - the overlap has exactly one drivable surface, drawn and in the collider, with no hole: a
 *    doubled or missing floor is a wheel caught at the seam or a fall through it;
 *  - no corner of the fused floor rests against the middle of another triangle's side;
 *  - the glowing rim never runs across a neighbour's floor;
 *  - fusing changes no rail: every open edge keeps the rail it had, none appears inside;
 *  - the collider is the same with the player's setting on or off, so a host and a guest who
 *    draw it differently drive the same surface;
 *  - a deck with no neighbour, and every base the world generates, is meshed exactly as before.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { PlacementCache, STOREY, buildFuse, type BuildPiece, type BuildSave, type BuildWorld } from '../../src/build/playerBase'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { BASE_ARCHETYPE_IDS } from '../../src/world/architecture/grammar'
import { ALL_ARCH_ROLES, buildSpaceBaseGeometry, type BuiltSpaceBase } from '../../src/world/architecture/meshBuilder'

const flat: BuildWorld = { look: 0, ground: () => 0 }
const piece = (id: number, k: string, x: number, z: number): BuildPiece => ({ id, k, x, y: 0, z, r: 0, s: 1, g: 1 })
const save = (...pieces: BuildPiece[]): BuildSave => ({ v: 1, n: pieces.length + 1, pieces })

/** Sky terrace: radius 13, 20 sides, its floor one storey up. Two of them 15.6 m apart overlap by 10.4 m. */
const R = 13, SIDES = 20, APART = 15.6, TOP = STOREY
/** The largest circle that fits inside a terrace's polygon. */
const INNER = R * Math.cos(Math.PI / SIDES)

function build(fuse: boolean, ...pieces: BuildPiece[]): BuiltSpaceBase {
  params.set(buildFuse.def.id, fuse)
  const placements = new PlacementCache().placements(save(...pieces), flat)
  expect(placements.length, 'one island').toBe(1)
  return buildSpaceBaseGeometry(placements[0].plan!, 1, true, () => 0)
}
const pair = (fuse: boolean) => build(fuse, piece(1, 'terrace', 0, 0), piece(2, 'terrace', APART, 0))

type Tri = readonly [number[], number[], number[]]
/** Triangles lying flat at the floor's height and facing up. */
function floorTriangles(vertices: ArrayLike<number>, indices: ArrayLike<number>): Tri[] {
  const out: Tri[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const t = [0, 1, 2].map(k => { const v = indices[i + k] * 3; return [vertices[v], vertices[v + 1], vertices[v + 2]] })
    if (!t.every(p => Math.abs(p[1] - TOP) < 1e-4)) continue
    const [a, b, c] = t
    // Up-facing in this builder's winding (the test MeshCollector.addTri applies to a floor).
    if ((b[2] - a[2]) * (c[0] - a[0]) > (b[0] - a[0]) * (c[2] - a[2])) out.push([a, b, c])
  }
  return out
}
function covers([a, b, c]: Tri, x: number, z: number): boolean {
  const s = (p: number[], q: number[]) => (q[0] - p[0]) * (z - p[2]) - (q[2] - p[2]) * (x - p[0])
  const u = s(a, b), v = s(b, c), w = s(c, a)
  return (u > 1e-7 && v > 1e-7 && w > 1e-7) || (u < -1e-7 && v < -1e-7 && w < -1e-7)
}
/** Points well inside the two decks' union, off every grid line a seam could lie on. */
function* floorPoints(): Generator<[number, number, boolean]> {
  for (let x = -R + 0.137; x < APART + R; x += 0.731) {
    for (let z = -R + 0.211; z < R; z += 0.677) {
      const inA = Math.hypot(x, z) < INNER - 0.05, inB = Math.hypot(x - APART, z) < INNER - 0.05
      if (inA || inB) yield [x, z, inA && inB]
    }
  }
}

afterEach(() => { params.set(buildFuse.def.id, buildFuse.def.default) })

describe('fused decks (#542)', () => {
  it('lays exactly one floor over two overlapping decks, drawn and in the collider', () => {
    const built = pair(true)
    const drawn = floorTriangles(built.meshes.deck.positions, built.meshes.deck.indices)
    const solid = floorTriangles(built.collider.vertices, built.collider.indices)
    let checked = 0, overlap = 0
    for (const [x, z, both] of floorPoints()) {
      expect(drawn.filter(t => covers(t, x, z)).length, `drawn floors at ${x}, ${z}`).toBe(1)
      expect(solid.filter(t => covers(t, x, z)).length, `collider floors at ${x}, ${z}`).toBe(1)
      checked++
      if (both) overlap++
    }
    expect(checked).toBeGreaterThan(500)
    expect(overlap).toBeGreaterThan(50)
  })

  it('finds the doubled drawn floor when the setting is off, so the check above can fail', () => {
    const built = pair(false)
    const drawn = floorTriangles(built.meshes.deck.positions, built.meshes.deck.indices)
    const doubled = [...floorPoints()].filter(([x, z, both]) => both && drawn.filter(t => covers(t, x, z)).length === 2)
    expect(doubled.length).toBeGreaterThan(50)
  })

  it('gives every player the same collider, whatever their own setting draws', () => {
    // build.fuse is a player's own setting: a guest may have it off while the host has it on.
    for (const pieces of [
      [piece(1, 'terrace', 0, 0), piece(2, 'terrace', APART, 0)],
      [piece(1, 'plaza', 0, 0), piece(2, 'plaza', 30, 4)],
      [piece(1, 'terrace', 0, 0), piece(2, 'terrace', APART, 0), piece(3, 'terrace', APART / 2, 12)],
    ]) {
      const off = build(false, ...pieces).collider, on = build(true, ...pieces).collider
      expect(Array.from(off.vertices)).toEqual(Array.from(on.vertices))
      expect(Array.from(off.indices)).toEqual(Array.from(on.indices))
      expect(Array.from(off.guards?.vertices ?? [])).toEqual(Array.from(on.guards?.vertices ?? []))
      expect(Array.from(off.guards?.indices ?? [])).toEqual(Array.from(on.guards?.indices ?? []))
    }
  })

  it('leaves no corner resting on the middle of another floor triangle', () => {
    const built = pair(true)
    const floor = floorTriangles(built.collider.vertices, built.collider.indices)
    const corners = floor.flat()
    let resting = 0
    for (const tri of floor) {
      for (let e = 0; e < 3; e++) {
        const a = tri[e], b = tri[(e + 1) % 3]
        const dx = b[0] - a[0], dz = b[2] - a[2], length = Math.hypot(dx, dz)
        for (const c of corners) {
          const t = ((c[0] - a[0]) * dx + (c[2] - a[2]) * dz) / (length * length)
          if (t * length < 1e-3 || (1 - t) * length < 1e-3) continue
          const off = Math.abs(dx * (c[2] - a[2]) - dz * (c[0] - a[0])) / length
          if (off < 1e-4) resting++
        }
      }
    }
    expect(resting).toBe(0)
  })

  it('runs the glowing rim only round the outside', () => {
    // The rim is the only glow between the floor and 45 cm under it; the rails glow above it.
    const inside = (built: BuiltSpaceBase): number => {
      const p = built.meshes.glow.positions
      let count = 0
      for (let i = 0; i < p.length; i += 3) {
        if (p[i + 1] > TOP - 0.05 || p[i + 1] < TOP - 0.45) continue
        if (Math.hypot(p[i], p[i + 2]) < INNER - 0.5 || Math.hypot(p[i] - APART, p[i + 2]) < INNER - 0.5) count++
      }
      return count
    }
    expect(inside(pair(false)), 'the plain build does run its rims across').toBeGreaterThan(0)
    expect(inside(pair(true))).toBe(0)
    // And the outside still has its rim: the far side of each deck.
    const p = pair(true).meshes.glow.positions
    const near = (x: number, z: number) => {
      for (let i = 0; i < p.length; i += 3) {
        if (Math.abs(p[i + 1] - (TOP - 0.25)) < 0.2 && Math.hypot(p[i] - x, p[i + 2] - z) < 1.5) return true
      }
      return false
    }
    expect(near(-R, 0)).toBe(true)
    expect(near(APART + R, 0)).toBe(true)
    expect(near(0, R)).toBe(true)
  })

  it('changes no rail', () => {
    const plain = pair(false).collider.guards, fused = pair(true).collider.guards
    expect(plain && plain.vertices.length).toBeGreaterThan(0)
    expect(Array.from(fused!.vertices)).toEqual(Array.from(plain!.vertices))
    expect(Array.from(fused!.indices)).toEqual(Array.from(plain!.indices))
    // No rail stands on either floor, and the far edges are railed.
    const v = fused!.vertices
    let within = 0, farA = false, farB = false
    for (let i = 0; i < v.length; i += 3) {
      if (Math.hypot(v[i], v[i + 2]) < INNER - 1 || Math.hypot(v[i] - APART, v[i + 2]) < INNER - 1) within++
      if (Math.hypot(v[i] + R, v[i + 2]) < 2.5) farA = true
      if (Math.hypot(v[i] - APART - R, v[i + 2]) < 2.5) farB = true
    }
    expect(within).toBe(0)
    expect(farA && farB).toBe(true)
  })

  it('builds a deck with no neighbour, and two decks that only touch, exactly as before', () => {
    const cases: BuildPiece[][] = [
      [piece(1, 'terrace', 0, 0)],
      [piece(1, 'plaza', 0, 0)],
      [piece(1, 'terrace', 0, 0), piece(2, 'terrace', 2 * R + 0.5, 0)],
    ]
    for (const pieces of cases) {
      const plain = build(false, ...pieces), fused = build(true, ...pieces)
      for (const role of ALL_ARCH_ROLES) {
        expect(Array.from(fused.meshes[role].positions), role).toEqual(Array.from(plain.meshes[role].positions))
        expect(Array.from(fused.meshes[role].indices), role).toEqual(Array.from(plain.meshes[role].indices))
      }
      expect(Array.from(fused.collider.vertices)).toEqual(Array.from(plain.collider.vertices))
    }
  })

  it('never asks the world\'s own bases to fuse', () => {
    for (const id of BASE_ARCHETYPE_IDS) {
      for (const look of [0, 3]) expect(generateWorldSpaceBase(id, look, 7).fuseDecks, id).toBeUndefined()
    }
  })
})
