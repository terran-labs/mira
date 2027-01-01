/**
 * The one weather (weatherState.ts) of the world in play (#954): where its numbers come from. Environment
 * makes one and updates it once a frame.
 */
import { sunSpatialScale, worldSeed } from '../../../shared/params'
import { deckThickness, liftShare, strataFor } from '../../fx/post/cloudLook'
import { postCloudBase, postCloudBaseSpread, postCloudBillow, postCloudDepth, postCloudWeather } from '../../fx/post/params'
import { daylightWhere } from '../sky/hourWhere'
import { currentHour } from '../sky/dayCycle'
import { solarCoordinates } from '../sky/skyMath'
import { sunTilt } from '../sky/skyParams'
import type { Terrain } from '../Terrain'
import { type FogMap, fogAllDay, fogBanks, fogCoast, fogValley } from './fogMap'
import { atmosphereValue, weatherCapCloud } from './params'
import type { WeatherMap } from './weatherMap'
import { type DriftLaw, type WeatherDeck, type WeatherFrame, type WeatherState, createWeatherState } from './weatherState'
import { cloudMotion } from './roomClouds'
import { MIRE_LOOK } from './mireSporeVeil'
import { showWeather } from './weatherStateNodes'
import { type WindFrame, currentWindFrame, prevailingWindBaseHeading, weatherTime } from './wind'

/** What Environment hands over: the sky's live cloud settings (Environment.ts CloudInputs), the land and the two maps. */
export interface WeatherWorld {
  terrain: Partial<Terrain>
  clouds: { readonly coverage: number; readonly scale: number; readonly elevation: number; readonly speed: number; readonly atmosphere: number; readonly worldSize: number; readonly look?: number }
  weatherMap: WeatherMap
  fog: { readonly map: FogMap | null; step?(budgetMs: number): boolean }
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const HOURS_PER_RADIAN = 12 / Math.PI

/** The part of a deck that rests on the five cloud settings a player may hold at another value than the next. */
type OwnDeck = Pick<WeatherDeck, 'amount' | 'spread' | 'base' | 'thickness'>

/** The state of the world in play: the deck as cloudStrata.ts lays it out, the wind, the banks and the hour. */
export function createWorldWeather({ terrain, clouds, weatherMap, fog }: WeatherWorld): WeatherState {
  const wind = {} as WindFrame, place = { longitude: 0, latitude: 0 }
  const deck: WeatherDeck = { cover: 0, planetCover: 0, liftShare: 0, local: 0, amount: 1, usualKind: 0.5, spread: 0, base: 0, thickness: 0 }
  const own: OwnDeck = { amount: 1, spread: 0, base: 0, thickness: 0 }
  const banks = { strength: 0, coast: 0, valley: 0, allDay: 0, mire: false }
  const law: DriftLaw = { speed: 0, storminess: 0, heading: 0, seed: 0, cells: 1 }
  /** The five settings at their live values, or at the registry's defaults, which are the same for everyone. */
  const lay = (out: OwnDeck, strata: ReturnType<typeof strataFor>, live: boolean) => {
    const of = (p: typeof postCloudBase) => live ? p.value : p.def.default
    out.amount = clamp01(of(postCloudWeather)); out.spread = clamp01(of(postCloudBaseSpread))
    out.base = of(postCloudBase) * (0.5 + clouds.elevation)
    out.thickness = deckThickness(of(postCloudDepth), strata, of(postCloudBillow))
  }
  const frame: WeatherFrame = {
    map: weatherMap.map, fog: null, deck, air: 0, wind, banks,
    // A place's own hour (#651): the planet's, moved by how far round it the place stands.
    sunriseAt: (t, z) => daylightWhere(z, clouds.worldSize, t).sunrise,
    hourAt(t, x, z) {
      solarCoordinates(x, z, clouds.worldSize, sunSpatialScale.value, sunTilt.value, place)
      return currentHour(t) + place.longitude * HOURS_PER_RADIAN
    },
  }
  return createWeatherState({
    weatherMap,
    stepFog: budgetMs => fog.step?.(budgetMs) ?? false,
    show: state => showWeather(state, own),
    now: weatherTime,
    motion: cloudMotion,
    frame() {
      const strata = strataFor(clouds.look ?? 2, clouds.atmosphere)
      frame.map = weatherMap.map; frame.moving = weatherMap.moving; frame.fog = fog.map; frame.air = Math.max(0, atmosphereValue())
      deck.planetCover = clouds.atmosphere > 0 ? clouds.coverage : 0
      deck.cover = Math.min(1, deck.planetCover * strata.cumulus)
      deck.liftShare = liftShare(deck.planetCover, deck.cover); deck.local = weatherCapCloud.value > 0 ? 1 : 0
      deck.usualKind = clamp01(0.1 + 0.42 * Math.min(1, strata.billow) + 0.4 * strata.anvil)
      lay(deck, strata, false); lay(own, strata, true)
      banks.strength = fogBanks.value; banks.coast = fogCoast.value; banks.valley = fogValley.value; banks.allDay = fogAllDay.value
      banks.mire = clouds.look === MIRE_LOOK
      currentWindFrame(terrain, wind)
      return frame
    },
    law() {
      law.speed = clouds.speed; law.storminess = wind.storminess; law.heading = prevailingWindBaseHeading(); law.seed = worldSeed.value | 0
      law.cells = Math.max(1, Math.round(clouds.worldSize * clouds.scale * (1 / 0.024)))
      return law
    },
  })
}
