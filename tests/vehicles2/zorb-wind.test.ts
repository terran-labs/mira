import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { zorbGroundExposure, zorbAnchor } from '../../shared/previewParams'
import { initPhysics } from '../../src/core/physics'
import { exposureOf, windAcceleration } from '../../src/world/weather/drag'
import { place, ride } from './zorbBounceProbe'

beforeAll(initPhysics)
const settings = [zorbGroundExposure, zorbAnchor]
beforeEach(() => { for (const p of settings) params.set(p.def.id, p.def.betaDefault!) })
afterEach(() => { for (const p of settings) params.set(p.def.id, p.def.default) })

it('holds position against a summit gust on a dry slope with Brake', () => {
  const r = ride('slope')
  try {
    r.v.input.brakes = true
    r.v.wind.set(3.3, 0, 0)
    r.step(100)
    const start = r.v.body.translation()
    r.step(200)
    expect(Math.abs(r.v.body.translation().x - start.x)).toBeLessThan(0.1)
  } finally { r.done() }
})

it('keeps ground wind below roll drive and progressively opens the sail in air', () => {
  const r = ride()
  try {
    const acceleration = () => windAcceleration({x: 30, y: 0, z: 0}, {x: 0, y: 0, z: 0},
      exposureOf(r.v), r.v.body.mass(), 1, {x: 0, y: 0, z: 0}).x
    const grounded = acceleration()
    expect(grounded).toBeLessThan(params.get('zorb.speed')!.value as number)
    place(r, 40)
    r.step(1)
    const first = acceleration()
    r.step(5)
    const rising = acceleration()
    r.step(25)
    expect(first).toBeGreaterThan(grounded)
    expect(rising).toBeGreaterThan(first)
    const airborne = acceleration()
    expect(airborne).toBeGreaterThan(rising)
    place(r, 0)
    r.step(1)
    expect(acceleration()).toBeGreaterThan(grounded)
    r.step(80)
    expect(acceleration()).toBeCloseTo(grounded)
    console.log('Stationary Zorb in 30 m/s wind', { grounded, airborne })
  } finally { r.done() }
})
