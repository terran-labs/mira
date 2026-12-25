/**
 * World arch (#993): what the search for the arch's site costs, and where the time goes.
 *
 *   npx tsx tools/dev/world-arch/site-time.ts [recipe:seed[:bases] ...]
 *
 * SITE-TIME lines hold the site found and the median of three searches; SITE-SELF lines the
 * functions the time was spent in. Times are for this machine at this load: compare two versions
 * side by side, never a line from one day with a line from another.
 */
import { Session } from 'node:inspector/promises'
import { params, worldLavaAltitude } from '../../../shared/params'
import { archGroundOf, archHeading, archSiteSearch } from '../../../src/world/arch/archLayout'
import { applyPlanet } from '../../../src/world/planets'
import { snapSeaLevel } from '../../../src/world/seaLevel'
import { currentTerrainSettings } from '../../../src/world/terrain/settings'
import '../../../src/world/water/params'
import { sharedTerrain } from '../../../tests/world/sharedTerrain'

const asked = process.argv.slice(2)
const cases = asked.length > 0 ? asked : ['ice:526290:2', 'swamp:562949:2', 'ice:1', 'ice:4242', 'archipelago:4242']
for (const text of cases) {
  const [recipe, seedText, bases] = text.split(':')
  const seed = Number(seedText)
  applyPlanet(recipe, seed, { source: 'preset', fresh: true })
  params.set('world.spaceBases', Number(bases ?? 0), 'preset')
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sea = { level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true }
  const times: number[] = []
  const session = new Session()
  session.connect()
  await session.post('Profiler.enable')
  await session.post('Profiler.start')
  let found = archSiteSearch(archGroundOf(data, sea), recipe, seed)
  for (let i = 0; i < 3; i++) {
    const start = performance.now()
    found = archSiteSearch(archGroundOf(data, sea), recipe, seed)
    times.push(performance.now() - start)
  }
  const { profile } = await session.post('Profiler.stop')
  session.disconnect()
  const self = new Map<string, number>()
  const names = new Map(profile.nodes.map(n => [n.id, n.callFrame.functionName || '(anonymous)']))
  profile.samples?.forEach((id, i) => { const name = names.get(id) ?? '?'; self.set(name, (self.get(name) ?? 0) + (profile.timeDeltas?.[i] ?? 0) / 4000) })
  const { pose } = found.site
  console.log(`SITE-TIME ${text} median=${times.sort((a, b) => a - b)[1].toFixed(0)}ms x=${pose.p[0]} y=${pose.p[1].toFixed(3)} z=${pose.p[2]} heading=${archHeading(found.site).toFixed(3)} pass=${found.pass} outlook=${found.outlook.toFixed(3)} trees=${data.trees.length / 5}`)
  console.log(`SITE-SELF ${text} ${[...self].sort((a, b) => b[1] - a[1]).slice(0, 9).map(([name, ms]) => `${name}=${ms.toFixed(0)}ms`).join(' ')}`)
}
