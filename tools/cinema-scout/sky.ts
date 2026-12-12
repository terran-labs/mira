/**
 * The sky as the game draws it at a place and time (Environment.ts): local hour from longitude,
 * latitude from z, and with celestial bodies on (`sky.lobbyCelestial`, the default) the ephemeris
 * (`surfaceSky`) for the sun's seasonal declination and the neighbouring planets and moons. The
 * time is the capture's clock: a scene's `epoch` (default DEFAULT_EPOCH_MS, 9 December 2026 UTC).
 *
 * The celestial system is the lobby galaxy's, as the game enters it when a player lands (Shell.play
 * calls galaxy.setSurfaceWorld, which calls enterCelestialSystem with the lobby's orbiting worlds, each
 * its recipe's body: Galaxy.bodyOf). The ephemeris's own default system has every planet, Mars too,
 * which lays the orbits out differently and gave other seasons (found on 18W, 12 December 2026).
 *
 * Drawn elevation: the sky shader draws the sky (its light, and the sun's disc) squeezed above the
 * drawn planet's dipped edge (planetaryAtmo.aboveLimb): seen from a camera `altitude` metres up, a sun
 * at true elevation e shows at asin((sin e + L) / (1 + L)), L = limbSine(curve radius, altitude). The
 * drawn planet is small (770 m radius at world.curve 1 on a 2048 m tile), so from a jet at 550 m a
 * sun 7 degrees below true level is drawn about 22 degrees up. Checked against frames (sun-probe,
 * sun-measure: within 1 degree aimed at the sun, 12 December 2026). Light on the ground (shadows) is
 * the true direction.
 *
 * Settings that change the result: sun.timeOfDay, sun.spatialScale, sun.tilt, sun.azimuth,
 * sky.lobbyCelestial, the lobby's resonant orbits setting, and the scene's epoch.
 */
import { surfaceSky, enterCelestialSystem } from '../../src/world/sky/ephemeris'
import { lobbyOrbitPlanets, ORDINARY_BODY } from '../../src/world/planetRecipes'
import { curveRadius, curveParam } from '../../src/world/curve'
import { limbSine } from '../../src/world/sky/planetaryAtmo'
import { sunDirection, solarCoordinates, wrapHour } from '../../src/world/sky/skyMath'
import { params } from '../../shared/params'
// @ts-expect-error: an untyped .mjs module; the capture's default epoch in Unix milliseconds.
import { DEFAULT_EPOCH_MS } from '../lib/cinema-scene.mjs'
import { activate, type World } from './world'

export const CAPTURE_EPOCH_MS: number = DEFAULT_EPOCH_MS

export interface SkyBody {
  id: string
  kind: string
  /** Unit direction toward the body (Y up, -Z north, +X east). */
  dir: [number, number, number]
  elevationDeg: number
  /** Compass azimuth, degrees: 0 north (-Z), 90 east (+X). */
  azimuthDeg: number
  /** Angular radius, degrees. */
  radiusDeg: number
  phase: number
}

export interface Sky { localHour: number; latitudeDeg: number; sun: SkyBody & { drawnElevationDeg: number }; bodies: SkyBody[] }

/** Where the sky draws a body of true elevation `elevationDeg`, seen from `altitude` metres up (see above). */
export function drawnElevation(w: World, elevationDeg: number, altitude: number): number {
  const L = limbSine(curveRadius(w.size, Number(curveParam.value)), Math.max(altitude, 0.5))
  return Math.asin(Math.max(-1, Math.min(1, (Math.sin(elevationDeg * Math.PI / 180) + L) / (1 + L)))) * R2D
}

const R2D = 180 / Math.PI
const angles = (d: readonly number[]) => ({
  elevationDeg: Math.asin(Math.max(-1, Math.min(1, d[1]))) * R2D,
  azimuthDeg: (Math.atan2(d[0], -d[2]) * R2D + 360) % 360,
})

let entered: string | null = null
/** Enter the lobby galaxy's celestial system, landed on this world's planet, as the game does. */
export function enterLobbySystem(planetId: string): void {
  // SCOUT_DEFAULT_SYSTEM=1: the ephemeris's own default system, as the scout used before (for comparison).
  if (entered === planetId || process.env.SCOUT_DEFAULT_SYSTEM) return
  enterCelestialSystem(lobbyOrbitPlanets().map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] })), planetId)
  entered = planetId
}

export function skyAt(w: World, x: number, z: number, timeOfDay: number, epochMs = CAPTURE_EPOCH_MS, altitude = 3): Sky {
  activate(w)
  enterLobbySystem(w.spec.kind)
  const scale = Number(params.get('sun.spatialScale')?.value ?? 1)
  const tilt = Number(params.get('sun.tilt')?.value ?? 30)
  const az = Number(params.get('sun.azimuth')?.value ?? 0)
  const celestial = Number(params.get('sky.lobbyCelestial')?.value ?? 1) > 0
  const obs = { longitude: 0, latitude: 0 }
  solarCoordinates(x, z, w.size, scale, tilt, obs)
  const hour = wrapHour(timeOfDay + obs.longitude * 12 / Math.PI)
  const lat = obs.latitude * R2D
  const sun: [number, number, number] = [0, 0, 0]
  const raw = celestial ? surfaceSky(w.spec.kind, epochMs / 1000, hour, lat, az, sun) : (sunDirection(hour, lat, az, sun, 0), [])
  const bodies: SkyBody[] = raw.map(b => ({
    id: String(b.id ?? ''), kind: String(b.kind ?? ''), dir: [b.direction[0], b.direction[1], b.direction[2]], ...angles(b.direction),
    radiusDeg: b.radius * R2D, phase: b.phase,
  }))
  return { localHour: hour, latitudeDeg: lat, sun: { id: 'sun', kind: 'sun', dir: sun, ...angles(sun), drawnElevationDeg: drawnElevation(w, angles(sun).elevationDeg, altitude), radiusDeg: 0.27, phase: 1 }, bodies }
}
