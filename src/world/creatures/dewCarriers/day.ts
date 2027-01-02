import { sunSpatialScale } from '../../../../shared/params'
import { duration } from '../../../audio/song/sevenDrops'
import { currentDeclination, currentHour, effectiveDayLength } from '../../sky/dayCycle'
import { daylightWindow, solarCoordinates, wrapHour } from '../../sky/skyMath'
import { sunTilt } from '../../sky/skyParams'
import type { Dune } from './dune'

export interface Morning {
  /** Seconds from sunrise at the crest, independent of the viewer. */
  since: number
  /** Local seconds per room second, zero when the sun is held. */
  rate: number
  /** Hours from sunrise for the light on the shells. */
  hour: number
  /** Length of the local cycle in walk seconds. */
  span?: number
}

// The longest route including the rise from rest takes under 90 s.
export const ARRIVE = 100, LEAVE = 35
const climb = ARRIVE+95

export function dawnTimes(hour: number, sunrise: number, dayShare: number, day: number, out: Morning) {
  out.hour = wrapHour(hour-sunrise+12)-12
  // No sunrise in a polar day or night. Stay at the foot of the dune.
  if (dayShare<=0 || dayShare>=1) {
    out.since = 720
    out.span = Infinity
    out.rate = 0
    return
  }
  // Use real seconds whenever the whole walk fits. On a short custom
  // clock compress both legs equally. Leave the wrap in the resting phase.
  const span = Math.max(day || effectiveDayLength(-1),climb*2,climb/(1-dayShare),(LEAVE+95)/dayShare)
  out.since = out.hour*span/24
  out.span = span
  out.rate = day ? span/day : 0
}

const place = { longitude:0, latitude:0 }
export function morningAt(site: Dune, size: number, now: number, out: Morning) {
  solarCoordinates(site.x,site.z,size,sunSpatialScale.value,sunTilt.value,place)
  const hour = currentHour(now)+place.longitude*12/Math.PI
  const { sunrise,dayShare } = daylightWindow(place.latitude*180/Math.PI,currentDeclination(now))
  dawnTimes(hour,sunrise,dayShare,effectiveDayLength(),out)
}

/** Check the whole performance at a fixed point on the room clock. A
 * late join or a wrap at solar noon must pick the same bar. */
export function fitsCircle(m: Morning) {
  if (m.since > -climb && m.since < LEAVE+95) return false
  if (!m.rate) return true
  const untilDawn = m.since < 0 ? -m.since : m.span! - m.since
  return untilDawn - climb >= (4 + duration + 2)*m.rate
}

const rise: Morning = { since:0, rate:0, hour:0 }
export function circleStart(site: Dune, size: number, now: number, m: Morning) {
  const start = Math.floor((now+10)/180)*180
  if (now > start+duration+2 || (m.since > -climb && m.since < LEAVE+95)) return -Infinity
  morningAt(site,size,start-4,rise)
  return fitsCircle(rise) ? start : -Infinity
}
