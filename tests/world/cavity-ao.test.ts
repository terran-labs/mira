/**
 * Baked cavity light on the land (issue 428, src/world/terrain/cavity.ts), what must stay true:
 * open ground keeps its light, a hollow is darker but never black, a crest is not darkened; the
 * bake is the same every time and holds nothing non-finite; riding the terrain atlas, it leaves
 * the heights, road distances, normals and flags bit for bit and the volcanic mask within a
 * hair; and switched off, the atlas is the shipped one exactly.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { terrainCavityAO } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { AO_LEAST, CAVITY_LEVELS, CAVITY_UNPACK, bakeCavity, packCavity, unpackCavity } from '../../src/world/terrain/cavity'
import { ClipmapField, packClipmap } from '../../src/world/terrain/clipmapField'
import { sharedTerrain } from './sharedTerrain'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

afterEach(() => { applyPlanet('volcanic', 1, { source: 'preset' }) })

/** A square of ground `n` cells a side, 4 m cells, with the height at each cell from `at` (metres from the middle). */
function ground(n: number, at: (x: number, z: number) => number) {
  const resolution = n + 1, cell = 4, heights = new Float32Array(resolution * resolution)
  for (let z = 0; z < resolution; z++) for (let x = 0; x < resolution; x++) heights[z * resolution + x] = at((x % n - n / 2) * cell, (z % n - n / 2) * cell)
  return { resolution, cell, heights }
}
const middle = (n: number) => (n / 2) * n + n / 2
/** The floor as a 32 bit float holds it. */
const LEAST = Math.fround(AO_LEAST) - 1e-6

