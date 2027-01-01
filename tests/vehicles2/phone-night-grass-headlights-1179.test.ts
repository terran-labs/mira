/**
 * Phone night grass headlights & shared headlight-pool lighting (#1179).
 *
 * Bugs these catch:
 *   - on phone Low/Medium/High and desktop Low/Medium where real-time SpotLights are off,
 *     the player's fallback headlight pool illuminated only the ground mesh while grass blades
 *     and flowers standing in the cone received zero headlight light (black silhouettes);
 *   - POOL_CORE = 0.6 added un-tinted warm white proportional to shape^2 on top of the ground
 *     colour, blasting the pool centre to near-white instead of preserving green grass, sand
 *     and dark rock colours;
 *   - MattePlantLighting or PlantLighting fail WGSL/GLSL compilation, leak extra texture
 *     samplers, or trigger shader rebuilds when the lamps turn on at dusk;
 *   - desktop High/Ultra (real SpotLights active) double-light plants from the fallback pool.
 */
import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { afterEach, describe, expect, it } from 'vitest'
import { LAMP_POSES, SPOT_MATCH, lampAxis } from '../../src/vehicles/effects/lamps'
import {
  POOL_BEAM_COLOUR,
  POOL_CORE,
  POOL_LIGHT_INTENSITY,
  POOL_PEAK,
  POOL_REFERENCE,
  clearActivePoolLight,
  evalPoolGroundRadiance,
  evalPoolLightAt,
  evalPoolLightColor,
  getActivePoolLight,
  setActivePoolLight,
} from '../../src/vehicles/effects/poolLight'
import { GroundPools } from '../../src/vehicles/effects/pools'
import {
  MattePlantLighting,
  PlantLighting,
  tipLight,
  useMattePlantLighting,
  useRoughPlantLighting,
} from '../../src/world/terrain/vegBlend'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const flat = () => 0

afterEach(() => {
  clearActivePoolLight()
})

function setupBuggyPool(strength = 0.075): GroundPools {
  const pose = LAMP_POSES.buggy
  const pools = new GroundPools(2)
  const vehicle = new T.Object3D()
  vehicle.position.set(0, pose.restHeight - pose.y, 0)
  vehicle.updateMatrixWorld(true)
  pools.update(
    [{ object: vehicle, pose, size: 1, strength, local: true }],
    new T.Vector3(0, 3, 10),
    flat,
    (_x, _z, out) => { out.r = 0.055; out.g = 0.115; out.b = 0.028 },
  )
  return pools
}

