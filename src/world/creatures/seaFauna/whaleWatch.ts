/** The Tropic whales' watch. The clock and the sky are the room's, even
 * for someone looking at the family across the seam of the world. */
import * as THREE from 'three/webgpu'
import { lobbyCelestial } from '../../../../shared/previewParams'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { currentPlanet } from '../../planets'
import { surfaceSky } from '../../sky/ephemeris'
import { hourWhere } from '../../sky/hourWhere'
import { solarCoordinates } from '../../sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../../sky/skyParams'
import { liquidWaveOffset } from '../../water/liquidWaves'
import { SEA_BODY } from '../../water/localSurface'
import { Facing } from '../swim/behave'
import { smooth } from '../worldFauna/sculpt'
import { strokePhase } from './swimBody'
import { WHALE_DRIFT, WHALE_ORBIT, type WhaleSite } from './whaleSite'

const { PI, cos, sin, hypot, atan2, min, max } = Math
const { lerp, clamp } = THREE.MathUtils
const turn = (from: number, to: number) => atan2(sin(to - from), cos(to - from))
export interface WatchSky { dark: number; target: THREE.Vector3 }
// Allow for the raised head and a hull just behind a visitor 40 m from the eye.
export const WHALE_NOTICE = 54
export const WATCH_START = 21, WATCH_END = 73
export const WATCH_CYCLE = 108, WATCH_STAGGER = 43
export const watchClock = (time: number) => strokePhase(time, 1 / WATCH_CYCLE, 0) * WATCH_CYCLE / (2 * PI)

/** At night the centre holds still from seconds 20 to 74 of the watch.
 * Both the animal and its standing wave use this unperturbed orbit. */
export function adultBearing(site: WhaleSite, index: number, t: number, clock: number, dark: number) {
  const travel = smooth(clock, 0, 20) * 20 + smooth(clock, 74, WATCH_CYCLE) * 88
  return site.bearing + index * PI + strokePhase(t + dark * (travel - clock + 17), 1 / 380, 0)
}

/** Use the same projection as Environment at the site, never the camera's hour.
 * In the gap between visible worlds, trace the hour circle. */
export class WhaleSky {
  private readonly observer = { latitude: 0, longitude: 0 }
  readonly sun: [number, number, number] = [0, 0, 0]
  private readonly sky = { dark: 0, target: new THREE.Vector3() }
  private next = -Infinity
  private last = -Infinity
  private darkness = 0

  at(site: WhaleSite, size: number, t: number): WatchSky {
    // Sample the ephemeris four times per second. Ease the watch every
    // frame so slowing down at dusk never steps the body round the orbit.
    const dt = t - this.last
    this.last = t
    if (dt >= 0 && dt < .5) {
      this.sky.dark = lerp(this.sky.dark, this.darkness, 1 - Math.exp(-dt / 1.5))
      if (t < this.next) return this.sky
    }
    this.next = t + .25
    solarCoordinates(site.x, site.z, size, sunSpatialScale.value, sunTilt.value, this.observer)
    const hour = hourWhere(site.x, size, t)
    const lights = surfaceSky(currentPlanet().id, t, hour, this.observer.latitude * 180 / PI, sunAzimuth.value, this.sun)
    this.darkness = 1 - smooth(this.sun[1], -.18, -.02)
    if (dt < 0 || dt >= .5) this.sky.dark = this.darkness
    const light = lobbyCelestial.value && lights.find(body => body.direction[1] > .07 && body.phase > .03)
    if (light) this.sky.target.fromArray(light.direction)
    else this.sky.target.fromArray(this.sun).negate()
    return this.sky
  }
}

/** The resting body points along +X. Each elder swims on the opposite
 * side of the same circle. Neither visitor nor calf can drag it ashore. */
export class WhaleWatch {
  readonly position = new THREE.Vector3()
  readonly look = new THREE.Vector3()
  private readonly facing = new Facing()
  private readonly drift = new THREE.Vector2()
  private readonly orbit = new THREE.Vector2()
  private readonly previousCentre = new THREE.Vector2()
  private started = false
  private side = 1
  private interest = 0
  private attention = 0
  private lastVisit = -Infinity
  private visitRate = 0
  private previous = -Infinity
  private pitch = 0
  private roll = 0
  private dive = 0
  private swell = 0
  private readonly blocked: number[] = []
  readonly turn = new THREE.Quaternion()
  private readonly angles = new THREE.Euler(0, 0, 0, 'YZX')
  lift = 0
  runoff = 0
  breath = 0
  breathSeconds = 0
  clear = true

  constructor(readonly index: number) {}

