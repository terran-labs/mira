/**
 * Issue 1156, the owner 24 December 2026: at sunset and twilight broadleaf trees glowed green in front of
 * conifers crushed to black, beside a cliff that stayed bright, all in the same light.
 *
 * What must stay true, however the setting is tuned: daylight is untouched; dusk never spreads pale and
 * dark paint to twice what noon shows between them, on any world's grade (Alpine's was over five times); what is paler stays paler; the
 * world's ground keeps the night level the owner chose (#715).
 */
import { describe, expect, it } from 'vitest'
import { DIM_FROM, dimAlbedo, dimAmount, dimGain, dimShown, lightDimContrast } from '../../src/world/sky/dimLight'
import { groundReference } from '../../src/world/lightRig'
import { CAVE_MIN_EDGE, caveMinimum, exposedForShown, nightFormOnFace, nightGroundMinimum, nightLightOnFace, openGroundTarget, shownFor } from '../../src/world/terrain/caves/skyAccessParams'
import { BIOME_LOOKS, gradeFor } from '../../src/fx/post/looks'
import { postToneMap } from '../../src/fx/post/params'
import { luminance } from '../../src/world/sky/skyMath'
import { MeshPhysicalNodeMaterial, MeshStandardMaterial, MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import { dimMinimumLight, followsDimLight } from '../../src/world/sky/dimLightNodes'

const NEEDLE = 0.04, LEAF = 0.3
/** Exposed light on level ground, over pi for a matt surface: noon, sunset and starlight as Alpine has them. */
const NOON = 3, DIM = [0.35, 0.2, 0.127]
const setting = lightDimContrast.def.default

describe('dim light keeps every kind of surface in the same scene', () => {
  it('does nothing by day', () => {
    for (const y of [DIM_FROM, 0.3, 0.7, 1]) expect(dimAmount(y)).toBe(0)
    expect(dimAlbedo([0.02, 0.4, 0.9], 0.1, 0)).toEqual([0.02, 0.4, 0.9])
    expect(dimAmount(NaN)).toBe(0)
  })

  it('has come in by sunset, never eases back on the way to night', () => {
    let last = 0
    for (let y = 1; y >= -1; y -= 0.01) { const now = dimAmount(y); expect(now).toBeGreaterThanOrEqual(last); last = now }
    expect(last).toBe(1)
    // The owner's sunset frame, where the ground's night minimum used to be exactly 0.
    expect(dimAmount(0.011)).toBeGreaterThan(0.5)
  })

  it('keeps needles and pale leaves within twice their noon spread at dusk, on every world grade', () => {
    for (const [name, look] of Object.entries(BIOME_LOOKS)) {
      const g0 = gradeFor(look, 1, { contrast: 0, saturation: 1, warmth: 0 })
      const g = { gain: luminance(g0.gain), lift: luminance(g0.lift), contrast: g0.contrast }
      const tone = Number(postToneMap.def.default)
      const minimum = exposedForShown(openGroundTarget(nightGroundMinimum.def.default, caveMinimum.def.default), g, tone)
      const spread = (light: number, least: number, x: number) => {
        const shown = (c: number) => shownFor(dimShown(c, light / Math.PI, least, 0.1, x), g, tone)
        return shown(LEAF) / shown(NEEDLE)
      }
      const noon = spread(NOON, 0, 0)
      for (const light of DIM) {
        expect(spread(light, 0, 0), `${name} without the rule`).toBeGreaterThan(noon)
        expect(spread(light, minimum, setting), `${name} at ${light}`).toBeLessThan(noon * 2)
      }
    }
  })

  it('keeps the order of tones at any setting, on any world, and holds the ground still', () => {
    for (let look = 0; look < Object.keys(BIOME_LOOKS).length; look++) {
      const ref = groundReference(look)
      expect(ref).toBeGreaterThan(0)
      for (let x = 0; x <= Number(lightDimContrast.def.max); x += 0.1) {
        expect(dimGain(ref, ref, x)).toBeCloseTo(1, 9)
        let last = 0, lastStanding = 0
        for (let c = 0.001; c <= 1; c *= 1.05) { const now = c * dimGain(c, ref, x); expect(now, `look ${look}, setting ${x}, reflectance ${c}`).toBeGreaterThan(last); last = now
          // With the night's minimum light on it too: never darker than darker paint.
          const standing = dimShown(c, 0.04, 0.02, ref, x); expect(standing).toBeGreaterThanOrEqual(lastStanding * (1 - 1e-9)); lastStanding = standing
        }
      }
    }
  })

  it('never lets a rock face turned from the starlight go black (the Sierra wall at night, 24 December 2026)', () => {
    const tone = Number(postToneMap.def.default), target = openGroundTarget(nightGroundMinimum.def.default, caveMinimum.def.default)
    // The night at level 0.25 as Alpine has it, times its exposure: a little sky, less bounce, a low key (19 degrees).
    const sky = 0.02, bounce = 0.004, key = 0.075, lowKey = Math.sin(19 * Math.PI / 180)
    for (const [name, look] of Object.entries(BIOME_LOOKS)) {
      const g0 = gradeFor(look, 1, { contrast: 0, saturation: 1, warmth: 0 })
      const g = { gain: luminance(g0.gain), lift: luminance(g0.lift), contrast: g0.contrast }
      const need = exposedForShown(target, g, tone)
      for (const paint of [0.02, 0.1, 0.2, 0.35]) for (const [up, toKey] of [[1, lowKey], [0, 0.94], [0, -0.9], [-0.5, -0.4]]) {
        // What really reaches the face, as three lights it, and the minimum filled up from what the shader counts.
        const lit = paint * ((bounce + (sky - bounce) * (0.5 + 0.5 * up)) + key * Math.max(0, toKey))
        const fill = Math.max(0, need - paint * nightLightOnFace(up, toKey, sky, bounce, key))
        expect(shownFor(lit + fill, g, tone), `${name}, paint ${paint}, face ${up} ${toKey}`).toBeGreaterThanOrEqual(target - 0.5 / 255)
        // A boulder or a base takes the minimum as light on its paint: paint paler than the ground shows it whole.
        const ref = groundReference(Object.keys(BIOME_LOOKS).indexOf(name))
        if (paint * dimGain(paint, ref, setting) < ref) continue
        const here = nightLightOnFace(up, toKey, sky, bounce, key), level = nightLightOnFace(1, lowKey, sky, bounce, key)
        const stands = (light: number) => dimShown(paint, light, need, ref, setting, nightFormOnFace(paint * dimGain(paint, ref, setting) / ref * light / level) / CAVE_MIN_EDGE)
        const standing = stands(here)
        expect(shownFor(standing, g, tone), `${name}, standing, paint ${paint}, face ${up} ${toKey}`).toBeGreaterThanOrEqual(target - 0.5 / 255)
        // The bug this catches: a boulder's or a wall's whole dark side brought up to one flat tone.
        if (up <= 0 && toKey < 0) expect(standing, `${name}, more light shows, paint ${paint}, face ${up} ${toKey}`).toBeGreaterThan(stands(here * 0.7))
      }
    }
  })

  it('counts the light on the face itself for boulders and bases, and level ground for foliage', () => {
    // The night sky's share by direction is the only four-part uniform in the graph.
    const readsFace = (material: MeshStandardNodeMaterial): boolean => {
      let found = false
      ;(dimMinimumLight(material, null) as Node).traverse((n) => { if ((n as unknown as { value?: { isVector4?: boolean } }).value?.isVector4) found = true })
      return found
    }
    const boulder = new MeshStandardNodeMaterial(), leaf = new MeshStandardNodeMaterial(), hull = new MeshPhysicalNodeMaterial({ clearcoat: 1 })
    leaf.userData.foliage = true
    expect(readsFace(boulder)).toBe(true)
    expect(readsFace(hull)).toBe(true)
    expect(readsFace(leaf)).toBe(false)
  })

  it('leaves every vehicle material out, copies and pooled paint included', () => {
    expect(followsDimLight(new MeshStandardMaterial())).toBe(true)
    expect(followsDimLight(new MeshStandardMaterial({ transparent: true }))).toBe(false)
    for (const mark of ['ownNightLook', 'nightReadable', 'sharedShowroom']) {
      const paint = new MeshStandardNodeMaterial()
      paint.userData[mark] = true
      expect(followsDimLight(paint), mark).toBe(false)
    }
  })
})
