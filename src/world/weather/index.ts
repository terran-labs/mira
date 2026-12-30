/**
 * Weather: wind as a real force, its numbers for the wind sound, and (later) fog.
 *
 * Wiring, for main.ts:
 *   setWeatherClock(() => connection.clock.now())
 *   game.add(new WeatherSystem(() => terrain, () => [player, ...bots.vehicles]))
 *   applyWeatherQuery(location.search)   // optional: ?weather=0.5 sets storminess
 */
import { params } from '../../../shared/params'
import { auroraFrequency, cometFrequency, storminess, sunDogFrequency } from './params'

export * from './params'
export * from './wind'
export * from './drag'
export * from './clouds'
export { WeatherSystem, type WindVehicle } from './WeatherSystem'
export { SandGusts } from './SandGusts'

/**
 * Applies weather URL overrides for testing and diagnostics:
 * `?weather=<0..1>` sets storminess, `?aurora=<0..1>` sets aurora rarity,
 * `?comet=<0..1>` sets comet rarity, and `?sundogs=<0..1>` sets Sun Dog rarity.
 */
export function applyWeatherQuery(search: string): void {
  const query = new URLSearchParams(search)
  const applyNumber = (key: string, id: string, fallback: number) => {
    const raw = query.get(key)
    if (raw === null) return
    const n = raw === '' ? fallback : Number(raw)
    if (Number.isFinite(n)) params.set(id, n)
  }
  applyNumber('weather', storminess.def.id, 0.5)
  applyNumber('aurora', auroraFrequency.def.id, 1)
  applyNumber('comet', cometFrequency.def.id, 1)
  applyNumber('sundogs', sunDogFrequency.def.id, 1)
}
