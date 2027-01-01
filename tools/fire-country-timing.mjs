/** Whole-world comparison including real openings, mushrooms and tree placement.
 * Load with the tsx hook. Supply a clean source archive of the original Fire
 * in .runtime/original, using the same dependencies and runtime for both. */
import { registerHooks } from 'node:module'
import { writeFileSync } from 'node:fs'
registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export {}', shortCircuit: true }
    const module = next(url, context)
    if (url.includes('/src/') && module.source)
      module.source = String(module.source).replaceAll('import.meta.env.DEV', 'false')
    return module
  },
})
const [seedStr, variant] = process.argv.slice(2)
async function world(root, seed, mix) {
  const get = (path) => import(new URL('../' + root + path + '.ts', import.meta.url).href)
  const { applyPlanet } = await get('src/world/planets')
  const { snapSeaLevel } = await get('src/world/seaLevel')
  const src = 'src/world/terrain/'
  const { currentTerrainSettings } = await get(src + 'settings')
  const { generateTerrain, terrainChecksum } = await get(src + 'generate')
  const { HeightSampler, sealSeam } = await get(src + 'sampler')
  const { applyRealHoleOpenings } = await get(src + 'caves/realHoles')
  const { fireBaseGround, fireSites } = await get(src + 'fireFlora/layout')
  const { plantGrottos } = await get('tools/lib/plantGround')
  applyPlanet('volcanic', seed)
  snapSeaLevel()
  const options = currentTerrainSettings()
  if (mix) options.study1999 = mix
  return () => {
    const t = performance.now()
    const d = generateTerrain(seed, options)
    const terrain = performance.now()
    sealSeam(d)
    applyRealHoleOpenings(d)
    const s = new HeightSampler(d),
      { liquid, banks } = fireBaseGround(s)
    const grottos = plantGrottos(s, liquid)
    const prepared = performance.now()
    const sites = fireSites(s, liquid, banks, undefined, { grottos })
    const end = performance.now()
    if (mix && !d.fireCountry) throw Error('Missing land')
    return {
      ms: end - t,
      terrain: terrain - t,
      land: d.timings.fireSinksStudy || 0,
      prepare: prepared - terrain,
      plant: end - prepared,
      trees: sites.filter((p) => p.kind === 'araucaria' || p.kind === 'fern').length,
      blades: d.bladeClusters?.length,
      checksum: terrainChecksum(d),
    }
  }
}
const target = process.env.OUT || process.env.NEXUS_OUT
for (const seed of seedStr ? [Number(seedStr)] : [982014, 255104, 151831, 397952]) {
  for (const mix of variant ? [variant] : ['forest', 'garden', 'swell']) {
    const old = await world('.runtime/original/', seed),
      current = await world('', seed, mix)
    const base = [],
      study = []
    for (let i = 0; i < 5; i++) {
      if (process.env.SHORT && (performance.now() > 10100 || (i && performance.now() * (1 + 1 / i) > 13100))) break
      base.push(old())
      study.push(current())
    }
    if (!study.length) break
    function stats(a) {
      const pick = (key, i) => Math.round(a.map((x) => x[key]).sort((x, y) => x - y)[i])
      const median = (key) => pick(key, Math.floor(a.length / 2))
      if (a.some((r) => r.checksum !== a[0].checksum || r.trees !== a[0].trees))
        throw Error('World changed across repeats')
      return [
        median('ms'),
        pick('ms', 0),
        median('terrain'),
        median('land'),
        median('prepare'),
        median('plant'),
        a[0].trees,
        a[0].blades,
      ]
    }
    const result = { seed, mix, n: study.length, old: stats(base), study: stats(study) }
    result.delta = result.study.map((v, i) => v - result.old[i])
    console.log(JSON.stringify(result))
    if (target)
      writeFileSync(target + '/' + seed + '-' + mix + '-time.json', JSON.stringify({ result, base, study }, null, 2))
  }
}
