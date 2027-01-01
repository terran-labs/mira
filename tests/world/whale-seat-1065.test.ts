/**
 * A link to a great whale (#1065) opens on the water, in a vehicle that floats. The bugs this would catch: nobody up while the
 * visitor looks, though at night one of the two always is; a lens that looks past her; and two friends put into one hull.
 */
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { meetReply, meetThrough, MEET_LATER, MEET_LENS, type MeetGround } from '../../src/world/creatures/meet'
import { eye as cheek } from '../../src/world/creatures/seaFauna/models/tropicWhaleSkin'
import { whaleSeat, whaleSwell } from '../../src/world/creatures/seaFauna/whaleSeat'
import { WHALE_DEPTH, type WhaleSite } from '../../src/world/creatures/seaFauna/whaleSite'
import { WHALE_NOTICE, WhaleSky, WhaleWatch, watchClock } from '../../src/world/creatures/seaFauna/whaleWatch'
import { WhaleVisitor } from '../../src/world/creatures/seaFauna/whaleVisitor'
import { applyPlanet, lobbyOrbitPlanets, ORDINARY_BODY } from '../../src/world/planets'
import { enterCelestialSystem } from '../../src/world/sky/ephemeris'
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

// The light determines which side of the whale the visitor sees. Use her
// home planet and the same neighbours that appear after a lobby visit.
beforeAll(() => {
  applyPlanet('archipelago', 8526, { source: 'preset' })
  const bodies = lobbyOrbitPlanets().map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] }))
  enterCelestialSystem(bodies, 'archipelago')
})

// The wind drives the swell. Keep it on the watch clock even in a slow suite.
beforeEach(() => setWeatherClock(() => T))
afterEach(() => setWeatherClock(roomSeconds))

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

// At dusk she is met against the glow, and late at night in the moon's light: from another side of her each time.
it.each([20.1, 23])('has a great whale up before its visitor in seconds at %s o\'clock, in the picture of a phone and a desktop, at any moment of the watch', hour => {
  // Each moment of her 108 seconds, for the smallest family and the largest, one of them across the seam of the world.
  for (const home of [site(.75), site(1), site(1, 1023)]) at(hour, home, () => {
    // With the second in which one of them has sunk and has not swum on yet (her watch ends a second before she travels).
    const last = (73.5 - watchClock(T + home.bearing * 13) + 108) % 108
    for (const c of [...Array.from({ length: 18 }, (_, i) => i * 6), last]) for (const aspect of SCREENS) {
      const now = T + c, start = linkTo(home, now, aspect), say = `scale ${home.scale}, ${c} s, ${aspect.toFixed(1)}`
      expect(start?.position && start.pose, `${say}: no start`).toBeDefined()
      const { x, z } = start!.position!, pose = (start as { pose: Parameters<typeof meetThrough>[0] }).pose
      const eyes = live(home, whaleSeat(home, SIZE, 0, now).who, now, { x, z }, 20, true), first = eyes.findIndex(eye => eye.y > .3)
      expect(first, `${say}: nobody comes up`).toBeGreaterThanOrEqual(0)
      expect(first, `${say}: a long wait at an empty sea`).toBeLessThan(100)
      // What stands out of the water, in points of a phone's 844: her answer names no height, so no other check measures her.
      const shows = whaleSeat(home, SIZE, 0, now).shows, points = shows * 844 / (2 * MEET_LENS * wrapDistance(pose.x, pose.z, eyes[first].x, eyes[first].z, SIZE))
      expect(points, `${say}: ${shows.toFixed(1)} m of her out of the water`).toBeGreaterThan(100)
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

it('places the lens in front of a visible cheek while she watches the sky, wherever the orbit takes her', () => {
  const home = site(1)
  at(23, home, () => {
    for (let c = 0; c < 380; c += 19) {
      const now = T + c, { who } = whaleSeat(home, SIZE, 0, now)
      const phase = watchClock(now + home.bearing * 13 + 43 * who)
      if (phase < 26 || phase > 60) continue // On station, away from the dive and rise.
      const sky = new WhaleSky().at(home, SIZE, now), whale = new WhaleWatch(who)
      whale.update(home, SIZE, 0, now, 0, sky, undefined, [])
      for (const aspect of SCREENS) {
        const start = linkTo(home, now, aspect)
        if (!start?.position || !start.pose) throw new Error('no lens')
        const { pose } = start
        const lens = new THREE.Vector3(wrapCoord(pose.x - whale.position.x, SIZE), pose.y - whale.position.y,
          wrapCoord(pose.z - whale.position.z, SIZE)).applyQuaternion(whale.turn.clone().invert())
        // Reflect the lens onto the side with the nearer eye, in the whale's frame.
        if (aspect >= 1) {
          // The near eye must clear both thumb controls. A centred skull
          // alone missed this when the raised cheek rolled towards us.
          const tip = new THREE.Vector3(14, 0, 0)
          const eye = new THREE.Vector3(cheek.x, cheek.y, Math.sign(lens.z) * cheek.z)
          for (const point of [eye, tip]) {
            point.multiplyScalar(home.scale).applyQuaternion(whale.turn).add(whale.position)
            const shown = meetThrough(pose, point.x, point.y, point.z, aspect, SIZE)
            const margin = point === eye ? .3 : .05
            expect(shown.at > margin && shown.at < 1 - margin && shown.up > 0 && shown.up < 1).toBe(true)
          }
        }
        lens.z = Math.abs(lens.z)
        expect(lens.sub(new THREE.Vector3(cheek.x, cheek.y, cheek.z)).dot(cheek.outward), `both eyes face away at ${c} s`).toBeGreaterThan(0)
      }
    }
  })
})

// The bug: on a phone she was a dark cone against a dark sky (27 December 2026).
it('looks towards the glow at dusk, as far as her circle leaves the visitor room beside it', () => {
  for (const home of [site(.75), site(1)]) at(20.1, home, () => {
    for (let c = 0; c < 380; c += 19) {
      const heavens = new WhaleSky()
      expect(heavens.at(home, SIZE, T + c).dark).toBeGreaterThan(.63)
      const { places, aim } = whaleSeat(home, SIZE, 0, T + c), dx = wrapCoord(aim.x - places[0].x, SIZE), dz = wrapCoord(aim.z - places[0].z, SIZE), [x, , z] = heavens.sun
      expect((dx * x + dz * z) / Math.hypot(dx, dz) / Math.hypot(x, z), `scale ${home.scale}, ${c} s`).toBeGreaterThan(Math.cos(75 * Math.PI / 180))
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
  } finally { performance.now = clock; setWaterClock(() => 0) }
})

it.each([20.1, 23])('rests twelve friends in the water apart from each other and out of every first picture, and nobody over a shoal, at %s o\'clock', hour => {
  for (const home of [site(.75), site(1), site(1.4)]) at(hour, home, () => {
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
