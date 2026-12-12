/**
 * Stunt goals. A goal maps a parameter vector (each 0..1) to a take (start pose, eased axes,
 * keys), scores the simulated samples (lower is better) and says whether the take succeeded.
 */
import type { AxisKey, KeyEvent, RunSpec, Sample, Stage } from './sim'
import { dirOf, type World } from '../cinema-scout/world'
import type { Mushroom } from '../cinema-scout/scenery'

export interface Verdict { score: number; success: boolean; notes: Record<string, number | string | boolean> }

export interface Goal {
  name: string
  dims: number
  /** The take for parameters p (each 0..1). `pilot` runs a take on the stage when a goal needs a measurement first. */
  take(p: number[], pilot: (spec: RunSpec) => Sample[]): RunSpec
  judge(s: Sample[], spec: RunSpec): Verdict
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const D2R = Math.PI / 180

/** Horizontal speed of a sample. */
export const speedOf = (s: Sample) => Math.hypot(s.vx, s.vz)

// ---------------------------------------------------------------------------------------------
// Arrive fast over a rise, land upright, slide sideways to a stop in the run-out.
// ---------------------------------------------------------------------------------------------
export interface SlideOptions {
  kind: RunSpec['kind']
  /** The crest and travel heading (radians): the scout's rise candidate. */
  crest: { x: number; z: number }
  heading: number
  /** Run-out length after the landing, metres, and the half-width of the box the stop must lie in. */
  runout?: number
  halfWidth?: number
  /** Wanted angle between the nose and the line of travel at the stop, degrees (90 is broadside). */
  sideways?: number
  /** Run-in length range before the crest, metres (sets the crest speed). */
  runIn?: [number, number]
  /** A hot arrival: all wheels off for this long at least, a nose-down landing that tips one side up
   * (body up between these), and at least `slideMetres` travelled broadside (over 45 deg slip). */
  hot?: { airtime: number; tipUp: [number, number]; slideMetres: number }
}

export function landAndSlide(w: World, o: SlideOptions): Goal {
  const u = dirOf(o.heading), n = { x: -u.z, z: u.x }
  const runout = o.runout ?? 40, half = o.halfWidth ?? 7, side = (o.sideways ?? 90) * D2R
  const along = (s: { x: number; z: number }) => w.delta(o.crest.x, s.x) * u.x + w.delta(o.crest.z, s.z) * u.z
  const across = (s: { x: number; z: number }) => w.delta(o.crest.x, s.x) * n.x + w.delta(o.crest.z, s.z) * n.z
  const pilots = new Map<string, number>()
  /** Landing after the crest: the first step back on the ground after the highest point over it. */
  const landing = (s: Sample[]) => {
    let peak = -1
    for (let i = 0; i < s.length; i++) { const a = along(s[i]); if (a > -6 && a < 60 && s[i].clear > 1.5 && (peak < 0 || s[i].clear > s[peak].clear)) peak = i }
    if (peak < 0) return null
    for (let i = peak; i < s.length; i++) if (s[i].clear < 1.25) return { i, peak }
    return null
  }
  return {
    name: 'land-and-slide', dims: 7,
    take(p, pilot) {
      const D = Math.round(lerp(o.runIn?.[0] ?? 60, o.runIn?.[1] ?? 220, p[0])), trim = Math.round(lerp(-0.08, 0.08, p[1]) * 1000) / 1000
      const start = { x: o.crest.x - u.x * D, z: o.crest.z - u.z * D, heading: o.heading }
      // Measure the landing time for this run-in once, without the slide.
      const key = `${D}|${trim}`
      let tLand = pilots.get(key)
      if (tLand === undefined) {
        const s = pilot({ kind: o.kind, start, axes: [{ at: 0, x: trim, y: 1 }], duration: 22 })
        const l = landing(s)
        tLand = l ? s[l.i].t : -1
        pilots.set(key, tLand)
      }
      const tS = Math.max(0.5, (tLand > 0 ? tLand : 12) + (o.hot ? lerp(-0.6, 1.0, p[2]) : lerp(0, 1.4, p[2])))
      const sign = p[3] < 0.5 ? -1 : 1, steer = Math.round(sign * lerp(0.5, 1, Math.abs(p[3] - 0.5) * 2) * 1000) / 1000
      const r3 = (v: number) => Math.round(v * 1000) / 1000
      const hb = lerp(0.3, 1.6, p[4]), after = r3(lerp(-1, 1, p[5]) * Math.abs(steer)), crab = r3(sign * lerp(0, 1, p[6]))
      const r2 = (v: number) => Math.round(v * 100) / 100
      const axes: AxisKey[] = [
        { at: 0, x: trim, y: 1, w: 0, ease: 'linear' },
        { at: r2(tS), x: trim, y: 1, w: 0, ease: 'out' },
        { at: r2(tS + 0.15), x: steer, w: crab, ease: 'linear' },
        { at: r2(tS + hb), x: steer, y: 1, w: crab, ease: 'out' },
        { at: r2(tS + hb + 0.2), x: after, y: 0, w: 0, ease: 'linear' },
      ]
      const input: KeyEvent[] = [{ at: r2(tS), code: 'ShiftLeft', down: true }]
      return { kind: o.kind, start, axes, input, duration: r2(tS + hb + 7) }
    },
    judge(s, spec): Verdict {
      if (s.length < 10) return { score: 1e4, success: false, notes: { reason: 'no samples' } }
      const l = landing(s)
      const minUp = Math.min(...s.map(x => x.upY))
      const last = s[s.length - 1], v = speedOf(last)
      const d = wrapAngle(last.heading - o.heading), sideErr = Math.abs(Math.abs(d) - side) / D2R
      const landAlong = l ? along(s[l.i]) : 0, stopAlong = along(last) - landAlong, stopAcross = across(last)
      const upAfter = l ? s[Math.min(s.length - 1, l.i + 15)].upY : 0
      const wet = s.some(x => w.depth(x.x, x.z) > 0.3)
      const boxErr = Math.max(0, 4 - stopAlong) + Math.max(0, stopAlong - (runout + 8)) + Math.max(0, Math.abs(stopAcross) - half)
      // Hot arrival measures: time with no wheel down after the crest, the nose at touchdown, the body's
      // lowest up in the second after it, the distance slid broadside, and when it stops.
      let airAll = 0, run = 0
      for (let i = 0; i < s.length; i++) { const a = along(s[i]); if (a > -5 && a < 70 && s[i].wheels === 0) { run += 1 / 50; airAll = Math.max(airAll, run) } else run = 0 }
      const noseAtLand = l ? s[l.i].noseY : 0
      let tipMin = 1
      if (l) for (let i = l.i; i < Math.min(s.length, l.i + 50); i++) tipMin = Math.min(tipMin, s[i].upY)
      let slide = 0
      for (let i = 1; i < s.length; i++) {
        const sp = speedOf(s[i]); if (sp < 0.5) continue
        const slip = Math.abs(wrapAngle(Math.atan2(-s[i].vx, -s[i].vz) - s[i].heading))
        if (slip > Math.PI / 4 && slip < Math.PI * 3 / 4) slide += Math.hypot(s[i].x - s[i - 1].x, s[i].z - s[i - 1].z)
      }
      let stopT = NaN
      for (let i = s.length - 1; i > 0; i--) { if (speedOf(s[i]) > 0.3) { stopT = s[Math.min(s.length - 1, i + 1)].t; break } }
      const hot = o.hot
      const hotOk = !hot || (airAll >= hot.airtime && tipMin >= hot.tipUp[0] && tipMin <= hot.tipUp[1] && slide >= hot.slideMetres && noseAtLand < 0)
      const hotScore = !hot ? 0 : Math.max(0, hot.airtime - airAll) * 30 + Math.max(0, hot.tipUp[0] - tipMin) * 200 + Math.max(0, tipMin - hot.tipUp[1]) * 25 + Math.max(0, hot.slideMetres - slide) * 1.5 + (noseAtLand < 0 ? 0 : 5)
      const airborne = !!l, landedUp = upAfter > 0.85
      const success = airborne && landedUp && minUp > (hot ? hot.tipUp[0] - 0.01 : 0.6) && v < 0.5 && sideErr < 30 && boxErr === 0 && !wet && hotOk
      const score = hotScore + (minUp < (hot ? hot.tipUp[0] - 0.05 : 0.5) ? 200 : 0) + (airborne ? 0 : 80) + (landedUp ? 0 : 30) + 6 * v + 0.5 * sideErr + 3 * boxErr + (wet ? 50 : 0) + (!hot && minUp < 0.75 ? 20 * (0.75 - minUp) : 0)
      return {
        score, success, notes: {
          airborne, landedUpright: landedUp, minUp: +minUp.toFixed(2), finalSpeed: +v.toFixed(2), sidewaysDeg: +(Math.abs(d) / D2R).toFixed(1),
          landX: l ? +s[l.i].x.toFixed(1) : NaN, landZ: l ? +s[l.i].z.toFixed(1) : NaN, landT: l ? +s[l.i].t.toFixed(2) : NaN,
          airtime: l ? +(s[l.i].t - s[l.peak].t).toFixed(2) : 0, peakClear: l ? +s[l.peak].clear.toFixed(2) : 0,
          crestSpeed: +speedOf(s.reduce((b, x) => (Math.abs(along(x)) < Math.abs(along(b)) ? x : b), s[0])).toFixed(1),
          stopX: +last.x.toFixed(1), stopZ: +last.z.toFixed(1), stopHeading: +last.heading.toFixed(3), stopAlong: +stopAlong.toFixed(1), stopAcross: +stopAcross.toFixed(1), wet,
          duration: spec.duration, allWheelsOffS: +airAll.toFixed(2), noseAtLanding: +noseAtLand.toFixed(2), lowestUpAfterLanding: +tipMin.toFixed(2),
          broadsideSlideM: +slide.toFixed(1), stopT: +stopT.toFixed(2), landSpeed: l ? +speedOf(s[l.i]).toFixed(1) : NaN, landVy: l ? +s[l.i].vy.toFixed(1) : NaN,
        },
      }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Bounce off a giant mushroom cap: touch the cap from above, rebound, come down upright.
// ---------------------------------------------------------------------------------------------
export interface CapOptions {
  kind: RunSpec['kind']
  cap: Mushroom
  /** Approach bearings to search around, radians (default all round). */
  heading?: number
  spread?: number
  /** Furthest start from the cap, metres. */
  reach?: number
}

export function capBounce(w: World, o: CapOptions): Goal {
  const m = o.cap, top = m.y + m.height
  return {
    name: 'cap-bounce', dims: 8,
    take(p) {
      const h = o.heading !== undefined ? o.heading + lerp(-(o.spread ?? 0.25), o.spread ?? 0.25, p[0]) : p[0] * Math.PI * 2
      const u = dirOf(h), D = lerp(25, o.reach ?? 160, p[1])
      const start = { x: m.x - u.x * D, z: m.z - u.z * D, heading: h }
      const trim = lerp(-0.06, 0.06, p[2]), y = lerp(0.6, 1, p[3]), release = lerp(2, 14, p[4])
      // After the run-up, airborne control to come off the cap upright: pitch (y) and steer (x),
      // eased in from `airAt` seconds after the release and held to the end.
      const airY = +lerp(-1, 1, p[5]).toFixed(2), airX = +lerp(-0.5, 0.5, p[6]).toFixed(2), airAt = lerp(0.2, 2.5, p[7])
      const r2 = (v: number) => +v.toFixed(2)
      const axes: AxisKey[] = [{ at: 0, x: +trim.toFixed(3), y: +y.toFixed(2), ease: 'linear' }, { at: r2(release), x: +trim.toFixed(3), y: +y.toFixed(2), ease: 'out' },
        { at: r2(release + 0.4), x: 0, y: 0, ease: 'linear' }, { at: r2(release + 0.4 + airAt), x: 0, y: 0, ease: 'inOut' }, { at: r2(release + 0.7 + airAt), x: airX, y: airY }]
      return { kind: o.kind, start, axes, duration: r2(release + 6) }
    },
    judge(s): Verdict {
      if (s.length < 10) return { score: 1e4, success: false, notes: { reason: 'no samples' } }
      const start = s[0]
      const dist = (x: Sample) => Math.hypot(w.delta(m.x, x.x), w.delta(m.z, x.z))
      const wetStart = w.depth(start.x, start.z) > 0
      // A landing on the cap: the chassis touches it (SpringFlora's own test) while over its top.
      let first = -1, closest = Infinity, highest = -Infinity, sway = 0
      for (let i = 0; i < s.length; i++) {
        const x = s[i]
        closest = Math.min(closest, dist(x))
        if (dist(x) < m.cap + 1) highest = Math.max(highest, x.y)
        if (first < 0 && x.onCap && x.y > top - 1.5 && dist(x) < m.cap) first = i
        sway = Math.max(sway, x.capTilt)
      }
      // The bounce: after the touch, moving up off the cap while still at its height.
      let rebound = 0, contactSteps = 0
      if (first >= 0) for (let i = first; i < Math.min(s.length, first + 60); i++) {
        if (s[i].onCap) contactSteps++
        if (s[i].y > top - 1.5) rebound = Math.max(rebound, s[i].vy)
      }
      const minUp = Math.min(...s.map(x => x.upY)), last = s[s.length - 1]
      const touched = first >= 0, bounced = touched && rebound > 0.8, swayed = sway > 3
      const central = closest < m.cap * 0.7
      const success = bounced && swayed && central && minUp > 0.6 && last.upY > 0.85 && !wetStart
      const score = (touched ? 0 : 50 + 2 * Math.max(0, top - highest) + Math.max(0, closest - m.cap * 0.5) * 3) + (bounced ? 0 : 20 - 5 * Math.min(3, rebound)) + (swayed ? 0 : 6 - sway)
        + (minUp < 0.6 ? 60 + 40 * (0.6 - minUp) : 0) + (last.upY < 0.85 ? 20 : 0) + (wetStart ? 100 : 0) + 4 * Math.max(0, closest - m.cap * 0.5)
      return { score, success, notes: { touchedCapTop: touched, contactSteps, reboundVy: +rebound.toFixed(2), capSwayDeg: +sway.toFixed(1), closest: +closest.toFixed(1), highestNearCap: +highest.toFixed(1), capTop: +top.toFixed(1), minUp: +minUp.toFixed(2), finalUp: +last.upY.toFixed(2) } }
    },
  }
}
