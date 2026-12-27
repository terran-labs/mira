/**
 * A built base as a link (#877). What must stay true:
 *  - a base survives the trip through a link with its pieces, turns, sizes and finishes;
 *  - set down elsewhere and turned, every piece keeps its distance and height from every other,
 *    so floors still meet and ramps still reach;
 *  - on ground that is not level nothing is buried, and what stands together stays together;
 *  - a link is untrusted: junk, unknown kinds and absurd positions never reach the world.
 */
import { describe, expect, it } from 'vitest'
import { MAX_PIECES, PlacementCache, type BuildPiece, type BuildSave } from '../../src/build/playerBase'
import { clearances, settled, seatHeight } from '../../src/build/seating'
import { arrivedBase, blueprintOf, decodeBase, encodeBase, placeBlueprint, shareLink } from '../../src/build/shareBase'

const save: BuildSave = {
  v: 1, n: 6, pieces: [
    { id: 1, k: 'plaza', x: 500, y: 42, z: -300, r: 0.2618, s: 1.2, g: 1 },
    { id: 2, k: 'terrace', x: 500, y: 42.25, z: -300, r: 0, s: 1, g: 0 },
    { id: 3, k: 'dome', x: 540, y: 44, z: -280, r: 1.0472, s: 0.8, g: 1, c: 'alpine' },
    { id: 4, k: 'span', x: 520, y: 42, z: -300, r: 0, s: 1, g: 1, x2: 560, y2: 51, z2: -300, g2: 0 },
    { id: 5, k: 'base-skydeck', x: 620, y: 40, z: -350, r: 0, s: 1, g: 1, seed: 77 },
  ],
}
const gap = (a: BuildPiece, b: BuildPiece) => [Math.hypot(a.x - b.x, a.z - b.z), a.y - b.y]