  update(site: WhaleSite, size: number, sea: number, t: number, dt: number, sky: WatchSky,
    guest: WorldPerson | undefined, hulls: readonly WorldPerson[]) {
    if (this.started && t === this.previous) return
    const first = !this.started || t < this.previous || t - this.previous > 2
    this.previous = t
    this.started = true
    if (first) { this.facing.reset(); this.drift.set(0, 0); this.attention = this.interest = this.dive = 0; this.side = 1 }
    const calf = this.index === 2, s = site.scale * (calf ? .25 : 1)
    const slow = first ? 1 : 1 - Math.exp(-dt / 2.8)
    // The calf takes a breath between the two standing adults.
    const time = t + site.bearing * 13 + (calf ? 58 : WATCH_STAGGER * this.index)
    const clock = watchClock(time)
    const stand = smooth(clock, 0, WATCH_START) * (1 - smooth(clock, WATCH_END, 96))
    // The calf watches from below. A held breath is followed by a long glide.
    const rise = calf ? 0 : stand * smooth(sky.dark, 0, .63)
    // At night most of the travel happens between watches. The correction
    // and its derivative agree at the ends of the cycle.
    const arc = calf ? site.bearing + this.index * PI + strokePhase(t, 1 / 48, 0)
      : adultBearing(site, this.index, t, clock, sky.dark)
    const radius = (calf ? 5 : WHALE_ORBIT) * site.scale
    const x = site.x + radius * cos(arc), z = site.z + radius * sin(arc)
    const vx = guest?.vx ?? 0, vz = guest?.vz ?? 0
    const gx = guest ? wrapDelta(x, guest.x, size) : 0, gz = guest ? wrapDelta(z, guest.z, size) : 0
    const speed = hypot(vx, vz)
    const visit = guest && !calf ? (1 - smooth(hypot(gx - this.drift.x, gz - this.drift.y, guest.y - sea), 47, WHALE_NOTICE)) * (1 - smooth(speed, 3, 7)) : 0
    if (this.interest < .02 && visit > 0 && !calf) {
      // Pick the nearer eye once. Passing across the bow cannot flip a roll.
      const yaw = Number.isFinite(this.facing.angle) ? this.facing.angle : -arc - PI / 2
      this.side = gx * sin(yaw) + gz * cos(yaw) < 0 ? -1 : 1
    }
    this.interest = lerp(this.interest, visit, slow)
    // First raise the head, then turn. Ease both ends of the turn and
    // retain the current course if the visitor crosses directly astern.
    this.attention = lerp(this.attention, this.interest * smooth(this.lift, .72, .83), slow)
    const attention = smooth(this.attention, 0, 1)
    this.orbit.set(x, z).sub(this.previousCentre)
    if (first) this.orbit.set(0, 0)
    this.previousCentre.set(x, z)
    // Cancel the ordinary track while pacing a slow hull. Ease back onto
    // the circle at the edge of the surveyed volume.
    const limit = WHALE_DRIFT * s
    const room = 1 - smooth(this.drift.length(), limit * .55, limit)
    this.drift.multiplyScalar(Math.exp(-dt * (1 - visit) / 6))
    if (!first) {
      this.drift.x += (vx * dt - this.orbit.x) * visit * room
      this.drift.y += (vz * dt - this.orbit.y) * visit * room
    }
    this.drift.clampLength(0, limit)
    const p = this.position.set(x + this.drift.x, sea, z + this.drift.y)
    const star = sky.target
    const bearing = atan2(-star.z, star.x)
    const along = -arc - PI / 2
    const study = bearing + PI / 2
    let want = along + turn(along, study) * rise
    // Facing measures the nose bearing. Offer the chosen cheek about
    // 65 degrees round from it. Speed matching lives in the drift above.
    const cheek = atan2(this.drift.y - gz, gx - this.drift.x) + this.side * (65 * PI / 180)
    if (guest) want += turn(want, cheek) * attention
    const before = this.facing.angle
    const remaining = Math.abs(turn(before, want))
    let yaw = this.facing.toward(want, min(.15, remaining * .63), dt)
    // A room visit can end on a single frame. Carry the last turn into
    // the first second back on course, even if the boat was moving.
    if (first) this.lastVisit = -Infinity
    else if (guest && dt > 0) {
      this.lastVisit = t
      this.visitRate = (yaw - before) / dt
    } else if (t - this.lastVisit < 1) {
      yaw = lerp(before + this.visitRate * dt, yaw, smooth(t - this.lastVisit, 0, 1))
      this.facing.angle = yaw
    }
    const phase = strokePhase(time, 1 / 54, .46)
    const air = smooth(cos(phase), .83, .997)
    const high = max(rise, this.interest * .84)
    const pitch = lerp(.07 * air, 1.24, high)
    this.pitch = lerp(this.pitch, pitch, slow)
    this.roll = lerp(this.roll, lerp(-.28 * rise, this.side * lerp(-.44, .14, rise), attention), slow)
    this.turn.setFromEuler(this.angles.set(this.roll, yaw, this.pitch, 'YZX'))
    this.lift = clamp((this.pitch - .07) / 1.17, 0, 1)
    // A sheet of water on the emerging cheek breaks into threads over
    // the first seconds of the hold. Use room time so a pause holds it.
    this.runoff = rise * (1 - smooth(clock, 20, 32))
    const depth = lerp(lerp(7.4, 1.65, air * (1 - smooth(this.lift, 0, .5))), 7.9, this.lift)
    // The chest follows the long swell while the short waves run up the
    // cheek. Even a deep trough leaves room for the flukes on a full dive.
    const wave = liquidWaveOffset(SEA_BODY, p.x, p.z, site.depth)
    this.swell = lerp(this.swell, clamp(wave, -s, s), first ? 1 : 1 - Math.exp(-dt / 1.6))
    p.y = sea - s * depth + this.swell * max(air, high)
    this.giveWay(size, hulls, dt, s, first)
    const aim = this.look
    const point = guest && visit > 0 && attention > .01
    const follow = first ? 1 : 1 - Math.exp(-dt / .85)
    aim.x = lerp(aim.x, point ? nearestImage(guest.x, p.x, size) : p.x + 200 * star.x, follow)
    aim.y = lerp(aim.y, point ? guest.y : p.y + 200 * star.y, follow)
    aim.z = lerp(aim.z, point ? nearestImage(guest.z, p.z, size) : p.z + 200 * star.z, follow)
    this.breath = smooth(cos(phase), .991, .999)
    this.breathSeconds = (phase > PI ? phase - 2 * PI : phase) * (54 / (2 * PI))
  }

