import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { Input } from '../../src/core/Input'
import { REY_REST_HEIGHT } from '../../src/vehicles/rey/params'
import { UnderwaterBubbles } from '../../src/world/water/bubbles'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { harness } from './harness'

beforeAll(initPhysics)
const cleanup: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  while (cleanup.length) cleanup.pop()!()
})

const level = 12
function pool(y = level + 1, slope = 0) {
  const h = harness(9.81, !slope)
  if (slope) {
    // One real collision face rises in the direction of travel, crossing sea level at z = 0.
    const angle = Math.atan(slope)
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(20, .5, 60)
      .setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), angle))
      .setTranslation(0, level - .5 / Math.cos(angle), 0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.terrain.heightAt = (_, z) => level - z * slope
    h.world.step()
  }
  h.terrain.liquidKindAt = (x, z) => h.terrain.heightAt(x, z) < level ? 'water' : null
  h.terrain.liquidHeightAt = (x, z) => h.terrain.heightAt(x, z) < level ? level : -Infinity
  const rey = new Rey(h.game, h.terrain, new T.Vector3(0, y, slope ? 10 : 0))
  cleanup.push(() => { rey.dispose(); h.world.free() })
  const step = (seconds: number) => h.step(rey, Math.ceil(seconds / FIXED_DT))
  return { ...h, rey, step, keys: h.game.input.state, pos: () => rey.body.translation() }
}

it('settles chest deep, paddles across the wave band and keeps the hoverboard separate', () => {
  const { rey, keys, step, pos } = pool()
  step(3)
  expect(rey.swimming).toBe(true)
  expect(pos().y).toBeLessThan(level)
  expect(pos().y + .65).toBeGreaterThan(level)
  expect(Math.abs(rey.body.linvel().y)).toBeLessThan(.05)
  const start = pos()
  keys.y = 1
  step(1)
  expect(pos().z).toBeLessThan(start.z - 1)
  expect(Math.abs(pos().y - start.y)).toBeLessThan(.1)
  for (const hand of rey.getWaterWheels()) {
    expect(Math.abs(pos().y + hand.y - level)).toBeLessThan(hand.radius)
    expect(hand.rimSpeed).toBeGreaterThan(0)
  }
  keys.special = true
  step(2)
  expect(rey.swimming).toBe(false)
  expect(rey.liquidAir()).toBe('cushion')
  expect(pos().y).toBeGreaterThan(level)
})

it('dives on a diagonal, holds depth for over a minute and rises only on input', () => {
  const { rey, keys, step, pos } = pool()
  const rescue = vi.spyOn(rey as unknown as { uprightRescue(): boolean }, 'uprightRescue')
  step(2)
  const start = pos()
  keys.y = 1
  keys.z = -1
  step(1.7)
  expect(pos().z).toBeLessThan(start.z - 1)
  expect(pos().y).toBeLessThan(start.y - 1)
  keys.y = keys.z = 0
  step(1)
  const rest = pos()
  for (let i = 0; i < 65; i++) {
    step(1)
    expect(Math.abs(pos().y - rest.y)).toBeLessThan(.12)
    expect(rey.diving).toBe(true)
    expect(rey.stuck).toBe(false)
  }
  expect(rescue.mock.results.some(r => r.value === true)).toBe(false)
  keys.z = 1
  step(4)
  expect(rey.diving).toBe(false)
  expect(pos().y + .65).toBeGreaterThan(level)
  expect(pos().y).toBeLessThan(level)
  expect(rey.jumps).toBe(0)
})

it('shares submarine trim without a sidestep, jump or double-tap throttle (#1988)', () => {
  const { game, step, pos, rey } = pool()
  const target = new EventTarget()
  const input = new Input(target as Window)
  Object.assign(game, { input })
  const key = (code: string, down: boolean) => {
    target.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code, repeat: false }))
    input.poll()
  }
  step(2)
  const surface = pos()
  for (const code of ['KeyQ', 'KeyE']) {
    input.hoverSubTrim = true
    key(code, true)
    const trim = input.state.z
    key(code, false)
    input.hoverSubTrim = false
    input.reySwimming = rey.swimming
    key(code, true)
    step(.04)
    key(code, false)
    step(.04)
    key(code, true)
    expect(input.state.z).toBe(trim)
    expect(input.state.w).toBe(0)
    step(.8)
    expect(rey.throttleLatchState).toBeNull()
    expect(Math.hypot(pos().x - surface.x, pos().z - surface.z)).toBeLessThan(.05)
    if (code === 'KeyQ') expect(pos().y).toBeLessThan(surface.y - 1)
    else expect(pos().y).toBeGreaterThan(surface.y - .5)
    key(code, false)
  }
  expect(rey.jumps).toBe(0)
  input.reySwimming = false
  key('KeyE', true)
  expect(input.state.w).toBe(1)
  expect(input.state.z).toBe(0)
})

it('resumes submerged and can push off the bed', () => {
  const { step, pos, keys } = pool(REY_REST_HEIGHT)
  step(2)
  expect(pos().y).toBeLessThan(REY_REST_HEIGHT + .2)
  keys.z = 1
  step(1)
  expect(pos().y).toBeGreaterThan(REY_REST_HEIGHT + .5)
})

it.each([.28, .68])('swims up a bank of grade %s and walks clear without jumping', slope => {
  const { step, rey, pos, keys } = pool(level, slope)
  step(2)
  expect(rey.swimming).toBe(true)
  keys.y = 1
  for (let i = 0; i < 50 && pos().z > -1; i++) step(.1)
  expect(pos().z).toBeLessThan(0)
  expect(pos().y).toBeGreaterThan(level)
  expect(rey.swimming).toBe(false)
  expect(rey.jumps).toBe(0)
})

it('carries one prop from the left hip to the lips and back, sharing the sorted breath batch', () => {
  const { rey, keys, step, game, terrain } = pool()
  const bubbles = new UnderwaterBubbles(game.scene, terrain, new T.PerspectiveCamera())
  const { rig } = rey, unit = rig.rebreather.object
  const dock = unit.position.clone()
  expect(dock.x).toBeLessThan(0)
  const animate = (seconds: number) => {
    for (let i = 0; i < Math.ceil(seconds / FIXED_DT); i++) {
      step(FIXED_DT)
      rey.update(FIXED_DT, 1)
    }
  }
  try {
    expect(trackedAcrossWater().get(bubbles.mesh)).toBe('below')
    animate(2)
    keys.z = -1
    animate(.3)
    expect(unit.position.distanceTo(dock)).toBeGreaterThan(0)
    expect(rig.rebreather.seated).toBe(false)
    animate(1)
    expect(rig.rebreather.seated).toBe(true)
    const lips = rig.head.localToWorld(new T.Vector3(0, .166, -.178))
    expect(unit.localToWorld(new T.Vector3(0, .006, .048)).distanceTo(lips)).toBeLessThan(.025)
    expect(bubbles.field.particles.length).toBeGreaterThan(0)
    keys.z = 1
    animate(3)
    expect(unit.position.distanceTo(dock)).toBeLessThan(.001)
    expect(rig.rebreather.seated).toBe(false)
  } finally { bubbles.dispose() }
  expect(trackedAcrossWater().has(bubbles.mesh)).toBe(false)
  expect(bubbles.mesh.parent).toBeNull()
})
