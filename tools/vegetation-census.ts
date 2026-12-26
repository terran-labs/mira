/**
 * Run with npx tsx tools/vegetation-census.ts. One JSON record per world.
 * Report the two layouts using the same seed and ground. Times include placement
 * and exclude the independent pair count and terrain generation.
 */
import { pathToFileURL } from 'node:url'
import { canonicalNameSeed, canonicalSeed } from '../shared/publicWorldIdentity'
import { params } from '../shared/params'
import { glacialGroves } from '../shared/previewParams'
import { wrapDistance } from '../shared/wrap'
import { applyPlanet } from '../src/world/planets'
import { seaLevel, snapSeaLevel } from '../src/world/seaLevel'
import { buildDesertFloraLayout, desertPlantStack } from '../src/world/terrain/biomeFlora/desertLayout'
import { plantsLeaveBareForTortoises } from '../src/world/creatures/volcanicFauna/leaveBare'
import { fireFootprint } from '../src/world/terrain/fireFlora/plantFootprints'
import { OBSIDIAN_SHAPE, obsidianPlantSites } from '../src/world/terrain/obsidianFlora/sites'
import { emberSprouts } from '../src/world/terrain/obsidianFlora/sprouts'
import { fireSites, firePlantStack, fireRadius, FIRE_BANK_MARGIN } from '../src/world/terrain/fireFlora/layout'
import { glacialPlantStack, planGlacialFlora } from '../src/world/terrain/glacialFlora/glacialPlacement'
import { mireSites, mirePlantStack } from '../src/world/terrain/mireFlora/grove'
import { bloomSites } from '../src/world/terrain/starBloom/StarBlooms'
import { buildGrottoLayout } from '../src/world/terrain/Grottos'
import { generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { GROTTO_SPECIES } from '../src/world/terrain/grottoSpecies'
import { animalGround, plantGround } from './lib/plantGround'
import { PlantSpace, clashSort, discExcess, kindProfile, plantStack, mushroomStack, type PlantStack } from '../src/world/terrain/plantSpace'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { buildTropicFloraLayout, tropicCanopyStack } from '../src/world/terrain/tropicFlora/tropicLayout'

export function plan(data: TerrainData, sea: number, unfiltered: boolean) {
  const sampler = new HeightSampler(data)
  const normal = { x: 0, y: 1, z: 0 }
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  const { liquid, banks } = plantGround(sampler, sea)
  const wet = (x: number, z: number) => height(x, z) < liquid(x, z)
  const space = unfiltered ? undefined : new PlantSpace(data.size)
  const trees = buildTropicFloraLayout(data, sea, 1, false, { unfiltered, canopyOnly: true, space }).canopy
  const desert = buildDesertFloraLayout(data, sampler, liquid, wet, { unfiltered, space }).sites
  const stands = buildGrottoLayout(data, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y,
    liquid, wet, 1, 0, 0.5, space)
  const fire = fireSites(sampler, liquid, banks, FIRE_BANK_MARGIN, { unfiltered, grottos: stands })
  const ice = planGlacialFlora(sampler, { unfiltered, grottos: stands })
  const mire = mireSites(sampler, () => sea, stands, unfiltered)
  const blooms = bloomSites(sampler, () => sea, stands)
  return { trees, stands, desert, fire, ice, mire, blooms }
}

// Follow the original plant by its seeded attributes, even if its closest neighbour also moved.
function identify(layout: ReturnType<typeof plan>, seed: number) {
  const plants = new Map<string, PlantStack>()
  function add(id: string, stack: PlantStack) {
    if (plants.has(id)) throw Error('Ambiguous plant identity ' + id)
    plants.set(id, stack)
  }
  for (const p of layout.trees) add([p.kind, p.scale, p.yaw, p.tint].join('/'), tropicCanopyStack(p))
  for (const p of layout.desert) add([p.species, p.groveId, p.height, p.yaw, p.tint].join('/'), desertPlantStack(p))
  for (const p of layout.fire) add([p.kind, p.scale, p.yaw].join('/'), firePlantStack(p))
  for (const p of layout.ice) add([p.kind, p.height, p.girth, p.yaw, p.tint].join('/'), glacialPlantStack(p))
  for (const p of layout.mire) if (!p.floating) add([p.kind, p.scale, p.yaw].join('/'), mirePlantStack(p))
  for (const p of layout.blooms) add(['bloom', p.scale, p.yaw, p.phase].join('/'),
    plantStack(kindProfile('mire:star-bloom'), 'mire:star-bloom', { ...p, girth: p.scale, height: p.scale }))
  for (const s of layout.stands) {
    const { girth, tall } = GROTTO_SPECIES[s.species]
    for (const p of s.plants) add([s.x, s.z, p.scale, p.variant, p.yaw, p.tone].join('/'),
      mushroomStack(s.style, p, seed, girth, tall))
  }
  return plants
}

type Plants = ReturnType<typeof identify>

function clashes(plants: Plants, size: number) {
  const rows = [...plants]
  const pairs: Record<string, number> = {}
  const touched = new Set<string>()
  const byKind: Record<string, number> = {}
  let worst: { depth: number; pair: string; a: number[]; b: number[] } | undefined
  for (let i = 0; i < rows.length; i++) {
    const [a, p] = rows[i]
    for (let j = 0; j < i; j++) {
      const [b, q] = rows[j]
      const kind = clashSort(p, q, size)
      if (!kind) continue
      touched.add(a)
      touched.add(b)
      const pair = [p.family, q.family].sort().join(' x ') + ' (' + kind + ')'
      pairs[pair] = (pairs[pair] ?? 0) + 1
      for (const k of [p.family, q.family]) byKind[k] = (byKind[k] ?? 0) + 1
      for (let u = 0; u < p.discs.length; u += 6) {
        for (let v = 0; v < q.discs.length; v += 6) {
          const depth = discExcess(p.discs, u, q.discs, v, size)
          if (depth > (worst?.depth ?? 0)) worst = { depth, pair, a: [p.x, p.z], b: [q.x, q.z] }
        }
      }
    }
  }
  return { pairs, touched, byKind, worst }
}

function compare(raw: Plants, kept: Plants, size: number) {
  const before = clashes(raw, size), after = clashes(kept, size)
  const byKind: Record<string, { before: number; after: number; planted: number; moved: number; longest: number; dropped: number }> = {}
  const changedClear: string[] = []
  for (const [id, p] of raw) {
    const row = byKind[p.family] ??= { before: before.byKind[p.family] ?? 0, after: after.byKind[p.family] ?? 0, planted: 0, moved: 0, longest: 0, dropped: 0 }
    row.planted++
    const q = kept.get(id)
    if (q && q.x === p.x && q.z === p.z) continue
    if (!before.touched.has(id)) changedClear.push(id)
    if (!q) row.dropped++
    else {
      row.moved++
      row.longest = Math.max(row.longest, wrapDistance(p.x, p.z, q.x, q.z, size))
    }
  }
  for (const id of kept.keys()) if (!raw.has(id)) throw Error('Unplanned plant ' + id)
  const losses = Object.keys(byKind).filter(k => {
    const { planted, dropped } = byKind[k]
    return planted < 34 ? dropped > 1 : dropped > planted * 0.03
  })
  return { before: before.pairs, after: after.pairs, worst: before.worst, byKind, changedClear, losses }
}

// Glass grows last. Count its contact with the final forest, stands and herd separately
// so planning the tortoises does not enter the planting times.
function checkGlass(data: TerrainData, sea: number) {
  const sampler = new HeightSampler(data), { banks } = plantGround(sampler, sea)
  const layout = plan(data, sea, false)
  const bare = plantsLeaveBareForTortoises(data, sampler, sea, animalGround(data), layout.fire.map(fireFootprint))
  const standing = layout.fire.map(p => ({ x: p.x, z: p.z, radius: fireRadius(p.kind, p.scale) }))
  const glass = obsidianPlantSites(data, sampler, layout.stands, standing, emberSprouts(sampler, banks), bare)
  const plants = [...identify(layout, data.seed).values()]
  const hits: Record<string, number> = {}
  for (const p of glass) {
    const { x, y, z, scale, tall } = p, shape = OBSIDIAN_SHAPE[p.kind]
    // Include the full spread of a moss cushion and the lean of every stem.
    const high = shape.height * scale * tall
    const reach = scale * shape.radius + Math.hypot(p.leanX, p.leanZ) * high
    const room = { x, z, reach, family: 'glass', kind: p.kind, discs: new Float32Array([y, y + high, x, z, reach, 1]) }
    for (const plant of plants) {
      if (clashSort(room, plant, data.size)) hits[plant.family] = (hits[plant.family] ?? 0) + 1
    }
    if (bare.some(c => high > c.under && wrapDistance(x, z, c.x, c.z, data.size) < c.radius + reach))
      hits.herd = (hits.herd ?? 0) + 1
  }
  return { planted: glass.length, herdCircles: bare.length, hits }
}

function census(planet: string, groves?: number) {
  const publicSeed = canonicalSeed(planet)
  for (const [index, seed] of [publicSeed, 4, 7, 42, 751482, publicSeed].entries()) {
    const large = index === 5
    applyPlanet(planet, seed, { fresh: seed !== publicSeed, nameSeed: seed === publicSeed ? canonicalNameSeed(planet) : 1,
      source: 'preset', resetWorld: true, size: large ? 'large' : undefined })
    if (groves !== undefined) {
      params.set(glacialGroves.def.id, groves)
      if (glacialGroves.value !== groves) throw Error('The wrong Glacial planting is active')
    }
    snapSeaLevel()
    const data = generateTerrain(seed, { ...currentTerrainSettings() }), sea = seaLevel()
    const measure = (unfiltered: boolean) => {
      const start = performance.now()
      const layout = plan(data, sea, unfiltered)
      return { ms: performance.now() - start, plants: identify(layout, data.seed) }
    }
    // Alternate order after warming the generator. Report the median on the largest world.
    plan(data, sea, true)
    plan(data, sea, false)
    const a = [], b = []
    for (let i = 0; i < (large ? 5 : 1); i++) {
      if (i % 2) b.push(measure(false))
      a.push(measure(true))
      if (!(i % 2)) b.push(measure(false))
    }
    const mid = (samples: { ms: number }[]) => samples.map(s => s.ms).sort((x, y) => x - y)[samples.length >> 1]
    const report = compare(a[0].plants, b[0].plants, data.size)
    const glass = planet === 'volcanic' ? checkGlass(data, sea) : undefined
    if (glass && Object.keys(glass.hits).length) process.exitCode = 1
    console.log(JSON.stringify({ planet, seed, large, groves, glass, beforeMs: mid(a), afterMs: mid(b), ...report }))
    // Finish the count so a bad world cannot hide the results for the others.
    if (report.changedClear.length || report.losses.length || Object.keys(report.after).length) process.exitCode = 1
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const requested = process.argv.slice(2)
  const worlds = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'swamp', 'ares']
  for (const planet of requested.length ? requested : worlds) {
    if (planet === 'ice') {
      census(planet, 0)
      census(planet, 1)
    } else census(planet)
  }
}
