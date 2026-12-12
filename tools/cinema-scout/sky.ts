/**
 * The sky as the game draws it at a place and time (Environment.ts): local hour from longitude,
 * latitude from z, and with celestial bodies on (`sky.lobbyCelestial`, the default) the ephemeris
 * (`surfaceSky`) for the sun's seasonal declination and the neighbouring planets and moons. The
 * time is the capture's clock: a scene's `epoch` (default DEFAULT_EPOCH_MS, 9 December 2026 UTC).
 *
 * Settings that change the result: sun.timeOfDay, sun.spatialScale, sun.tilt, sun.azimuth,
 * sky.lobbyCelestial, the lobby's resonant orbits setting, and the scene's epoch.
 */
import { surfaceSky } from '../../src/world/sky/ephemeris'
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

export interface Sky { localHour: number; latitudeDeg: number; sun: SkyBody; bodies: SkyBody[] }

const R2D = 180 / Math.PI
const angles = (d: readonly number[]) => ({
  elevationDeg: Math.asin(Math.max(-1, Math.min(1, d[1]))) * R2D,
  azimuthDeg: (Math.atan2(d[0], -d[2]) * R2D + 360) % 360,
})

export function skyAt(w: World, x: number, z: number, timeOfDay: number, epochMs = CAPTURE_EPOCH_MS): Sky {
  activate(w)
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
  return { localHour: hour, latitudeDeg: lat, sun: { id: 'sun', kind: 'sun', dir: sun, ...angles(sun), radiusDeg: 0.27, phase: 1 }, bodies }
}
