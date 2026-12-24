/**
 * The driver's own lamps from the Ride camera (#858). Bugs these catch:
 *   - from the seat the ground at the driver's feet is the brightest thing on screen and the road
 *     ahead reads as black (Rey's chest light on v26.12.2309, and through the Buggy's bonnet);
 *   - the driver's look leaking into Orbit, or into the pools other vehicles throw;
 *   - a fade whose two edges meet, which is undefined in a shader.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { LAMP_POSES, type LampPose } from '../../src/vehicles/effects/lamps'
import { GroundPools, type PoolSource } from '../../src/vehicles/effects/pools'
import { RIDE_LAMP_OFF, rideLamp, rideLampNear, rideLampPose, rideLampView, rideNearFade } from '../../src/vehicles/effects/rideLamp'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'

const looks = { look: rideLamp.value, near: rideLampNear.value }
afterEach(() => { rideLamp.value = looks.look; rideLampNear.value = looks.near })

/** Light on flat ground `g` metres ahead of a lamp: the spot equation of lamps.ts (penumbra 1, decay 1) times the ground facing it. */
function groundLight(pose: LampPose, g: number, near0: number, near1: number): number {
  const h = pose.restHeight, d = Math.hypot(g, h)
  const axis = Math.hypot(pose.landing, h)
  const cos = (g * pose.landing + h * h) / (d * axis), edge = Math.cos(pose.spread)
  const t = Math.min(1, Math.max(0, (cos - edge) / (1 - edge)))
  return t * t * (3 - 2 * t) / d * (h / d) * rideNearFade(d, near0, near1)
}
function brightest(pose: LampPose, near0: number, near1: number) {
  let at = 0, peak = 0
  for (let g = 0.1; g < pose.reach; g += 0.05) { const v = groundLight(pose, g, near0, near1); if (v > peak) { peak = v; at = g } }
  return { at, peak }
}

describe('own lamps from the Ride camera', () => {
  it('change nothing outside the Ride camera, whichever look is chosen', () => {
    for (const look of [0, 1, 2, 3, 4]) {
      rideLamp.value = look
      expect({ ...rideLampView(false) }).toEqual(RIDE_LAMP_OFF)
    }
    expect(RIDE_LAMP_OFF.near1).toBeGreaterThan(RIDE_LAMP_OFF.near0)
    expect(new HeadlightSpot().rideNear.toArray()).toEqual([RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1])
    expect(rideNearFade(0, RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1)).toBe(1)
  })

  it.each(Object.keys(LAMP_POSES) as (keyof typeof LAMP_POSES)[])('%s: the shipped look moves the brightest ground further from the driver and lowers it', (kind) => {
    const pose = LAMP_POSES[kind], view = rideLampView(true)
    expect(view.near1).toBeGreaterThan(view.near0)
    const orbit = brightest(pose, RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1)
    const aimed = rideLampPose(pose, view)
    const ride = { ...brightest(aimed, view.near0, view.near1) }
    expect(ride.at).toBeGreaterThan(orbit.at)
    expect(ride.peak * view.gain).toBeLessThan(orbit.peak)
    // The road at the aim point is still lit: the look tames the near patch, it does not switch
    // the lamp off. How bright is tuned by eye (light.rideLampDim), so no number is held here.
    expect(groundLight(aimed, aimed.landing, view.near0, view.near1) * view.gain).toBeGreaterThan(0)
  })

  it('every look is a real change from the seat and each keeps its edges apart', () => {
    for (const look of [1, 2, 3, 4]) {
      rideLamp.value = look
      const v = rideLampView(true)
      expect({ ...v }).not.toEqual(RIDE_LAMP_OFF)
      expect(v.near1).toBeGreaterThan(v.near0)
    }
    rideLamp.value = 1; rideLampNear.value = 1
    expect(rideLampView(true).near1).toBeGreaterThan(rideLampView(true).near0)
  })

  it('fades only the pool it is asked to: another vehicle\'s pool is as built', () => {
    const pools = new GroundPools(2)
    const strengths = (near1: number) => {
      const object = new T.Group()
      object.position.set(0, LAMP_POSES.rey.restHeight - LAMP_POSES.rey.y, 0); object.updateMatrixWorld(true)
      const source: PoolSource = { object, pose: LAMP_POSES.rey, size: 1, strength: 1, near0: near1 * 0.15, near1 }
      pools.update([source], new T.Vector3(0, 2, 4), () => 0, (_x, _z, out) => { out.r = out.g = out.b = 0.3 })
      const a = pools.mesh.geometry.getAttribute('poolStrength'), p = pools.mesh.geometry.getAttribute('position')
      const out: { d: number; s: number }[] = []
      for (let i = 0; i < a.count; i++) if (a.getX(i) > 0 || near1 > 0) out.push({ d: Math.hypot(p.getX(i), p.getZ(i)), s: a.getX(i) })
      return out
    }
    const plain = strengths(0)
    expect(plain.length).toBeGreaterThan(0)
    expect(new Set(plain.map(v => v.s)).size).toBe(1)
    const faded = strengths(6).filter(v => v.d > 0)
    expect(Math.min(...faded.map(v => v.s))).toBeLessThan(plain[0].s)
    for (const v of faded) expect(v.s).toBeLessThanOrEqual(plain[0].s + 1e-6)
    pools.dispose()
  })
})
