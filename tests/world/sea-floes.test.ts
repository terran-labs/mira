/**
 * Ice floes (#1019): the plan and the tilt, with no terrain and no physics engine.
 *
 * Bugs these catch: two players holding different floes; a floe over the shelving ice at the
 * water's edge, where it would pin a vehicle against its way out; two floes able to touch; a floe
 * that will not shed a braked vehicle (the owner asked for slabs "players can slide off of"); a
 * floe that turns over, stays tipped once empty, or hands the physics world a number that is not
 * finite; a slab drawn at one lean and collided at another.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FLOE_CLEAR, FLOE_FREEBOARD, FLOE_MAX_SPEED, MAX_FLOES, floePoseAt, floeSwellAt, planFloes, type FloePlan, type FloePose, type FloeSite } from '../../src/world/terrain/floes/plan'
import { fromIce, isIcePlace, newIceFrame, toIce, type IcePose } from '../../src/world/terrain/floes/place'
import { FLOE_SHAPES, TONGUE_SHAPE, floeArea, floeInside, floeOutline } from '../../src/world/terrain/floes/shape'
import {
  FLOE_STATE, MAX_SLOPE, addFloeLoad, floeAtRest, floeMiddleY, floeRide, floeRotation, floeSprings, floeTopAt, newFloeLoad, clearFloeLoad, overFloe, stepFloe, type FloeTuning,
} from '../../src/world/terrain/floes/tilt'
import { floeHold } from '../../src/world/terrain/floes/Floes'
import { surfaceIceSlabFriction } from '../../shared/params'
import { seaFloeDamping, seaFloeDrift, seaFloeGiant, seaFloePeriod, seaFloeRefMass, seaFloeSwell, seaFloeTipAtRim, seaFloeTipSmall } from '../../shared/seaFloeParams'

const SIZE = 2048, SEA = 10
/** A basin: one fat capsule 500 m long with 130 m of deep water either side of its line. */
const BASIN = [-250, 600, 250, 600, 130]
const sites: FloeSite[] = [{ caps: BASIN, kind: 'basin', count: 14 }, { caps: [-600, -700, 400, -700, 34], kind: 'lead', count: 3 }]
/** Metres inside the deep water of whichever capsule is nearest. */
const deep = (x: number, z: number): number => {
  let best = -Infinity
  for (const s of sites) {
    const [ax, az, bx, bz, r] = s.caps as number[]
    const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)))
    best = Math.max(best, r - Math.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t))
  }
  return best
}
const plan = (seed = 373048): FloePlan => planFloes(seed, SIZE, SEA, sites, deep, { giant: seaFloeGiant.value, drift: seaFloeDrift.value })
const tuning = (): FloeTuning => ({
  tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, refMass: seaFloeRefMass.value,
  period: seaFloePeriod.value, damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: 9.81,
})
const pose: FloePose = { x: 0, z: 0, yaw: 0 }
/** The pull down a slab leaning by `deg`, over what the ice still holds there: past 1 a braked hull slides. */
const pull = (deg: number): number => Math.tan(deg * Math.PI / 180) / (surfaceIceSlabFriction.value * floeHold(deg))
const lean = (state: Float64Array, i: number): number => Math.atan(Math.hypot(state[i * FLOE_STATE + 1], state[i * FLOE_STATE + 2])) * 180 / Math.PI

describe('the outline', () => {
  it('is a convex unit polygon that agrees with its own inside test', () => {
    for (let s = 0; s < FLOE_SHAPES; s++) {
      const o = floeOutline(s), n = o.length / 2
      expect(n).toBeGreaterThanOrEqual(8)
      let far = 0
      for (let i = 0; i < n; i++) {
        far = Math.max(far, Math.hypot(o[i * 2], o[i * 2 + 1]))
        // Every corner is on the edge; a point just inside it is inside, just outside is outside.
        expect(Math.abs(floeInside(s, o[i * 2], o[i * 2 + 1]))).toBeLessThan(1e-6)
        expect(floeInside(s, o[i * 2] * 0.98, o[i * 2 + 1] * 0.98)).toBeGreaterThan(0)
        expect(floeInside(s, o[i * 2] * 1.02, o[i * 2 + 1] * 1.02)).toBeLessThan(0)
      }
      expect(far).toBeCloseTo(1, 5)
      expect(floeInside(s, 0, 0)).toBeGreaterThan(s === TONGUE_SHAPE ? 0.35 : 0.4)
      // Not a sliver: at least half the circle round it. A tongue is long, and carries a car at its middle.
      if (s !== TONGUE_SHAPE) expect(floeArea(s)).toBeGreaterThan(Math.PI * 0.5)
    }
  })
})

