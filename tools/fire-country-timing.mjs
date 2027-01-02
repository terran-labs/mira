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
// FIRE_STAGES=1 bash tools/fire-country-pairs.sh forest 982014
const profile = process.env.FIRE_STAGES === '1'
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
  let last, stages
  if (profile && mix) {
    const { fireSinksStudy } = await get(src + 'fireSinksStudy')
    fireSinksStudy.onStage = name => {
      const now = performance.now()
      if (name !== 'start') stages[name] = now - last
      last = now
    }
  }
  return () => {
    stages = {}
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
    if (profile) {
      if (mix && !('waterIndex' in stages)) throw Error('Missing stage data')
      stages.otherTerrain = terrain - t - Object.values(stages).reduce((a,b) => a+b, 0)
      stages.openingsAndGrottos = prepared - terrain
      stages.planting = end - prepared
    }
    return {
      ...(profile && { stages }),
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
function breakdown(base, study) {
  const median = a => a.sort((a,b) => a-b)[Math.floor(a.length / 2)]
  const ms = n => Math.round(n * 100) / 100
  const rows = Object.keys(study[0].stages).map(stage => {
    const before = base.map(r => r.stages[stage] ?? 0)
    const after = study.map(r => r.stages[stage])
    const paired = median(after.map((n,i) => n-before[i]))
    const old = median(before), current = median(after)
    return { stage, old: ms(old), current: ms(current), added: ms(current-old), paired: ms(paired) }
  }).sort((a,b) => b.added-a.added)
  return { rows, largest: rows.filter(r => r.added > 0).slice(0,3) }
}
const target = process.env.OUT || process.env.NEXUS_OUT
for (const seed of seedStr ? [Number(seedStr)] : [982014, 255104, 151831, 397952]) {
  for (const mix of variant ? [variant] : ['forest', 'garden', 'swell']) {
    const old = await world('.runtime/original/', seed),
      current = await world('', seed, mix)
    const base = [],
      study = []
    for (let i = 0; i < (profile ? 9 : 5); i++) {
      if (process.env.SHORT && (performance.now() > 10100 || (i && performance.now() * (1 + 1 / i) > 13100))) break
      base.push(old())
      study.push(current())
    }
    if (!study.length) break
    function stats(a) {
      const pick = (key, i) => Math.round(a.map((x) => x[key]).sort((x, y) => x - y)[i])
      const median = (key) => pick(key, Math.floor(a.length / 2))
      if (a.some((r) => r.checksum !== a[0].checksum || r.trees !== a[0].trees || r.blades !== a[0].blades))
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
    if (profile) {
      if (!process.env.SHORT && study.length < 9) throw Error('Incomplete stage comparison')
      result.breakdown = breakdown(base, study)
    }
    console.log(JSON.stringify(result))
    if (target)
      writeFileSync(target + '/' + seed + '-' + mix + '-time.json', JSON.stringify({ result, base, study }, null, 2))
  }
}
