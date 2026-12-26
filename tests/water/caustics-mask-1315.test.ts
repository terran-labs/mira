/**
 * Issue #1315: Above-ground terrain must never receive underwater caustics near rivers, waterfalls,
 * or elevated lakes, while genuine submerged beds (sea floor, lake beds, river beds) retain crisp
 * caustics with zero extra texture samplers or uniform buffers.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { TerrainData } from '../../src/world/terrain/generate'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { Underwater, waterUnderwater } from '../../src/world/water/underwater'
import { CAUSTIC_NO_LEVEL, causticBedLevelAt } from '../../src/world/water/waterEffectsMath'
import { resetDrawnSea } from '../../src/world/water/drawnSurface'
import { heightFog, weatherFog } from '../../src/world/weather/fog'

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  snapSeaLevel()
  resetDrawnSea()
})

function buildWaterfallTerrain(landlocked = false): {
  terrain: Terrain
  riverSurface: (x: number, z: number) => number
} {
  // River runs along x = 0 from z = 0 (y = 20) to z = -16 (y = 18.8), then drops as a steep
  // waterfall from z = -16 (y = 18.8) to z = -22 (y = 14.0) into a plunge pool at (0, -30, r = 10, y = 14.0).
  // Dry grassy hillsides sit at x = +/- 10, y = 15..17 (below the upper river's 19 m surface!).
  const points = [
    { x: 0, y: 20.0, z: 0 },
    { x: 0, y: 19.4, z: -8 },
    { x: 0, y: 18.8, z: -16 },
    { x: 0, y: 14.0, z: -22 },
    { x: 0, y: 14.0, z: -28 },
  ]
  const pool = { x: 0, z: -30, radius: 10, surface: 14.0 }
  const settings = { ...defaultTerrainSettings(), landlocked, look: 3, kind: 1, dry: 0 }
  const data = {
    size: 2048,
    settings,
    lava: {
      lake: null,
      pools: [pool],
      rivers: [{
        width: 6,
        points,
        bounds: { minX: -5, maxX: 5, minZ: -30, maxZ: 2 },
        pool,
      }],
    },
    caves: [],
  } as unknown as TerrainData

  const inPool = (x: number, z: number) => Math.hypot(x - pool.x, z - pool.z) < pool.radius
  const riverSurface = (x: number, z: number): number => {
    if (inPool(x, z)) return pool.surface
    if (Math.abs(x) < 3 && z <= 0 && z >= -28) {
      if (z >= -16) return 20.0 + ((z - 0) / -16) * (18.8 - 20.0)
      if (z >= -22) return 18.8 + ((z - -16) / -6) * (14.0 - 18.8)
      return 14.0
    }
    return landlocked ? -1e9 : seaLevel()
  }
  const groundAt = (x: number, z: number): number => {
    if (inPool(x, z)) return pool.surface - 2.0
    if (Math.abs(x) < 3 && z <= 0 && z >= -28) return riverSurface(x, z) - 1.2
    // Dry grassy hillsides beside the river and waterfall: lower than 19 m!
    if (z <= 5 && z >= -40) return 15.5
    // Shallow coastal seabed further away
    if (x > 100) return -3.5
    return 5
  }
  const terrain = {
    size: 2048,
    wrapSize: 2048,
    data,
    heightAt: groundAt,
    liquidKindAt: (x: number, z: number) => (riverSurface(x, z) > groundAt(x, z) ? 'water' : null),
    liquidHeightAt: (x: number, z: number) => riverSurface(x, z),
    liquidLevelAt: (x: number, z: number) => riverSurface(x, z),
  } as unknown as Terrain
  return { terrain, riverSurface }
}

describe('dry-ground caustics masking near rivers, waterfalls, and elevated lakes (#1315)', () => {
  it('never projects elevated river caustics onto dry hillsides when camera is in air near a waterfall', () => {
    params.set('world.seaKind', 1)
    params.set('world.seaFrozen', false)
    params.set('terrain.dry', 0)
    snapSeaLevel()
    waterUnderwater.value = true

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const { terrain } = buildWaterfallTerrain(false)
    const underwater = new Underwater({ scene, camera } as Game, terrain)

    try {
      // Exact #1315 failure mode: camera in AIR, ~1.0 m above the elevated river brink (within LENS_BAND).
      camera.position.set(0, 20.2, -10)
      camera.lookAt(0, 14, -26)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)

      const mask = underwater.causticMask
      expect(mask.bedSeaLevel).toBe(seaLevel())
      // The lens stays dry, while both elevated receivers below it still see sunlight.
      expect(causticBedLevelAt(0, -10, mask.bedSeaLevel, mask.disc, mask.riverSegs)).toBeGreaterThan(18.5)
      expect(causticBedLevelAt(0, -30, mask.bedSeaLevel, mask.disc, mask.riverSegs)).toBeCloseTo(14)
      expect(causticBedLevelAt(0, -19, mask.bedSeaLevel, mask.disc, mask.riverSegs)).toBeLessThan(14)

      // Dry grassy hillsides left and right of the waterfall (y = 15.5) must be strictly above bed caustic level.
      const leftHillLevel = causticBedLevelAt(-10, -18, mask.bedSeaLevel, mask.disc, mask.riverSegs)
      const rightHillLevel = causticBedLevelAt(10, -18, mask.bedSeaLevel, mask.disc, mask.riverSegs)
      expect(leftHillLevel).toBeLessThan(15.5)
      expect(rightHillLevel).toBeLessThan(15.5)

      // Real submerged sea floor (y = -3.5) still receives caustics under sea level (0 m).
      const seaFloorLevel = causticBedLevelAt(150, 0, mask.bedSeaLevel, mask.disc, mask.riverSegs)
      expect(seaFloorLevel - -3.5).toBeCloseTo(3.5, 2)
    } finally {
      underwater.dispose()
    }
  })

  it('confines elevated river caustics to the wet river channel and excludes waterfalls and dry banks when submerged', () => {
    params.set('world.seaKind', 1)
    params.set('world.seaFrozen', false)
    params.set('terrain.dry', 0)
    snapSeaLevel()
    waterUnderwater.value = true

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const { terrain } = buildWaterfallTerrain(false)
    const underwater = new Underwater({ scene, camera } as Game, terrain)

    try {
      // Camera submerged inside the upper river (surface ~19.25 m, camera y = 18.6 m).
      camera.position.set(0, 18.6, -10)
      camera.lookAt(0, 14, -26)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)

      const mask = underwater.causticMask
      expect(mask.riverSegs.length).toBeGreaterThan(0)
      // Plunge pool disc is also captured cleanly within its radius.
      expect(mask.disc).not.toBeNull()

      // Inside the upper river channel: submerged bed (y = 18.0) receives caustics from local surface (~19.25 m).
      const inRiverLevel = causticBedLevelAt(0, -10, mask.bedSeaLevel, mask.disc, mask.riverSegs)
      expect(inRiverLevel).toBeGreaterThan(18.5)

      // Dry grassy hillsides beside the river and waterfall (x = +/- 10) must NOT receive caustics.
      for (const [hx, hz] of [[-10, -10], [10, -10], [-10, -19], [10, -19], [-12, -30], [12, -30]]) {
        const lvl = causticBedLevelAt(hx, hz, mask.bedSeaLevel, mask.disc, mask.riverSegs)
        expect(lvl, `dry hillside (${hx}, ${hz})`).toBeLessThan(15.5)
      }

      // Steep waterfall plunging face (z = -19, drop 4.8 m over 6 m -> slope 0.8 > 0.55) is excluded.
      const waterfallFaceLevel = causticBedLevelAt(0, -19, mask.bedSeaLevel, mask.disc, mask.riverSegs)
      expect(waterfallFaceLevel).toBeLessThan(14)

      // Inside the plunge pool disc (0, -30): submerged bed (y = 12.0) keeps caustics at pool.surface (14.0).
      const inPoolLevel = causticBedLevelAt(0, -30, mask.bedSeaLevel, mask.disc, mask.riverSegs)
      expect(inPoolLevel).toBeCloseTo(14.0, 2)
    } finally {
      underwater.dispose()
    }
  })

  it('masks elevated inland lake caustics to the lake disc on landlocked worlds with no phantom sea level', () => {
    params.set('world.seaKind', 1)
    params.set('world.seaFrozen', false)
    params.set('terrain.dry', 0)
    snapSeaLevel()
    waterUnderwater.value = true

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const { terrain } = buildWaterfallTerrain(true)
    const underwater = new Underwater({ scene, camera } as Game, terrain)

    try {
      // Camera in air above a landlocked world: no sea level caustics anywhere.
      camera.position.set(0, 18, -30)
      camera.lookAt(0, 14, -30)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)
      expect(underwater.causticMask.bedSeaLevel).toBe(CAUSTIC_NO_LEVEL)

      // Camera submerged inside the elevated alpine pool (0, -30, r = 10, surface = 14.0).
      camera.position.set(0, 13.0, -30)
      camera.lookAt(12, 10, -30)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)

      const mask = underwater.causticMask
      expect(mask.bedSeaLevel).toBe(CAUSTIC_NO_LEVEL)
      expect(mask.disc).not.toBeNull()
      // Inside the pool: bed gets caustics at 14.0 m.
      expect(causticBedLevelAt(0, -30, mask.bedSeaLevel, mask.disc, mask.riverSegs)).toBeCloseTo(14.0, 2)
      // Outside the pool on a dry lower mountainside (even below 0 m!): no caustics.
      expect(causticBedLevelAt(25, -30, mask.bedSeaLevel, mask.disc, mask.riverSegs)).toBe(CAUSTIC_NO_LEVEL)
    } finally {
      underwater.dispose()
    }
  })

  it('compiles cleanly in WGSL f16, WGSL f32, and GLSL with zero extra sampled textures', () => {
    const build = (Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder, f16: boolean) => {
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      Object.assign(renderer.backend, { renderer })
      renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
      ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
      const haze = heightFog(uniform(new THREE.Color(0x6ea0cc)), uniform(0.0002))
      scene.fogNode = weatherFog(haze)
      const terrain = { size: 2048, heightAt: () => -20, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 } as unknown as Terrain
      const underwater = new Underwater({ scene, camera } as unknown as Game, terrain)
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardNodeMaterial({ color: 0x336699 }))
      scene.add(mesh, sky)
      try {
        const b = new Builder(mesh, renderer) as unknown as {
          scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown
          build(): void; fragmentShader: string
        }
        b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky]); b.fogNode = scene.fogNode
        b.build()
        return b.fragmentShader
      } finally {
        scene.remove(mesh)
        mesh.geometry.dispose()
        mesh.material.dispose()
        underwater.dispose()
      }
    }

    const f16 = build(THREE.WGSLNodeBuilder, true)
    const f32 = build(THREE.WGSLNodeBuilder, false)
    const glsl = build(THREE.GLSLNodeBuilder, false)
    expect(f16).toContain('applyCausticF16')
    expect(f16).toContain('causticRiverSegLevel')
    expect(f32).toContain('causticRiverSegLevel')
    expect(glsl).toContain('causticRiverSegLevel')
    // Zero extra sampled textures added by Underwater fogNode beyond cave sky access.
    const texDecls = [...f16.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
    expect(texDecls.length).toBeLessThanOrEqual(2)
  })
})
