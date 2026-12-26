import { lobbyCelestial, lobbyResonantOrbits, skyNeighbourWorlds } from '../../../../shared/previewParams'
import { orbitalPaths, planetSolarHour, solarDeclination } from '../../../ui/galaxy/Galaxy'
import { curveParam, curveRadius } from '../../curve'
import { lobbyOrbitPlanets, ORDINARY_BODY, planetById } from '../../planetRecipes'
import { currentDeclination, effectiveDayLength, hourAt, seasonOrbitTime, seasonsOn } from '../../sky/dayCycle'
import { NEIGHBOUR_WORLDS_MOST, spinForSolarHour } from '../../sky/ephemeris'
import { solarCoordinates, sunDirection, wrapHour, type Vec3 } from '../../sky/skyMath'
import { sunAzimuth, sunDayEpoch, sunDayLength, sunSpatialScale, sunTilt, sunTimeOfDay } from '../../sky/skyParams'
import { starFrame } from '../../sky/terminator'
import type { Terrain } from '../../Terrain'
import { bendPoint, horizonAngle } from '../../ufo/motion/planet'

type Eye = { x: number; y: number; z: number }
type Ground = Pick<Terrain, 'size' | 'heightAt'>
const degrees = 180 / Math.PI

// As in ephemeris.celestialSystem, only primary planets on the nearest lanes.
// Use the canonical layout to keep client orbit spacing out of shared behaviour.
function layout() {
  // Galaxy.surfaceBodies restores Mars after the selectable worlds. For a recipe
  // without a room phase or a rehearsal suffix this is bodyOf's ordinary case.
  const catalog = lobbyOrbitPlanets().map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id }))
  const mars = planetById('ares')
  if (mars?.body && !catalog.some(p => p.id === mars.id)) catalog.push({ ...mars.body, id: mars.id })
  const paths = orbitalPaths(catalog, true)
  const ice = paths[catalog.findIndex(p => p.id === 'ice')]
  const neighbours = paths.map((path, i) => ({ path, id: catalog[i].id, gap: Math.abs(path.orbit - ice.orbit) }))
    .filter(p => p.path !== ice && p.path.parent === undefined)
    .sort((a, b) => a.gap - b.gap).slice(0, NEIGHBOUR_WORLDS_MOST)
  return { ice, neighbours, resonance: lobbyResonantOrbits.value }
}
let system: ReturnType<typeof layout> | undefined

function surfaceSystem() {
  if (!system || system.resonance !== lobbyResonantOrbits.value) system = layout()
  return system
}

/** Solar declination in radians for camp lighting: fixed mild summer tilt with seasons off (#1335). */
export function glacialDeclinationAt(roomSeconds: number): number {
  if (!seasonsOn()) return currentDeclination(roomSeconds)
  if (lobbyCelestial.value <= 0) return currentDeclination(roomSeconds)
  const { ice } = surfaceSystem()
  return solarDeclination(ice.positionAt(seasonOrbitTime(roomSeconds, ice, 'ice')))
}

/** Snapshot the shared room settings at a specified time, independent of the camera and visual catch-up. */
export function glacialSkyAt(roomSeconds: number) {
  const { ice, neighbours } = surfaceSystem()
  const orbitTime = seasonOrbitTime(roomSeconds, ice, 'ice')
  const position = ice.positionAt(roomSeconds, orbitTime)
  const day = effectiveDayLength(sunDayLength.value, 'ice')
  const showNeighbours = lobbyCelestial.value > 0 && skyNeighbourWorlds.value > 0
  return {
    roomSeconds, hour: hourAt(sunTimeOfDay.value, sunDayEpoch.value, day, roomSeconds),
    tilt: sunTilt.value, azimuth: sunAzimuth.value, scale: sunSpatialScale.value, curve: curveParam.value,
    declination: glacialDeclinationAt(roomSeconds),
    position, radius: ice.radius,
    neighbours: showNeighbours
      ? neighbours.map(({ id, path }) => ({ id, position: path.positionAt(roomSeconds, orbitTime) }))
      : [],
  }
}

