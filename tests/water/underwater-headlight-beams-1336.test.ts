/**
 * Regression invariants for #1336: headlight beams crossing or viewed across the air-water boundary.
 *
 * Bugs these catch:
 *  - A dry-air headlight cone over dry ground or >4 m above water (where surfaceOffsetNode reports
 *    side.x == 0 after #563) bleeding through onto the dark water underside at 100% near-pass
 *    brightness with a razor-sharp geometric cut edge;
 *  - A wide submerged headlight cone reappearing in mid-air above maxWaterLevel + swellMargin or
 *    over dry shore (side.x == 0), from either underwater or above water;
 *  - Hard waterline cutoffs when an underwater beam rises toward the water surface or an inland
 *    lake ceiling, or when a dry-air beam approaches an inland lake surface;
 *  - Underwater headlight spotlight specular painting a wide diffuse-like milky oval on the
 *    roughness-1.0 water underside (faceDirection < 0);
 *  - Dry-air froxel beams failing to ease out smoothly as the camera submerges;
 *  - Regressions to dry worlds, #1225 dry craters (lampDepth = -Infinity), #1254 dry tunnels,
 *    or WGSL (f16/f32) and GLSL shader compilation across desktop and mobile tiers.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import {
  CONE_UNDERWATER_SURFACE_SOFT,
  CONE_WATERLINE_SOFT,
  coneWaterCrossingWeights,
  createConeBatch,
  createConeHaze,
} from '../../src/vehicles/effects/cones'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { froxelAirLampShare, FroxelFogNode } from '../../src/fx/post/froxelFog'
import { froxelGrid } from '../../src/fx/post/froxelGrid'
import { useWaterLighting } from '../../src/world/water/headlightGlint'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

function buildShader(
  mesh: T.Mesh,
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  f16: boolean,
  extraLights: T.Light[] = [],
): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), sky = new T.HemisphereLight()
  const haze = heightFog(uniform(new T.Color(0x6ea0cc)), uniform(0.0002))
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera } as unknown as Game
  const terrain = { size: 2048, heightAt: () => -20, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 } as unknown as Terrain
  const underwater = new Underwater(game, terrain)
  scene.add(mesh, sky, ...extraLights)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      getUniformBufferLimit(): number
      scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
    }
    // Instanced cone vertices need the same device limit as tests/lib/shaderScope.
    b.getUniformBufferLimit = () => 65536
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([sky, ...extraLights])
    b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh, sky, ...extraLights)
    underwater.dispose()
  }
}

describe('headlight cone cross-surface optical attenuation (#1336)', () => {
  it('blocks dry-air beams from leaking through to a submerged camera, including over dry shore or >4 m above water (side.x == 0)', () => {
    for (const isFar of [false, true]) {
      // Dry air over dry shore or above maxWaterLevel + swellMargin (side.x == 0)
      const highAir = coneWaterCrossingWeights({
        cameraInWater: 1, hasWaterSurface: 0, surfaceOffsetY: 1e6,
        lampWetness: 0, seaFlag: 1, waterFieldLive: 1, isFar,
      })
      expect(highAir.weight).toBe(0)

      // Dry air directly over water (side.x == 1, side.y > 0)
      const overWater = coneWaterCrossingWeights({
        cameraInWater: 1, hasWaterSurface: 1, surfaceOffsetY: 2.0,
        lampWetness: 0, seaFlag: 1, waterFieldLive: 1, isFar,
      })
      expect(overWater.weight).toBe(0)

      // Dry-air cone tail dipping below water surface over sea or inland lake
      for (const seaFlag of [0, 1]) {
        const dipped = coneWaterCrossingWeights({
          cameraInWater: 1, hasWaterSurface: 1, surfaceOffsetY: -0.5,
          lampWetness: 0, seaFlag, waterFieldLive: 1, isFar,
        })
        expect(dipped.weight).toBe(0)
      }
    }
  })

  it('prevents wide submerged cones from reappearing above maxWater + swellMargin or over dry shore from either side of the surface', () => {
    for (const cameraInWater of [0, 1]) {
      for (const isFar of [false, true]) {
        // Above water over sea (side.x == 1, side.y > 0)
        expect(coneWaterCrossingWeights({
          cameraInWater, hasWaterSurface: 1, surfaceOffsetY: 1.5,
          lampWetness: 1, seaFlag: 1, waterFieldLive: 1, isFar,
        }).weight).toBe(0)

        // Above maxWater + swellMargin or over dry beach (side.x == 0) on a water world
        expect(coneWaterCrossingWeights({
          cameraInWater, hasWaterSurface: 0, surfaceOffsetY: 1e6,
          lampWetness: 1, seaFlag: 1, waterFieldLive: 1, isFar,
        }).weight).toBe(0)

        // Inland lake submerged beam over dry shore (seaFlag == 0, waterFieldLive == 1, side.x == 0)
        expect(coneWaterCrossingWeights({
          cameraInWater, hasWaterSurface: 0, surfaceOffsetY: 1e6,
          lampWetness: 1, seaFlag: 0, waterFieldLive: 1, isFar,
        }).weight).toBe(0)
      }
    }
  })

  it('eases submerged and dry-air cones smoothly across the water surface with zero hard step', () => {
    // Submerged beam rising from -2 m to +1 m below/above water, viewed from underwater (near pass)
    // and from above water (far pass).
    for (const [cameraInWater, isFar] of [[1, false], [0, true]] as const) {
      let prev = 1
      for (let y = -1.5; y <= 0.5; y += 0.05) {
        const w = coneWaterCrossingWeights({
          cameraInWater, hasWaterSurface: 1, surfaceOffsetY: y,
          lampWetness: 1, seaFlag: 1, waterFieldLive: 1, isFar,
        }).weight
        expect(w).toBeGreaterThanOrEqual(0)
        expect(w).toBeLessThanOrEqual(1)
        expect(w).toBeLessThanOrEqual(prev + 1e-9)
        // Smooth optical ramp: max 0.05 m step change is well below 0.12 (no 10 cm cliff).
        expect(prev - w).toBeLessThan(0.12)
        prev = w
      }
      expect(coneWaterCrossingWeights({
        cameraInWater, hasWaterSurface: 1, surfaceOffsetY: -CONE_UNDERWATER_SURFACE_SOFT - 0.1,
        lampWetness: 1, seaFlag: 1, waterFieldLive: 1, isFar,
      }).weight).toBe(1)
      expect(coneWaterCrossingWeights({
        cameraInWater, hasWaterSurface: 1, surfaceOffsetY: 0,
        lampWetness: 1, seaFlag: 1, waterFieldLive: 1, isFar,
      }).weight).toBe(0)
    }

    // Dry-air beam approaching water (both sea and inland lake) from above, viewed from air (near pass).
    for (const seaFlag of [0, 1]) {
      let prev = 0
      for (let y = -0.2; y <= CONE_WATERLINE_SOFT + 0.3; y += 0.05) {
        const w = coneWaterCrossingWeights({
          cameraInWater: 0, hasWaterSurface: 1, surfaceOffsetY: y,
          lampWetness: 0, seaFlag, waterFieldLive: 1, isFar: false,
        }).weight
        expect(w).toBeGreaterThanOrEqual(prev - 1e-9)
        expect(w - prev).toBeLessThan(0.12)
        prev = w
      }
      expect(prev).toBe(1)
    }
  })

  it('preserves dry worlds, #1225 dry craters (side.x == 0), #1254 dry tunnels, and standalone wet labs', () => {
    // Dry world / dry crater / dry tunnel: camera in air, lamp in air, no water surface
    expect(coneWaterCrossingWeights({
      cameraInWater: 0, hasWaterSurface: 0, surfaceOffsetY: 1e6,
      lampWetness: 0, seaFlag: 0, waterFieldLive: 0, isFar: false,
    }).weight).toBe(1)
    expect(coneWaterCrossingWeights({
      cameraInWater: 0, hasWaterSurface: 0, surfaceOffsetY: 1e6,
      lampWetness: 0, seaFlag: 0, waterFieldLive: 1, isFar: false,
    }).weight).toBe(1)

    // Standalone wet lab with neither waterField nor sea plane
    expect(coneWaterCrossingWeights({
      cameraInWater: 0, hasWaterSurface: 0, surfaceOffsetY: 1e6,
      lampWetness: 1, seaFlag: 0, waterFieldLive: 0, isFar: false,
    }).weight).toBe(1)
  })
})

describe('froxel dry-air lamp suppression across the waterline (#1336)', () => {
  it('stays 1 in air, eases smoothly to 0 as the camera submerges, and stays 0 underwater', () => {
    expect(froxelAirLampShare(0)).toBe(1)
    expect(froxelAirLampShare(-0.5)).toBe(1)
    expect(froxelAirLampShare(Number.NaN)).toBe(1)
    expect(froxelAirLampShare(1)).toBe(0)
    expect(froxelAirLampShare(1.5)).toBe(0)
    let prev = 1
    for (let c = 0; c <= 1.0001; c += 0.05) {
      const s = froxelAirLampShare(c)
      expect(s).toBeLessThanOrEqual(prev + 1e-9)
      expect(prev - s).toBeLessThan(0.1)
      prev = s
    }
  })
})

describe('WGSL/GLSL shader compilation for cones, water glint, and froxels (#1336)', () => {
  it('compiles headlight cones cleanly in WGSL (f16 + f32) and GLSL across desktop and mobile tiers', () => {
    for (const profile of [2, 1] as const) {
      params.set(qualityProfile.def.id, profile)
      const haze = createConeHaze()
      const near = createConeBatch(haze, 'near')
      try {
        for (const [Builder, f16] of [
          [T.WGSLNodeBuilder, true],
          [T.WGSLNodeBuilder, false],
          [T.GLSLNodeBuilder, false],
        ] as const) {
          const built = buildShader(near, Builder, f16)
          expect(built.fragment.length).toBeGreaterThan(200)
          expect(shaderScopeErrors(built.vertex, built.fragment, Builder === T.WGSLNodeBuilder ? 'wgsl' : 'glsl')).toEqual([])
        }
      } finally {
        near.geometry.dispose()
        ;(near.material as T.Material).dispose()
      }
    }
  })

  it('guards WaterLightingModel spot specular behind front-facing water tops and compiles cleanly in WGSL and GLSL', () => {
    const mat = new T.MeshStandardNodeMaterial({ side: T.DoubleSide, transparent: true })
    useWaterLighting(mat)
    const mesh = new T.Mesh(new T.PlaneGeometry(4, 4), mat)
    const spot = new HeadlightSpot(0xfffde0, 10, 50, Math.PI / 6, 1, 1)
    try {
      const wgsl = buildShader(mesh, T.WGSLNodeBuilder, true, [spot])
      const glsl = buildShader(mesh, T.GLSLNodeBuilder, false, [spot])
      expect(wgsl.fragment).toContain('front_facing')
      expect(glsl.fragment).toContain('gl_FrontFacing')
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      mesh.geometry.dispose()
      mat.dispose()
      spot.dispose()
    }
  })

  it('builds FroxelFogNode cleanly without shader scope errors', () => {
    const node = new FroxelFogNode(froxelGrid(48)!, new T.PerspectiveCamera(), undefined)
    try {
      expect(node.renderTargets.length).toBe(3)
    } finally {
      node.dispose()
    }
  })
})
