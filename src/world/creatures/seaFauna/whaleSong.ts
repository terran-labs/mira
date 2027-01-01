import { MathUtils } from 'three/webgpu'
import { whaleSongRest } from '../../../../shared/skyFloorParams'
import { currentDeclination } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { solarCoordinates, sunDirection } from '../../sky/skyMath'
import { sunSpatialScale, sunTilt } from '../../sky/skyParams'
import { MODES, SONG_RADIUS } from './songModes'
import { WHALE_DEPTH, WHALE_ORBIT, type WhaleSite } from './whaleSite'
import { adultBearing, WATCH_CYCLE, WATCH_STAGGER, watchClock } from './whaleWatch'

const { smoothstep } = MathUtils
const LENGTH = 40, START = 25
export const DRIFT_SECONDS = 4
const notes = [0, 13, 26, LENGTH]
const entry = [-4.1, -2.8, -5.2]
const turn = [1.9, -2.3, 2.6]
// The frequencies of the modes in the study, made audible eight octaves
// up. The pitches and the light always refer to the same radial modes.
const pitches = MODES.map(({ k }) => {
  const wave = k / SONG_RADIUS
  return 256 * Math.sqrt(9.81 * wave * Math.tanh(wave * WHALE_DEPTH)) / (2 * Math.PI)
})

/** Reused by the surface and the voice. Never use the camera, the
 * frame count, or the elder's local adjustment to a passing hull here. */
export class WhaleSong {
  singer = 0
  start = 0
  elapsed = 0
  note = 0
  seconds = 0
  duration = 0
  hz = 0
  restingHz = 0
  bend = 0
  throat = 0
  glow = 0
  readonly other = { x: 0, y: 0, z: 0 }
  x = 0
  y = 0
  z = 0
  heading = 0
  radius = SONG_RADIUS
  night = 0
  amplitude = 0
  drift = 0
  private readonly observer = { latitude: 0, longitude: 0 }
  private readonly sun: [number, number, number] = [0, 0, 0]

  private darkness(site: WhaleSite, size: number, t: number) {
    const hour = hourWhere(site.x, size, t)
    sunDirection(hour, this.observer.latitude * 180 / Math.PI, 0, this.sun, currentDeclination(t))
    return 1 - smoothstep(this.sun[1], -.26, -.18)
  }

  at(site: WhaleSite, size: number, t: number) {
    // Take the first complete watch of the chosen elder in each slot.
    // The minimum slot holds a whole wait, the phrase and its wake.
    const span = LENGTH + whaleSongRest.value
    const offset = site.bearing * 13 - START
    const slot = Math.floor((t + offset) / span)
    const singer = slot & 1, shift = singer * WATCH_STAGGER
    const watch = Math.ceil((slot * span + shift) / WATCH_CYCLE)
    const start = watch * WATCH_CYCLE - shift - offset
    const elapsed = t - start
    if (elapsed < 0 || elapsed >= LENGTH + DRIFT_SECONDS) return null
    solarCoordinates(site.x, site.z, size, sunSpatialScale.value, sunTilt.value, this.observer)
    const night = Math.min(this.darkness(site, size, start), this.darkness(site, size, t))
    if (night <= 0) return null

    const arc = adultBearing(site, singer, start, START, 1)
    this.singer = singer
    this.start = start
    this.x = site.x + WHALE_ORBIT * site.scale * Math.cos(arc)
    this.z = site.z + WHALE_ORBIT * site.scale * Math.sin(arc)
    const reply = 1 - singer
    const phase = watchClock(t + site.bearing * 13 + reply * WATCH_STAGGER)
    const bearing = adultBearing(site, reply, t, phase, 1)
    this.other.x = site.x + WHALE_ORBIT * site.scale * Math.cos(bearing)
    this.other.z = site.z + WHALE_ORBIT * site.scale * Math.sin(bearing)
    this.heading = arc + .235
    this.radius = SONG_RADIUS * site.scale
    this.night = night
    this.elapsed = elapsed
    this.drift = Math.max(0, elapsed - LENGTH)
    const i = this.note = elapsed < notes[1] ? 0 : elapsed < notes[2] ? 1 : 2
    // The surveyed depth and the disc scale together with the adult.
    this.restingHz = pitches[i] / Math.sqrt(site.scale)
    this.seconds = elapsed - notes[i]
    this.duration = notes[i+1] - notes[i]
    // She approaches the mode from below, settles, bends away from it
    // and returns. Leave a breath between calls. All curves can be read
    // mid-note without starting an envelope on the listener's clock.
    const last = i === 2
    const u = Math.min(1, this.seconds / (this.duration - (last ? .55 : 1.4)))
    const arrive = smoothstep(u, 0, .26)
    const bow = smoothstep(u, .37, .58) * (1 - smoothstep(u, .58, .78))
    const tremor = .11 * Math.sin(this.seconds * 12 + i) * bow
    this.bend = entry[i] * (1 - arrive) + turn[i] * bow + tremor - 1.7 * smoothstep(u, .84, 1)
    this.hz = this.restingHz * 2 ** (this.bend / 12)
    this.throat = (.19 + .61 * arrive - .51 * smoothstep(u, .28, .46) + .64 * bow) * (1 - smoothstep(u, .74, 1))
    const swell = .55 + .43 * this.throat + .11 * Math.sin(15 * u + i)
    this.amplitude = night * smoothstep(u, 0, .17) * swell * (1 - smoothstep(u, .63, 1))
    const settle = smoothstep(u, 0, .22)
    // The final figure lives on in the current after the voice stops.
    const fall = last ? Math.exp(-.46 * this.drift) * (1 - smoothstep(this.drift, 2.5, DRIFT_SECONDS))
      : 1 - smoothstep(u, .73, 1)
    this.glow = night * settle * fall * (.86 + .14 * swell)
    return this
  }
}
