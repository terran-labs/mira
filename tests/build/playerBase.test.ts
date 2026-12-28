/**
 * Bases a player builds (#542). What must stay true:
 *  - every piece in the library builds a mesh and a collider with finite numbers, on flat ground
 *    and on a slope, so no library card can break a world;
 *  - a save written and read back is the same save, and junk in storage loads as an empty one;
 *  - a piece standing on a deck joins that deck's island, so their rails and ramps meet;
 *  - an edit rebuilds only the island it touched.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  EMPTY_SAVE, PIECE_KINDS, PlacementCache, STOREY, parseSave, seabedDome, serializeSave, spanAllowed,
  type BuildPiece, type BuildSave, type BuildWorld,
} from '../../src/build/playerBase'
import { buildTileSize, intoTile } from '../../src/build/tile'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'

const flat: BuildWorld = { look: 0, ground: () => 0 }
const slope: BuildWorld = { look: 2, ground: (x, z) => x * 0.2 + Math.sin(z * 0.05) * 3 }

const piece = (id: number, k: string, x: number, y: number, z: number, more: Partial<BuildPiece> = {}): BuildPiece =>
  ({ id, k, x, y, z, r: 0, s: 1, g: 1, ...more })
const save = (...pieces: BuildPiece[]): BuildSave => ({ v: 1, n: pieces.length + 1, pieces })

function finite(values: ArrayLike<number>): boolean {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) return false
  return true
}

describe('player base library', () => {
  // Every card, the seabed dome's included, whatever its setting.
  afterEach(() => params.set(seabedDome.def.id, seabedDome.def.default))
  const solid = PIECE_KINDS.filter(k => k.form !== 'span')
  it.each(solid.map(k => [k.id, k] as const))('%s builds a finite mesh and collider', (_, kind) => {
    params.set(seabedDome.def.id, true)
    for (const world of [flat, slope]) {
      const p = piece(1, kind.id, 40, world.ground(40, -30) + 1, -30, { r: 0.7, seed: 9 })
      const [placement] = new PlacementCache().placements(save(p), world)
      expect(placement?.plan, kind.id).toBeDefined()
      const ground = (lx: number, lz: number) => world.ground(placement.x + lx, placement.z + lz) - placement.y
      const built = buildSpaceBaseGeometry(placement.plan!, 1, true, ground)
      expect(built.triangleCount, kind.id).toBeGreaterThan(0)
      expect(built.collider.vertices.length, kind.id).toBeGreaterThan(0)
      expect(finite(built.collider.vertices), kind.id).toBe(true)
      expect(Number.isFinite(placement.footprintRadius) && placement.footprintRadius > 0).toBe(true)
    }
  })

  it('builds a ramp from the ground to a terrace and a bridge between two terraces', () => {
    const a = piece(1, 'terrace', 0, 0, 0)
    const b = piece(2, 'terrace', 60, 0, 0)
    const ramp = piece(3, 'span', -50, 0, 0, { x2: -12.5, y2: STOREY, z2: 0, g: 1, g2: 0 })
    const bridge = piece(4, 'span', 12.5, STOREY, 0, { x2: 47.5, y2: STOREY, z2: 0, g: 0, g2: 0 })
    const placements = new PlacementCache().placements(save(a, b, ramp, bridge), flat)
    const kinds = placements.flatMap(p => p.plan!.primitives.map(q => q.kind))
    expect(kinds).toContain('ramp')
    expect(kinds).toContain('skybridge')
    for (const p of placements) {
      const built = buildSpaceBaseGeometry(p.plan!, 1, true, () => 0)
      expect(finite(built.collider.vertices)).toBe(true)
    }
    // The ramp belongs to the terrace it climbs to, and that terrace's rail opens for it.
    const home = placements.find(p => p.plan!.primitives.some(q => q.kind === 'ramp'))!
    const deck = home.plan!.primitives.find(q => q.kind === 'deck')
    expect(deck && deck.kind === 'deck' && (deck.railGaps?.length ?? 0) > 0).toBe(true)
  })

  it('refuses a span too steep to drive', () => {
    expect(spanAllowed(0, 0, 0, 10, 9, 0)).toBe(false)
    expect(spanAllowed(0, 0, 0, 40, 9, 0)).toBe(true)
  })
})

describe('player base islands', () => {
  it('joins a piece to the deck it stands on and keeps distant pieces apart', () => {
    const plaza = piece(1, 'plaza', 0, 10, 0)
    const spire = piece(2, 'spire', 6, 10.25, 4, { g: 0 })
    const far = piece(3, 'pad', 400, 3, 0)
    const placements = new PlacementCache().placements(save(plaza, spire, far), flat)
    expect(placements.length).toBe(2)
    const home = placements.find(p => p.plan!.primitives.some(q => q.kind === 'spire'))!
    expect(home.plan!.primitives.some(q => q.kind === 'deck')).toBe(true)
  })

  it('is the same base across the edge of the map as in the middle of it', () => {
    const edge = buildTileSize() / 2
    const at = (ox: number, oz: number) => {
      const x = (v: number) => intoTile(ox + v), z = (v: number) => intoTile(oz + v)
      const [home, ...rest] = new PlacementCache().placements(save(
        piece(1, 'terrace', x(-8), 0, z(-6)),
        piece(2, 'terrace', x(14), 0, z(5)),
        piece(3, 'span', x(-60), 0, z(-6), { x2: x(-20), y2: STOREY, z2: z(-6), g: 1, g2: 0 }),
      ), flat)
      expect(rest, `${ox}, ${oz}`).toEqual([])
      return { reach: home.footprintRadius, vertices: buildSpaceBaseGeometry(home.plan!, 1, true, () => 0).collider.vertices }
    }
    const middle = at(0, 0)
    for (const [ox, oz] of [[edge, 0], [0, -edge], [edge, edge]]) {
      const here = at(ox, oz)
      expect(here.reach).toBeCloseTo(middle.reach, 3)
      expect(here.vertices.length).toBe(middle.vertices.length)
      expect(Math.max(...Array.from(here.vertices, (v, i) => Math.abs(v - middle.vertices[i])))).toBeLessThan(0.01)
    }
  })

  it('keeps a ramp as long as it was built, and the rail open for it, in a base reaching half way round the world', () => {
    // From a ramp built 1,933 m long: each of its ends had gone the short way round from the base's first piece, one east and one west.
    const start = 100, apart = 48, run = 114.5, half = buildTileSize() / 2
    for (const turn of [0, 0.7]) for (const plazas of [Math.floor((half - 26) / apart), Math.ceil((half + 26) / apart)]) {
      const lip = start + plazas * apart + 25.5
      const x = intoTile(lip), toe = { x2: x + run, y2: 0, z2: 0, g: 0 as const, g2: 1 as const }
      const placed = new PlacementCache().placements(save(
        ...Array.from({ length: plazas + 1 }, (_, i) => piece(i + 1, 'plaza', intoTile(start + i * apart), 10, 0, { r: turn })),
        piece(plazas + 2, 'span', x, 10.25, 0, toe),
      ), flat)
      expect(placed.length, `${plazas} plazas, turned ${turn}`).toBe(1)
      const { primitives } = placed[0].plan!, ramp = primitives.find(p => p.kind === 'ramp')!
      const [first, last] = ramp.kind === 'ramp' ? [ramp.points[0], ramp.points.at(-1)!] : []
      expect(Math.hypot(last![0] - first![0], last![2] - first![2]), `${plazas} plazas, turned ${turn}`).toBeCloseTo(run, 3)
      const open = primitives.filter(p => p.kind === 'deck' && p.railGaps?.length)
      expect(open.length, `${plazas} plazas, turned ${turn}: decks open to the ramp`).toBe(1)
    }
  })

  it('keeps the placement of an island an edit did not touch', () => {
    const cache = new PlacementCache()
    const a = piece(1, 'pad', 0, 0, 0)
    const b = piece(2, 'pad', 300, 0, 0)
    const first = cache.placements(save(a, b), flat)
    const second = cache.placements(save(a, b, piece(3, 'spire', 302, 0.25, 0, { g: 0 })), flat)
    expect(second).toContain(first.find(p => p.x === 0))
    expect(second).not.toContain(first.find(p => p.x === 300))
  })
})

describe('player base saves', () => {
  it('reads back what it wrote', () => {
    const original = save(
      piece(1, 'plaza', 12.34, 5.5, -7.25, { r: 0.2618, s: 1.2, c: 'desert' }),
      piece(2, 'span', 0, 0, 0, { x2: 40, y2: 9, z2: 3, g2: 0 }),
      piece(3, 'base-skydeck', 100, 2, 100, { seed: 77 }),
    )
    const again = parseSave(JSON.parse(serializeSave(original)))
    expect(again.pieces).toEqual(original.pieces)
    expect(again.n).toBe(original.n)
  })

  it('loads junk as an empty save and drops broken pieces', () => {
    for (const junk of [null, 3, 'x', {}, { v: 2, pieces: [] }, { v: 1, pieces: 'no' }]) expect(parseSave(junk)).toEqual(EMPTY_SAVE)
    const mixed = parseSave({ v: 1, n: 1, pieces: [
      { id: 1, k: 'pad', x: 0, y: 0, z: 0 },
      { id: 1, k: 'pad', x: 5, y: 0, z: 0 },
      { id: 2, k: 'no-such-piece', x: 0, y: 0, z: 0 },
      { id: 3, k: 'pad', x: Number.NaN, y: 0, z: 0 },
      { id: 4, k: 'span', x: 0, y: 0, z: 0 },
      { id: 5, k: 'spire', x: 1, y: 2, z: 3, s: 99 },
    ] })
    expect(mixed.pieces.map(p => p.id)).toEqual([1, 5])
    expect(mixed.pieces[1].s).toBeLessThanOrEqual(1.8)
    expect(mixed.n).toBe(6)
  })
})
