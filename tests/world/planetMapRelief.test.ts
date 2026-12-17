// #747 lobby planet relief: the opt-in half-size height that paintPlanetMap can return beside the map.
// What must stay true: asking for it never changes the map's RGBA; without asking there is none; it
// is half the map's size on the same uv; liquid (sea, frozen sea, lake, rivers, pools) is flat at 0;
// real hills show; it joins across longitude +-180; the same world gives the same bytes.
import { describe, expect, it } from 'vitest'
import { paintPlanetMap, type PlanetMap } from '../../src/world/planetMap'

const W = 512, H = 256
const cache = new Map<string, PlanetMap>()
const paint = (id: string, seed: number, relief: boolean) => {
  const key = `${id}:${seed}:${relief}`
  let m = cache.get(key)
  if (!m) { m = paintPlanetMap(id, seed, W, H, {}, undefined, relief); cache.set(key, m) }
  return m
}

describe('planet map relief (#747)', () => {
  it('is absent unless asked for, and asking never changes the RGBA', () => {
    const plain = paint('alpine', 4242, false), withRelief = paint('alpine', 4242, true)
    expect(plain.relief).toBeUndefined()
    expect(withRelief.relief).toBeDefined()
    expect(Buffer.from(withRelief.data).equals(Buffer.from(plain.data))).toBe(true)
    expect(withRelief.site).toEqual(plain.site)
  })

  it('is half the map on the same uv, with a finite base, span and display radius', () => {
    for (const [id, seed] of [['alpine', 4242], ['moon', 7]] as const) {
      const r = paint(id, seed, true).relief!
      expect([r.width, r.height]).toEqual([W / 2, H / 2])
      expect(r.data.length).toBe(r.width * r.height)
      expect(Number.isFinite(r.base)).toBe(true)
      expect(r.spanM).toBeGreaterThan(0)
      expect(Number.isFinite(r.spanM)).toBe(true)
      expect(r.worldRadiusM).toBeGreaterThan(0)
    }
  })

  it('shows real hills: land with height that varies', () => {
    const r = paint('alpine', 4242, true).relief!
    let lo = 255, hi = 0, land = 0
    for (const v of r.data) { if (v === 0) continue; land++; if (v < lo) lo = v; if (v > hi) hi = v }
    expect(land).toBeGreaterThan(0)
    expect(hi).toBeGreaterThan(lo)
  })

  it('is flat at 0 wherever the map is all liquid: sea, lava sea, lakes and rivers', () => {
    for (const [id, seed] of [['archipelago', 11], ['volcanic', 569795]] as const) {
      const m = paint(id, seed, true), r = m.relief!
      let wetCells = 0
      for (let ry = 0; ry < r.height; ry++) for (let rx = 0; rx < r.width; rx++) {
        // The four map pixels this relief texel covers.
        let allWet = true
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) if (m.data[((ry * 2 + dy) * W + rx * 2 + dx) * 4 + 3] !== 0) allWet = false
        if (!allWet) continue
        wetCells++
        expect(r.data[ry * r.width + rx], `${id} at ${rx},${ry}`).toBe(0)
      }
      expect(wetCells, `${id} has open liquid`).toBeGreaterThan(0)
    }
  })

  it('is flat on a frozen sea exactly as on the same sea unfrozen', () => {
    // A frozen sea reads as dry ground in the map's alpha, so compare with the same world thawed:
    // the relief is height alone, so the two must be byte for byte the same, and the thawed sea is 0.
    const frozen = paint('ice', 5, true)
    const thawed = paintPlanetMap('ice', 5, W, H, { 'world.seaFrozen': false }, undefined, true)
    // The override really thaws it: the thawed sea reads wet in alpha where the frozen one reads dry.
    const wetPixels = (m: PlanetMap) => { let k = 0; for (let i = 3; i < m.data.length; i += 4) if (m.data[i] === 0) k++; return k }
    expect(wetPixels(thawed)).toBeGreaterThan(wetPixels(frozen))
    expect(Buffer.from(frozen.relief!.data).equals(Buffer.from(thawed.relief!.data))).toBe(true)
    const r = thawed.relief!
    let wetCells = 0
    for (let ry = 0; ry < r.height; ry++) for (let rx = 0; rx < r.width; rx++) {
      let allWet = true
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) if (thawed.data[((ry * 2 + dy) * W + rx * 2 + dx) * 4 + 3] !== 0) allWet = false
      if (!allWet) continue
      wetCells++
      expect(r.data[ry * r.width + rx]).toBe(0)
    }
    expect(wetCells).toBeGreaterThan(0)
  })

  it('joins across longitude +-180 like the rest of the row', () => {
    const r = paint('alpine', 4242, true).relief!
    let seam = 0, inner = 0
    for (let y = 0; y < r.height; y++) {
      const row = y * r.width
      seam = Math.max(seam, Math.abs(r.data[row + r.width - 1] - r.data[row]))
      for (let x = 1; x < r.width; x++) inner = Math.max(inner, Math.abs(r.data[row + x] - r.data[row + x - 1]))
    }
    expect(seam).toBeLessThanOrEqual(inner)
  })

  it('is the same for the same world', () => {
    const a = paintPlanetMap('alpine', 4242, W, H, {}, undefined, true).relief!
    const b = paint('alpine', 4242, true).relief!
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true)
    expect([a.base, a.spanM, a.worldRadiusM]).toEqual([b.base, b.spanM, b.worldRadiusM])
  })
})
