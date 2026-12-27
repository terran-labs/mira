/**
 * A link to a great whale (#1065) opens on the water, in a vehicle that floats. The bugs this would catch: nobody up while the
 * visitor looks, though at night one of the two always is; a lens that looks past her; and two friends put into one hull.
 */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { meetReply, meetThrough, MEET_LATER, type MeetGround } from '../../src/world/creatures/meet'
import { whaleSeat, whaleSwell } from '../../src/world/creatures/seaFauna/whaleSeat'
import { WHALE_DEPTH, type WhaleSite } from '../../src/world/creatures/seaFauna/whaleSite'
import { WHALE_NOTICE, WhaleSky, WhaleWatch, watchClock } from '../../src/world/creatures/seaFauna/whaleWatch'
import { WhaleVisitor } from '../../src/world/creatures/seaFauna/whaleVisitor'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { CLOCK_SWITCH_SECONDS, setWaterClock } from '../../src/world/water/seaWaves'
import { roomSeconds } from '../../src/core/clock'
import { LINK_POSE_FAR } from '../../src/core/linkCamera'
import { setWeatherClock } from '../../src/world/weather/wind'
import { wrapCoord, wrapDistance } from '../../shared/wrap'

const SIZE = 2048, T = 1_800_000_000, SCREENS = [1.6, 390 / 844]
const site = (scale: number, x = 1010): WhaleSite => ({ x, z: 300, bearing: 1.3, scale, depth: WHALE_DEPTH }) as WhaleSite
const ground: MeetGround = { heightAt: () => -62, liquidHeightAt: () => 0, lavaAt: () => false, upAt: () => 1, size: SIZE }

/** The hour at the family's home, held still for the test. */
function at<R>(hour: number, home: WhaleSite, run: () => R): R {
  const before = [sunDayLength.value, sunTimeOfDay.value] as const
  try {
    sunDayLength.value = 0
    sunTimeOfDay.value = (sunTimeOfDay.value + hour - hourWhere(home.x, SIZE, T) + 48) % 24
    return run()
  } finally { [sunDayLength.value, sunTimeOfDay.value] = before }
}
/** Under the lifting cover the visitor's vehicle stands somewhere already: here far off, so their own place is chosen. */
const linkTo = (home: WhaleSite, now: number, aspect: number, others: readonly { x: number; y: number; z: number }[] = [], lifting = true, slot?: number) =>
  meetReply('great-whale', () => ({ x: home.x, y: -8, z: home.z, hx: 1, hz: 0, about: () => ({ home: home.x, hour: 23, way: [], seat: t => whaleSeat(home, SIZE, 0, t) }) }), now, ground, aspect, others, slot, lifting ? { x: wrapCoord(home.x + 700, SIZE), z: 0 } : undefined)

/** The live animal, awake for half a minute before the visitor is there, and where her eye is each tenth of a second after. */
function live(home: WhaleSite, who: number, from: number, hull: { x: number; z: number }, seconds: number, night: boolean) {
  const sky = new WhaleSky().at(home, SIZE, from), watch = new WhaleWatch(who), visitor = new WhaleVisitor(who)
  const boat = { id: 1, x: hull.x, y: .7, z: hull.z, vx: 0, vz: 0, radius: 2.8 }, eyes: THREE.Vector3[] = []
  for (let i = -300; i <= seconds * 10; i++) {
    const t = from + i * .1, here = i < 0 ? [] : [boat]
    watch.update(home, SIZE, 0, t, .1, sky, visitor.pick(here, watch.position, SIZE, 0, t, watchClock(t + home.bearing * 13 + 43 * who), night), here)
    // Over calm water: the waves of this instant run on the real clock.
    if (i >= 0) { const eye = new THREE.Vector3(9.64 * home.scale, 0, 0).applyQuaternion(watch.turn).add(watch.position); eye.y -= whaleSwell(home, watch); eyes.push(eye) }
  }
  return eyes
}

