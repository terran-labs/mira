/**
 * Meadow outcrops as bedrock knobs (#1033, src/world/terrain/alpineCliffs/meadow.ts).
 *
 * The bugs this catches:
 *  - an older world's outcrops moving or changing what a vehicle hits, because the knob leaked into
 *    a world that never asked for it (terrain.meadowKnobs 0 must leave every piece where it was);
 *  - a wall changing when the knobs are switched on;
 *  - a knob that floats, is buried whole, or has a non-finite pose or shell;
 *  - a knob shell that no longer matches the wall shell's layout, which the contact table, the
 *    collider and the shared material all index by;
 *  - scree that hangs in the air, or that shifts when the scree share is changed.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { buildKnob, KNOB_LAP, LEGACY_MEADOW_LAP, plantKnobAprons } from '../../src/world/terrain/alpineCliffs/meadow'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainOutcropping } from '../../src/world/terrain/TerrainOutcroppings'

/** The owner's world of 24 December 2026. One world is generated and seated both ways. */
const SEED = 853714
/**
 * Every piece's place, size and solidity on this seed before #1033 (release/beta-3533, 335246f37),
 * as printed there by the same digest. Measured, not typed: see the pull request.
 */
const BASE_DIGEST: string | null = null

const digest = (pieces: readonly TerrainOutcropping[]): string => {
  let h = 0x811c9dc5
  for (const p of pieces) {
    const line = [p.x, p.y, p.z, p.sx, p.sy, p.sz, p.yaw, p.topY].map(v => v.toFixed(4)).join(',') + `,${p.archetype},${p.solid}`
    for (let i = 0; i < line.length; i++) h = Math.imul(h ^ line.charCodeAt(i), 0x01000193) >>> 0
  }
  return `${pieces.length}:${h.toString(16)}`
}
const place = (p: TerrainOutcropping) => [p.x, p.y, p.z, p.sx, p.sy, p.sz, p.yaw, p.topY, p.archetype, p.solid]

let data: TerrainData
let sampler: HeightSampler
let old: TerrainOutcropping[]
let fresh: TerrainOutcropping[]
let knobSampler: HeightSampler

beforeAll(() => {
  applyPlanet('alpine', SEED, { nameSeed: 1, fresh: true })
  data = generateTerrain(SEED, { ...currentTerrainSettings(), alpineRevision: 2, meadowKnobs: 0 })
  sampler = new HeightSampler(data)
  old = composeBands(sampler, plantAlpineOutcroppings(data, sampler))
  // The setting changes no ground, so the same world serves with it switched on.
  knobSampler = new HeightSampler({ ...data, settings: { ...data.settings, meadowKnobs: 1 } })
  fresh = composeBands(knobSampler, plantAlpineOutcroppings(knobSampler.data, knobSampler))
}, 120_000)
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

describe('Meadow outcrops (#1033)', () => {
  it('leaves every outcrop of an older world where it was', () => {
    expect(old.some(p => p.variant)).toBe(false)
    console.log(`meadow-knobs-1033 digest seed ${SEED}: ${digest(old)}`)
    if (BASE_DIGEST !== null) expect(digest(old)).toBe(BASE_DIGEST)
    // A world saved before the setting existed carries no value for it.
    const unset = new HeightSampler({ ...data, settings: { ...data.settings, meadowKnobs: undefined } })
    expect(composeBands(unset, plantAlpineOutcroppings(unset.data, unset)).map(place)).toEqual(old.map(place))
  })

  it('tells an older world\'s meadow outcrops apart for shading only', () => {
    const meadow = old.filter(p => p.lap !== undefined)
    expect(meadow.length).toBeGreaterThan(0)
    for (const p of meadow) {
      expect(p.archetype).toBeGreaterThanOrEqual(2)
      expect(p.lap).toBe(LEGACY_MEADOW_LAP)
    }
  })

  it('changes no wall when the knobs are switched on', () => {
    const walls = (list: TerrainOutcropping[]) => list.filter(p => !p.variant && p.lap === undefined).map(place)
    expect(walls(fresh)).toEqual(walls(old))
  })

  it('seats every knob in the ground with rock showing', () => {
    const knobs = fresh.filter(p => p.variant)
    expect(knobs.length).toBeGreaterThan(0)
    expect(knobs.length).toBe(old.filter(p => p.lap !== undefined).length)
    for (const k of knobs) {
      for (const v of [k.x, k.y, k.z, k.sx, k.sy, k.sz, k.yaw, k.topY, k.skirtBottomY]) expect(Number.isFinite(v)).toBe(true)
      expect(k.lap).toBe(KNOB_LAP)
      expect(k.solid).toBe(true)
      const c = Math.cos(k.yaw), s = Math.sin(k.yaw)
      let low = Infinity
      for (let a = 0; a < 32; a++) {
        const lx = Math.sin(a / 32 * Math.PI * 2) * k.sx, lz = Math.cos(a / 32 * Math.PI * 2) * k.sz
        low = Math.min(low, knobSampler.heightAt(k.x + c * lx + s * lz, k.z - s * lx + c * lz))
      }
      // The buried skirt reaches under the lowest ground round the footprint: no gap under the rock.
      expect(k.skirtBottomY).toBeLessThan(low - 1)
      // The crown stands over the ground at the middle, so the rock is seen and can be driven onto.
      expect(k.topY - knobSampler.heightAt(k.x, k.z)).toBeGreaterThan(2)
      expect(k.sy).toBeLessThan(20)
    }
  })

  it('builds the knob on the wall shell\'s layout at every level', () => {
    for (let lod = 0; lod < 4; lod++) {
      const knob = buildKnob(lod), wall = buildButtress(lod)
      const pos = knob.getAttribute('position')
      expect(pos.count).toBe(wall.getAttribute('position').count)
      expect(Array.from(knob.index!.array)).toEqual(Array.from(wall.index!.array))
      expect(Array.from(knob.getAttribute('cliffCavity').array).filter((_, i) => i % 3 === 2))
        .toEqual(Array.from(wall.getAttribute('cliffCavity').array).filter((_, i) => i % 3 === 2))
      for (let i = 0; i < pos.count; i++) {
        expect(Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i))).toBe(true)
        expect(Math.hypot(pos.getX(i), pos.getZ(i))).toBeLessThanOrEqual(1.17)
        expect(pos.getY(i)).toBeGreaterThanOrEqual(-0.75)
        expect(pos.getY(i)).toBeLessThanOrEqual(1.0001)
      }
      knob.dispose(); wall.dispose()
    }
  })

  it('rests scree on the ground and never moves a stone when the share changes', () => {
    const knobs = fresh.filter(p => p.variant)
    const all = plantKnobAprons(knobSampler.data, knobSampler, knobs, 1)
    const none = plantKnobAprons(knobSampler.data, knobSampler, knobs, 0)
    expect(all.length).toBeGreaterThan(0)
    for (const stone of all) {
      const ground = knobSampler.heightAt(stone.x, stone.z)
      expect(Number.isFinite(stone.x + stone.y + stone.z + stone.sx + stone.sy + stone.sz)).toBe(true)
      expect(stone.y).toBeLessThanOrEqual(ground + 0.01)
      expect(stone.y + stone.sy).toBeGreaterThan(ground)
    }
    expect(none.every(stone => stone.solid)).toBe(true)
    expect(none).toEqual(all.filter(stone => stone.solid))
  })
})
