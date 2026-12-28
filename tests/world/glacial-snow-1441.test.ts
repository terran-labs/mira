/**
 * Glacial is a snow world (#1441).
 *
 * The bug this catches: from v26.12.16 the ground wherever the glacier did not run was the Moon's grey, darkened and
 * warmed to a brown soil, on level meadows and cliffs alike. Only one of the ground's many readers had to be wrong for a
 * player to see it, so the shader's own nodes are worked out here beside the plain numbers everything else reads.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { float, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../../src/world/terrain/glacialFields'
import { GLACIAL_GROUND, GLACIAL_ROCK_LOOK, glacialGroundColour, glacialHold } from '../../src/world/terrain/glacialGround'
import { glacialHoldNode, glacialLand, glacialRock, glacialSnowColour } from '../../src/world/terrain/glacialMaterial'
import { bakeMapColours, MAP_GRID } from '../../src/world/terrain/mapColours'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { paletteFor } from '../../src/world/terrain/palettes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sampleGrid } from '../../src/world/terrain/surface'
import { runShader, sumOf } from '../lib/shaderSum'
import { sharedTerrain } from './sharedTerrain'

/** The shared noise, held still, so the ground's own graph can be worked out. */
const still = vi.hoisted(() => ({ value: 0 }))
vi.mock('../../src/core/shaderF16', async (load) => {
  const real = await load<typeof import('../../src/core/shaderF16')>()
  const { float: number } = await import('three/tsl')
  return { ...real, useShaderF16: () => false, fastNoise3: () => number(still.value) }
})

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })

const NOISE = [-1, 0, 1], HOLLOW = [-1, 0, 1]
const SUNS = [[0, 1, 0], [0.97, 0.22, 0], [-0.99, 0.05, 0], [0, -0.3, 0.95]]
const luminance = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
const redOverBlue = (c: readonly number[]) => c[0] / c[2]
/** The colour the shader lays at a slope, over whatever `rock` the look's palette gives it. */
const drawn = (rock: T.Color, slope: number, big: number, mid: number, fine: number, hollow: number, sun: number[], dust = 0) => {
  const up = 1 - slope, normal = vec3(Math.sqrt(1 - up * up), up, 0)
  const held = glacialHoldNode(float(slope), float(big), float(mid), float(fine), float(hollow))
  const stone = glacialRock(float(1), vec3(mid, fine, 0))
  const snow = glacialSnowColour(normal, vec3(sun[0], sun[1], sun[2]), float(big), float(mid), float(fine), float(hollow))
  return sumOf(glacialLand(vec3(rock.r, rock.g, rock.b).mul(stone.tint).mul(stone.balance), snow, vec3(0), held, float(0), float(dust)))
}

