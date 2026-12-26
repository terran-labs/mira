/** A hovercraft's touchdown on its cushion (#1159): counted once after a real drop, and never for its own hop, a small drop or water. */
import { afterEach, beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { hoverLandingDrop } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { params.set('hover.landingDrop', hoverLandingDrop.def.default) })

/** A craft at rest on its cushion over flat ground, or over deep water with its surface at 0. */
function resting(gravity = 9.81, water = false) {
  const h = harness(gravity, !water)
  if (water) Object.assign(h.terrain, { heightAt: () => -40, liquidKindAt: () => 'water', liquidHeightAt: () => 0 })
  const v = createVehicle(h.game, h.terrain, 'hovercraft', new THREE.Vector3(0, 1.5, 0))
  v.isLocal = true
  h.step(v, 240)
  const landings = () => (v.object.userData.hoverLandSeq ?? 0) as number
  const from = landings()
  return {
    v, h, landings: () => landings() - from,
    /** Lift it `metres` straight up, let go, and give it time to settle. */
    drop(metres: number, steps = 900) {
      const p = v.body.translation()
      v.body.setTranslation({ x: p.x, y: p.y + metres, z: p.z }, true); v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      h.step(v, steps)
    },
  }
}

it.each([['Earth', 9.81], ['the Moon', 1.62]] as const)('lands once after a real drop on %s, and an ordinary hop is not one', (_name, gravity) => {
  const c = resting(gravity)
  c.h.game.input.state.special = !c.h.game.input.state.special
  c.h.step(c.v, 60)
  expect(c.v.body.translation().y, 'it hopped').toBeGreaterThan(2)
  c.h.step(c.v, 900)
  expect(c.landings(), 'its own hop').toBe(0)
  c.drop(1)
  expect(c.landings(), 'a one metre drop').toBe(0)
  c.drop(12)
  expect(c.landings(), 'a twelve metre drop').toBe(1)
})

it('is louder the harder it comes down', () => {
  const speeds = [8, 16].map(metres => { const c = resting(); c.drop(metres); expect(c.landings()).toBe(1); return c.v.object.userData.hoverLandSpeed as number })
  expect(speeds[1]).toBeGreaterThan(speeds[0])
  expect(Number.isFinite(speeds[1])).toBe(true)
})

it('leaves water to the splash, and 0 turns it off', () => {
  const sea = resting(9.81, true)
  sea.drop(12)
  expect(sea.landings()).toBe(0)
  params.set('hover.landingDrop', 0)
  const c = resting()
  c.drop(12)
  expect(c.landings()).toBe(0)
})
