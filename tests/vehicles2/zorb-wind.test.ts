import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { zorbGroundExposure, zorbAnchor } from '../../shared/previewParams'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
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
    // The fixture rolls downhill as the shield grows. Start the parking check at rest.
    r.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    r.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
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

it('brakes a rolling ball progressively without pulling it backward, with more grip under higher gravity', () => {
  function stop(gravity: number) {
    const r = ride('flat', 'buggy', undefined, gravity)
    try {
      const { body, zorb } = r.v
      const start = body.translation().x
      const surface = zorb.collider!.friction()
      body.setLinvel({ x: 20, y: 0, z: 0 }, true)
      body.setAngvel({ x: 0, y: 0, z: -20 / zorb.radius }, true)
      r.v.input.brakes = true
      let previous = 20, elapsed = 0
      for (let i = 0; i < 10 / FIXED_DT; i++) {
        r.step()
        const speed = body.linvel().x
        expect(speed).toBeGreaterThan(-0.01)
        expect(speed).toBeLessThanOrEqual(previous + 0.01)
        if (speed > 0.05) elapsed += FIXED_DT
        previous = speed
      }
      const distance = body.translation().x - start
      expect(previous).toBeLessThan(0.05)
      expect(distance).toBeGreaterThan(20 * FIXED_DT)
      expect(zorb.collider!.friction()).toBeGreaterThan(surface)
      r.v.input.brakes = false
      r.step()
      expect(zorb.collider!.friction()).toBe(surface)
      console.log('Zorb brake from 20 m/s', { gravity, elapsed, distance })
      return elapsed
    } finally { r.done() }
  }
  expect(stop(4.9)).toBeGreaterThan(stop(9.81))
})

it('yields downhill when the slope exceeds brake grip', () => {
  const r = ride('steep')
  try {
    r.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    r.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    r.v.input.brakes = true
    const start = r.v.body.translation()
    r.step(60)
    expect(r.v.body.translation().x).toBeGreaterThan(start.x)
    expect(r.v.body.translation().y).toBeLessThan(start.y)
  } finally { r.done() }
})
