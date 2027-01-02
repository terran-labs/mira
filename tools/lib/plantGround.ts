/**
 * Fire's plants as the running game plants them, for a test that asks where animals and plants stand.
 *
 * Every plant draws from one stream of random numbers, so a single plant refused or allowed differently moves all that come after
 * it. The banks here are the game's (`Volcanics`: the river strips as drawn, and the river sources) and so is the liquid
 * (`ProceduralTerrain.liquidLevelAt`: the drawn river lines, and the pools inside caves and caverns). With half the planned width
 * and no sources, as tests had it before, a tree fern stood on the public Fire that nobody sees there (25 December 2026).
 */
import { chimeObstacles, singerClearings } from '../../src/world/chime/sites'
import { forestOccupancy } from '../../src/world/terrain/forest'
import type { TerrainData } from '../../src/world/terrain/generate'
import { buildGrottoLayout, worldGrottoDensity, worldGrottoSeed, worldGrottos } from '../../src/world/terrain/Grottos'
import { wrapCoord } from '../../shared/wrap'
import { fireBaseGround } from '../../src/world/terrain/fireFlora/layout'
import { KIND_VOLCANIC } from '../../src/world/terrain/settings'
import { cavernMagmaPoolSurfaceAt } from '../../src/world/terrain/caves/cavernShape'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import type { BankSources } from '../../src/world/terrain/lavaBanks'
import type { HeightSampler } from '../../src/world/terrain/sampler'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import { clipRiverAboveLevel, waterRiverLines } from '../../src/world/water/falls'

/** Still water and banks for the plant census and the animal tests. */
export function plantGround(sampler: HeightSampler, sea: number) {
  if (sampler.data.settings.kind === KIND_VOLCANIC) return fireBaseGround(sampler, sea)
  const { data } = sampler, { lava, settings, size } = data, hot = settings.dry ? -Infinity : sea
  const lines = waterRiverLines(data, sampler, sea), seated = Boolean(settings.riverSeating) && !settings.waterwaysV2
  const strips = lava.rivers.flatMap((r, i) => {
    const points = r.points.length < 2 ? [] : lines?.[i] ?? clipRiverAboveLevel(r.points, hot)
    return points.length < 2 ? [] : [{ points, half: (r.width + 1.5) * .5 }]
  })
  const sources = lava.rivers.flatMap(({ source: p }) =>
    p && (settings.dry > 0 || p.surface > hot + .02) && !data.caves?.some(c => c.poolRadius > 0 && c.poolX === p.x && c.poolZ === p.z) ? [p] : [])
  const banks: BankSources = { worldSize: size, strips, discs: [...lava.pools, ...(lava.lake ? [lava.lake] : []), ...sources] }
  const liquid = (px: number, pz: number) => {
    const x = wrapCoord(px, size), z = wrapCoord(pz, size)
    return cavernMagmaPoolSurfaceAt(data.caverns ?? [], x, z,
      springCavePoolSurfaceAt(data.caves, x, z, lavaSurfaceAt(lava, x, z, sea, lines, seated ? sampler.heightAt(x, z) : undefined)))
  }
  return { liquid, banks }
}

export function plantGrottos(sampler: HeightSampler, liquid: (x: number, z: number) => number) {
  const normal = { x: 0, y: 1, z: 0 }
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  return buildGrottoLayout(sampler.data, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y,
    liquid, (x, z) => height(x, z) <= liquid(x, z), worldGrottos.value, worldGrottoSeed.value, worldGrottoDensity.value)
}

/** The ground the game gives its animals to plan on (`ProceduralTerrain`, `clear` of the cast): off the trees, and off the Chime's plates and paths on Fire. Its loose rocks are not in it. */
export function animalGround(data: TerrainData): (x: number, z: number, radius: number) => boolean {
  const forest = forestOccupancy(data), reserved = [...chimeObstacles(data, 'steer'), ...singerClearings(data)]
  return (x, z, r) => !forest.overlaps(x, z, r) && reserved.every(p => (x - p.x) ** 2 + (z - p.z) ** 2 >= (r + p.radius) ** 2)
}