describe('baked cavity light', () => {
  it('ships on by default, each player\'s own', () => {
    expect(terrainCavityAO.def.default).toBe(1)
    expect((terrainCavityAO.def as { betaDefault?: number }).betaDefault).toBeUndefined()
    expect(terrainCavityAO.def.scope).toBe('client')
  })

  it('leaves open ground its light', () => {
    for (const land of [ground(64, () => 12), ground(64, x => x * 0.3)]) {
      const baked = bakeCavity(land)
      // A plain, and an even slope away from the tile's seam: neither is a hollow.
      for (let z = 20; z < 44; z++) for (let x = 20; x < 44; x++) {
        expect(baked.ao[z * 64 + x]).toBeCloseTo(1, 5)
        expect(Math.abs(baked.cavity[z * 64 + x])).toBeLessThan(1e-4)
      }
    }
  })

  it('darkens a crater floor and a canyon floor, and never to black', () => {
    const crater = bakeCavity(ground(96, (x, z) => 40 - 40 * Math.exp(-(x * x + z * z) / (2 * 30 * 30))))
    const canyon = bakeCavity(ground(96, x => 30 - 30 * Math.exp(-(x * x) / (2 * 14 * 14))))
    for (const baked of [crater, canyon]) {
      const floor = baked.ao[middle(96)]
      expect(floor).toBeLessThan(0.85)
      expect(floor).toBeGreaterThanOrEqual(LEAST)
      expect(baked.cavity[middle(96)]).toBeGreaterThan(0.2)
      // The rim country far from the hollow keeps its light.
      expect(baked.ao[10 * 96 + 10]).toBeGreaterThan(0.97)
    }
    // The deepest pit there could be still shows its floor.
    const pit = bakeCavity(ground(64, (x, z) => (Math.abs(x) < 6 && Math.abs(z) < 6 ? -400 : 0)))
    let least = 1
    for (const v of pit.ao) least = Math.min(least, v)
    expect(least).toBeGreaterThanOrEqual(LEAST)
    expect(least).toBeLessThan(0.5)
  })

  it('does not darken a ridge crest, and marks it as one', () => {
    const baked = bakeCavity(ground(96, x => 40 * Math.exp(-(x * x) / (2 * 14 * 14))))
    expect(baked.ao[middle(96)]).toBeCloseTo(1, 5)
    expect(baked.cavity[middle(96)]).toBeLessThan(-0.2)
    // The foot of the ridge, where the slope meets the plain, is the hollow.
    let least = 1
    for (let x = 0; x < 96; x++) least = Math.min(least, baked.ao[48 * 96 + x])
    expect(least).toBeLessThan(1)
  })

  // The owner, 24 December 2026: cave mouths were "such hard cuts from the normal outer face". The hollow shaped
  // into a hill for a spring's mouth was taken for a gully, and drew a dark, stepped halo round every one.
  it('does not take the hollow at a spring cave for a gully, and leaves the rest of the land as it was', () => {
    // A 60 m wall along x = 0 with a bay cut 24 m into it: a spring's doorstep.
    const land = ground(96, (x, z) => x < (Math.abs(z) < 14 ? -24 : 0) ? 60 : 0)
    const mouth = { x: -24, y: 0, z: 0, outX: 1, outZ: 0, half: 8, height: 10 }
    const plain = bakeCavity(land), eased = bakeCavity({ ...land, caverns: [{ solved: {}, mouths: [mouth] }] as never })
    const at = (x: number, z: number) => (z / 4 + 48) * 96 + x / 4 + 48
    expect(plain.ao[at(-20, 0)]).toBeLessThan(0.6)
    expect(eased.ao[at(-20, 0)]).toBeGreaterThan(0.75)
    expect(eased.cavity[at(-20, 0)]).toBeLessThan(0.4)
    for (let i = 0; i < plain.ao.length; i++) {
      const x = (i % 96 - 48) * 4, z = (Math.floor(i / 96) - 48) * 4
      expect(eased.ao[i]).toBeGreaterThanOrEqual(plain.ao[i] - 1e-6)
      expect(eased.cavity[i]).toBeLessThanOrEqual(plain.cavity[i])
      if (Math.hypot(x + 24, z) > 43) { expect(eased.ao[i]).toBe(plain.ao[i]); expect(eased.cavity[i]).toBe(plain.cavity[i]) }
    }
    // Only a spring's: a hollow with no solved cave in it keeps its shade.
    expect(bakeCavity({ ...land, caverns: [{ mouths: [mouth] }] as never }).ao[at(-20, 0)]).toBe(plain.ao[at(-20, 0)])
  })

  it('is the same every time and finite whatever the heights, and reports its time on a real island', () => {
    const wild = ground(48, (x, z) => (x === 0 ? NaN : z === 8 ? Infinity : Math.sin(x * 0.2) * 1e6))
    const a = bakeCavity(wild), b = bakeCavity(wild)
    expect(a.ao).toEqual(b.ao)
    expect(a.cavity).toEqual(b.cavity)
    for (const v of a.ao) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(LEAST); expect(v).toBeLessThanOrEqual(1) }
    for (const v of a.cavity) { expect(v).toBeGreaterThanOrEqual(-1); expect(v).toBeLessThanOrEqual(1) }
    // A grid too small for the widest radius still bakes.
    expect(() => bakeCavity(ground(4, () => 1))).not.toThrow()

    applyPlanet('desert', 4, { source: 'preset' })
    const data = sharedTerrain(4, currentTerrainSettings())
    let best = Infinity
    for (let i = 0; i < 5; i++) { const t = performance.now(); bakeCavity(data); best = Math.min(best, performance.now() - t) }
    console.log(`cavity bake, ${data.resolution - 1} cells a side: best of five ${best.toFixed(2)} ms`)
    // Reported, not held to a number: a wall-clock bound on a shared machine fails for the machine's
    // reasons (127 ms in a full run on two workers, 9 ms alone). The bake's size is fixed by the grid.
  }, 60_000)

  it('rides the atlas without disturbing what was there', () => {
    // Every level of both values survives the trip, the mask with them.
    for (let a = 0; a < CAVITY_LEVELS; a++) for (let c = 0; c < CAVITY_LEVELS - 1; c++) for (const mask of [0, 0.0003, 0.37, 0.75, 0.9999, 1]) {
      const ao = AO_LEAST + a * CAVITY_UNPACK.aoStep, cavity = c * CAVITY_UNPACK.cavityStep - 1
      const out = unpackCavity(Math.fround(packCavity(mask, ao, cavity)))
      expect(out.ao).toBeCloseTo(ao, 6)
      expect(out.cavity).toBeCloseTo(cavity, 6)
      expect(Math.abs(out.volcanic - mask)).toBeLessThan(2e-4)
    }
    // Zero cavity and full light are stored exactly, and wild values are held in range.
    expect(unpackCavity(Math.fround(packCavity(0, 1, 0)))).toEqual({ volcanic: 0, ao: 1, cavity: 0 })
    for (const wild of [NaN, Infinity, -Infinity, 9, -9]) {
      const out = unpackCavity(Math.fround(packCavity(wild, wild, wild)))
      for (const v of [out.volcanic, out.ao, out.cavity]) expect(Number.isFinite(v)).toBe(true)
      expect(out.volcanic).toBeGreaterThanOrEqual(0); expect(out.volcanic).toBeLessThanOrEqual(1)
    }

    for (const planet of ['volcanic', 'alpine', 'moon']) {
      applyPlanet(planet, 4, { source: 'preset' })
      const data = sharedTerrain(4, currentTerrainSettings())
      const plain = packClipmap(data), packed = packClipmap(data, true)
      const baked = bakeCavity(data)
      expect(packed.length).toBe(plain.length)
      let worstMask = 0, worstAo = 0, darkest = 1
      for (let i = 0; i < plain.length; i += 4) {
        // Heights, road distance, and the normal with its flags: the same bits.
        if (!Object.is(plain[i], packed[i]) || !Object.is(plain[i + 2], packed[i + 2]) || !Object.is(plain[i + 3], packed[i + 3])) throw new Error(`${planet}: cell ${i / 4} changed outside the volcanic channel`)
        // The mask was always 0 to 1: that is what left its whole numbers free.
        if (!(plain[i + 1] >= 0 && plain[i + 1] <= 1)) throw new Error(`${planet}: volcanic mask ${plain[i + 1]} at cell ${i / 4} is outside 0 to 1`)
        const out = unpackCavity(packed[i + 1])
        worstMask = Math.max(worstMask, Math.abs(out.volcanic - plain[i + 1]))
        worstAo = Math.max(worstAo, Math.abs(out.ao - baked.ao[i / 4]))
        darkest = Math.min(darkest, out.ao)
      }
      expect(worstMask, planet).toBeLessThan(2e-4)
      expect(worstAo, planet).toBeLessThanOrEqual(CAVITY_UNPACK.aoStep * 0.5 + 1e-6)
      // A real island has hollows, and none is black.
      expect(darkest, planet).toBeLessThan(0.9)
      expect(darkest, planet).toBeGreaterThanOrEqual(AO_LEAST - 1e-6)
    }
  }, 120_000)

  it('switched off, hands the shader the shipped atlas exactly', () => {
    applyPlanet('alpine', 4, { source: 'preset' })
    const data = sharedTerrain(4, currentTerrainSettings())
    const shipped = packClipmap(data)
    const field = new ClipmapField()
    field.update(data)
    expect(field.cavity.value).toBe(0)
    expect(field.atlas.image.data).toEqual(shipped)
    field.setCavity(true)
    expect(field.cavity.value).toBe(1)
    expect(field.atlas.image.data).not.toEqual(shipped)
    // Told the same thing twice, it does not pack again.
    const packedOnce = field.atlas.image.data
    field.setCavity(true)
    expect(field.atlas.image.data).toBe(packedOnce)
    field.setCavity(false)
    expect(field.cavity.value).toBe(0)
    expect(field.atlas.image.data).toEqual(shipped)
    field.atlas.dispose()
  }, 60_000)
})
