/**
 * Blocking Biome Canon invariants (#1296 Phases 2 & 3).
 *
 * Catches:
 *   1. Any stored recipe missing from or inconsistent with `BIOME_CANON`, or an unknown look
 *      leaking optional features.
 *   2. Any registered cast family bypassing `biomeCanon.ts` (two-way check against `CAST`).
 *   3. Any of the P0/P1 cross-biome leaks:
 *      - Glacial hot springs, woodland mushrooms, warm ocean jellies/mantas/sharks/crabs/coral
 *        (including in deep open ice leads and when thawed)
 *      - Frozen or drowned hot springs / waterfalls advertised in Search or waterfall audio
 *      - Moon impact crater labeled as a volcano or shape-0 Moon/Mars enabling lava heat shimmer
 *      - Desert / Badlands / Fire / Obsidian woodland mushroom stands and Badlands lore mismatch
 *      - Thawed Glacial floating ice haul-outs and refrozen Tropic retaining living coral
 *      - Freshwater ice-lid fish clearance and salinity disagreement between waterBody & waterProperties
 *      - Custom treeCover / shape / Sierra relief / dry+landlocked leaks
 *      - Cold mountain chambers carrying "magma" / "lava" Search keywords
 *   4. Any generator bypassing `biomeCanon.ts` (instrumented consultation + deny-all policy test).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { RECIPE_IDS, worldIdOf } from '../../shared/recipes'
import {
  ALL_CANON_FEATURES,
  BIOME_CANON,
  CANON_CAST_FEATURES,
  biomeCanonForLook,
  biomeCanonForRecipe,
  centralLandformFor,
  defaultCanonPolicy,
  forestFamilyFor,
  grottoVariantFor,
  isFeaturePermitted,
  isHotSpringExposed,
  localHabitatSuitability,
  resolveBiomeContext,
  riverDropExposure,
  withBiomeCanonPolicy,
  worldHasMoltenLava,
  type BiomeCanonFeatureId,
} from '../../src/world/biomeCanon'
import { CAST, hasCast } from '../../src/world/creatures/cast'
import { matchesDrylands } from '../../src/world/creatures/drylandFauna/plan'
import { GLACIAL_RESIDENTS_RECIPE } from '../../src/world/creatures/glacialFauna'
import { ICE_FAMILY, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { planIce } from '../../src/world/creatures/iceFauna/plan'
import { MIRE_CAST } from '../../src/world/creatures/mireFauna'
import { CHIME_CAST } from '../../src/world/creatures/obsidianFauna/chimeSite'
import { TROPIC_SEA_FAMILY } from '../../src/world/creatures/seaFauna'
import { isTropicSea, planTropicSea } from '../../src/world/creatures/seaFauna/world'
import { VOLCANIC_CAST } from '../../src/world/creatures/volcanicFauna'
import { ALPINE_FAUNA_RECIPE, hasWorldFaunaRecipe } from '../../src/world/creatures/worldFauna'
import { geographyOf } from '../../src/world/guide/geography'
import { cavernSearchFeature, placeFinds, searchFinds, type FindTerrain } from '../../src/world/guide/worldIndex'
import { PLANET_LORE, planetCardById } from '../../src/world/planetFacts'
import { settingsForRecipe } from '../../src/world/planetMap'
import { applyPlanet, planetById } from '../../src/world/planets'
import { hasSkyFloor } from '../../src/world/seabed/skyFloor/site'
import { fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { resolveLakeBasins } from '../../src/world/terrain/LakeFloorScenery'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { buildSpaceCrabColonies } from '../../src/world/terrain/SpaceCrabs'
import { buildMixedSucculentLayout } from '../../src/world/terrain/SucculentGroves'
import { archipelagoCascadesPass } from '../../src/world/terrain/archipelagoCascades'
import { BENTHIC_KIND, BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { buildDesertFloraLayout } from '../../src/world/terrain/biomeFlora/desertLayout'
import { cavernPass } from '../../src/world/terrain/caves/cavernLayout'
import { caveDripstoneDensity, planCavernWonders } from '../../src/world/terrain/caves/formations'
import { cavernHostsGlowWorms } from '../../src/world/terrain/caves/glowWorms/plan'
import { worldHasOceanSeaCaves } from '../../src/world/terrain/caves/seaCaveLayout'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { fireSites } from '../../src/world/terrain/fireFlora/layout'
import { floraForLook } from '../../src/world/terrain/flora'
import { forestPass } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { grottoSpeciesFor } from '../../src/world/terrain/grottoSpecies'
import { inlandLakesPass } from '../../src/world/terrain/inlandLakes'
import { lavaPass } from '../../src/world/terrain/lava'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { mireSites } from '../../src/world/terrain/mireFlora/grove'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { KIND_ALPINE, currentTerrainSettings } from '../../src/world/terrain/settings'
import { bloomSites } from '../../src/world/terrain/starBloom/StarBlooms'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { buildTropicFloraLayout } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { hasAlpineFaunaHabitat } from '../../src/world/terrain/worldTraits'
import { AbyssalField, isOceanWaterAt, type FaunaWater } from '../../src/world/water/AbyssalFauna'
import { describeWaterBodies } from '../../src/world/water/waterBody'
import { buildWaterBodies, newWaterProperties, waterPropertiesAt, type WaterWorld } from '../../src/world/water/waterProperties'
import { planWorldWhaleSharks } from '../../src/world/water/whaleSharks/world'
import { dustDevilsActive } from '../../src/world/weather/dustDevils'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(caveDripstoneDensity.def.id, caveDripstoneDensity.def.default)
})

function recipeData(id: string, seed = 17, overrides: Partial<ReturnType<typeof currentTerrainSettings>> = {}): TerrainData {
  const base = settingsForRecipe(planetById(id)!)
  return sharedTerrain(seed, { ...base, ...overrides })
}

function freshSierraData(seed = 17): TerrainData {
  applyPlanet('alpine', seed, { fresh: true })
  return sharedTerrain(seed, currentTerrainSettings())
}

function grottoProbes(data: TerrainData) {
  const s = new HeightSampler(data)
  const n = new THREE.Vector3()
  return {
    s,
    heightAt: (x: number, z: number) => s.heightAt(x, z),
    slopeAt: (x: number, z: number) => 1 - s.normalAt(x, z, n).y,
    liquidTop: () => 0,
    wet: (x: number, z: number) => s.heightAt(x, z) < 0,
  }
}

describe('Biome Canon Registry exhaustiveness and deny-by-default (#1296 Phase 2)', () => {
  it('covers all 10 stored recipes exhaustively with distinct parent identity and denies unknown looks', () => {
    expect(Object.keys(BIOME_CANON).sort()).toEqual([...RECIPE_IDS].sort())
    for (let look = 0; look < RECIPE_IDS.length; look++) {
      const id = RECIPE_IDS[look]
      const row = BIOME_CANON[id]
      expect(row.recipeId).toBe(id)
      expect(row.look).toBe(look)
      expect(row.worldId).toBe(worldIdOf(id))
      expect(biomeCanonForLook(look)).toBe(row)
      expect(biomeCanonForRecipe(id)).toBe(row)
    }
    expect(BIOME_CANON.obsidian.worldId).toBe('volcanic')
    expect(BIOME_CANON.obsidian.region).toBe('obsidian country')
    expect(BIOME_CANON.badlands.worldId).toBe('ares')
    expect(BIOME_CANON.badlands.region).toBe('badlands')

    for (const bad of [-1, 10, 99, Number.NaN, Infinity]) {
      expect(biomeCanonForLook(bad)).toBeNull()
      const ctx = resolveBiomeContext({ settings: { look: bad } })
      for (const f of ALL_CANON_FEATURES) {
        expect(isFeaturePermitted(ctx, f), `unknown look ${bad} must deny ${f}`).toBe(false)
      }
      expect(grottoVariantFor(ctx)).toBe('none')
      expect(forestFamilyFor(ctx)).toBe('none')
      expect(floraForLook(bad).layers(100)).toEqual([])
    }
  })

  it('keeps CAST family list and CANON_CAST_FEATURES synchronized in both directions', () => {
    const castIds = CAST.map(c => c.id).sort()
    const canonIds = Object.keys(CANON_CAST_FEATURES).sort()
    expect(castIds).toEqual(canonIds)
    for (const feature of Object.values(CANON_CAST_FEATURES)) {
      expect(ALL_CANON_FEATURES).toContain(feature)
    }
  })

  it('treats cold open ice leads as a distinct habitat: valid for cold residents, forbidden for warm ocean life', () => {
    const glacial = resolveBiomeContext({ settings: settingsForRecipe(planetById('ice')!), sea: 0, seaKind: 1, seaFrozen: true, hasOpenLeads: true })
    const leadProbe = { bodyClass: 'ice-lead' as const, phase: 'liquid' as const, temperature: 'cold' as const, salinity: 1, depth: 32 }
    expect(localHabitatSuitability(glacial, 'fauna:glacial-ice', leadProbe).suitable).toBe(true)
    for (const warmFeature of ['fauna:abyssal-fauna', 'fauna:whale-sharks', 'geology:benthic-coral', 'fauna:marine-shoals'] as const) {
      expect(localHabitatSuitability(glacial, warmFeature, leadProbe).suitable, warmFeature).toBe(false)
      expect(isFeaturePermitted(glacial, warmFeature, leadProbe), warmFeature).toBe(false)
    }

    // Unknown habitat and sealed interior habitats are strictly refused for native outdoor specialists.
    const tropic = resolveBiomeContext({ settings: settingsForRecipe(planetById('archipelago')!), sea: 0, seaKind: 1, seaFrozen: false })
    expect(localHabitatSuitability(tropic, 'fauna:abyssal-fauna', { bodyClass: 'unknown', phase: 'liquid', depth: 30 }).suitable).toBe(false)
    expect(localHabitatSuitability(tropic, 'flora:tropic-flora', { bodyClass: 'land', phase: 'dry', sealedHabitat: true }).suitable).toBe(false)
  })
})

describe('All 10 presets positive/negative controls and cold lead / transition checks (#1296)', () => {
  it('enforces Glacial canon across seeds 526290, 3, 7 and 17: frost-crystal grottos, cold natives, zero hot springs or warm ocean life', () => {
    for (const seed of [526290, 3, 7, 17]) {
      const data = recipeData('ice', seed)
      const ctx = resolveBiomeContext({ settings: data.settings, layout: data.layout, sea: 0, seaKind: 1, seaFrozen: true })
      expect(data.lava.pools.filter(p => p.hotSpring)).toEqual([])
      expect(grottoVariantFor(ctx)).toBe('frost-crystal')

      const p = grottoProbes(data)
      const grottos = buildGrottoLayout(data, p.heightAt, p.slopeAt, p.liquidTop, p.wet, 1, 0, 0.5)
      expect(grottos.length, `Glacial seed ${seed} keeps frost-crystal grottos`).toBeGreaterThan(0)
      expect(buildGrottoLayout(data, p.heightAt, p.slopeAt, p.liquidTop, p.wet, 0, 0, 0.5)).toEqual([])

      // Frost-crystal species on look 4 use icy blue/cyan pigments, never russet brown woodland caps.
      const frostCap = grottoSpeciesFor(0, 4).cap
      const woodlandCap = grottoSpeciesFor(0, 3).cap
      expect(frostCap[2]).toBeGreaterThan(frostCap[0])
      expect(woodlandCap[0]).toBeGreaterThan(woodlandCap[2])

      // Benthic layout on Glacial has non-living rock only, zero living coral.
      const reef = buildBenthicLayout(data, 0, 1, false)
      for (let i = 0; i < reef.instances.length; i += BENTHIC_STRIDE) {
        expect(reef.instances[i + 5], `Glacial seed ${seed} benthic kind`).toBeLessThan(BENTHIC_KIND.tableCoral)
      }

      // Thawed Glacial (seaFrozen=false) still denies warm seabed flora, vents, crabs, whale sharks and abyssal fauna,
      // while allowing plain silver cold-water shoals (#1297, rows.md).
      const thawedSeabed = buildSeabedLifeLayout(data, 0, 1, false, true)
      expect(thawedSeabed.kelp).toEqual([])
      expect(thawedSeabed.grass).toEqual([])
      expect(thawedSeabed.vents).toEqual([])
      expect(thawedSeabed.fish.every(f => f.b > f.r && f.g > f.r)).toBe(true)
      expect(buildSpaceCrabColonies(data, 0, 1, 32, false).seeds).toEqual([])
      expect(planWorldWhaleSharks(data, { sea: 0, seaKind: 1, frozen: false }).families).toEqual([])

      // Positive controls: Glacial natives stay eligible.
      expect(GLACIAL_RESIDENTS_RECIPE.matches(data)).toBe(true)
      expect(ICE_FAMILY.matches(data)).toBe(true)
    }

    // Deep open cold lead on Glacial produces zero jellies or mantas in AbyssalField AND transitions cleanly from Tropic -> Glacial -> Moon.
    const deepLeadWater: FaunaWater = {
      heightAt: () => -45,
      liquidHeightAt: () => 0,
      liquidLevelAt: () => 0,
      liquidKindAt: () => 'water',
      liquidBodyAt: () => ({ kind: 'sea', liquid: 'water', frozen: false }),
      isFreshwaterSea: () => false,
    }
    const tropicField = new AbyssalField(deepLeadWater, 2048, 3)
    while (!tropicField.survey(64)) { /* force full deep survey */ }
    let tropicHomes = 0
    tropicField.visitHomes(1, () => { tropicHomes++ })
    expect(tropicHomes).toBeGreaterThan(0)

    // Transition Tropic -> Glacial (with deep open lead): homes must clear and stay 0 across full survey.
    tropicField.clear(4)
    while (!tropicField.survey(64)) { /* full survey on Glacial */ }
    let glacialHomes = 0
    tropicField.visitHomes(1, () => { glacialHomes++ })
    expect(glacialHomes).toBe(0)

    // Transition Glacial -> Moon: zero homes.
    tropicField.clear(7)
    while (!tropicField.survey(64)) { /* full survey on Moon */ }
    let moonHomes = 0
    tropicField.visitHomes(1, () => { moonHomes++ })
    expect(moonHomes).toBe(0)

    // Also verify waterPropertiesAt explicitly classifies cold open sea lead as cold with jellies=false.
    const glacialIndex = buildWaterBodies({ look: 4, seaLevel: 0, dry: false, size: 2048, lava: { lake: null, rivers: [], pools: [] } })
    const leadProps = waterPropertiesAt(glacialIndex, 0, 0, { body: { kind: 'sea', liquid: 'water', frozen: false }, level: 0, depth: 36 }, newWaterProperties())!
    expect(leadProps.temperature).toBe('cold')
    expect(leadProps.habitat.jellies).toBe(false)
    expect(leadProps.habitat.reef).toBe(false)
    expect(isOceanWaterAt({ ...deepLeadWater, waterPropertiesAt: (x, z, o) => waterPropertiesAt(glacialIndex, x, z, { body: { kind: 'sea', liquid: 'water', frozen: false }, level: 0, depth: 36 }, o) }, 0, 0)).toBe(false)
  })

  it('keeps the Moon lifeless and permits only the desert residents on Mars, with or without seas', () => {
    const moon = recipeData('moon', 3)
    const mars = recipeData('ares', 7)
    const marsNoOceans = recipeData('ares', 7, { marsOceans: 0 })

    expect(hasCast(moon)).toBe(false)
    for (const world of [mars, marsNoOceans]) {
      expect(hasCast(world)).toBe(true)
      // The tumblers, and the prairie dog town that came with the Badlands, now a region of Mars (#1093).
      expect(CAST.filter(family => hasCast(world, [family])).map(family => family.id).sort()).toEqual(['ares-cast', 'drylands-cast'])
    }

    for (const [label, data] of [['moon', moon], ['mars', mars], ['mars-no-oceans', marsNoOceans]] as const) {
      const p = grottoProbes(data)
      expect(buildGrottoLayout(data, p.heightAt, p.slopeAt, p.liquidTop, p.wet, 1, 0, 1), label).toEqual([])
      expect(buildBenthicLayout(data, 0, 1, false).instances.length, label).toBe(0)
      expect(buildSeabedLifeLayout(data, 0, 1, false, true).fish, label).toEqual([])
      expect(buildSpaceCrabColonies(data, 0, 1, 32, false).seeds, label).toEqual([])
      expect(planWorldWhaleSharks(data, { sea: 0, seaKind: 1, frozen: false }).families, label).toEqual([])
      expect(floraForLook(data.settings.look).layers(100), label).toEqual([])
    }

    expect(dustDevilsActive(9, 1)).toBe(true)
    expect(dustDevilsActive(7, 1)).toBe(false)
    expect(plantMarsRocks(mars, new HeightSampler(mars)).length).toBeGreaterThan(0)
    expect(plantMarsRocks(moon, new HeightSampler(moon))).toEqual([])
  })

  it('preserves positive controls for Mire mushrooms, Tropic reef, Fresh/Legacy Alpine, and Fire/Desert natives', () => {
    const mire = recipeData('swamp', 17)
    const mp = grottoProbes(mire)
    expect(buildGrottoLayout(mire, mp.heightAt, mp.slopeAt, mp.liquidTop, mp.wet, 1, 0, 0.5).length).toBeGreaterThan(0)
    expect(MIRE_CAST.matches(mire)).toBe(true)

    const tropic = recipeData('archipelago', 17)
    expect(TROPIC_SEA_FAMILY.matches(tropic)).toBe(true)
    expect(hasSkyFloor(tropic, 0, 1, false)).toBe(true)
    const tropicReef = buildBenthicLayout(tropic, 0, 1, false)
    let hasLivingCoral = false
    for (let i = 0; i < tropicReef.instances.length; i += BENTHIC_STRIDE) {
      if (tropicReef.instances[i + 5] >= BENTHIC_KIND.tableCoral) { hasLivingCoral = true; break }
    }
    expect(hasLivingCoral).toBe(true)

    const sierra = freshSierraData(17)
    expect(ALPINE_FAUNA_RECIPE.matches(sierra)).toBe(true)
    expect(hasWorldFaunaRecipe(sierra)).toBe(true)
    expect(buildSeabedLifeLayout(sierra, -80, 1, false, false).fish.length).toBeGreaterThan(0)
    const sp = grottoProbes(sierra)
    expect(buildGrottoLayout(sierra, sp.heightAt, sp.slopeAt, sp.liquidTop, sp.wet, 1, 0, 0.5)).toEqual([])

    const legacyAlpine = recipeData('alpine', 17)
    const lap = grottoProbes(legacyAlpine)
    expect(buildGrottoLayout(legacyAlpine, lap.heightAt, lap.slopeAt, lap.liquidTop, lap.wet, 1, 0, 0.5).length).toBeGreaterThan(0)

    const fire = recipeData('volcanic', 17)
    expect(VOLCANIC_CAST.matches(fire)).toBe(true)
    expect(CHIME_CAST.matches(fire)).toBe(true)
    expect(fireSites(new HeightSampler(fire), () => 0, { strips: [], discs: [], worldSize: fire.size }).length).toBeGreaterThan(0)
  })
})