it('has a great whale up before its visitor in seconds at night, in the picture of a phone and a desktop, at any moment of the watch', () => {
  // Each moment of her 108 seconds, for the smallest family and the largest, one of them across the seam of the world.
  for (const home of [site(.75), site(1), site(1, 1023)]) at(23, home, () => {
    // With the second in which one of them has sunk and has not swum on yet (her watch ends a second before she travels).
    const last = (73.5 - watchClock(T + home.bearing * 13) + 108) % 108
    for (const c of [...Array.from({ length: 18 }, (_, i) => i * 6), last]) for (const aspect of SCREENS) {
      const now = T + c, start = linkTo(home, now, aspect), say = `scale ${home.scale}, ${c} s, ${aspect.toFixed(1)}`
      expect(start?.position && start.pose, `${say}: no start`).toBeDefined()
      const { x, z } = start!.position!, pose = (start as { pose: Parameters<typeof meetThrough>[0] }).pose
      const eyes = live(home, whaleSeat(home, SIZE, 0, now).who, now, { x, z }, 20, true), first = eyes.findIndex(eye => eye.y > .3)
      expect(first, `${say}: nobody comes up`).toBeGreaterThanOrEqual(0)
      expect(first, `${say}: a long wait at an empty sea`).toBeLessThan(100)
      // Beside her, where she notices somebody: once the hull was laid a quarter of the circle away, and only the picture was right.
      expect(wrapDistance(x, z, eyes[first].x, eyes[first].z, SIZE), `${say}: the hull is not beside her`).toBeLessThan(WHALE_NOTICE - 9)
      for (const eye of eyes.slice(first, first + 60).filter(one => one.y > .3)) {
        const shown = meetThrough(pose, eye.x, eye.y, eye.z, aspect, SIZE)
        // Two metres of her on either side of it: a phone cut her off at its right edge.
        const side = aspect < 1 ? .2 : .15
        expect(shown.ahead > 5 && shown.at > side && shown.at < 1 - side && shown.up > .335 && shown.up < .7, `${say}: she is out of the picture`).toBe(true)
      }
    }
  })
})

it('looks by day where she comes up to whoever waits, at any moment of the waves', () => {
  // In a trough of the live waves the seat once found nobody, and looked beside her.
  const home = site(1), clock = performance.now
  try {
    for (let wave = 0; wave < 40; wave++) at(12, home, () => {
      // A new clock for the sea counts once its swell has calmed and risen again.
      performance.now = () => wave * 7310
      setWaterClock(() => wave * 7.31)
      setWeatherClock(() => T + wave * 600)
      performance.now = () => wave * 7310 + CLOCK_SWITCH_SECONDS * 1001
      for (let c = 0; c < 108; c += 12) {
        const now = T + c, say = `${c} s, waves at ${wave * 7.31} s`, start = linkTo(home, now, 390 / 844), eyes = live(home, 0, now, start!.position!, 20, false), first = eyes.findIndex(eye => eye.y > .1)
        expect(first, `${say}: she never comes`).toBeGreaterThanOrEqual(0)
        const eye = eyes[Math.min(first + 20, eyes.length - 1)], shown = meetThrough((start as { pose: Parameters<typeof meetThrough>[0] }).pose, eye.x, eye.y, eye.z, 390 / 844, SIZE)
        expect(shown.at > .1 && shown.at < .9 && shown.up > .335 && shown.up < .7, `${say}: she is out of the picture`).toBe(true)
      }
    })
  } finally { performance.now = clock; setWaterClock(() => 0); setWeatherClock(roomSeconds) }
})

it('rests twelve friends in the water apart from each other and out of every first picture, and nobody over a shoal', () => {
  for (const home of [site(.75), site(1), site(1.4)]) at(23, home, () => {
    const starts = Array.from({ length: 12 }, (_, slot) => linkTo(home, T, slot % 2 ? 390 / 844 : 1.6, [], true, slot)), say = `scale ${home.scale}`
    for (const [a, one] of starts.entries()) {
      expect(one?.position && one.pose, `${say}, visitor ${a}: no place`).toBeDefined()
      const { x, z } = one!.position!, pose = (one as { pose: Parameters<typeof meetThrough>[0] }).pose
      expect(wrapDistance(x, z, pose.x, pose.z, SIZE), `${say}, visitor ${a}: the lens is let go`).toBeLessThan(LINK_POSE_FAR)
      for (const [b, other] of starts.entries()) if (b !== a) {
        const p = other!.position!, shown = meetThrough(pose, p.x, p.y + 1, p.z, a % 2 ? 390 / 844 : 1.6, SIZE)
        expect(wrapDistance(x, z, p.x, p.z, SIZE), `${say}, visitors ${a} and ${b}`).toBeGreaterThan(6.9)
        expect(shown.ahead > .1 && shown.at > 0 && shown.at < 1, `${say}: hull ${b} in the picture of ${a}`).toBe(false)
      }
    }
    const shoal = meetReply('great-whale', () => ({ x: home.x, y: -8, z: home.z, hx: 1, hz: 0, about: () => ({ home: home.x, hour: 23, way: [], seat: t => whaleSeat(home, SIZE, 0, t) }) }), T, { ...ground, heightAt: () => -2 }, 1.6)
    expect(shoal?.position).toBeUndefined()
  })
})

it('chooses who is met as the cover lifts, and for the arrival some seconds before by when it will', () => {
  const home = site(1)
  at(23, home, () => {
    const early = linkTo(home, T - MEET_LATER, 1.6, [], false), lifting = linkTo(home, T, 1.6)
    expect(early!.position).toEqual(lifting!.position)
  })
})