describe('Glacial snow (#1441)', () => {
  const moon = paletteFor(GLACIAL_ROCK_LOOK)
  const rocks = [moon.rockDark, moon.rockLight, moon.groundDark].map(hex => new T.Color(hex))

  it('is white on every level place, in any light and whatever lies under it', () => {
    // The soil the owner saw, and the palettes the shader could be handed.
    for (const under of [new T.Color(0x736b59), ...rocks])
      for (const slope of [0, 0.05, 0.1, 0.16]) for (const big of NOISE) for (const mid of NOISE) for (const fine of NOISE)
        for (const hollow of HOLLOW) for (const sun of SUNS) {
          const at = `slope ${slope} noise ${big},${mid},${fine} hollow ${hollow} sun ${sun}`
          expect(glacialHold(slope, big, mid, fine, hollow), at).toBeGreaterThanOrEqual(0.95)
          const c = drawn(under, slope, big, mid, fine, hollow, sun)
          expect(luminance(c), at).toBeGreaterThanOrEqual(0.6)
          expect(redOverBlue(c), at).toBeLessThanOrEqual(1.15)
          expect(Math.max(...c), at).toBeLessThanOrEqual(1)
        }
  })

  it('leaves cliffs bare and cool, never brown', () => {
    for (const rock of rocks) for (const slope of [0.5, 0.62, 0.8, 1]) for (const mid of NOISE) for (const fine of NOISE)
      for (const dust of [0, 0.6]) {
        expect(glacialHold(slope, -1, mid, fine, 1)).toBe(0)
        const c = drawn(rock, slope, -1, mid, fine, 1, SUNS[1], dust)
        expect(redOverBlue(c), `slope ${slope} dust ${dust}`).toBeLessThanOrEqual(1.05)
        if (!dust) expect(luminance(c)).toBeLessThan(0.4)
      }
  })

  it('never holds more on steeper ground', () => {
    for (const big of NOISE) for (const mid of NOISE) for (const fine of NOISE) for (const hollow of HOLLOW) {
      let last = 1
      for (let i = 0; i <= 200; i++) {
        const held = glacialHold(i / 200, big, mid, fine, hollow)
        expect(held, `slope ${i / 200} noise ${big},${mid},${fine} hollow ${hollow}`).toBeLessThanOrEqual(last + 1e-9)
        expect(sumOf(glacialHoldNode(float(i / 200), float(big), float(mid), float(fine), float(hollow)))[0]).toBeCloseTo(held, 6)
        last = held
      }
    }
  })

  it('is one ground on the minimap, at a plant\'s foot and under a wheel', () => {
    const settings = settingsForRecipe(planetById('ice')!)
    expect(settings.look).toBe(LOOK_GLACIAL)
    const normal = new T.Vector3()
    for (const seed of [1, 7]) {
      const data = sharedTerrain(seed, settings), sampler = new HeightSampler(data), phases = glacialFieldPhases(data.seed)
      const map = bakeMapColours(data, sampler, { sea: 0, lava: false, frozen: true, snow: 1e6 })
      let snowy = 0, bare = 0
      for (let iz = 0; iz < MAP_GRID; iz += 3) for (let ix = 0; ix < MAP_GRID; ix += 3) {
        const x = ((ix + 0.5) / MAP_GRID - 0.5) * data.size, z = ((iz + 0.5) / MAP_GRID - 0.5) * data.size
        if (sampler.heightAt(x, z) < 8 || sampleGrid(data, data.roadDist, x, z) < 12) continue
        const slope = 1 - sampler.normalAt(x, z, normal).y, field = sampleGlacialField(x, z, data.size, phases)
        const foot = glacialGroundColour(field, slope, [0, 0, 0]), hex = map[iz * MAP_GRID + ix]
        const seen = new T.Color(hex), at = `seed ${seed} (${x.toFixed(0)},${z.toFixed(0)}) slope ${slope.toFixed(2)}`
        // Lakes and pools are painted over the ground.
        if (Math.abs(seen.g - foot[1]) > 0.02) continue
        if (field < 0.01 && slope < 0.16) { snowy++; expect(luminance([seen.r, seen.g, seen.b]), at).toBeGreaterThan(0.6) }
        if (slope > 0.5) { bare++; expect(luminance([seen.r, seen.g, seen.b]), at).toBeLessThan(0.4) }
      }
      expect(snowy, `seed ${seed}`).toBeGreaterThan(200)
      expect(bare, `seed ${seed}`).toBeGreaterThan(20)
    }
  })

  it('is what the ground\'s own material paints, after any other world\'s palette', () => {
    const ground = createTerrainMaterial()
    try {
      for (const before of [0, 7, 2]) for (const noise of [-0.6, 0, 0.6]) {
        still.value = noise
        ground.setLook(before, before === 0, false, 1e6)
        ground.setLook(LOOK_GLACIAL, false, false, 12)
        ground.setSea(0)
        ground.setSun(new T.Vector3(0.6, 0.6, 0), 1)
        // The camera and the place are the only things the graph asks of a frame.
        const at = vec3(40, 30, 60)
        const paint = (up: number) => runShader(() => ground.footGround(at, {
          normal: vec3(Math.sqrt(1 - up * up), up, 0), rock: float(0), cavity: float(0), canopy: float(0),
        } as never, { glacial: true } as never))
        const level = paint(1), cliff = paint(0.3)
        expect(luminance(level), `after look ${before}`).toBeGreaterThanOrEqual(0.45)
        expect(redOverBlue(level), `after look ${before}`).toBeLessThanOrEqual(1.15)
        expect(luminance(cliff), `after look ${before}`).toBeLessThan(0.4)
        expect(redOverBlue(cliff), `after look ${before}`).toBeLessThanOrEqual(1.05)
      }
    } finally { ground.dispose() }
  })

  it('keeps the colours the owner chose: snow brighter than ice, ice brighter than slate', () => {
    const [snow, ice, slate] = [[0, 0], [1, 0], [0, 1]].map(([field, slope]) => luminance(glacialGroundColour(field, slope, [0, 0, 0])))
    expect(snow).toBeGreaterThan(ice)
    expect(ice).toBeGreaterThan(slate)
    expect(GLACIAL_GROUND.snowShade[2]).toBeGreaterThan(GLACIAL_GROUND.snowShade[0])
  })
})
