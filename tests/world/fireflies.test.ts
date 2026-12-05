/**
 * Dusk life parts round a vehicle and closes in behind it. The owner's rule (4 December 2026):
 * things a vehicle disturbs move away from the vehicle. The shader pushes each fly straight
 * out from a scare's centre, so what must stay true here is where the scares are.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FireflyScare, GLADE_SCARE_HEIGHT, SCARE_PUSH, fireflies, fireflyFlee } from '../../src/world/terrain/fireflies'

const flat = () => 0
const drive = (scare: FireflyScare, car: THREE.Object3D, speed: number, seconds: number) => {
  const cam = new THREE.Vector3(0, 2, 0), dt = 1 / 60
  for (let t = 0; t < seconds; t += dt) { car.position.x += speed * dt; scare.update(dt, cam, [car], flat) }
}

describe('fireflies and vehicles', () => {
  it('keeps overhead glade flies outside the influence of both vehicle scares', () => {
    const { full, calm } = GLADE_SCARE_HEIGHT
    const response = (height: number) => 1 - THREE.MathUtils.smoothstep(height, full, calm)
    expect(response(0.7)).toBe(1)
    expect(response(1.8)).toBeGreaterThan(0)
    expect(response(1.8)).toBeLessThan(1)
    expect(response(2.5)).toBe(0)
    expect(response(5)).toBe(0)
  })

  it('centres the scare on the vehicle and trails a weaker one behind it, never ahead', () => {
    const scare = new FireflyScare(), car = new THREE.Object3D()
    car.position.set(-20, 0.5, 3)
    drive(scare, car, 10, 3)
    const live = fireflies.scare[0].value, ghost = fireflies.scare[1].value
    expect(live.x).toBeCloseTo(car.position.x, 5)
    expect(live.y).toBeCloseTo(3, 5)
    expect(live.w).toBe(1)
    // Behind: where it has been, so the flies close in after it and nothing parts in front of it.
    expect(ghost.x).toBeLessThan(car.position.x - 2)
    expect(ghost.w).toBeGreaterThan(0)
    expect(ghost.w).toBeLessThan(live.w)
    // At speed the flies part out to the flee distance, and no further.
    expect(live.z).toBeGreaterThan(fireflyFlee.value * 0.8)
    expect(live.z).toBeLessThanOrEqual(fireflyFlee.value + 1e-6)
  })

  it('lets them gather round a parked vehicle, and ignores one flying overhead', () => {
    const scare = new FireflyScare(), car = new THREE.Object3D()
    car.position.set(0, 0.5, 5)
    drive(scare, car, 10, 2)
    const moving = fireflies.scare[0].value.z
    drive(scare, car, 0, 3)
    expect(fireflies.scare[0].value.z).toBeLessThan(moving * 0.5)
    car.position.y = 30
    scare.update(1 / 60, new THREE.Vector3(0, 2, 0), [car], flat)
    expect(fireflies.scare[0].value.w).toBe(0)
  })

  it('never folds the meadow over itself: a nearer fly stays nearer after the push', () => {
    // Two scares on the same spot (a vehicle and its trail, parked) is the worst case.
    const pushed = (rho: number, r: number) => {
      const fall = (x: number) => { const t = Math.min(1, Math.max(0, (r - x) / (r * 0.75))); return t * t * (3 - 2 * t) }
      return rho + SCARE_PUSH * r * fall(rho) * 1 + SCARE_PUSH * r * 0.85 * fall(rho / 0.85) * 0.5
    }
    for (const r of [2.2, 7, 15]) {
      let last = -Infinity
      for (let rho = 0.2; rho < r * 1.2; rho += 0.02) { const at = pushed(rho, r); expect(at).toBeGreaterThan(last); last = at }
    }
  })
})
