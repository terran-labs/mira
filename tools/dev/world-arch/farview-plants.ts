/**
 * World arch (#993): where a destination's plants go on their way into the far view, counted.
 *
 *   npx tsx tools/dev/world-arch/farview-plants.ts alpine
 *
 * One world a line, on the seed its public world has and on the seed the tests use. For each kind of
 * plant: how many the game stands in the whole world, how many within 500 m of the arch, how many of
 * those are outside the arch's clearing, and how many of those clear the ground between (`overSkyline`,
 * the test farPlants.ts itself uses). `smooth` is the same last count on a ball with no hills, so what
 * the planet's curve hides is told apart from what the hills hide. `in the picture` is what
 * `addFarPlants` drew, and the last line is its triangles.
 *
 * Nothing here is part of the game. It generates whole worlds: run it where heavy work belongs.
 */
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { wrapDelta } from '../../../shared/wrap'
import { inArchClearing } from '../../../src/world/arch/archClearing'
import { archWorldRecipe, archWorldSettings, asPlayed } from '../../../src/world/arch/archGround'
import { archGroundOf, archSite } from '../../../src/world/arch/archLayout'
import { addFarPlants, farPlantHeight, overSkyline } from '../../../src/world/arch/farPlants'
import { FarStandingBuilder } from '../../../src/world/arch/farStanding'
import { farHeightAt, farPlanetRadius } from '../../../src/world/arch/farWorld'
import { SPECIES, TREE_STRIDE } from '../../../src/world/terrain/forest'
import { generateTerrain } from '../../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../../src/world/terrain/lava'
import { buildGrottoLayout } from '../../../src/world/terrain/Grottos'
import { mireSites } from '../../../src/world/terrain/mireFlora/grove'
import { HeightSampler } from '../../../src/world/terrain/sampler'
import { buildMixedSucculentLayout } from '../../../src/world/terrain/SucculentGroves'
import { buildTropicFloraLayout } from '../../../src/world/terrain/tropicFlora/tropicLayout'

interface Plant { kind: string; x: number; y: number; z: number; tall: number }

const REACH = 500
const nameOf = (species: number): string => Object.entries(SPECIES).find(([, id]) => id === species)?.[0] ?? `species ${species}`

for (const recipe of process.argv.slice(2)) for (const seed of [canonicalSeed(recipe), 7]) {
  const started = performance.now(), dest = { recipe, seed }, values = archWorldRecipe(dest).values
  const data = asPlayed(generateTerrain(seed, archWorldSettings(dest)))
  const sea = Number(values['world.lavaAltitude'] ?? 0), seaKind = Number(values['world.seaKind'] ?? 1), frozen = seaKind !== 0 && values['world.seaFrozen'] === true
  const site = archSite(archGroundOf(data, { level: sea, frozen }), recipe, seed)
  const planted = data.trees
  // From here on the game's own layouts keep off the arch, as they do in play.
  data.worldArch = site
  const plants: Plant[] = []
  for (let i = 0; i + TREE_STRIDE <= planted.length; i += TREE_STRIDE) plants.push({ kind: nameOf(planted[i + 4]), x: planted[i], y: planted[i + 1], z: planted[i + 2], tall: farPlantHeight(planted[i + 4]) * planted[i + 3] })

  const sampler = new HeightSampler(data), level = (x: number, z: number): number => lavaSurfaceAt(data.lava, x, z, sea)
  const wet = (x: number, z: number): boolean => level(x, z) > sampler.heightAt(x, z)
  // About as tall as each is built, metres at scale 1.
  if (recipe === 'archipelago') for (const p of buildTropicFloraLayout(data, sea, seaKind, frozen).canopy) plants.push({ ...p, tall: (p.kind === 'cathedral-fig' ? 10 : 14) * p.scale })
  if (recipe === 'swamp') {
    const n = { x: 0, y: 0, z: 0 }
    const grottos = buildGrottoLayout(data, (x, z) => sampler.heightAt(x, z), (x, z) => 1 - sampler.normalAt(x, z, n).y, level, wet, 1, 0, 0.5)
    for (const g of grottos) for (const p of g.plants) plants.push({ ...p, kind: 'grotto mushroom', tall: 3 * p.scale })
    for (const p of buildMixedSucculentLayout(data, sampler, level, wet, grottos).paddles) plants.push({ ...p, kind: 'paddle', tall: 8.6 * p.scale })
    for (const p of mireSites(sampler, level, grottos)) plants.push({ ...p, tall: (p.kind === 'spire' ? 7 : p.kind === 'crown' ? 3 : 1) * p.scale })
  }

  const [px, py, pz] = site.pose.p, R = farPlanetRadius(archWorldRecipe(dest)), low = site.groundY
  const ground = (x: number, z: number): number => farHeightAt(data, x, z), hills = overSkyline(site, R, ground), smooth = overSkyline(site, R, () => low)
  const m = new FarStandingBuilder(), drawn = addFarPlants(m, data, site, R, ground), places = new Set(Array.from({ length: drawn.length / 2 }, (_, i) => `${drawn[i * 2]},${drawn[i * 2 + 1]}`)), pictured = new Map<string, number>()
  for (let i = 0; i + TREE_STRIDE <= planted.length; i += TREE_STRIDE) if (places.has(`${planted[i]},${planted[i + 2]}`)) pictured.set(nameOf(planted[i + 4]), (pictured.get(nameOf(planted[i + 4])) ?? 0) + 1)
  const counts = new Map<string, { world: number; near: number; open: number; shown: number; smooth: number; bands: number[]; top: number }>()
  for (const p of plants) {
    const c = counts.get(p.kind) ?? { world: 0, near: 0, open: 0, shown: 0, smooth: 0, bands: [0, 0, 0, 0, 0], top: 0 }
    counts.set(p.kind, c)
    c.world++
    const x = wrapDelta(px, p.x, data.size), z = wrapDelta(pz, p.z, data.size), far = Math.hypot(x, z)
    if (far > REACH) continue
    c.near++
    c.bands[Math.min(4, Math.floor(far / 100))]++
    if (inArchClearing(site, x, z, 3)) continue
    c.open++
    if (smooth(x, z, p.y + p.tall)) c.smooth++
    if (hills(x, z, p.y + p.tall)) { c.shown++; c.top = Math.max(c.top, p.tall) }
  }
  console.log(`FAR-PLANTS ${recipe} seed ${seed}: arch at ${px.toFixed(0)}, ${pz.toFixed(0)}, ground ${low.toFixed(1)} m, opening centre ${py.toFixed(1)} m, planet radius ${R.toFixed(0)} m, ${plants.length} plants, ${((performance.now() - started) / 1000).toFixed(1)} s`)
  for (const [kind, c] of counts) console.log(`FAR-PLANTS ${recipe} seed ${seed}   ${kind}: ${c.world} in the world, ${c.near} within ${REACH} m (by 100 m: ${c.bands.join(', ')}), ${c.open} outside the clearing, ${c.smooth} over a smooth ball, ${c.shown} over the hills, ${pictured.get(kind) ?? 0} in the picture, tallest shown ${c.top.toFixed(1)} m`)
  console.log(`FAR-PLANTS ${recipe} seed ${seed}   ${drawn.length / 2} in the picture, ${m.triangles} triangles`)
}