describe('All 7 P1 cross-biome leaks closed (#1296 Phase 3)', () => {
  it('P1 #1: excludes drowned and frozen hot springs and waterfalls from Search and liquid waterfall audio, labeling frozen drops as icefalls', () => {
    const alpine = recipeData('alpine', 17, { alpineIceLine: 1, snowLine: 0.2 })
    const iceLine = Math.fround(alpine.layout.summitHeight * 0.2)
    const river = {
      points: [
        { x: 100, y: iceLine + 40, z: 100 },
        { x: 100, y: iceLine + 10, z: 120 },
        { x: 100, y: 25, z: 150 },
        { x: 100, y: 5, z: 170 },
      ],
      width: 6,
      pool: { x: 100, z: 170, radius: 12, surface: 5 },
      drops: [
        { start: 0, end: 1, height: 30, steepest: { start: 0, end: 1, height: 30 } },
        { start: 2, end: 3, height: 20, steepest: { start: 2, end: 3, height: 20 } },
      ],
      bounds: { minX: 90, maxX: 110, minZ: 90, maxZ: 180 },
    }
    // Frozen upper drop above ice line -> 'icefall', NOT liquid waterfall!
    expect(riverDropExposure(river, river.drops[0], 0, iceLine, false, 5)).toBe('icefall')
    // Exposed lower drop below ice line and above sea -> 'liquid'
    expect(riverDropExposure(river, river.drops[1], 0, iceLine, false, 5)).toBe('liquid')
    // Raise sea to drown the lower drop -> 'hidden'
    expect(riverDropExposure(river, river.drops[1], 24, iceLine, false, 5)).toBe('hidden')

    const syntheticData: TerrainData = { ...alpine, lava: { lake: null, rivers: [river], pools: [river.pool] } }
    const geo = geographyOf({ data: syntheticData, heightAt: () => 10, sea: 24, liquid: 'water' })
    expect(geo.some(p => p.kind === 'waterfall')).toBe(false)
    expect(geo.some(p => p.kind === 'icefall')).toBe(true)

    // Hot spring drowned by raised sea or above ice line is rejected.
    const highSeaCtx = resolveBiomeContext({ settings: alpine.settings, layout: alpine.layout, sea: 40, seaKind: 1 })
    expect(isHotSpringExposed(highSeaCtx, { surface: 30, hotSpring: true })).toBe(false)
    expect(isHotSpringExposed(highSeaCtx, { surface: iceLine + 5, hotSpring: true })).toBe(false)
    expect(isHotSpringExposed(highSeaCtx, { surface: 55, hotSpring: true })).toBe(true)
  })

  it('P1 #2: Moon impact crater is labeled crater (not volcano), Mars keeps its volcano, and shape 0 alone never enables lava shimmer', () => {
    const moon = recipeData('moon', 3)
    const mars = recipeData('ares', 7)
    const fire = recipeData('volcanic', 17)
    const obsidian = recipeData('obsidian', 17)

    const moonCtx = resolveBiomeContext({ settings: moon.settings, layout: moon.layout, sea: -80, seaKind: 1 })
    const marsCtx = resolveBiomeContext({ settings: mars.settings, layout: mars.layout, sea: -65, seaKind: 1 })
    const fireCtx = resolveBiomeContext({ settings: fire.settings, layout: fire.layout, sea: 0, seaKind: 0 })
    const obsCtx = resolveBiomeContext({ settings: obsidian.settings, layout: obsidian.layout, sea: 0, seaKind: 0 })

    expect(centralLandformFor(moonCtx)).toBe('crater')
    expect(centralLandformFor(marsCtx)).toBe('volcano')
    expect(worldHasMoltenLava(moonCtx)).toBe(false)
    expect(worldHasMoltenLava(marsCtx)).toBe(false)
    expect(worldHasMoltenLava(fireCtx)).toBe(true)
    expect(worldHasMoltenLava(obsCtx)).toBe(true)

    expect(isFeaturePermitted(moonCtx, 'weather:lava-heat-shimmer')).toBe(false)
    expect(isFeaturePermitted(marsCtx, 'weather:lava-heat-shimmer')).toBe(false)
    expect(isFeaturePermitted(fireCtx, 'weather:lava-heat-shimmer')).toBe(true)
    expect(isFeaturePermitted(obsCtx, 'weather:lava-heat-shimmer')).toBe(true)

    const moonSampler = new HeightSampler(moon)
    const moonGeo = geographyOf({ data: moon, heightAt: (x, z) => moonSampler.heightAt(x, z), sea: -Infinity, liquid: null })
    expect(moonGeo.some(p => p.kind === 'volcano')).toBe(false)
    expect(moonGeo.some(p => p.kind === 'crater')).toBe(true)

    const marsSampler = new HeightSampler(mars)
    const marsGeo = geographyOf({ data: mars, heightAt: (x, z) => marsSampler.heightAt(x, z), sea: -65, liquid: null })
    expect(marsGeo.some(p => p.kind === 'volcano')).toBe(true)
    expect(marsGeo.some(p => p.kind === 'lava-lake')).toBe(false)
  })

  it('P1 #3: removes woodland mushroom stands from Desert, Badlands, Fire & Obsidian and aligns Badlands card lore with legacy water', () => {
    for (const id of ['desert', 'badlands', 'volcanic', 'obsidian'] as const) {
      const data = recipeData(id, 17)
      const p = grottoProbes(data)
      expect(buildGrottoLayout(data, p.heightAt, p.slopeAt, p.liquidTop, p.wet, 1, 0, 1), id).toEqual([])
    }
    expect(PLANET_LORE.badlands.history.toLowerCase()).not.toContain('drying up')
    expect(planetCardById('badlands')?.history).toBe(PLANET_LORE.badlands.history)
    // Legacy Badlands keeps its dryland animals and legacy ocean reef pending migration.
    const badlands = recipeData('badlands', 17)
    expect(matchesDrylands(badlands)).toBe(true)
    expect(buildBenthicLayout(badlands, 0, 1, false).instances.length).toBeGreaterThan(0)
  })

  it('P1 #4: thawed Glacial drops sea-ice haul-outs and refrozen Tropic strips living coral while keeping rock', () => {
    const glacial = recipeData('ice', 5)
    const sampler = new HeightSampler(glacial)
    const thawedWorld = iceWorldOf(glacial, sampler, 0, undefined, null, false)
    expect(thawedWorld.ice).toBe(-Infinity)
    expect(thawedWorld.ground(500, 500)).toBe(sampler.heightAt(500, 500))
    const thawedPlan = planIce(thawedWorld)
    expect(thawedPlan.files).toEqual([])
    expect(thawedPlan.seals).toEqual([])
    expect(thawedPlan.foxes).toEqual([])

    // Refrozen Tropic: living coral must disappear, non-living rock remains, beach crabs suppressed.
    const tropic = recipeData('archipelago', 17)
    const frozenReef = buildBenthicLayout(tropic, 0, 1, true)
    expect(frozenReef.instances.length).toBeGreaterThan(0)
    for (let i = 0; i < frozenReef.instances.length; i += BENTHIC_STRIDE) {
      const kind = frozenReef.instances[i + 5]
      expect(kind, 'frozen Tropic must contain only rock, zero living coral').toBeLessThan(BENTHIC_KIND.tableCoral)
      expect(kind).not.toBe(BENTHIC_KIND.coralArch)
    }
    expect(buildSpaceCrabColonies(tropic, 0, 1, 32, true).seeds).toEqual([])
  })

  it('P1 #5: waterBody and waterProperties agree on hot-spring & arid-terminal salinity, and under-ice freshwater shoals enforce lid clearance', () => {
    const spring = { x: 40, z: 40, radius: 14, surface: 30, hotSpring: true }
    const terminal = { x: -120, z: 60, radius: 40, surface: 20 }
    const feeder = {
      points: [{ x: -200, y: 60, z: 60 }, { x: -120, y: 20, z: 60 }],
      width: 6, pool: terminal, drops: [],
      bounds: { minX: -200, maxX: -120, minZ: 60, maxZ: 60 },
    }
    const lava = { lake: null, rivers: [feeder], pools: [spring, terminal] }
    const desertSettings = settingsForRecipe(planetById('desert')!)
    const bodies = describeWaterBodies({ settings: desertSettings, size: 2048, lava }, 0, 1)
    const propsIdx = buildWaterBodies({ look: 1, seaLevel: 0, dry: false, size: 2048, lava } as WaterWorld)

    const springBody = bodies.find(b => b.id === 'pool-0')!
    const terminalBody = bodies.find(b => b.id === 'pool-1')!
    const springProps = waterPropertiesAt(propsIdx, 40, 40, { body: { kind: 'inland', liquid: 'water', frozen: false }, level: 30, depth: 3 })!
    const termProps = waterPropertiesAt(propsIdx, -120, 60, { body: { kind: 'inland', liquid: 'water', frozen: false }, level: 20, depth: 10 })!
    expect(springBody.salinity).toBeCloseTo(springProps.salinityProxy, 5)
    expect(terminalBody.salinity).toBeCloseTo(termProps.salinityProxy, 5)
    expect(springBody.salinity).toBeGreaterThanOrEqual(0.3)
    expect(terminalBody.salinity).toBeGreaterThan(1)

    // Freshwater shoals under a frozen lid: raise snowLine low enough to freeze all inland lakes and verify clearance >= 1.5 m.
    const sierra = freshSierraData(17)
    const frozenSierra: TerrainData = { ...sierra, settings: { ...sierra.settings, alpineIceLine: 1, snowLine: 0.001 } }
    const layout = buildSeabedLifeLayout(frozenSierra, -80, 1, false, false)
    // Pondweed cannot grow under frozen lakes.
    expect(layout.grass.length).toBe(0)
    // Any fish placed beneath an ice lid must maintain >= 1.5 m clearance below its lake surface.
    for (const f of layout.fish) {
      const lake = (frozenSierra.inlandLakes ?? []).find(l => Math.hypot(f.cx - l.x, f.cz - l.z) <= l.radius + 2)
      if (lake) expect(lake.surface - f.cy).toBeGreaterThanOrEqual(1.49)
    }
  })

  it('P1 #6: blocks custom cover/shape/Sierra-relief/dry+landlocked cross-biome leaks', () => {
    // Raising treeCover on Glacial (shape 2), Tropic (shape 1), and Mire (shape 1) must emit zero generic conifers/cacti.
    for (const id of ['ice', 'archipelago', 'swamp'] as const) {
      const data = recipeData(id, 17, { treeCover: 0.9 })
      const clone: TerrainData = { ...data, trees: new Float32Array(0) }
      forestPass.run(clone)
      expect(clone.trees.length, `${id} with treeCover=0.9 must emit zero foreign trees`).toBe(0)
    }

    // Forcing Sierra relief onto Glacial (look 4) must NOT grant Alpine wildlife.
    const fakeSierraGlacial = recipeData('ice', 17, { kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 4 })
    expect(hasAlpineFaunaHabitat(fakeSierraGlacial)).toBe(false)
    expect(ALPINE_FAUNA_RECIPE.matches(fakeSierraGlacial)).toBe(false)

    // Dry + landlocked Alpine must not carve inland lakes, and landlocked + seaFrozen must not report solid sea ice.
    const dryLandlocked = generateTerrain(17, { ...settingsForRecipe(planetById('alpine')!), dry: 1, landlocked: 1 }, { resolution: 129 })
    expect(dryLandlocked.inlandLakes ?? []).toEqual([])
    const llFrozenCtx = resolveBiomeContext({ settings: { ...settingsForRecipe(planetById('alpine')!), landlocked: 1 }, sea: 0, seaKind: 1, seaFrozen: true })
    expect(llFrozenCtx.hasSolidSeaIce).toBe(false)
  })

  it('P1 #7: cold mountain chambers and rock passages drop magma/lava Search keywords while hot volcanic chambers keep them', () => {
    expect(cavernSearchFeature({ kind: 'volcano-chamber', volcanicGlow: 0 })).toBe('mountain-chamber')
    expect(cavernSearchFeature({ kind: 'volcano-chamber', volcanicGlow: 1 })).toBe('volcano-chamber')
    expect(cavernSearchFeature({ kind: 'lava-tube', volcanicGlow: 0 })).toBe('rock-tube')
    expect(cavernSearchFeature({ kind: 'lava-tube', volcanicGlow: 0.85 })).toBe('lava-tube')

    const coldTerrain: FindTerrain = {
      size: 2048,
      heightAt: () => 40,
      landmarks: () => [
        { x: 100, z: 100, kind: 'cavern', feature: 'volcano-chamber', passage: { x: 100, y: 40, z: 100, kind: 'volcano-chamber', volcanicGlow: 0 } as never },
        { x: 200, z: 200, kind: 'cavern', feature: 'lava-tube', passage: { x: 200, y: 40, z: 200, kind: 'lava-tube', volcanicGlow: 0 } as never },
      ],
    }
    const coldFinds = placeFinds(coldTerrain)
    expect(searchFinds(coldFinds, 'magma', { x: 0, z: 0 }, 2048)).toEqual([])
    expect(searchFinds(coldFinds, 'lava', { x: 0, z: 0 }, 2048)).toEqual([])
    expect(searchFinds(coldFinds, 'cave', { x: 0, z: 0 }, 2048).length).toBe(2)

    const hotTerrain: FindTerrain = {
      size: 2048,
      heightAt: () => 40,
      landmarks: () => [
        { x: 100, z: 100, kind: 'cavern', feature: 'volcano-chamber', passage: { x: 100, y: 40, z: 100, kind: 'volcano-chamber', volcanicGlow: 1 } as never },
      ],
    }
    expect(searchFinds(placeFinds(hotTerrain), 'magma', { x: 0, z: 0 }, 2048).length).toBe(1)

    // Cave dripstone excludes Obsidian (look 5) as well as Fire (look 0).
    params.set(caveDripstoneDensity.def.id, 1)
    const obs = recipeData('obsidian', 17)
    const obsCavern = obs.caverns?.[0]
    if (obsCavern) {
      const vol = buildCavernVolume(obs, obsCavern)
      expect(planCavernWonders(obs, obsCavern, vol).speleothems).toEqual([])
    }
  })
})

