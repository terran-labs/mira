/**
 * Meadow outcrops as bedrock knobs (#1033, src/world/terrain/alpineCliffs/meadow.ts).
 *
 * The bugs this catches:
 *  - a knob that floats, is buried whole, or has a non-finite pose or shell;
 *  - a knob seated as a low flat slab on gentle ground, which is what the owner's rock read as
 *    from a vehicle (the standing rule, KNOB_STAND, taken from the module so retuning moves it);
 *  - a knob shell that no longer matches the wall shell's layout, which the contact table, the
 *    collider and the shared material all index by;
 *  - scree that hangs in the air, or that shifts when the scree share is changed.
 *
 * Every Alpine world with outcrops gets the knobs, saved and shared ones too (#1054), so there is
 * no older seat to hold in place here. The first basin world's are held in sierra-outcroppings.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { buildKnob, CROWN_MAX, KNOB_LAP, KNOB_OVER, KNOB_STAND, plantKnobAprons } from '../../src/world/terrain/alpineCliffs/meadow'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainOutcropping } from '../../src/world/terrain/TerrainOutcroppings'

/** The owner's world of 24 December 2026. */
const SEED = 853714

let data: TerrainData
let sampler: HeightSampler
let pieces: TerrainOutcropping[]

beforeAll(() => {
  applyPlanet('alpine', SEED, { nameSeed: 1, fresh: true })
  data = generateTerrain(SEED, { ...currentTerrainSettings(), alpineRevision: 2 })
  sampler = new HeightSampler(data)
  pieces = composeBands(sampler, plantAlpineOutcroppings(data, sampler))
}, 120_000)
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

describe('Meadow outcrops (#1033)', () => {
  it('seats every knob in the ground with rock showing', () => {
    const knobs = pieces.filter(p => p.variant)
    expect(knobs.length).toBeGreaterThan(0)
    // Every hillside piece that is not part of a wall is a knob, and no wall is.
    for (const p of pieces) expect(p.variant === 1).toBe(p.lap === KNOB_LAP)
    // The shell's own highest point, as a share of its height: a tilted top bed stops short of 1.
    const level0 = buildKnob(0), shell = level0.getAttribute('position')
    let shellTop = 0
    for (let v = 0; v < shell.count; v++) shellTop = Math.max(shellTop, shell.getY(v))
    level0.dispose()
    for (const k of knobs) {
      for (const v of [k.x, k.y, k.z, k.sx, k.sy, k.sz, k.yaw, k.topY, k.skirtBottomY]) expect(Number.isFinite(v)).toBe(true)
      // The rock as drawn reaches the top the seat names, so the heights below are the rock's. Sized
      // as if the shell topped out at 1, every knob stood 12 percent short of its crown.
      expect(k.y + k.sy * shellTop).toBeCloseTo(k.topY, 3)
      expect(k.lap).toBe(KNOB_LAP)
      expect(k.solid).toBe(true)
      const c = Math.cos(k.yaw), s = Math.sin(k.yaw)
      let low = Infinity
      for (let a = 0; a < 32; a++) {
        const lx = Math.sin(a / 32 * Math.PI * 2) * k.sx, lz = Math.cos(a / 32 * Math.PI * 2) * k.sz
        low = Math.min(low, sampler.heightAt(k.x + c * lx + s * lz, k.z - s * lx + c * lz))
      }
      // The buried skirt reaches under the lowest ground round the footprint: no gap under the rock.
      expect(k.skirtBottomY).toBeLessThan(low - 1)
      // The crown stands over the ground at the middle, so the rock is seen and can be driven onto.
      expect(k.topY - sampler.heightAt(k.x, k.z)).toBeGreaterThan(2)
      expect(k.sy).toBeLessThan(20)
      // It stands over the slope behind it, unless its crown is already the tallest a knob gets. On
      // steep ground a top level with the ground behind showed a notch with a face, a third of the
      // old lump's size. The seat's own 16 points round the footprint.
      let high = -Infinity
      for (let a = 0; a < 16; a++) {
        const lx = Math.sin(a / 16 * Math.PI * 2) * k.sx, lz = Math.cos(a / 16 * Math.PI * 2) * k.sz
        high = Math.max(high, sampler.heightAt(k.x + c * lx + s * lz, k.z - s * lx + c * lz))
      }
      const crown = k.topY - sampler.heightAt(k.x, k.z)
      expect(k.topY - high > KNOB_OVER - 0.05 || crown > CROWN_MAX - 0.05, `stand over the slope at (${k.x.toFixed(0)}, ${k.z.toFixed(0)})`).toBe(true)
      // It stands: the rock showing on its downhill side is no less than KNOB_STAND of its widest
      // span. A tenth of slack covers the two rounds the seat takes to settle.
      expect((k.topY - low) / (2 * Math.max(k.sx, k.sz))).toBeGreaterThan(KNOB_STAND * 0.9)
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
    const knobs = pieces.filter(p => p.variant)
    const all = plantKnobAprons(data, sampler, knobs, 1)
    const none = plantKnobAprons(data, sampler, knobs, 0)
    expect(all.length).toBeGreaterThan(0)
    for (const stone of all) {
      const ground = sampler.heightAt(stone.x, stone.z)
      expect(Number.isFinite(stone.x + stone.y + stone.z + stone.sx + stone.sy + stone.sz)).toBe(true)
      expect(stone.y).toBeLessThanOrEqual(ground + 0.01)
      expect(stone.y + stone.sy).toBeGreaterThan(ground)
    }
    expect(none.every(stone => stone.solid)).toBe(true)
    expect(none).toEqual(all.filter(stone => stone.solid))
  })
})
