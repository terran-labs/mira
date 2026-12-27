/** Everything a world is planted and strewn with, for the tests of what a player's work does to it (#542). */
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { KIND_VOLCANIC, currentTerrainSettings } from '../../src/world/terrain/settings'
import { LOOK_BADLANDS } from '../../src/world/terrain/regionalGeology'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { buildGrottoLayout, standingGrottos } from '../../src/world/terrain/Grottos'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { buildTropicFloraLayout } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { buildDesertFloraLayout } from '../../src/world/terrain/biomeFlora/desertLayout'
import { buildSpaceCrabLayout } from '../../src/world/terrain/SpaceCrabs'
import { fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { mireSites } from '../../src/world/terrain/mireFlora/grove'
import { bloomSites } from '../../src/world/terrain/starBloom/StarBlooms'
import { fireBaseGround, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { obsidianSites } from '../../src/world/terrain/obsidianFlora/grove'
import { hasGlassCountry } from '../../src/world/terrain/obsidianFlora/country'
import { badlandsPlantSites } from '../../src/world/terrain/badlandsFlora/sites'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'
import { planBands } from '../../src/world/terrain/alpineCliffs/bands'
import { plantKnobAprons } from '../../src/world/terrain/alpineCliffs/meadow'
import { plantTalus } from '../../src/world/terrain/graniteBoulders/talus'
import { someOf } from '../../src/world/terrain/madeGround'
import { buildLakeFloorLayout } from '../../src/world/terrain/LakeFloorScenery'
import { plantBankStones } from '../../src/world/terrain/LavaBankRocks'
import { waterRiverLines } from '../../src/world/water/falls'
import { faunaFrameOf, hasWorldFaunaRecipe } from '../../src/world/creatures/worldFauna'
import { SIERRA_DEER_FAMILY, homeIn } from '../../src/world/creatures/worldFauna/species'
import { SIERRA_SMALL_GROUPS } from '../../src/world/creatures/worldFauna/speciesSmall'
import { wrapCoord } from '../../shared/wrap'

export type Spot = { x: number; z: number }
export type Named = Record<string, readonly Spot[]>

/** Everything planted on one world, as plain lists of places. */
export function planted(data: TerrainData): Named {
  const s = new HeightSampler(data), n = { x: 0, y: 1, z: 0 }
  const level = (x: number, z: number, world: TerrainData) => lavaSurfaceAt(world.lava, x, z, 0)
  const wet = () => false
  const sea = data.settings.dry > 0 ? -Infinity : 0
  const made = data.made ?? data, g = new HeightSampler(made)
  const laid = buildGrottoLayout(made, (x, z) => g.heightAt(x, z), (x, z) => 1 - g.normalAt(x, z, n).y, (x, z) => level(x, z, made), wet, 1, 0, 0.5)
  const grottos = standingGrottos(s, level, laid)
  const { instances } = buildBenthicLayout(data, sea), reef: Spot[] = []
  for (let i = 0; i < instances.length; i += BENTHIC_STRIDE) reef.push({ x: instances[i], y: instances[i + 1], z: instances[i + 2], scale: instances[i + 3], yaw: instances[i + 4], kind: instances[i + 5] } as Spot)
  const bed = buildSeabedLifeLayout(data, sea, 1, false, true)
  const tropic = buildTropicFloraLayout(data, sea)
  const erratics = plantGlacialErratics(data, s), outcrops = plantAlpineOutcroppings(data, s)
  const { standing: cliffs, planned } = outcrops.length ? planBands(s, outcrops) : { standing: [], planned: [] }
  const lake = buildLakeFloorLayout(data, s), herds = faunaFrameOf(data, s), hot = fireBaseGround(s)
  // The banks as volcanics.ts lists them: every river, then the pools.
  const cell = (v: number) => Math.min(data.resolution - 1, Math.max(0, Math.round((wrapCoord(v, data.size) + data.size / 2) / data.cell)))
  const road = (x: number, z: number) => data.roadDist[cell(z) * data.resolution + cell(x)]
  const lines = data.settings.kind === KIND_VOLCANIC ? waterRiverLines(data, s, sea) ?? data.lava.rivers.map(r => r.points) : []
  const stones = plantBankStones({
    strips: lines.map((points, i) => ({ points, half: (data.lava.rivers[i].width + 1.5) / 2 })),
    discs: lines.length ? data.lava.pools : [], worldSize: data.size,
  }, { size: data.size, heightAt: (x, z) => s.heightAt(x, z), roadDistanceAt: road, world: data }, data.seed)
  return {
    'mushroom grottos': grottos.flatMap(g => g.plants),
    'mire giants': mireSites(s, level, laid),
    'star blooms': bloomSites(s, level, laid),
    'fire plants': fireSites(s, hot.liquid, hot.banks),
    'glass plants': hasGlassCountry(data) ? obsidianSites(s, laid, hot) : [],
    'badlands plants': Math.round(data.settings.look) === LOOK_BADLANDS ? badlandsPlantSites(data, s) : [],
    'ice plants': planGlacialFlora(s),
    'cascade ferns': fernSites(s).flat(),
    wrecks: buildSunkenLayout(data, sea),
    reef, 'sea cobbles': bed.cobbles, 'sea grass': bed.grass, fish: bed.fish.map(f => ({ x: f.cx, y: f.cy, z: f.cz, yaw: f.phase, scale: f.scale })), kelp: bed.kelp, seaweed: bed.seaweed, lanterns: bed.lanterns, vents: bed.vents,
    'tropic canopy': tropic.canopy, 'tropic lagoon': tropic.lagoon,
    'desert plants': buildDesertFloraLayout(data, s, level, wet).sites,
    'space crabs': buildSpaceCrabLayout(data, sea, 1).map(c => ({ ...c, x: c.homeX, z: c.homeZ })),
    'mars rocks': plantMarsRocks(data, s),
    'glacial boulders': erratics,
    outcrops, cliffs, talus: cliffs.length ? plantTalus(data, s, planned) : [],
    'knob scree': plantKnobAprons(data, s, someOf(cliffs, c => !!c.variant)),
    'shore stones': plantShoreBoulders(data, s, erratics),
    'lake logs': lake.logs.map(l => ({ x: l.start.x, y: l.start.y, z: l.start.z, yaw: l.roll, scale: l.length, kind: l.kind })),
    'beaver lodges': lake.lodges.map(l => ({ ...l.anchor.lodgeCenter, yaw: l.outX })), 'lake bubbles': lake.bubbles,
    'lava stones': stones.map(b => ({ x: b.x, y: b.y, z: b.z, yaw: b.yaw, scale: b.sx, kind: b.rank })),
    'herd homes': hasWorldFaunaRecipe(data) ? [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => homeIn(herds, g).home) : [],
  }
}

/** Where a thing stands and which of its kind it is: what a player would see change. */
export const key = (o: Spot) => {
  const p = o as Spot & { y?: number; yaw?: number; scale?: number; kind?: unknown; variant?: unknown }
  return [p.x, p.y, p.z, p.yaw, p.scale].map(v => v?.toFixed(3)).join() + `,${String(p.kind)},${String(p.variant)}`
}

/** The world somebody starting one on a planet today gets, with what a player made of it: Alpine's lakes, cliffs and herds are in no older one. */
export function world(id: string, work?: Pick<GenerateOptions, 'sculpt' | 'paths' | 'scatterKeepOut'>): TerrainData {
  applyPlanet(id, 11, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const d = generateTerrain(11, currentTerrainSettings(), work ? { ...work, made: true } : {})
  sealSeam(d)
  if (d.made) sealSeam(d.made)
  return d
}
