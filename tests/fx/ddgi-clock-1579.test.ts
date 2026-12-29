/**
 * The bounced light's own clock (#1579): the same work and the same answer at any frame rate, new ground first, rest while
 * nothing changes, and awake again at once when the sun, a lamp or a vehicle moves.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  DDGI_MAX_PROBES_PER_FRAME, ToroidalDDGI, type DdgiHeadlightProxy, type DdgiVehicleProxy, type DdgiWorldSource,
} from '../../src/fx/gi/ToroidalDDGI'
import { DDGI_IRR_OFFSET, DDGI_IRR_TEXELS, DDGI_NEAR_SPACING_M, DDGI_PROBE_STRIDE_VEC4, DDGI_PROBES_PER_CASCADE, ddgiGpuState } from '../../src/fx/gi/ddgiNodes'

type World = { -readonly [K in keyof DdgiWorldSource]: DdgiWorldSource[K] }
const sunAt = (deg: number): [number, number, number] => { const a = deg * Math.PI / 180; return [Math.cos(a), Math.sin(a), 0] }
const world = (over: Partial<World> = {}): World => ({
  worldSize: 2048, look: 2, hasLava: false, lavaSea: false, seaLevel: 0, nightLevel: 0, sunDir: sunAt(60), sunColor: [3.2, 3, 2.7],
  skyTop: [0.35, 0.55, 0.9], skyHorizon: [0.65, 0.75, 0.88], skyGround: [0.22, 0.28, 0.16], heightAt: x => 2 + Math.sin(x * 0.2), ...over,
})
const car = (x: number): DdgiVehicleProxy => ({ x, y: 3, z: 2, cosYaw: 1, sinYaw: 0, hx: 1.1, hy: 0.7, hz: 2.1, r: 0.4, g: 0.4, b: 0.5 })
const lamp = (x: number): DdgiHeadlightProxy => ({ x, y: 3, z: 0, dx: 0, dy: -0.2, dz: -0.98, r: 1, g: 0.9, b: 0.8, intensity: 90, range: 28, cosOuter: 0.72, cosInner: 0.92 })

let made: ToroidalDDGI | undefined
afterEach(() => { made?.dispose(); made = undefined })
const start = () => { made = new ToroidalDDGI(); made.invalidateAll(); return made }

/** Runs the light for some seconds and counts its traces, in all and the most in one frame. */
function run(gi: ToroidalDDGI, src: World, seconds: number, hz: number, each?: (t: number) => number | void) {
  let traces = 0, most = 0
  for (let f = 0; f < Math.round(seconds * hz); f++) {
    const x = each?.(f / hz) ?? 0
    const done = gi.step(x, 4, 0, src, undefined, 1 / hz).probesUpdated
    traces += done
    most = Math.max(most, done)
  }
  return { perSecond: traces / seconds, most }
}
const redOf = () => { let sum = 0; for (let i = 0; i < DDGI_PROBES_PER_CASCADE; i++) for (let t = 0; t < DDGI_IRR_TEXELS; t++) sum += ddgiGpuState.data[(i * DDGI_PROBE_STRIDE_VEC4 + DDGI_IRR_OFFSET + t) * 4] ** 2; return sum }
/** Awake: a slow sun, as on every world by day. */
const slowSun = (src: World, from = 0) => (t: number) => { src.sunDir = sunAt(60 - 0.5 * (from + t)) }
/** Long enough for every probe to come to rest. */
const REST_S = 60

