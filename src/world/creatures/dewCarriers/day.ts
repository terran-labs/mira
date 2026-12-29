import { sunSpatialScale } from '../../../../shared/params'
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
}

const place = { longitude:0, latitude:0 }
export function morningAt(site: Dune, size: number, now: number, out: Morning) {
  solarCoordinates(site.x,site.z,size,sunSpatialScale.value,sunTilt.value,place)
  const hour = currentHour(now)+place.longitude*12/Math.PI
  const rise = daylightWindow(place.latitude*180/Math.PI,currentDeclination(now)).sunrise
  const day = effectiveDayLength()
  // On short custom days the procession has to fit between dusk and dawn.
  // A stopped sky holds the walk at that hour, breathing and looking around.
  const span = Math.max(720,day || effectiveDayLength(-1))
  out.hour = wrapHour(hour-rise+12)-12
  out.since = out.hour*span/24
  out.rate = day ? span/day : 0
}