describe('the plan', () => {
  it('is the same for everyone and holds giants and small floes', () => {
    const a = plan(), b = plan()
    expect(a.count).toBeGreaterThanOrEqual(10)
    expect(a.count).toBeLessThanOrEqual(MAX_FLOES)
    expect(Array.from(b.homeX)).toEqual(Array.from(a.homeX))
    expect(Array.from(b.radius)).toEqual(Array.from(a.radius))
    expect(Math.max(...a.radius) * 2).toBeGreaterThanOrEqual(55)
    expect(Math.min(...a.radius) * 2).toBeLessThanOrEqual(25)
    expect(plan(4242).homeX[0]).not.toBe(a.homeX[0])
  })

  it.each([373048, 1, 4242, 90210])('seed %i: every floe stays clear of the edge and of every other floe, all the way round its wander', seed => {
    const p = plan(seed)
    const a: FloePose = { x: 0, z: 0, yaw: 0 }, b: FloePose = { x: 0, z: 0, yaw: 0 }
    // A day of room time in uneven steps, so every phase of every loop is met.
    for (let t = 0; t < 86400; t += 397.3) {
      for (let i = 0; i < p.count; i++) {
        floePoseAt(p, i, t, a)
        expect(deep(a.x, a.z)).toBeGreaterThanOrEqual(p.radius[i] + FLOE_CLEAR - 1e-3)
        for (let j = i + 1; j < p.count; j++) {
          floePoseAt(p, j, t, b)
          expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(p.radius[i] + p.radius[j])
        }
      }
    }
  })

  it('no floe moves faster than a slow walk', () => {
    const p = plan()
    const a: FloePose = { x: 0, z: 0, yaw: 0 }, b: FloePose = { x: 0, z: 0, yaw: 0 }
    for (let i = 0; i < p.count; i++) for (let t = 0; t < 4000; t += 13) {
      floePoseAt(p, i, t, a); floePoseAt(p, i, t + 1, b)
      expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThanOrEqual(FLOE_MAX_SPEED + 1e-6)
    }
  })
})