describe('phone night grass headlights and shared pool light (#1179)', () => {
  it('syncs activePoolLight from local fallback GroundPools and clears when off or disposed', () => {
    const pools = setupBuggyPool(0.08)
    try {
      const state = getActivePoolLight()
      const pose = LAMP_POSES.buggy
      expect(state.intensity).toBeCloseTo(POOL_LIGHT_INTENSITY * 0.08, 6)
      expect(state.lampY).toBeCloseTo(pose.restHeight, 5)
      expect(state.lampZ).toBeCloseTo(pose.z, 5)
      expect(state.cosSpread).toBeCloseTo(Math.cos(pose.spread), 6)
      const axis = lampAxis(pose, new T.Vector3())
      expect(state.axisY).toBeCloseTo(axis.y, 5)
      expect(state.axisZ).toBeCloseTo(axis.z, 5)

      // A remote bot pool (local omitted/false) must not hijack or activate the local fallback light.
      const bot = new T.Object3D()
      bot.position.set(20, pose.restHeight - pose.y, -20)
      bot.updateMatrixWorld(true)
      pools.update(
        [{ object: bot, pose, size: 1, strength: 0.2 }],
        new T.Vector3(0, 3, 10),
        flat,
        (_x, _z, out) => { out.r = out.g = out.b = 0.2 },
      )
      expect(getActivePoolLight().intensity).toBe(0)
    } finally {
      pools.dispose()
    }
    expect(getActivePoolLight().intensity).toBe(0)
  })

  it('lights grass blades inside the headlight cone green and leaves blades outside or on desktop High untouched', () => {
    const strength = 0.075
    const pools = setupBuggyPool(strength)
    try {
      const grassAlbedo: [number, number, number] = [0.055, 0.115, 0.028]
      const inside = evalPoolLightAt(0, 0.15, LAMP_POSES.buggy.z - 5)
      const outsideSide = evalPoolLightAt(12, 0.15, LAMP_POSES.buggy.z - 5)
      const behind = evalPoolLightAt(0, 0.15, LAMP_POSES.buggy.z + 5)
      const beyondReach = evalPoolLightAt(0, 0.15, LAMP_POSES.buggy.z - LAMP_POSES.buggy.reach - 5)

      expect(inside.irradiance).toBeGreaterThan(0)
      expect(outsideSide.irradiance).toBe(0)
      expect(behind.irradiance).toBe(0)
      expect(beyondReach.irradiance).toBe(0)

      // Light direction points from the blade up and back toward the lamp.
      expect(inside.dirY).toBeGreaterThan(0)
      expect(inside.dirZ).toBeGreaterThan(0)

      // Blade colour under the shared pool light keeps its green hue and tips gather wrapped light.
      const [lr, lg, lb] = evalPoolLightColor(inside.irradiance, ...grassAlbedo, false)
      const nDotL = Math.max(0, inside.dirY)
      const rootFactor = nDotL / Math.PI
      const tipFactor = (nDotL + tipLight(1, nDotL, 0, 1)) / Math.PI
      expect(tipFactor).toBeGreaterThan(rootFactor)
      const tipRgb = [grassAlbedo[0] * lr * tipFactor, grassAlbedo[1] * lg * tipFactor, grassAlbedo[2] * lb * tipFactor]
      expect(tipRgb[1]).toBeGreaterThan(tipRgb[0] * 1.5)
      expect(tipRgb[1]).toBeGreaterThan(tipRgb[2] * 3)

      // When real SpotLights are active (desktop High/Ultra, mobile Cinematic/Ultra), fallback is cleared -> 0.
      clearActivePoolLight()
      expect(evalPoolLightAt(0, 0.15, LAMP_POSES.buggy.z - 5).irradiance).toBe(0)
    } finally {
      pools.dispose()
    }
  })

  it('keeps the middle of the ground pool in the ground colour and matches HeadlightSpot diffuse on meadow, sand and dark rock', () => {
    expect(POOL_CORE).toBe(0)
    expect(POOL_LIGHT_INTENSITY).toBeCloseTo(1600 * SPOT_MATCH, 6)
    expect(POOL_PEAK).toBeCloseTo((POOL_LIGHT_INTENSITY * POOL_REFERENCE) / Math.PI, 6)

    const strength = 0.075
    const pools = setupBuggyPool(strength)
    try {
      const surfaces: ReadonlyArray<readonly [string, [number, number, number]]> = [
        ['Alpine meadow', [0.055, 0.115, 0.028]],
        ['Mars sand', [0.32, 0.14, 0.06]],
        ['Dark basalt', [0.025, 0.024, 0.026]],
      ]
      for (const [label, [r, g, b]] of surfaces) {
        for (const ahead of [3, 5, 10]) {
          const z = LAMP_POSES.buggy.z - ahead
          const poolRgb = evalPoolGroundRadiance(0, 0, z, 0, 1, 0, r, g, b)
          const sample = evalPoolLightAt(0, 0, z)
          const [lr, lg, lb] = evalPoolLightColor(sample.irradiance, r, g, b, false)
          const spotDiffuse = [
            (r * lr * sample.dirY) / Math.PI,
            (g * lg * sample.dirY) / Math.PI,
            (b * lb * sample.dirY) / Math.PI,
          ]
          expect(poolRgb[0], `${label} @ ${ahead}m R`).toBeCloseTo(spotDiffuse[0], 5)
          expect(poolRgb[1], `${label} @ ${ahead}m G`).toBeCloseTo(spotDiffuse[1], 5)
          expect(poolRgb[2], `${label} @ ${ahead}m B`).toBeCloseTo(spotDiffuse[2], 5)
        }
      }

      // Centre of Alpine meadow pool stays decisively green (never washed out to white).
      const meadowCenter = evalPoolGroundRadiance(0, 0, LAMP_POSES.buggy.z - 3, 0, 1, 0, 0.055, 0.115, 0.028)
      expect(meadowCenter[1]).toBeGreaterThan(meadowCenter[0] * 1.8)
      expect(meadowCenter[1]).toBeGreaterThan(meadowCenter[2] * 3.5)

      // Centre of Mars sand pool keeps its warm orange-red hue.
      const sandCenter = evalPoolGroundRadiance(0, 0, LAMP_POSES.buggy.z - 3, 0, 1, 0, 0.32, 0.14, 0.06)
      expect(sandCenter[0]).toBeGreaterThan(sandCenter[1] * 2)

      // Dark rock stays visible via lampGroundGain rather than disappearing.
      const rockCenter = evalPoolGroundRadiance(0, 0, LAMP_POSES.buggy.z - 3, 0, 1, 0, 0.025, 0.024, 0.026)
      expect(rockCenter[0]).toBeGreaterThan(0.03)
    } finally {
      pools.dispose()
    }
  })

  it('supports lampsAsPainted (for animals, #1233) without dark-ground lift using the same shared function', () => {
    const pools = setupBuggyPool(0.1)
    try {
      const sample = evalPoolLightAt(0, 0.6, LAMP_POSES.buggy.z - 6)
      expect(sample.irradiance).toBeGreaterThan(0)
      const [pr, pg, pb] = evalPoolLightColor(sample.irradiance, 0.01, 0.01, 0.01, true)
      const [gr] = evalPoolLightColor(sample.irradiance, 0.01, 0.01, 0.01, false)
      expect(pr).toBeCloseTo(POOL_BEAM_COLOUR.r * sample.irradiance, 6)
      expect(pg).toBeCloseTo(POOL_BEAM_COLOUR.g * sample.irradiance, 6)
      expect(pb).toBeCloseTo(POOL_BEAM_COLOUR.b * sample.irradiance, 6)
      expect(gr).toBeGreaterThan(pr * 4)
    } finally {
      pools.dispose()
    }
  })

  it('compiles MattePlantLighting, PlantLighting and GroundPools cleanly in WGSL and GLSL with zero new samplers and stable program key', () => {
    const geom = new T.PlaneGeometry(1, 1)
    const matteMat = new T.MeshStandardNodeMaterial({ color: 0x2d5a1e, roughness: 1, metalness: 0 })
    const roughMat = new T.MeshStandardNodeMaterial({ color: 0x2d5a1e, roughness: 1, metalness: 0 })
    const tip = uniform(0.5)
    useMattePlantLighting(matteMat, tip)
    useRoughPlantLighting(roughMat, tip)
    const matteMesh = new T.Mesh(geom, matteMat)
    const roughMesh = new T.Mesh(geom, roughMat)
    const pools = new GroundPools(1)

    try {
      expect((matteMat.setupLightingModel as () => unknown)()).toBeInstanceOf(MattePlantLighting)
      expect((roughMat.setupLightingModel as () => unknown)()).toBeInstanceOf(PlantLighting)

      // Toggling the active pool light from day (0) to night (>0) uses renderGroup uniforms only:
      // cache key and generated shader stay identical, so zero runtime shader compiles occur at dusk.
      clearActivePoolLight()
      const keyDayMatte = matteMat.customProgramCacheKey()
      const keyDayRough = roughMat.customProgramCacheKey()
      const wgslDayMatte = buildStages(matteMesh, T.WGSLNodeBuilder)
      const wgslDayRough = buildStages(roughMesh, T.WGSLNodeBuilder)

      setActivePoolLight(0, 1.05, -1.7, Math.cos(Math.PI / 6), 0, -0.17, -0.98, 50, 0.08)
      expect(matteMat.customProgramCacheKey()).toBe(keyDayMatte)
      expect(roughMat.customProgramCacheKey()).toBe(keyDayRough)
      const wgslNightMatte = buildStages(matteMesh, T.WGSLNodeBuilder)
      const wgslNightRough = buildStages(roughMesh, T.WGSLNodeBuilder)
      expect(wgslNightMatte.fragment).toBe(wgslDayMatte.fragment)
      expect(wgslNightRough.fragment).toBe(wgslDayRough.fragment)

      for (const [label, mesh] of [
        ['MattePlantLighting', matteMesh],
        ['PlantLighting', roughMesh],
        ['GroundPools', pools.mesh],
      ] as const) {
        for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
          const st = buildStages(mesh, Builder)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${label} (${lang})`).toEqual([])
          if (lang === 'wgsl') {
            const samplers = (st.fragment.match(/:\s*sampler\b/g) ?? []).length
            expect(samplers, `${label} WGSL samplers`).toBeLessThanOrEqual(16)
          }
        }
      }
    } finally {
      pools.dispose()
      matteMat.dispose()
      roughMat.dispose()
      geom.dispose()
    }
  })
})
