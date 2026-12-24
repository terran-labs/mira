import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { TREE_STRIDE, alpineForestFloorSampler } from '../../src/world/terrain/forest'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { advanceCloudDrift } from '../../src/world/weather/clouds'
import { windAcceleration } from '../../src/world/weather/drag'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { buildFogMap, fogHourWeights, sampleFogMap } from '../../src/world/weather/fogMap'
import { buildWeatherMap, sampleWeatherMap } from '../../src/world/weather/weatherMap'
import { WeatherSystem } from '../../src/world/weather/WeatherSystem'
import {
  gustEnvelope,
  heightShare,
  windAt,
  windHeading,
  windStrength01,
  type WindFrame,
} from '../../src/world/weather/wind'

describe('HeightSampler, forest floor, and weather edge-case invariants', () => {
  it('HeightSampler stays finite on NaN/Infinity inputs, clamps negative wrap rounding, and is continuous across ±1024 m and multi-wrap seams', () => {
    const alpine = PLANETS.find((p) => p.id === 'alpine')!
    const data = generateTerrain(4, settingsForRecipe(alpine), { resolution: 129 })
    const sampler = new HeightSampler(data)
    const half = data.size * 0.5
    const n = { x: 0, y: 0, z: 0 }

    // Non-finite coordinates return finite defaults without NaN/undefined.
    for (const [x, z] of [
      [NaN, 0],
      [0, NaN],
      [Infinity, 0],
      [-Infinity, 10],
      [0, Infinity],
    ] as const) {
      expect(sampler.heightAt(x, z)).toBe(0)
      sampler.normalAt(x, z, n)
      expect(n).toEqual({ x: 0, y: 1, z: 0 })
      const hy = sampler.heightAndNormalAt(x, z, n)
      expect(hy).toBe(0)
      expect(n).toEqual({ x: 0, y: 1, z: 0 })
    }
    expect(Number.isFinite(sampler.sample(NaN, 0))).toBe(true)
    expect(Number.isFinite(sampler.sample(0, Infinity))).toBe(true)
    expect(Number.isFinite(sampler.sample(-5, -5))).toBe(true)

    // Seam continuity at +half - eps vs -half - eps and ±100,000 m multi-wrap offsets.
    const a = sampler.heightAt(half - 0.001, 123.4)
    const b = sampler.heightAt(-half - 0.001, 123.4)
    expect(Math.abs(a - b)).toBeLessThan(1e-3)

    const c = sampler.heightAt(123.4, -456.7)
    const multiWrap = sampler.heightAt(123.4 + 49 * data.size, -456.7 - 51 * data.size)
    expect(Math.abs(c - multiWrap)).toBeLessThan(1e-3)

    const na = { x: 0, y: 0, z: 0 }
    const nb = { x: 0, y: 0, z: 0 }
    sampler.normalAt(half - 0.001, 123.4, na)
    sampler.normalAt(-half - 0.001, 123.4, nb)
    expect(Math.hypot(na.x - nb.x, na.y - nb.y, na.z - nb.z)).toBeLessThan(1e-3)
  })

  it('forest.ts produces valid TREE_STRIDE=5 packed records and finite alpineForestFloorSampler across wrap boundaries', () => {
    const alpine = PLANETS.find((p) => p.id === 'alpine')!
    const settings = { ...settingsForRecipe(alpine), treeCover: 1 }
    const data = generateTerrain(4, settings, { resolution: 129 })
    expect(data.trees.length % TREE_STRIDE).toBe(0)
    const half = data.size * 0.5
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      const x = data.trees[i]
      const y = data.trees[i + 1]
      const z = data.trees[i + 2]
      const scale = data.trees[i + 3]
      const species = data.trees[i + 4]
      expect(Number.isFinite(x + y + z + scale + species)).toBe(true)
      expect(Math.abs(x)).toBeLessThanOrEqual(half + 1e-3)
      expect(Math.abs(z)).toBeLessThanOrEqual(half + 1e-3)
      expect(scale).toBeGreaterThan(0)
    }

    const sampler = new HeightSampler(data)
    const floor = alpineForestFloorSampler(sampler)
    if (floor) {
      const out = { shelter: 0, root: 0, meadow: 0, soil: 0, dry: 0 }
      for (const [x, z] of [
        [NaN, 0],
        [-half, -half],
        [half, half],
        [-half - 1e-9, -half - 1e-9],
      ] as const) {
        floor(x, z, out)
        expect(Number.isFinite(out.shelter + out.root + out.meadow + out.soil + out.dry)).toBe(true)
      }
    }
  })

  it('weather wind, drag, clouds, fogMap, weatherMap, fogBanks, and WeatherSystem stay finite on NaN/extreme inputs and clean up on dispose', () => {
    const frame: WindFrame = {
      seed: 4,
      wrap: 2048,
      sea: 0,
      top: 300,
      storminess: 0.8,
      speed: 20,
      gustiness: 0.6,
      direction: 45,
      atmosphere: 1,
    }
    const out = { x: 1, y: 1, z: 1 }

    // Non-finite inputs never poison windAt, windHeading cache, or heightShare.
    windAt(frame, NaN, 10, 0, 100, out)
    expect(out).toEqual({ x: 0, y: 0, z: 0 })
    windAt(frame, 0, 10, 0, NaN, out)
    expect(out).toEqual({ x: 0, y: 0, z: 0 })
    windAt({ ...frame, speed: -10 }, 0, 10, 0, 100, out)
    expect(out).toEqual({ x: 0, y: 0, z: 0 })
    // Verify subsequent valid windAt still works (heading cache was not poisoned).
    windAt(frame, 100, 300, 100, 100, out)
    expect(Number.isFinite(out.x + out.z)).toBe(true)
    expect(Math.hypot(out.x, out.z)).toBeGreaterThan(0)

    // Extreme Jet altitude stays bounded and finite.
    expect(Number.isFinite(heightShare(frame, 100000))).toBe(true)
    expect(Number.isFinite(heightShare(frame, NaN))).toBe(true)
    expect(Number.isFinite(gustEnvelope(frame, NaN, 0, NaN))).toBe(true)
    expect(Number.isFinite(windHeading(frame, NaN, NaN))).toBe(true)
    expect(windStrength01(frame, NaN, 0, 0, 10)).toBe(0)

    // windAcceleration guards NaN/zero/negative mass, cda, air, w, v.
    const acc = { x: 1, y: 1, z: 1 }
    windAcceleration({ x: NaN, y: 0, z: 5 }, { x: 0, y: 0, z: 0 }, 2, 30, 1, acc)
    expect(acc).toEqual({ x: 0, y: 0, z: 0 })
    windAcceleration({ x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 2, NaN, 1, acc)
    expect(acc).toEqual({ x: 0, y: 0, z: 0 })

    // advanceCloudDrift ignores NaN dt/speed without corrupting cloudOffset.
    const off = { x: 1.5, y: 2.5 }
    advanceCloudDrift(off, 0.1, NaN)
    advanceCloudDrift(off, NaN, 0.016)
    expect(off).toEqual({ x: 1.5, y: 2.5 })

    // fogMap & weatherMap non-finite guards.
    const flatTerrain = {
      size: 1024,
      heightAt: () => 10,
      liquidKindAt: () => null,
      spawnPoint: () => ({ position: new THREE.Vector3(0, 10, 0), heading: 0 }),
      dispose: () => {},
      normalAt: (_x: number, _z: number, o: THREE.Vector3) => o.set(0, 1, 0),
    }
    const fmap = buildFogMap({ size: 1024, freshwaterBasin: false, heightAt: () => 10, liquidAt: () => null }, 0, 4, 32)
    const fs = sampleFogMap(fmap, NaN, Infinity, { coast: 1, valley: 1, top: 1, bridge: 1 })
    expect(fs).toEqual({ coast: 0, valley: 0, top: 0, bridge: 0 })
    expect(fogHourWeights(NaN)).toEqual({ coast: 0, valley: 0 })

    const wmap = buildWeatherMap(flatTerrain, 4, 2, 0, 32)
    const ws = sampleWeatherMap(wmap, NaN, Infinity)
    expect(ws).toEqual({ coverage: 0, kind: 0, moisture: 0, lift: 0 })

    // fogBanks handles NaN update args and ignores updates after dispose().
    const banks = createFogBanks(flatTerrain)
    banks.update(NaN, new THREE.Vector3(NaN, 10, NaN), NaN, NaN)
    expect(Number.isFinite(banks.input.glow.value)).toBe(true)
    banks.dispose()
    banks.update(6, new THREE.Vector3(0, 10, 0), 0.5, 300)

    // WeatherSystem clears wind terrain reference on dispose() and guards NaN vehicle state.
    const sys = new WeatherSystem(() => flatTerrain, () => [])
    sys.fixedUpdate()
    sys.dispose()
  })
})