describe('the tilt', () => {
  /** Hold a weight at (x, z) on floe `i` for `seconds`; returns the state. */
  function hold(p: FloePlan, i: number, mass: number, x: number, z: number, seconds: number, state = new Float64Array(p.count * FLOE_STATE)) {
    const springs = floeSprings(p, tuning()), load = newFloeLoad()
    for (let n = 0; n < seconds * 60; n++) {
      clearFloeLoad(load)
      if (mass > 0) addFloeLoad(load, p, state, i, pose, x, floeTopAt(p, state, i, pose, x, z), z, mass * 9.81, 0.4)
      stepFloe(state, springs, i, 1 / 60, mass > 0 ? load : null)
    }
    return state
  }
  /** A point 90% of the way to the outline along +x of a floe placed at the origin. */
  function rimOf(p: FloePlan, i: number): number {
    let x = 0
    while (overFloe(p, i, pose, x + 0.25, 0)) x += 0.25
    return x * 0.9
  }
  const centred = (): FloePlan => { const p = plan(); p.homeX.fill(0); p.homeZ.fill(0); return p }

  it('every floe, giant or small, tips toward a vehicle at its rim without forcing a braked hull to slide', () => {
    const p = centred()
    for (let i = 0; i < p.count; i++) {
      const state = hold(p, i, seaFloeRefMass.value, rimOf(p, i), 0, 30)
      expect(pull(lean(state, i))).toBeLessThan(1)
      // And down toward the weight: the top is lower there than at the centre.
      expect(state[i * FLOE_STATE + 1]).toBeLessThan(0)
    }
  })

  it('small floes tip harder than giants, and a heavier vehicle leans a floe further', () => {
    const p = centred()
    let giant = 0, small = 0
    for (let i = 0; i < p.count; i++) { if (p.radius[i] > p.radius[giant]) giant = i; if (p.radius[i] < p.radius[small]) small = i }
    const m = seaFloeRefMass.value
    const g = lean(hold(p, giant, m, rimOf(p, giant), 0, 30), giant), s = lean(hold(p, small, m, rimOf(p, small), 0, 30), small)
    expect(s).toBeGreaterThan(g * 1.3)
    expect(lean(hold(p, giant, m * 3, rimOf(p, giant), 0, 30), giant)).toBeGreaterThan(g * 1.4)
    // A weight at the centre leans nothing.
    expect(lean(hold(p, giant, m * 3, 0, 0, 30), giant)).toBeLessThan(0.05)
  })

  it('nothing turns a floe over or makes its state not finite, and it comes back level when left alone', () => {
    const p = centred()
    for (let i = 0; i < p.count; i++) {
      // Fifty tonnes on the rim, then gone.
      const state = hold(p, i, 50_000, rimOf(p, i), 0, 20)
      for (let k = 0; k < FLOE_STATE; k++) expect(Number.isFinite(state[i * FLOE_STATE + k])).toBe(true)
      expect(Math.hypot(state[i * FLOE_STATE + 1], state[i * FLOE_STATE + 2])).toBeLessThanOrEqual(MAX_SLOPE + 1e-9)
      hold(p, i, 0, 0, 0, 40, state)
      expect(floeAtRest(state, i)).toBe(true)
    }
  })

  it('a bad number or a huge step never survives a step', () => {
    const p = centred(), springs = floeSprings(p, tuning())
    const state = new Float64Array(p.count * FLOE_STATE)
    state[1] = NaN; state[3] = Infinity
    stepFloe(state, springs, 0, 1 / 60, null)
    for (let k = 0; k < FLOE_STATE; k++) expect(state[k]).toBe(0)
    state[1] = 0.2
    stepFloe(state, springs, 0, 5, null)
    for (let k = 0; k < FLOE_STATE; k++) expect(Number.isFinite(state[k])).toBe(true)
  })

  it('a landing rocks the floe more than the same vehicle set down gently', () => {
    // Half the reference mass, so the gentle case sits well inside the slope limit.
    const p = centred(), springs = floeSprings(p, tuning()), i = 0, x = rimOf(p, i) * 0.6, mass = tuning().refMass / 2
    const run = (sink: number): number => {
      const state = new Float64Array(p.count * FLOE_STATE), load = newFloeLoad()
      let most = 0
      for (let n = 0; n < 240; n++) {
        clearFloeLoad(load)
        addFloeLoad(load, p, state, i, pose, x, floeTopAt(p, state, i, pose, x, 0), 0, mass * 9.81, 0.4, n === 0, mass, sink)
        stepFloe(state, springs, i, 1 / 60, load)
        most = Math.max(most, lean(state, i))
      }
      return most
    }
    expect(run(8)).toBeGreaterThan(run(0) * 1.15)
  })

  it('the collider is turned the way the top is drawn: the rotation lays the slab along its slopes and heading', () => {
    const p = centred(), state = new Float64Array(p.count * FLOE_STATE)
    state[1] = -0.12; state[2] = 0.07
    const yaw = 0.8, q = floeRotation(state, 0, yaw, { x: 0, y: 0, z: 0, w: 1 })
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 9)
    const rot = (x: number, y: number, z: number): [number, number, number] => {
      // v' = v + 2 q.xyz × (q.xyz × v + w v)
      const cx = q.y * z - q.z * y + q.w * x, cy = q.z * x - q.x * z + q.w * y, cz = q.x * y - q.y * x + q.w * z
      return [x + 2 * (q.y * cz - q.z * cy), y + 2 * (q.z * cx - q.x * cz), z + 2 * (q.x * cy - q.y * cx)]
    }
    // The slab's up is the top's normal.
    const up = rot(0, 1, 0), inv = 1 / Math.hypot(0.12, 1, 0.07)
    expect(up[0]).toBeCloseTo(0.12 * inv, 6); expect(up[1]).toBeCloseTo(inv, 6); expect(up[2]).toBeCloseTo(-0.07 * inv, 6)
    // A point of the slab's own +x lies on the sloped top, in the heading's direction.
    const [x, y, z] = rot(10, 0, 0)
    expect(y).toBeCloseTo(state[1] * x + state[2] * z, 6)
    expect(Math.atan2(z, x)).toBeCloseTo(yaw, 1)
    // And that point is where the outline test puts the slab's +x.
    expect(overFloe(p, 0, { x: 0, z: 0, yaw }, x * 0.01, z * 0.01)).toBe(true)
  })

  it('the swell rocks every floe, never far enough to slide a parked vehicle or put a rim under water', () => {
    // The bugs: slabs that lie dead level until touched, and a slab that tips players off, or floods, by itself.
    const p = plan(), level = new Float64Array(p.count * FLOE_STATE), ride = new Float64Array(p.count * FLOE_STATE)
    for (let i = 0; i < p.count; i++) {
      let most = 0, low = Infinity
      for (let t = 0; t < 120; t += 0.25) {
        floeRide(level, i, floeSwellAt(p, i, t, seaFloeSwell.value, { x: 0, z: 0 }), ride)
        most = Math.max(most, lean(ride, i))
        low = Math.min(low, floeMiddleY(p, ride, i) - Math.tan(lean(ride, i) * Math.PI / 180) * p.radius[i])
      }
      expect(most).toBeGreaterThan(0.3)
      expect(pull(most)).toBeLessThan(1)
      expect(low).toBeGreaterThan(SEA)
    }
  })

  it('swell and load together never lean a floe past its limit', () => {
    const p = plan(), state = new Float64Array(p.count * FLOE_STATE), ride = new Float64Array(p.count * FLOE_STATE)
    for (const share of [0.5, 0.9, 1]) for (let a = 0; a < 6.3; a += 0.4) for (let t = 0; t < 20; t += 0.5) {
      state[1] = Math.cos(a) * MAX_SLOPE * share; state[2] = Math.sin(a) * MAX_SLOPE * share
      floeRide(state, 0, floeSwellAt(p, 0, t, seaFloeSwell.def.max!, { x: 0, z: 0 }), ride)
      expect(Math.hypot(ride[1], ride[2])).toBeLessThanOrEqual(MAX_SLOPE + 1e-9)
    }
  })

  it('a pose taken off a slab and put back on it elsewhere keeps its spot, heading and speed over the ice, across the world\'s seam too', () => {
    // The bugs: a player back from a pause facing the wrong way on the ice, flung at a drifting slab's speed, or a world away.
    const lie = (x: number, y: number, z: number, yaw: number, leanBy: number, vx: number) => {
      const f = newIceFrame()
      f.p.set(x, y, z); f.pNext.set(x + vx * f.h, y, z)
      f.q.setFromEuler(new THREE.Euler(leanBy, yaw, -leanBy)); f.qNext.copy(f.q)
      return f
    }
    const from = lie(SIZE / 2 - 3, SEA, 40, 0.4, 0.1, 0.3), to = lie(-SIZE / 2 + 9, SEA + 1, 60, -1.1, -0.05, -0.2)
    // Standing 10 m along +x of the slab's middle, over the seam, and still against the ice.
    const pose: IcePose = { p: [-SIZE / 2 + 7, SEA + 1, 44], q: [0, 0, 0, 1], v: [0.3, 0, 0], w: [0, 0.2, 0] }
    const place = toIce(from, SIZE, [1, 2], pose)
    expect(Math.hypot(...place.p)).toBeCloseTo(Math.hypot(10, 1, 4), 6)
    expect(Math.hypot(...place.v)).toBeLessThan(1e-6)
    const there = fromIce(to, place), again = toIce(to, SIZE, [1, 2], there)
    expect(there.v[0]).toBeCloseTo(-0.2, 6)
    for (const key of ['p', 'q', 'v', 'w'] as const) for (let k = 0; k < place[key].length; k++) expect(again[key][k]).toBeCloseTo(place[key][k], 6)
    expect(isIcePlace(JSON.parse(JSON.stringify(place)))).toBe(true)
    for (const bad of [null, {}, { ...place, p: [0, null, 0] }, { ...place, q: [0, 0, 0, 0] }, { ...place, home: [1] }, { ...place, p: [1e9, 0, 0] }]) expect(isIcePlace(bad)).toBe(false)
  })

  it('the top is the freeboard above the sea when level', () => {
    const p = centred()
    expect(floeTopAt(p, new Float64Array(p.count * FLOE_STATE), 0, pose, 3, -2)).toBeCloseTo(SEA + FLOE_FREEBOARD, 9)
  })
})
