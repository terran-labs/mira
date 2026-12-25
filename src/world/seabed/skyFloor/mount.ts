/**
 * The whales' sky floor (issue #1089) in the game: the site for the world in play and the system
 * that draws it.
 *
 * The owner, 24 December 2026, of the Tropic's whales: "Thinkers first. They rise at night to
 * study the sky, lay the seabed out to match it, have worked out the lights are worlds, and were
 * expecting you." This is the seabed laid out to match it: pale stones on the deep bed, one for
 * each world, each lying under its light and moved as the worlds move.
 *
 * The site is found again when the world or its settled sea changes, or the floor's radius does: once
 * after a drag of a slider, and at once for a new world or another kind of sea.
 * Every input is the room's (seed, terrain, settings, clock), so every client sees the same floor.
 */
import type { Mesh } from 'three/webgpu'
import { worldLavaAltitude } from '../../../../shared/params'
import { skyFloorRadius } from '../../../../shared/skyFloorParams'
import { DragWait } from '../../../core/dragWait'
import type { Game, System } from '../../../core/Game'
import { currentPlanet } from '../../planets'
import { seaLevel } from '../../seaLevel'
import { sunSpatialScale } from '../../sky/skyParams'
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
  /** Told where the centre stone lies, or null for none, whenever that may have changed: the map's mark and Search read it from there. */
  placed?(site: { x: number; z: number } | null): void
}

/**
 * The world as it was first made. Somebody building or digging (#542) hands over new data at every
 * stroke, and the floor must not move to other ground for it: the site is chosen on the made world,
 * and only the stones' heights follow the ground as it is now. `made` arrives with #542; without it
 * the data is the made world.
 */
const madeWorld = (data: TerrainData): TerrainData => (data as TerrainData & { made?: TerrainData }).made ?? data

/** The same made world, whether or not it is the same object: taking back every stroke makes it afresh (#542). */
const sameWorld = (a: TerrainData | null, b: TerrainData): boolean => a === b || (a !== null
  && a.seed === b.seed && a.size === b.size && a.resolution === b.resolution && JSON.stringify(a.settings) === JSON.stringify(b.settings))

export function mountSkyFloor(game: Game, hooks: SkyFloorGameHooks): System & { readonly floor: SkyFloor | null; site(): SkyFloorSite | null; readonly searchMs: number } {
  /** Built when a world first wants one: every other world makes no shape and no material. */
  let floor: SkyFloor | null = null
  let key = '', seaWas = ''
  const drag = new DragWait()
  let lastData: TerrainData | null = null
  let lastMade: TerrainData | null = null
  let site: SkyFloorSite | null = null
  let searchMs = 0
  /**
   * Whether this world lays a floor, cheaply: asked before the site is found. The quality level is
   * left out on purpose. Auto can climb in play from a level that draws no floor to one that does,
   * so the site and shaders are ready from the covered entry, and `update` hides the floor.
   */
  const wanted = (data: TerrainData | null): data is TerrainData =>
    data !== null && hasSkyFloor(madeWorld(data), worldLavaAltitude.value, worldSeaKind.value, seaFrozen())
  const settle = (covered = false): void => {
    const data = hooks.data()
    if (!data) return
    // The settled sea (the target of its glide), so a rising sea lays the floor once, not every frame.
    const sea = worldLavaAltitude.value, seaKind = worldSeaKind.value, frozen = seaFrozen()
    const radius = skyFloorRadius.value
    const seaNow = `${seaKind}|${frozen}`, dials = `${sea}|${radius}|${sunSpatialScale.value}`, k = `${seaNow}|${dials}`
    const moving = drag.moving(dials)
    if (data === lastData && (k === key || (moving && !covered && seaNow === seaWas))) return
    const made = madeWorld(data)
    if (k !== key || !sameWorld(lastMade, made)) {
      site = null
      if (wanted(data)) {
        const start = performance.now()
        site = findSkyFloorSite(made, sea, SkyFloor.reach(radius), whaleSharkWorldOf(made, { sea, seaKind, frozen }))
        searchMs = performance.now() - start
      }
    }
    hooks.placed?.(site)
    lastData = data
    lastMade = made
    key = k
    seaWas = seaNow
    if (!site) { floor?.place(null, null, radius); return }
    const sampler = new HeightSampler(data)
    floor ??= new SkyFloor(game.scene)
    floor.place(site, { seed: data.seed, size: data.size, recipe: currentPlanet().id, sea, heightAt: (x, z) => sampler.heightAt(x, z) }, radius)
  }
  // The floor is hidden until the camera is near, so its shaders are built under the covered entry,
  // never on the way down.
  const warm = (): Iterable<Mesh> => wanted(hooks.data()) ? (floor ??= new SkyFloor(game.scene)).warmMeshes() : []
  return {
    get floor() { return floor },
    site: () => site,
    /** How long the last site search took, for diagnostics. */
    get searchMs() { return searchMs },
    precompileMeshes: warm,
    precompileQualityMeshes: warm,
    // Find the site under the covered entry, not in the first frame of play: it reads the bed and
    // the reef, wreck and cave layouts the whale shark planner reads.
    warmCpuDuringBatch: async (yieldFrame: (label: string) => Promise<void>) => {
      if (wanted(hooks.data())) await yieldFrame('sky floor')
      settle(true) // In a world without a floor too: the last world's must not stay on the map.
    },
    renderUpdate: () => {
      settle()
      floor?.update(game.camera.position, seaLevel())
    },
    dispose: () => { hooks.placed?.(null); floor?.dispose() },
  }
}
