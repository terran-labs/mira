/**
 * How much of each ring's opening is sky for a driver on the way in, over the curve of the planet.
 * VIEW: the share of the opening's height that is sky on seven lines across it, left to right, from up to 60 m in front.
 */
import { params, worldLavaAltitude } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { archGroundOf, archSillY, archSiteSearch } from '../../../src/world/arch/archLayout'
import { applyPlanet } from '../../../src/world/planets'
import { snapSeaLevel } from '../../../src/world/seaLevel'
import { currentTerrainSettings } from '../../../src/world/terrain/settings'
import '../../../src/world/water/params'
import { sharedTerrain } from '../../../tests/world/sharedTerrain'

const WORLDS = ['desert:558900', 'alpine:373048', 'alpine:1', 'volcanic:982014', 'archipelago:8526', 'moon:594610', 'swamp:562949', 'ice:526290'].flatMap(w => [`${w}:0`, `${w}:2`])
const until = Date.now() + 200000
for (const text of WORLDS) {
  if (Date.now() > until) { console.log(`PLACE ${text}: out of time`); continue }
  const [recipe, seedText, bases] = text.split(':'), seed = Number(seedText)
  applyPlanet(recipe, seed, { source: 'preset', fresh: true })
  params.set('world.spaceBases', Number(bases), 'preset')
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const g = archGroundOf(data, { level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true })
  const at = performance.now(), found = archSiteSearch(g, recipe, seed), ms = performance.now() - at
  const { p, n } = found.site.pose, eye = archSillY(found.site) + 3, fall = 1 / (2 * 0.37613 * g.size)
  const toX = wrapDelta(g.landing.x, p[0], g.size), toZ = wrapDelta(g.landing.z, p[2], g.size), deg = (r: number): number => ((r * 180 / Math.PI) % 360 + 360) % 360
  const turn = (deg(Math.atan2(toX, -toZ)) - deg(-g.landing.heading) + 540) % 360 - 180
  const view = (side: number): string => {
    const nx = n[0] * side, nz = n[2] * side, row: number[] = []
    for (const k of [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6]) {
      const back = Math.min(60, 11 / Math.max(Math.abs(k), 1e-6)), top = 11 + Math.sqrt(196 - (back * k) ** 2)
      const inv = 1 / Math.hypot(1, k), dx = (nx - nz * k) * inv, dz = (nz + nx * k) * inv
      let wall = -2 * Math.sqrt(3 * fall)
      for (let d = 12; d <= 960; d += 6) {
        const x = p[0] + dx * d, z = p[2] + dz * d, far = d + back
        wall = Math.max(wall, (Math.max(g.heightAt(x, z), g.liquidAt(x, z)) - eye - far * far * fall) / far)
      }
      row.push(Math.max(0, Math.min(1, 1 - (3 + wall * back) / top)))
    }
    return `${(row.reduce((a, b) => a + b) / 7 * 100).toFixed(0)}% [${row.map(v => (v * 100).toFixed(0)).join(' ')}]`
  }
  console.log(`PLACE ${text} at ${p[0].toFixed(0)},${p[2].toFixed(0)} pass=${found.pass} ${found.distance.toFixed(0)} m, turn ${turn.toFixed(0)}, ${found.shows.toFixed(0)} m in sight, crest ${found.crest.toFixed(1)}, wet ${found.site.wet}, score of the view ${found.outlook.toFixed(2)}, ${ms.toFixed(0)} ms; SKY going in ${view(-1)}, coming back ${view(1)}`)
}
