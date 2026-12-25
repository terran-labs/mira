/**
 * The whales' sky floor (issue #1089) in the game: the site for the world in play and the system
 * that draws it.
 *
 * The owner, 24 December 2026, of the Tropic's whales: "Thinkers first. They rise at night to
 * study the sky, lay the seabed out to match it, have worked out the lights are worlds, and were
 * expecting you." This is the seabed laid out to match it: pale stones on the deep bed, one for
 * each world, each lying under its light and moved as the worlds move.
 *
 * The site is found again when the world or its settled sea changes, or the floor's radius does.
 * Every input is the room's (seed, terrain, settings, clock), so every client sees the same floor.
 */
import type { Mesh } from 'three/webgpu'
import { worldLavaAltitude } from '../../../../shared/params'
import { skyFloorRadius } from '../../../../shared/skyFloorParams'
import type { Game, System } from '../../../core/Game'
import { currentPlanet } from '../../planets'
import type { TerrainData } from '../../terrain/generate'
import { HeightSampler } from '../../terrain/sampler'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { whaleSharkWorldOf } from '../../water/whaleSharks/world'
import { findSkyFloorSite, hasSkyFloor, type SkyFloorSite } from './site'
import { SkyFloor } from './SkyFloor'

export interface SkyFloorGameHooks {
  /** The generated world in play, or null before one exists. */
  data(): TerrainData | null
}

export function mountSkyFloor(game: Game, hooks: SkyFloorGameHooks): System & { floor: SkyFloor; site(): SkyFloorSite | null } {
  const floor = new SkyFloor(game.scene)
  let key = ''
  let lastData: TerrainData | null = null
  let site: SkyFloorSite | null = null
  const settle = (): void => {
    const data = hooks.data()
    if (!data) return
    // The settled sea (the target of its glide), so a rising sea lays the floor once, not every frame.
    const sea = worldLavaAltitude.value, seaKind = worldSeaKind.value, frozen = seaFrozen()
    const radius = skyFloorRadius.value
    const k = `${sea}|${seaKind}|${frozen}|${radius}`
    if (data === lastData && k === key) return
    lastData = data
    key = k
    site = null
    if (hasSkyFloor(data, sea, seaKind, frozen)) {
      site = findSkyFloorSite(data, sea, SkyFloor.reach(radius), whaleSharkWorldOf(data, { sea, seaKind, frozen }))
    }
    if (!site) { floor.place(null, null, radius); return }
    const sampler = new HeightSampler(data)
    floor.place(site, { seed: data.seed, size: data.size, recipe: currentPlanet().id, heightAt: (x, z) => sampler.heightAt(x, z) }, radius)
  }
  // Whether this world lays a floor at all, cheaply: asked before the site is found.
  const wanted = (): boolean => {
    const data = hooks.data()
    return data !== null && hasSkyFloor(data, worldLavaAltitude.value, worldSeaKind.value, seaFrozen())
  }
  // The floor is hidden until the camera is near, so its shaders are built under the covered entry
  // (and behind the veil of a quality change), never on the way down.
  const warm = (): Iterable<Mesh> => wanted() ? floor.warmMeshes() : []
  return {
    floor,
    site: () => site,
    precompileMeshes: warm,
    precompileQualityMeshes: warm,
    // Find the site under the covered entry, not in the first frame of play: it reads the bed and
    // the reef, wreck and cave layouts the whale shark planner reads.
    warmCpuDuringBatch: async (yieldFrame: (label: string) => Promise<void>) => {
      await yieldFrame('sky floor')
      settle()
    },
    renderUpdate: () => {
      settle()
      floor.update(game.camera.position)
    },
    dispose: () => floor.dispose(),
  }
}