  private readonly previousSwim = new THREE.Vector2()

  // Only the whale yields. Use the next few seconds of relative motion
  // to start the descent, then retain the exact clearance for this frame.
  private giveWay(size: number, hulls: readonly WorldPerson[], dt: number, s: number, first: boolean) {
    const p = this.position
    // The orbit alone misses the drift that lets her pace a boat.
    const perSecond = first || dt <= 0 ? 0 : 1 / dt
    const swimX = wrapDelta(this.previousSwim.x, p.x, size) * perSecond
    const swimZ = wrapDelta(this.previousSwim.y, p.z, size) * perSecond
    this.previousSwim.set(p.x, p.z)
    const blocked = this.blocked
    blocked.length = 0
    let soon = 0
    for (const v of hulls) {
      const dx = wrapDelta(p.x, v.x, size), dz = wrapDelta(p.z, v.z, size)
      const vx = (v.vx ?? 0) - swimX, vz = (v.vz ?? 0) - swimZ
      const speed = hypot(vx, vz)
      const hull = max(v.hull ?? 0, v.radius ?? 2)
      if (hypot(dx, dz) > 23 * s + hull + 5 * speed) continue
      for (const [x, y, z, r] of volumes) {
        const c = this.offset.set(x, y, z).multiplyScalar(s).applyQuaternion(this.turn)
        const a = dx - c.x, b = dz - c.z, gap = v.y - p.y - c.y
        const radius = r * s + hull + .5
        const d = hypot(a, b)
        if (d < radius) {
          const span = Math.sqrt(radius * radius - d * d)
          blocked.push(-gap - span, -gap + span)
        }
        if (gap + this.dive < -radius) continue
        // A slow hull can enter the circle well before its closest pass.
        // Subtract half the chord along its course to get first contact.
        const margin = radius + .35
        const nearest = speed > 0 ? max(0, -(a * vx + b * vz) / (speed * speed)) : 0
        const across = hypot(a + vx * nearest, b + vz * nearest)
        if (across >= margin) continue
        const halfChord = Math.sqrt(margin * margin - across * across)
        const touch = speed > 0 ? max(0, nearest - halfChord / speed) : 0
        if (touch >= 5) continue
        // Only dive as far as the next five seconds require. At a
        // glancing pass this keeps the eye up beside a parallel boat.
        const ahead = min(5, nearest)
        const close = nearest > 5 ? hypot(a + vx * ahead, b + vz * ahead) : across
        if (close < margin) {
          const leave = Math.sqrt(margin * margin - close * close) - gap - min(0, (v.vy ?? 0) * ahead)
          soon = max(soon, leave * (1 - smooth(close, radius, margin)) * (1 - smooth(touch, 1, 5)))
        }
      }
    }
    const maxDive = 15 * s
    const approach = first ? 1 : 1 - Math.exp(-dt / (soon > this.dive ? 1.2 : 4))
    const desired = lerp(this.dive, min(maxDive, soon), approach)
    // A second hull can be underneath the first. Project to both ends of
    // the union of forbidden depths, including any overlapping intervals.
    let up = desired, down = desired
    for (let pass = 0; pass < blocked.length; pass += 2) {
      const beforeUp = up, beforeDown = down
      for (let i = 0; i < blocked.length; i += 2) {
        const lo = blocked[i], hi = blocked[i + 1]
        if (lo < up && up < hi) up = lo
        if (lo < down && down < hi) down = hi
      }
      if (up === beforeUp && down === beforeDown) break
    }
    this.clear = up >= 0 || down <= maxDive
    if (this.clear) this.dive = up >= 0 && (down > maxDive || desired - up < down - desired) ? up : down
    p.y -= this.dive
  }
  private readonly offset = new THREE.Vector3()
}

// Cover the flukes, stock, chest, both long hands and the upturned head.
// The last guard is for a diver arriving without a velocity sample.
const volumes = [
  [-12, 0, 0, 8], [-5, 0, 0, 5], [1, 0, 0, 5],
  [2, -2, -5, 6], [2, -2, 5, 6], [6, 0, 0, 4.6], [10, 0, 0, 5.3],
] as const