describe('Instrumented consultation and deny-all bypass gate (#1296 CI invariant)', () => {
  it('verifies every generator consults biomeCanon.ts and produces zero output when denied', () => {
    const tropic = recipeData('archipelago', 17)
    const alpine = recipeData('alpine', 17, { treeCover: 0.7 })
    const sierra = freshSierraData(17)
    const glacial = recipeData('ice', 17)
    const desert = recipeData('desert', 17)
    const mire = recipeData('swamp', 17)
    const fire = recipeData('volcanic', 17)
    const mars = recipeData('ares', 7)

    const consulted = new Set<BiomeCanonFeatureId>()
    const recordingPolicy = (ctx: Parameters<typeof defaultCanonPolicy>[0], f: BiomeCanonFeatureId, local?: Parameters<typeof defaultCanonPolicy>[2]) => {
      consulted.add(f)
      return defaultCanonPolicy(ctx, f, local)
    }

    // 1. Run with instrumented policy and verify every generator actually consults biomeCanon.
    withBiomeCanonPolicy(recordingPolicy, () => {
      const tp = grottoProbes(tropic)
      buildGrottoLayout(tropic, tp.heightAt, tp.slopeAt, tp.liquidTop, tp.wet, 1, 0, 0.5)
      const gp = grottoProbes(glacial)
      buildGrottoLayout(glacial, gp.heightAt, gp.slopeAt, gp.liquidTop, gp.wet, 1, 0, 0.5)
      buildBenthicLayout(tropic, 0, 1, false)
      buildSeabedLifeLayout(tropic, 0, 1, false, true)
      buildSeabedLifeLayout(sierra, -80, 1, false, false)
      buildSpaceCrabColonies(tropic, 0, 1, 32, false)
      planWorldWhaleSharks(tropic, { sea: 0, seaKind: 1, frozen: false })
      hasSkyFloor(tropic, 0, 1, false)
      buildSunkenLayout(tropic, 0)
      buildTropicFloraLayout(tropic, 0, 1, false)
      fernSites(new HeightSampler(tropic))
      buildDesertFloraLayout(desert, new HeightSampler(desert))
      mireSites(new HeightSampler(mire), () => 0, [])
      buildMixedSucculentLayout(mire, new HeightSampler(mire), () => 0, () => false, [])
      bloomSites(new HeightSampler(mire), () => 0, [])
      fireSites(new HeightSampler(fire), () => 0, { strips: [], discs: [], worldSize: fire.size })
      planGlacialFlora(new HeightSampler(glacial))
      plantMarsRocks(mars, new HeightSampler(mars))
      plantAlpineOutcroppings(sierra, new HeightSampler(sierra))
      resolveLakeBasins(sierra)
      worldHasOceanSeaCaves(tropic)
      dustDevilsActive(9, 1)
      floraForLook(3)
      isTropicSea(tropic)
      for (const d of [sierra, glacial, fire, desert, mire, tropic]) hasCast(d)
      const fClone: TerrainData = { ...alpine, trees: new Float32Array(0) }
      forestPass.run(fClone)
      const deepWater: FaunaWater = {
        heightAt: () => -40, liquidHeightAt: () => 0, liquidLevelAt: () => 0,
        liquidKindAt: () => 'water', liquidBodyAt: () => ({ kind: 'sea', liquid: 'water', frozen: false }),
      }
      new AbyssalField(deepWater, 2048, 3).cellAt(0, 0)
    })

    const expectedConsulted: BiomeCanonFeatureId[] = [
      'flora:grotto-woodland',
      'flora:grotto-frost-crystal',
      'geology:benthic-coral',
      'geology:benthic-rock',
      'flora:seabed-marine-flora',
      'fauna:marine-shoals',
      'geology:thermal-vents',
      'flora:seabed-freshwater-flora',
      'fauna:freshwater-shoals',
      'fauna:space-crabs',
      'fauna:whale-sharks',
      'geology:sky-floor',
      'geology:sunken-structures',
      'flora:tropic-flora',
      'flora:archipelago-ferns',
      'flora:desert-flora',
      'flora:mire-flora',
      'flora:mire-succulents',
      'flora:mire-star-blooms',
      'flora:fire-flora',
      'flora:glacial-flora',
      'geology:mars-rocks',
      'geology:alpine-outcrops',
      'geology:lake-floor-scenery',
      'geology:ocean-caves',
      'weather:dust-devils',
      'flora:ground-flora',
      'flora:forest-conifer',
      'fauna:abyssal-fauna',
      'fauna:alpine-valley-fauna',
      'fauna:glacial-residents',
      'fauna:glacial-ice',
      'fauna:volcanic-cast',
      'fauna:drylands-cast',
      'fauna:mire-cast',
      'fauna:chime',
      'fauna:tropic-sea',
    ]
    for (const id of expectedConsulted) {
      expect(consulted.has(id), `generator failed to consult biomeCanon for ${id}`).toBe(true)
    }

    // 2. Deny-all policy: EVERY generator must emit ZERO output on its own positive-control world!
    const denied = () => false
    withBiomeCanonPolicy(denied, () => {
      const tp = grottoProbes(tropic)
      expect(buildGrottoLayout(tropic, tp.heightAt, tp.slopeAt, tp.liquidTop, tp.wet, 1, 0, 1)).toEqual([])
      const gp = grottoProbes(glacial)
      expect(buildGrottoLayout(glacial, gp.heightAt, gp.slopeAt, gp.liquidTop, gp.wet, 1, 0, 1)).toEqual([])
      expect(buildBenthicLayout(tropic, 0, 1, false).instances.length).toBe(0)
      const sbTropic = buildSeabedLifeLayout(tropic, 0, 1, false, true)
      expect(sbTropic.kelp.length + sbTropic.fish.length + sbTropic.grass.length + sbTropic.vents.length).toBe(0)
      const sbSierra = buildSeabedLifeLayout(sierra, -80, 1, false, false)
      expect(sbSierra.fish.length + sbSierra.grass.length).toBe(0)
      const sbGlacial = buildSeabedLifeLayout(glacial, 0, 1, false, true)
      expect(sbGlacial.fish.length + sbGlacial.kelp.length + sbGlacial.vents.length).toBe(0)
      expect(buildSpaceCrabColonies(tropic, 0, 1, 32, false).seeds).toEqual([])
      expect(planWorldWhaleSharks(tropic, { sea: 0, seaKind: 1, frozen: false }).families).toEqual([])
      expect(hasSkyFloor(tropic, 0, 1, false)).toBe(false)
      expect(buildSunkenLayout(tropic, 0)).toEqual([])
      const tf = buildTropicFloraLayout(tropic, 0, 1, false)
      expect(tf.canopy.length + tf.lagoon.length).toBe(0)
      expect(fernSites(new HeightSampler(tropic))).toEqual([])
      const df = buildDesertFloraLayout(desert, new HeightSampler(desert))
      expect(df.sites.length + df.groves.length).toBe(0)
      expect(mireSites(new HeightSampler(mire), () => 0, [])).toEqual([])
      const ms = buildMixedSucculentLayout(mire, new HeightSampler(mire), () => 0, () => false, [])
      expect(ms.paddles.length + ms.rosettes.length).toBe(0)
      expect(bloomSites(new HeightSampler(mire), () => 0, [])).toEqual([])
      expect(fireSites(new HeightSampler(fire), () => 0, { strips: [], discs: [], worldSize: fire.size })).toEqual([])
      expect(planGlacialFlora(new HeightSampler(glacial))).toEqual([])
      expect(plantMarsRocks(mars, new HeightSampler(mars))).toEqual([])
      expect(plantAlpineOutcroppings(sierra, new HeightSampler(sierra))).toEqual([])
      expect(resolveLakeBasins(sierra)).toEqual([])
      expect(worldHasOceanSeaCaves(tropic)).toBe(false)
      expect(dustDevilsActive(9, 1)).toBe(false)
      expect(floraForLook(3).layers(100)).toEqual([])
      expect(isTropicSea(tropic)).toBe(false)
      expect(planTropicSea(tropic, { sea: 0, seaKind: 1, frozen: false }).octopuses.dwellers).toEqual([])

      for (const d of [sierra, glacial, fire, desert, mire, tropic]) {
        expect(hasCast(d), `deny-all must block cast on look ${d.settings.look}`).toBe(false)
      }

      const deniedForest: TerrainData = { ...alpine, trees: new Float32Array(0) }
      forestPass.run(deniedForest)
      expect(deniedForest.trees.length).toBe(0)

      const deniedLakes: TerrainData = { ...sierra, inlandLakes: undefined, lava: { lake: null, rivers: [], pools: [] } }
      inlandLakesPass.run(deniedLakes)
      expect(deniedLakes.inlandLakes).toBeUndefined()

      const deniedCascades: TerrainData = {
        ...tropic,
        lava: { ...tropic.lava, rivers: tropic.lava.rivers.map(r => ({ ...r, cascade: undefined })), pools: tropic.lava.pools.filter(p => !p.cascadeShelf) },
      }
      archipelagoCascadesPass.run(deniedCascades)
      expect(deniedCascades.lava.rivers.some(r => r.cascade)).toBe(false)

      const deniedCaverns: TerrainData = { ...tropic, caverns: [] }
      cavernPass.run(deniedCaverns)
      expect(deniedCaverns.caverns).toEqual([])

      const deniedSprings = generateTerrain(17, settingsForRecipe(planetById('alpine')!), {
        resolution: 129,
        passes: [lavaPass],
      })
      expect(deniedSprings.lava.pools.filter(p => p.hotSpring)).toEqual([])

      const tropicCavern = tropic.caverns?.[0]
      if (tropicCavern) {
        expect(cavernHostsGlowWorms(tropic, tropicCavern)).toBe(false)
        params.set(caveDripstoneDensity.def.id, 1)
        expect(planCavernWonders(tropic, tropicCavern, buildCavernVolume(tropic, tropicCavern)).speleothems).toEqual([])
      }

      const deepWater: FaunaWater = {
        heightAt: () => -40, liquidHeightAt: () => 0, liquidLevelAt: () => 0,
        liquidKindAt: () => 'water', liquidBodyAt: () => ({ kind: 'sea', liquid: 'water', frozen: false }),
      }
      const field = new AbyssalField(deepWater, 2048, 3)
      while (!field.survey(64)) { /* survey */ }
      let count = 0
      field.visitHomes(1, () => { count++ })
      expect(count).toBe(0)

      // Deny-all also suppresses lava heat shimmer on Fire.
      expect(isFeaturePermitted(resolveBiomeContext({ settings: fire.settings, sea: 0, seaKind: 0 }), 'weather:lava-heat-shimmer')).toBe(false)
    })
  })
})
