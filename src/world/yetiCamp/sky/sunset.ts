import { lobbyCelestial, lobbyResonantOrbits, skyNeighbourWorlds } from '../../../../shared/previewParams'
import type { YetiGathering, YetiSunset } from '../../creatures/glacialFauna/yetiLife'
import { curveParam } from '../../curve'
import { dayCompression, dayFloor, spreadDays, sunYearDays } from '../../sky/dayParams'
import { hourWhere } from '../../sky/hourWhere'
import { solarCoordinates, sunDirection, wrapHour } from '../../sky/skyMath'
import { sunAzimuth, sunDayEpoch, sunDayLength, sunNightShare, sunSpatialScale, sunTilt, sunTimeOfDay } from '../../sky/skyParams'
import { glacialSkyAt, hearthSightlines } from './index'

type View = ReturnType<typeof hearthSightlines>
type Ground = Parameters<typeof hearthSightlines>[1]

/** The stones keep the equinox bearing even as the sun moves with the seasons. */
export function sunsetInCamp({ x, z }: YetiGathering['approach']) {
  const [east, , south] = sunDirection(18, 0, sunAzimuth.value)
  return { x: east * z - south * x, z: east * x + south * z }
}

function rise(value: number, span: number) {
  const t = Math.max(0, Math.min(1, value / span))
  return t * t * (3 - 2 * t)
}

/** The family can watch an ordinary sunset. Only the elder answers the two worlds. */
export function sunsetCue({ localHour, sun, neighbours }: View): YetiSunset | undefined {
  if (!(localHour > 12 && sun.visible && sun.bearingDeg !== null)) return
  const clearance = sun.elevationDeg - Math.max(0, sun.terrainDeg)
  const weight = rise(clearance, 1) * rise(7 - sun.elevationDeg, 4)
  if (!(weight > 0)) return
  const bearing = sun.bearingDeg
  function above(id: string) {
    const body = neighbours.find(b => b.id === id)
    if (!body?.visible || body.bearingDeg === null) return 0
    const gap = Math.abs((body.bearingDeg - bearing + 540) % 360 - 180)
    return rise(4 - gap, 2) * rise(body.elevationDeg - Math.max(sun.elevationDeg, body.terrainDeg), 2)
  }
  const [x, , z] = sun.direction
  const length = Math.hypot(x, z)
  if (!(length > 0)) return
  return { x: x / length, z: z / length, weight, alignment: Math.min(above('archipelago'), above('swamp')) }
}

const settings = [sunTimeOfDay, sunDayLength, sunDayEpoch, sunNightShare, sunYearDays,
  dayCompression, dayFloor, spreadDays, sunSpatialScale, sunTilt, sunAzimuth, curveParam,
  lobbyCelestial, skyNeighbourWorlds, lobbyResonantOrbits]

/** Sample once for the whole circle. Interpolate fixed room instants rather than easing
 * from a previous frame, so a new arrival sees the same part of the gesture. */
export function createSunsetWatch({ hearth }: Pick<YetiGathering, 'hearth'>, ground: Ground) {
  const eye = { ...hearth, y: hearth.y + 1.55 }
  const place = { latitude: 0, longitude: 0 }
  const values = settings.map(p => p.value)
  const out: YetiSunset = { x: 0, z: 0, weight: 0, alignment: 0 }
  let last = NaN, a: YetiSunset | undefined, b: YetiSunset | undefined
  function sample(seconds: number) {
    const sky = glacialSkyAt(seconds)
    // No terrain walks until the evening sun is low enough to watch.
    solarCoordinates(eye.x, eye.z, ground.size, sky.scale, sky.tilt, place)
    const hour = wrapHour(sky.hour + place.longitude * 12 / Math.PI)
    const up = sunDirection(hour, place.latitude * 180 / Math.PI, sky.azimuth, undefined, sky.declination)[1]
    if (hour <= 12 || up <= 0 || up >= Math.sin(7 * Math.PI / 180)) return
    return sunsetCue(hearthSightlines(eye, ground, sky))
  }
  return (seconds: number): YetiSunset | undefined => {
    if (!Number.isFinite(seconds)) return
    const hour = hourWhere(hearth.x, ground.size, seconds)
    if (hour < 16 || hour > 21) return
    for (let i = 0; i < settings.length; i++) {
      const value = settings[i].value
      if (values[i] !== value) { values[i] = value; last = NaN }
    }
    const stopped = sunDayLength.value === 0
    const tick = stopped ? 0 : Math.floor(seconds)
    if (last !== tick) {
      a = tick === last + 1 ? b : sample(stopped ? seconds : tick)
      b = stopped ? a : sample(tick + 1)
      last = tick
    }
    const from = a ?? b, to = b ?? a
    if (!from || !to) return
    const t = stopped ? 0 : seconds - tick
    out.weight = (a?.weight ?? 0) * (1 - t) + (b?.weight ?? 0) * t
    if (out.weight <= 0) return
    const x = from.x + (to.x - from.x) * t, z = from.z + (to.z - from.z) * t
    const length = Math.hypot(x, z)
    if (!(length > 0)) return
    out.x = x / length
    out.z = z / length
    out.alignment = from.alignment + (to.alignment - from.alignment) * t
    return out
  }
}