// Sample the wrapped physics ground (including frozen sea) in the actual
// bearing, bent about the eye. Intended for individual comparisons, not a frame loop.
function skyline(eye: Eye, terrain: Ground, radius: number, dx: number, dz: number) {
  let high = -horizonAngle(radius, eye.y)
  const limit = Math.min(terrain.size, radius * Math.PI / 2)
  const bent = { x: 0, y: 0, z: 0 }
  for (let d = .5; d <= limit; d += 1) {
    const h = terrain.heightAt(eye.x + d * dx, eye.z + d * dz)
    bendPoint(radius, d, h, 0, bent)
    high = Math.max(high, Math.atan2(bent.y - eye.y, bent.x))
  }
  return high * degrees
}

/** Centre rays from a fixed eye at the hearth. Bearings clockwise from world north (-Z). */
export function hearthSightlines(eye: Eye, terrain: Ground, sky: ReturnType<typeof glacialSkyAt>) {
  const loc = { latitude: 0, longitude: 0 }
  solarCoordinates(eye.x, eye.z, terrain.size, sky.scale, sky.tilt, loc)
  const localHour = wrapHour(sky.hour + loc.longitude * (12 / Math.PI))
  // sin(n * pi) leaves a tiny signed residue on equivalent tile edges.
  const latitudeDeg = Math.abs(loc.latitude) < 1e-12 ? 0 : loc.latitude * degrees
  const radius = curveRadius(terrain.size, sky.curve)
  function sight(direction: Vec3) {
    const [x, y, z] = direction
    const flat = Math.hypot(x, z)
    const elevationDeg = Math.atan2(y, flat) * degrees
    const bearingDeg = flat < 1e-12 ? null : (Math.atan2(x, -z) * degrees + 360) % 360
    const terrainDeg = bearingDeg === null ? 0 : skyline(eye, terrain, radius, x / flat, z / flat)
    return { direction, bearingDeg, elevationDeg, terrainDeg, visible: elevationDeg > terrainDeg }
  }
  const ray = (hour: number, declination: number, out?: Vec3) =>
    sunDirection(hour, latitudeDeg, sky.azimuth, out, declination)
  const sun = sight(ray(localHour, sky.declination))
  const frame = starFrame(ray, localHour)
  // The third row points north even south of the equator. Choose the upper end
  // of that same axis, never the seasonally displaced noon or midnight sun.
  const sign = latitudeDeg < 0 ? -1 : 1
  const pole = sight([sign * frame[6], sign * frame[7], sign * frame[8]])
  const spin = spinForSolarHour(sky.position, localHour)
  const neighbours = sky.neighbours.map(({ id, position }) => {
    // Same surface parallax and phase as ephemeris.projectAt, without its client disc scale.
    const delta: Vec3 = [sky.position[0] - position[0], sky.position[1] - position[1], sky.position[2] - position[2]]
    const dir = ray(planetSolarHour(delta, spin), solarDeclination(delta))
    dir[1] -= sky.radius / Math.hypot(...delta)
    const length = Math.hypot(...dir)
    for (let i = 0; i < 3; i++) dir[i] /= length
    const light = ray(planetSolarHour(position, spin), solarDeclination(position))
    const phase = (1 - dir[0] * light[0] - dir[1] * light[1] - dir[2] * light[2]) / 2
    return { id, phase, ...sight(dir) }
  })
  const hemisphere = latitudeDeg === 0 ? 'equator' : sign > 0 ? 'north' : 'south'
  return { roomSeconds: sky.roomSeconds, localHour, latitudeDeg, hemisphere, sun, pole, neighbours }
}

type View = ReturnType<typeof hearthSightlines>

/** Candidate only. Compare consecutive room samples at the same hearth under unchanged settings. */
export function returningSun(before: View, after: View): boolean {
  return after.roomSeconds > before.roomSeconds && !before.sun.visible && after.sun.visible &&
    after.sun.elevationDeg > before.sun.elevationDeg
}