describe('the bounced light runs on its own clock (#1579)', () => {
  it('traces as many probes a second at 30, 60 and 120 Hz, by day and at rest, and far fewer than one budget a frame', () => {
    const [slow, usual, fast] = [30, 60, 120].map(hz => {
      const gi = start(), src = world()
      run(gi, src, 8, hz, slowSun(src))
      const day = run(gi, src, 6, hz, slowSun(src, 8)).perSecond
      run(gi, src, REST_S, hz)
      return { day, rest: run(gi, src, 10, hz).perSecond }
    })
    for (const r of [slow, fast]) {
      expect(r.day / usual.day).toBeCloseTo(1, 1)
      expect(r.rest / usual.rest).toBeCloseTo(1, 1)
    }
    expect(usual.day).toBeLessThan(DDGI_MAX_PROBES_PER_FRAME * 60 / 2)
    expect(usual.rest).toBeLessThan(usual.day / 2)
    expect(usual.rest, 'it never stops: a change that nobody announces still arrives').toBeGreaterThan(0)
  })

  it('answers a change of the sun equally fast at 30, 60 and 120 Hz', () => {
    const shares = [30, 60, 120].map(hz => {
      const gi = start(), src = world()
      run(gi, src, 20, hz)
      const before = redOf()
      src.sunDir = sunAt(15)
      run(gi, src, 5, hz)
      const early = redOf()
      run(gi, src, 70, hz)
      return (early - before) / (redOf() - before)
    })
    expect(Math.min(...shares)).toBeGreaterThan(0.2)
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThan(0.15)
  })

  it('never traces more in a frame than the budget: fast driving, a jump of the sun, and frames of any length', () => {
    for (const hz of [5, 30, 60, 120]) {
      const gi = start(), src = world()
      gi.step(0, 4, 0, src)
      const driven = run(gi, src, 6, hz, t => { if (t > 3) src.sunDir = sunAt(30); return t * 45 })
      expect(driven.most, `${hz} Hz`).toBeLessThanOrEqual(DDGI_MAX_PROBES_PER_FRAME)
    }
  })

  it('traces new ground before anything else, and shows its light at once', () => {
    const gi = start(), src = world(), [near] = gi.cascades
    run(gi, src, 4, 60)
    gi.step(DDGI_NEAR_SPACING_M, 4, 0, src)
    expect(near.lastInvalidatedCount).toBeGreaterThan(0)
    const left = near.dirtyQueue.length, cursor = near.rrCursor, next = near.dirtyQueue.slice(0, near.budget)
    const lightOf = () => next.map(p => Array.from(ddgiGpuState.data.subarray(p * DDGI_PROBE_STRIDE_VEC4 * 4, (p + 1) * DDGI_PROBE_STRIDE_VEC4 * 4)))
    const before = lightOf()
    gi.step(DDGI_NEAR_SPACING_M, 4, 0, src)
    expect(near.dirtyQueue.length).toBe(Math.max(0, left - near.budget))
    expect(near.rrCursor, 'the round waits').toBe(cursor)
    expect(lightOf()).not.toEqual(before)
    run(gi, src, 1, 60, () => DDGI_NEAR_SPACING_M)
    expect(near.dirtyQueue).toHaveLength(0)
    expect(near.rrCursor, 'and goes on').not.toBe(cursor)
  })

  it('wakes from rest when the sun, its strength, a lamp or a vehicle changes, and rests again', () => {
    const changes: Record<string, (src: World) => void> = {
      'the sun turns': src => { src.sunDir = sunAt(50) },
      'a cloud takes half the sun': src => { src.sunColor = [1.6, 1.5, 1.35] },
      'a lamp goes on': src => { src.headlights = [lamp(0)] },
      'a vehicle moves': src => { src.vehicles = [car(3)] },
    }
    for (const [what, change] of Object.entries(changes)) {
      const gi = start(), src = world({ vehicles: [car(0)] })
      run(gi, src, REST_S, 60)
      const rest = run(gi, src, 3, 60).perSecond
      change(src)
      expect(run(gi, src, 2, 60).perSecond, what).toBeGreaterThan(rest * 2)
      run(gi, src, REST_S, 60)
      expect(run(gi, src, 3, 60).perSecond, what).toBeCloseTo(rest, -2)
    }
  })

  it('wakes without a step: no turn moves the light further than a fixed share of the change', () => {
    const gi = start(), src = world()
    run(gi, src, REST_S, 60)
    const before = redOf()
    src.sunDir = sunAt(15)
    const steps: number[] = []
    let last = before
    for (let f = 0; f < 60 * 70; f++) { gi.step(0, 4, 0, src); const now = redOf(); steps.push(Math.abs(now - last)); last = now }
    expect(Math.max(...steps) / Math.abs(last - before)).toBeLessThan(0.02)
  })

  it('does nothing in a frame without time, and stays finite through any time step', () => {
    const gi = start(), src = world({ nightLevel: 0.4, headlights: [lamp(0)] })
    gi.step(0, 4, 0, src)
    run(gi, src, 3, 60)
    expect(gi.step(0, 4, 0, src, undefined, 0).probesUpdated).toBe(0)
    for (const dt of [NaN, -1, 1e9, Infinity, 1 / 60, 0.2]) gi.step(0, 4, 0, src, undefined, dt)
    run(gi, src, 1, 60)
    expect(ddgiGpuState.data.every(Number.isFinite)).toBe(true)
  })
})
