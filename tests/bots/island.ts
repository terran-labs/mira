/**
 * The real generated island, headless: the same heights, roads, liquid and physics collider
 * the game uses, without a renderer. Lets a bot drive minutes of real terrain in a fraction
 * of a second, so driving behaviour can be judged without a browser capture.
 */
import { Vector3 } from 'three/webgpu'
import type { RAPIER } from '../../src/core/physics'
import type { BotTerrain } from '../../src/bots/BotBrain'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { rimRoadRadius } from '../../src/world/terrain/roads'
import { sharedTerrain } from '../world/sharedTerrain'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings, type TerrainSettings } from '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { worldGravity, worldLavaAltitude } from '../../shared/params'
import { spawnPointAt } from '../../src/world/terrain/spawn'

export function island(world: RAPIER.World, seed = 1, settings: Partial<TerrainSettings> = {}, seaLevel = 0, wrap = false): BotTerrain {
  const data = sharedTerrain(seed, { ...defaultTerrainSettings(), ...settings })
  const sampler = new HeightSampler(data)
  createTerrainCollider(world, data)
  const rim = data.roads.find(r => r.kind === 'rim'), v = data.layout.volcano
  return {
    size: data.size,
    // The game's worlds always wrap now; tests opt in, so the plain island stays available.
    ...(wrap ? { wrapSize: data.size } : {}),
    heightAt: (x, z) => sampler.heightAt(x, z),
    normalAt: (x, z, out) => sampler.normalAt(x, z, out),
    liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, seaLevel),
    spawnPoint: i => { const s = spawnPointAt(sampler, i); return { position: new Vector3(s.x, s.y, s.z), heading: s.heading } },
    roadPaths: () => data.roads,
    // As the game's own accessor (ProceduralTerrain.summit): a world has its summit whether or
    // not a spur is laid to it. Where the summit road stops at a built place and lays none
    // (#1009), the ring's radius is the planned one and its height that place's.
    summit: () => ({
      x: v.x, z: v.z,
      rimRadius: rim ? rim.points.reduce((sum, p) => sum + Math.hypot(p.x - v.x, p.z - v.z), 0) / rim.points.length : rimRoadRadius(data),
      rimHeight: rim ? rim.points.reduce((sum, p) => sum + p.y, 0) / rim.points.length
        : data.roadSummit?.y ?? sampler.heightAt(v.x + rimRoadRadius(data), v.z),
      lake: data.lava.lake ? { radius: data.lava.lake.radius, surface: data.lava.lake.surface } : null,
    }),
    dispose() {},
  } as BotTerrain
}

/**
 * A named planet as the game builds it: its recipe applied through the parameter registry
 * (terrain shape, sea, gravity), then the island generated from the resulting settings.
 * Returns the gravity too, for the physics world. Call `resetPlanet()` afterwards so the
 * next test starts from the default world.
 */
export function applyPlanetForTest(id: string, seed: number): { settings: TerrainSettings; gravity: number; seaLevel: number } {
  applyPlanet(id, seed, { source: 'preset' })
  return { settings: currentTerrainSettings(), gravity: worldGravity.value, seaLevel: worldLavaAltitude.value }
}
export function resetPlanet(): void { applyPlanet('volcanic', 1, { source: 'preset' }) }
