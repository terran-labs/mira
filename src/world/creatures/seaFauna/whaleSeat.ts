/** Where a visitor's hull rests to meet a raised whale (#1065), by the plan that moves her. */
import * as THREE from 'three/webgpu'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import type { MeetSeat } from '../meet'
import { liquidWaveOffset } from '../../water/liquidWaves'
import { SEA_BODY } from '../../water/localSurface'
import { WHALE_ORBIT, type WhaleSite } from './whaleSite'
import { WATCH_END, WATCH_START, WhaleSky, WhaleWatch, watchClock } from './whaleWatch'

/** The hull from her place on the circle, metres: near enough for her to notice at any size, and clear of her hands. */
const AWAY = 28, FURTHEST = 40
/**
 * How far along her body the eye is, metres at full size, and how far over the calm sea counts as up, by night and by day. By day she
 * only brings it level with the water, paces a visitor for a few seconds and swims on round her circle, so a still lens has her for less long.
 */
const EYE = 9.64, SHOWS = { night: .5, day: .1 } as const, WATCHED = { night: 8, day: 5 } as const
/** At night one adult stands from about the first of these to the second, seconds of the watch, and the other through the rest. */
const FIRST = [18, 74] as const
/** Hulls of those who open the same link rest this far apart in up to so many rows, metres, no further round her than so many radians: all behind each other's lens. */
const HULLS = 8.4, ROWS = 3, ROUND = .8
/**
 * At night the lens looks at her against what light there is: into the glow of a sun less than this far under the horizon (the sine of
 * its height), or else with the moon behind the visitor. From wherever the circle happened to put them she was a dark cone on a dark
 * sky (27 December 2026). The hull stays inside or outside her circle, no further round than `SWING` radians: in her way she would dive under it.
 */
const GLOW = -.2, SWING = .6
/**
 * And no further than this from where her eye comes to rest, metres at full size. She leans to the middle of her circle, so to a visitor
 * outside it she leaned away, and was a tenth smaller than from inside (27 December 2026).
 */
const EYE_OFF = 27
/** The end of her snout, metres along her at full size. */
const SNOUT = 14
/** The longest she is watched ahead for, seconds, and the step. */
const AHEAD = 30, STEP = .1

/**
 * How far the swell of this moment carries a whale who is up. Whether she comes up must not hang on it: her watch is run ahead in one
 * instant of the waves, and in a trough her eye would stay under for all of it.
 */
export function whaleSwell(site: WhaleSite, watch: WhaleWatch): number {
  const wave = liquidWaveOffset(SEA_BODY, watch.position.x, watch.position.z, site.depth)
  return Math.max(-site.scale, Math.min(site.scale, wave)) * watch.lift
}

/** Where on the compass her visitor rests, by the light, for a circle she is at `arc` of: the angle from her to them. */
function litFrom(heavens: WhaleSky, target: THREE.Vector3, arc: number): number {
  const [x, y, z] = heavens.sun, inward = arc + Math.PI, moon = target.x !== -x || target.y !== -y || target.z !== -z
  const wanted = y > GLOW ? Math.atan2(-z, -x) : moon ? Math.atan2(target.z, target.x) : inward
  const round = Math.atan2(Math.sin(wanted - inward), Math.cos(wanted - inward)), side = Math.abs(round) > Math.PI / 2 ? Math.PI : 0
  const off = Math.atan2(Math.sin(round - side), Math.cos(round - side))
  return inward + side + Math.max(-SWING, Math.min(SWING, off))
}

/**
 * The adult who is up at room time `t`, or by day the first, who rises to whoever waits. `aim` is where her eye comes to rest, found by
 * running her own watch ahead with the visitor in their place. The live animal's clock is not touched.
 */
export function whaleSeat(site: WhaleSite, size: number, sea: number, t: number): MeetSeat {
  const heavens = new WhaleSky(), light = heavens.at(site, size, t), night = light.dark >= .63
  const clock = watchClock(t + site.bearing * 13), who = night && (clock < FIRST[0] || clock >= FIRST[1]) ? 1 : 0
  const own = (clock + 43 * who) % 108
  // Through a night's watch she stands still, until its 74th second, at the place the whole circle's motion has at its 37th.
  const at = night ? t + 37 - own : t
  const arc = site.bearing + who * Math.PI + at * 2 * Math.PI / 380
  const orbit = WHALE_ORBIT * site.scale, away = Math.min(FURTHEST, AWAY * site.scale), from = night ? litFrom(heavens, light.target, arc) : arc + Math.PI
  const her = { x: site.x + orbit * Math.cos(arc), z: site.z + orbit * Math.sin(arc) }
  const guest = { id: 0, x: her.x + away * Math.cos(from), y: sea + .7, z: her.z + away * Math.sin(from), vx: 0, vz: 0, radius: 2.8 }
  const when = night ? 'night' : 'day', watch = new WhaleWatch(who), eye = new THREE.Vector3(), aim = new THREE.Vector3(), snout = new THREE.Vector3()
  let up = AHEAD, seen = 0, shows = 0
  for (let i = -1; i * STEP <= AHEAD; i++) {
    const s = i * STEP, now = watchClock(t + s + site.bearing * 13 + 43 * who), looks = i >= 0 && (!night || now >= WATCH_START && now < WATCH_END)
    watch.update(site, size, sea, t + s, i < 0 ? 0 : STEP, light, looks ? guest : undefined, i < 0 ? [] : [guest])
    eye.set(EYE * site.scale, 0, 0).applyQuaternion(watch.turn).add(watch.position)
    eye.y -= whaleSwell(site, watch)
    if (!seen && eye.y < sea + SHOWS[when]) continue
    if (!seen) up = Math.max(0, s)
    // The turn of her cheek to the visitor takes some seconds: the middle of the first of them.
    aim.add(eye); seen++
    shows += Math.max(0, snout.set(SNOUT * site.scale, 0, 0).applyQuaternion(watch.turn).y + watch.position.y - whaleSwell(site, watch) - sea)
    if (s >= up + WATCHED[when]) break
  }
  if (seen) { aim.divideScalar(seen); shows /= seen } else aim.set(her.x, sea + 1, her.z)
  if (seen && night) {
    const x = nearestImage(aim.x, her.x, size), z = nearestImage(aim.z, her.z, size), closer = Math.min(1, EYE_OFF * site.scale / Math.hypot(guest.x - x, guest.z - z))
    guest.x = x + (guest.x - x) * closer; guest.z = z + (guest.z - z) * closer
  }
  const dx = guest.x - her.x, dz = guest.z - her.z
  const near = Math.hypot(dx, dz), places: { x: number; z: number }[] = []
  for (let row = 0; row < ROWS; row++) {
    const far = 1 + row * HULLS / near, step = HULLS / (near * far)
    for (let i = 0; Math.ceil(i / 2) * step <= ROUND; i++) {
      const turn = Math.ceil(i / 2) * (i % 2 ? step : -step), c = Math.cos(turn) * far, s = Math.sin(turn) * far
      places.push({ x: wrapCoord(her.x + dx * c - dz * s, size), z: wrapCoord(her.z + dx * s + dz * c, size) })
    }
  }
  return { who, places, aim: { x: wrapCoord(nearestImage(aim.x, site.x, size), size), y: aim.y, z: wrapCoord(nearestImage(aim.z, site.z, size), size) }, up, shows }
}
