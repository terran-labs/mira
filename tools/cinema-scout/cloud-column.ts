/**
 * The low cloud deck column by column, as the game's cloud volume bounds it (cloudStrata.ts, the
 * atlas look, after cloudColumns.ts columnSpan): from the world's weather map (weatherMap.ts, built
 * from the seed, look and terrain and fixed to the ground) each column's kind and moisture shift its
 * base and raise its top, and its coverage and the land's lift set how much of it fills. The map does
 * not drift; the volume's fine noise (where wisps sit inside a column) drifts on the wind and is not
 * modelled, so this gives the envelope a point can be in cloud within and the local cover.
 *
 *   npx tsx tools/cinema-scout/cloud-column.ts --world archipelago --seed 7 --line "-1509,810;-479,810" --step 25
 *
 * Settings that change the result: the world (seed, look, terrain), post.cloudBase, weather.cloudElevation,
 * post.cloudDepth, post.cloudBillow, post.cloudBaseSpread, post.cloudWeather, weather.cloudCoverage, world.atmosphere.
 */
import { loadWorld, type World } from './world'
import { parseArgs, worldParams } from './scout'
import { params } from '../../shared/params'
import { strataFor, deckThickness, KIND_TOP, MOIST_TOP, COVER_MOST, LIFT_COVER } from '../../src/fx/post/cloudLook'
import { BASE_DIP, BASE_LIFT, TOWER_RISE } from '../../src/fx/post/cloudColumns'
import { buildWeatherMap, sampleWeatherMap, type WeatherMapData } from '../../src/world/weather/weatherMap'
import { seaLevel } from '../../src/world/seaLevel'

const v = (id: string) => Number(params.get(id)?.value)
export interface Column { base: number; top: number; cover: number; kind: number; deck: [number, number] }
export function cloudColumns(w: World) {
  const look = w.data.settings.look, strata = strataFor(look, v('world.atmosphere'))
  const deckBase = v('post.cloudBase') * (0.5 + v('weather.cloudElevation'))
  const thick = deckThickness(v('post.cloudDepth'), strata, v('post.cloudBillow'))
  const spread = Math.max(0, Math.min(1, v('post.cloudBaseSpread'))), wAmt = Math.max(0, Math.min(1, v('post.cloudWeather')))
  const usualKind = Math.min(1, Math.max(0, 0.1 + 0.42 * Math.min(1, strata.billow) + 0.4 * strata.anvil))
  const coverage = v('weather.cloudCoverage'), cover = Math.min(1, coverage * strata.cumulus)
  const coverBase = cover * (1 - 0.9 * wAmt), coverScale = cover * 1.8 * wAmt, liftScale = wAmt * LIFT_COVER * Math.min(1, coverage), moistScale = wAmt * MOIST_TOP
  const map: WeatherMapData = buildWeatherMap({ size: w.size, heightAt: (x: number, z: number) => w.ground(x, z) }, Number(params.get('world.seed')?.value ?? w.spec.seed), Math.round(look), seaLevel(), undefined, undefined, Number(params.get('weather.synoptic')?.value ?? 0) > 0)
  const s = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
  return {
    deck: [deckBase, deckBase + thick] as [number, number],
    at(x: number, z: number): Column {
      sampleWeatherMap(map, x, z, s)
      const kind = usualKind + (s.kind - usualKind) * wAmt, k2 = kind * 2
      const cum = Math.max(0, Math.min(1, k2)), tower = Math.max(0, Math.min(1, k2 - 1)), sheet = 1 - cum
      const top0 = Math.min(1, KIND_TOP.sheet + (KIND_TOP.cumulus - KIND_TOP.sheet) * cum + tower * (KIND_TOP.tower - KIND_TOP.cumulus) + s.moisture * moistScale)
      const shift = spread * ((cum - tower) * (1 - s.moisture) * BASE_LIFT - sheet * (s.moisture * 0.6 + 0.4) * BASE_DIP)
      const rise = spread * tower * TOWER_RISE
      const local = Math.max(0, Math.min(COVER_MOST, coverBase + s.coverage * coverScale + s.lift * liftScale))
      return { base: deckBase + shift * thick, top: deckBase + (shift + top0 + rise) * thick, cover: local, kind, deck: [deckBase, deckBase + thick] }
    },
  }
}

if (process.argv[1]?.endsWith('cloud-column.ts')) {
  const { opt } = parseArgs(process.argv.slice(2))
  const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'production' ? 'production' : 'beta', params: worldParams(opt.param as string[] | undefined) })
  const cc = cloudColumns(w)
  const [[ax, az], [bx, bz]] = String(opt.line).split(';').map(p => p.split(',').map(Number))
  const len = Math.hypot(bx - ax, bz - az), step = Number(opt.step ?? 25)
  console.log(`deck ${cc.deck.map(Math.round).join(' to ')}`)
  for (let d = 0; d <= len + 1e-6; d += step) {
    const x = ax + (bx - ax) * d / len, z = az + (bz - az) * d / len, c = cc.at(x, z)
    console.log(`${Math.round(d)} m (${Math.round(x)}, ${Math.round(z)}): base ${Math.round(c.base)}, top ${Math.round(c.top)}, cover ${c.cover.toFixed(2)}, kind ${c.kind.toFixed(2)}`)
  }
}
