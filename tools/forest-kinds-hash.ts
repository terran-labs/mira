/**
 * Tree array hashes for #1044: with terrain.forestKinds at 0 every tree must stand bit for bit where
 * it stood before the kinds of forest existed. Run this on the commit before and on this one and
 * compare the lines.
 *
 *   npx tsx tools/forest-kinds-hash.ts [seed ...]
 */
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { generateTerrain } from '../src/world/terrain/generate'

const seeds = process.argv.slice(2).map(Number).filter(Number.isFinite)
const fnv = (trees: Float32Array): string => {
  const bytes = new Uint8Array(trees.buffer, trees.byteOffset, trees.byteLength)
  let h = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}
const line = (label: string, seed: number, settings: ReturnType<typeof currentTerrainSettings>) => {
  const data = generateTerrain(seed, settings)
  console.log(`${label} ${seed} trees ${data.trees.length / 5} hash ${fnv(data.trees)}`)
}
for (const seed of seeds.length ? seeds : [894493, 349433, 373048, 1, 4, 7, 4242, 100]) {
  applyPlanet('alpine', seed, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  line('alpine-fresh', seed, { ...currentTerrainSettings() })
}
// Saved Alpine basins (revisions 0 and 1) and the other planted biomes.
applyPlanet('alpine', 373048, { fresh: true, nameSeed: 1 })
snapSeaLevel()
for (const revision of [0, 1]) line(`alpine-rev${revision}`, 373048, { ...currentTerrainSettings(), alpineRevision: revision, alpineGeomorph: 0 })
for (const planet of ['desert', 'volcanic', 'archipelago']) {
  applyPlanet(planet, 4, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  line(planet, 4, { ...currentTerrainSettings() })
}