describe('a built base as a link', () => {
  it('survives the trip with every piece, turn, size and seed', () => {
    const back = decodeBase(encodeBase(save))!
    expect(back.pieces.length).toBe(save.pieces.length)
    expect(back.pieces.map(p => p.k)).toEqual(save.pieces.map(p => p.k))
    expect(back.pieces[0].s).toBeCloseTo(1.2, 2)
    expect(back.pieces[2].r).toBeCloseTo(1.0472, 2)
    expect(back.pieces[4].seed).toBe(77)
    expect(back.pieces[2].c).toBe('alpine')
    expect(back.pieces[3].x2).toBeDefined()
    // The lowest footing is the blueprint's floor.
    expect(Math.min(...back.pieces.filter(p => p.g === 1).map(p => p.y))).toBeCloseTo(0, 5)
    expect(back.radius).toBeGreaterThan(40)
    // After the #, which no server is sent.
    const link = new URL(shareLink(save, [], 'https://example.test'))
    expect([link.search, link.pathname]).toEqual(['', '/'])
    expect(arrivedBase(link.hash)!.pieces).toEqual(back.pieces)
    expect(arrivedBase('#credits')).toBeNull()
    expect(encodeBase({ v: 1, n: 1, pieces: [] })).toBe('')
  })

  it('keeps every piece the same distance and height from every other when set down turned', () => {
    const blueprint = decodeBase(encodeBase(save))!
    const placed = placeBlueprint(blueprint, { x: -120, y: 9, z: 800 }, 1.1, 40)
    expect(placed.map(p => p.id)).toEqual([40, 41, 42, 43, 44])
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const [d0, h0] = gap(save.pieces[i], save.pieces[j])
        const [d1, h1] = gap(placed[i], placed[j])
        expect(d1).toBeCloseTo(d0, 0)
        expect(h1).toBeCloseTo(h0, 0)
      }
    }
    // The ramp still spans the same length and climb.
    const ramp = placed[3], was = save.pieces[3]
    expect(Math.hypot(ramp.x2! - ramp.x, ramp.z2! - ramp.z)).toBeCloseTo(Math.hypot(was.x2! - was.x, was.z2! - was.z), 0)
    expect(ramp.y2! - ramp.y).toBeCloseTo(was.y2! - was.y, 0)
    expect(placed.every(p => [p.x, p.y, p.z, p.r].every(Number.isFinite))).toBe(true)
  })

  it('stands on a hillside with nothing buried and its terrace still on its plaza', () => {
    const hill = (x: number, z: number) => 60 + x * 0.12 + z * 0.05
    const set = settled(placeBlueprint(blueprintOf({ ...save, pieces: save.pieces.slice(0, 4) }), { x: 300, y: hill(300, 0), z: 0 }, 0.7, 1), [], hill)
    const [plaza, terrace, dome, ramp] = set
    for (const [p, radius] of [[plaza, 26 * 1.2], [dome, 16 * 0.8]] as const) expect(p.y).toBeGreaterThanOrEqual(seatHeight(p.x, p.z, radius, false, hill) - 0.02)
    expect(terrace.y - plaza.y).toBeCloseTo(0.25, 1)
    expect(ramp.y).toBeGreaterThanOrEqual(hill(ramp.x, ramp.z) - 0.02)
    // Set down again on the same ground it is the same base: nothing creeps.
    expect(settled(set, [], hill).map(p => p.y)).toEqual(set.map(p => p.y))
  })

  it('keeps gates as high as they were hung, over one spot or not, and sits flat on flat ground though built on a slope', () => {
    const gate = (id: number, x: number, y: number): BuildPiece => ({ id, k: 'gate', x, y, z: 0, r: 0, s: 1, g: 1, seed: 7 })
    const moon = () => 5
    const brought = (pieces: BuildPiece[], from: (x: number, z: number) => number) => {
      const print = decodeBase(encodeBase({ v: 1, n: 9, pieces }, clearances(pieces, from)))!
      return settled(placeBlueprint(print, { x: 900, y: 5, z: 0 }, 0, 1), print.clear, moon).map(p => p.y)
    }
    expect(brought([gate(1, 0, 30), gate(2, 0, 55), gate(3, 200, 42)], () => 30)).toEqual([5, 30, 17])
    // Three pads level with each other on a hill: the ones downhill stood high over their ground.
    const slope = (x: number) => 30 + x * 0.1, top = seatHeight(54, 0, 14, false, slope)
    const pads = [0, 27, 54].map((x, i): BuildPiece => ({ id: i + 1, k: 'pad', x, y: top, z: 0, r: 0, s: 1, g: 1 }))
    expect(clearances(pads, slope)[0]).toBeGreaterThan(5)
    expect(brought(pads, slope)).toEqual([5, 5, 5])
  })

  it('builds in the world like pieces placed by hand', () => {
    const blueprint = blueprintOf(save)
    const pieces = placeBlueprint(blueprint, { x: 0, y: 20, z: 0 }, 0.5, 1)
    const placements = new PlacementCache().placements({ v: 1, n: 99, pieces }, { look: 0, ground: () => 20 })
    expect(placements.length).toBeGreaterThan(0)
  })

  it('never lets a broken link reach the world', () => {
    for (const junk of [null, undefined, '', 'b1.', 'b1.!!!', 'b2.abcd', 'b1.' + btoa('{"a":1}'), 'b1.' + btoa('[1,2,3]'), 'x'.repeat(100)]) {
      expect(decodeBase(junk)).toBeNull()
    }
    const code = (rows: unknown) => 'b1.' + btoa(JSON.stringify(rows))
    // Unknown kinds and broken numbers are dropped; the good piece stays.
    const mixed = decodeBase(code([['nope', 0, 0, 0, 0, 1, 1], ['pad', 'x', 0, 0, 0, 1, 1], ['pad', 5, 0, 5, 0, 1, 1]]))!
    expect(mixed.pieces.length).toBe(1)
    // A piece flung absurdly far or high is dropped.
    expect(decodeBase(code([['pad', 1e7, 0, 0, 0, 1, 1]]))).toBeNull()
    expect(decodeBase(code([['pad', 0, 1e6, 0, 0, 1, 1]]))).toBeNull()
    // Never more pieces than a world holds, and sizes are clamped by the save's own rules.
    const many = decodeBase(code(Array.from({ length: MAX_PIECES + 80 }, (_, i) => ['pad', i % 50, 0, 0, 0, 99, 1])))!
    expect(many.pieces.length).toBeLessThanOrEqual(MAX_PIECES)
    expect(many.pieces[0].s).toBeLessThanOrEqual(1.8)
  })
})
