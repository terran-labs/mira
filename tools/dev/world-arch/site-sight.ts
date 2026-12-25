/**
 * World arch (#993): what can be seen from a world's landing, all round, for a world whose arch does not show.
 *
 *   npx tsx tools/dev/world-arch/site-sight.ts [recipe:seed:bases ...]
 *
 * One SIGHT line every 10 degrees round the landing (0 toward -z, 90 toward +x, as the site test prints them), at the distances a site is wanted at: how many
 * metres over the ground there a thing must stand to show, over the ground between alone and over the
 * base's buildings too, and what stands tallest on the way. A ring's crown stands about 28 m up, so a
 * bearing where every figure is over 28 can show none of it.
 */
import { params, worldLavaAltitude } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { archGroundOf, archSiteSearch } from '../../../src/world/arch/archLayout'
import { applyPlanet } from '../../../src/world/planets'
import { snapSeaLevel } from '../../../src/world/seaLevel'
import { currentTerrainSettings } from '../../../src/world/terrain/settings'
import '../../../src/world/water/params'
import { sharedTerrain } from '../../../tests/world/sharedTerrain'

const EYE = 3, STEP = 4, AT = [130, 160, 200, 260]
const asked = process.argv.slice(2)
for (const text of asked.length > 0 ? asked : ['ice:526290:2']) {
  const [recipe, seedText, bases] = text.split(':'), seed = Number(seedText)
  applyPlanet(recipe, seed, { source: 'preset', fresh: true })
  params.set('world.spaceBases', Number(bases ?? 0), 'preset')
  snapSeaLevel()
  const ground = archGroundOf(sharedTerrain(seed, currentTerrainSettings()), { level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true })
  const { landing, size } = ground, foot = ground.heightAt(landing.x, landing.z), eye = foot + EYE
  // The planet's fall, as the search takes it: 1 / (2 x 0.37613 x size) a metre squared.
  const fall = 1 / (2 * 0.37613 * size), degrees = (r: number): number => Math.round(((r * 180 / Math.PI) % 360 + 360) % 360)
  console.log(`SIGHT ${text} landing=${landing.x.toFixed(0)},${landing.z.toFixed(0)} ground=${foot.toFixed(1)} faces=${degrees(-landing.heading)}`)
  const found = archSiteSearch(ground, recipe, seed), [px, , pz] = found.site.pose.p
  console.log(`SIGHT ${text} site bearing=${degrees(Math.atan2(wrapDelta(landing.x, px, size), -wrapDelta(landing.z, pz, size)))} distance=${found.distance.toFixed(0)} shows=${found.shows.toFixed(1)}`)
  for (let bearing = 0; bearing < 360; bearing += 10) {
    const a = bearing * Math.PI / 180, dx = Math.sin(a), dz = -Math.cos(a), said: string[] = []
    let bare = -Infinity, built = -Infinity, what = '', at = 0
    for (let d = STEP, next = 0; next < AT.length; d += STEP) {
      const x = landing.x + dx * d, z = landing.z + dz * d, h = ground.heightAt(x, z), rise = (y: number): number => (y - eye - d * d * fall) / d
      if (d >= AT[next]) {
        const needs = (r: number): string => Math.max(0, eye + r * d + d * d * fall - h).toFixed(0)
        said.push(`${AT[next]}m:${needs(bare)}/${needs(Math.max(bare, built))}${ground.structureClearance(x, z) < 23 ? 'b' : ''}${ground.roadDistance(x, z) < 30 ? 'r' : ''}`)
        next++
      }
      if (rise(h) > bare) { bare = rise(h); if (bare > built) { what = `ground ${(h - foot).toFixed(0)} m up`; at = d } }
      ground.buildingsAt(x, z, (bottom, top) => { if (bottom <= eye && rise(top) > built) { built = rise(top); if (built > bare) { what = `building ${(top - foot).toFixed(0)} m up`; at = d } } })
    }
    console.log(`SIGHT ${text} bearing=${String(bearing).padStart(3)} needs ground/with buildings ${said.join('  ')}  tallest on the way: ${what} at ${at} m`)
  }
}
