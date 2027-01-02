import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { onRescue, type RescueCause } from '../../src/core/rescueLog'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Rey } from '../../src/vehicles/rey/Rey'
import { createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'

beforeAll(initPhysics)

const surface = 6

function pool(height: number, z = 0, kind: 'lava' | 'water' = 'lava') {
  const h = harness()
  const { game, terrain, world } = h
  const input = new Input(new EventTarget() as unknown as Window)
  Object.assign(game, { input, time: 0 })
  terrain.liquidHeightAt = () => surface
  terrain.liquidKindAt = () => kind
  const rey = new Rey(game, terrain, new Vector3(0, surface + height, z))
  rey.isLocal = true
  const rescues: RescueCause[] = []
  const off = onRescue(cause => rescues.push(cause))
  const writes = vi.spyOn(rey.body, 'setTranslation')
  onTestFinished(() => {
    off()
    rey.dispose()
    world.free()
    expect(rescues).toEqual([])
  })
  const ride = (ticks: number) => {
    let minGap = Infinity, depth = 0
    for (let i = 0; i < ticks; i++) {
      h.step(rey)
      const p = rey.body.translation()
      minGap = Math.min(minGap, p.y - rey.restHeight() - surface)
      depth = Math.max(depth, rey.lavaDepth)
    }
    expect(writes).not.toHaveBeenCalled()
    expect(minGap).toBeGreaterThan(0)
    expect(depth).toBe(0)
  }
  return { ...h, rey, input, ride, writes }
}

it('walks off the bank, rides across lava and can stow on the far bank', () => {
  const { world, terrain, rey, input, ride, step } = pool(1.3, 5)
  const shore = (z: number) => z >= 0 || z <= -16
  terrain.heightAt = (_, z) => shore(z) ? surface + .15 : 0
  terrain.liquidKindAt = (_, z) => shore(z) ? null : 'lava'
  for (const z of [50, -66]) world.createCollider(RAPIER.ColliderDesc.cuboid(50, .5, 50)
    .setTranslation(0, surface - .35, z).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  world.step()
  ride(40)
  expect(rey.isHoverboarding).toBe(false)
  input.state.y = 1
  let crossed = false
  for (let i = 0; i < 250; i++) {
    ride(1)
    const z = rey.body.translation().z
    if (z < -18) break
    if (z < -1 && z > -16) {
      crossed = true
      expect(rey.isHoverboarding).toBe(true)
    }
  }
  expect(crossed).toBe(true)
  expect(rey.body.translation().z).toBeLessThan(-18)
  input.pressSpecial()
  step(rey)
  expect(rey.isHoverboarding).toBe(false)
})

it.each([false, true])('catches a fast fall before the boots touch lava (jump held %s)', held => {
  const { rey, input, ride } = pool(38)
  input.state.brakes = held
  rey.body.setLinvel({ x: 0, y: -48, z: 0 }, true)
  ride(300)
  expect(rey.isHoverboarding).toBe(true)
  expect(rey.gliderDeployed).toBe(false)
  expect(rey.wheelsGrounded).toBeGreaterThan(0)
})

it('rejects board and Zorb presses at rest, then steers and jumps under power', () => {
  const { rey, input, ride } = pool(1)
  ride(80)
  for (const press of [() => input.pressSpecial(true), () => input.pressSpecial(), () => input.toggleZorb()]) {
    press()
    ride(1)
    expect(rey.isHoverboarding && input.state.special).toBe(true)
    expect(rey.zorbed || input.state.zorb || rey.gliderDeployed).toBe(false)
  }
  input.state.y = 1
  input.state.x = .5
  ride(65)
  expect(Math.abs(rey.body.translation().x)).toBeGreaterThan(.2)
  input.state.x = 0
  input.state.brakes = true
  ride(8)
  input.state.brakes = false
  ride(5)
  expect(rey.jumps).toBeGreaterThan(0)
  expect(rey.body.linvel().y).toBeGreaterThan(0)
  ride(180)
  expect(rey.isHoverboarding).toBe(true)
})

it('lets a legacy submerged pose rise by physics', () => {
  const { rey, step, writes, ride } = pool(-3)
  step(rey)
  expect(rey.isHoverboarding).toBe(true)
  expect(rey.body.translation().y).toBeLessThan(surface)
  step(rey, 150)
  expect(writes).not.toHaveBeenCalled()
  ride(50)
})

it('deploys when switching from Omega over lava without blocking a switch back', () => {
  const { game, terrain, rey, step } = pool(1.5)
  Object.assign(game, { add: (s: unknown) => s, remove: () => {} })
  const slot = new PlayerSlot(rey)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  try {
    expect(swapper.swap('omega').kind).toBe('omega')
    expect(swapper.swap('rey')).toBe(rey)
    step(rey)
    expect(rey.isHoverboarding).toBe(true)
    expect(swapper.swap('omega').kind).toBe('omega')
  } finally {
    if (slot.current !== rey) swapper.swap('rey')
    swapper.dispose()
  }
})

it('keeps a solid crossing above lava walkable', () => {
  const { world, rey, step } = pool(2)
  world.createCollider(RAPIER.ColliderDesc.cuboid(10, .25, 10)
    .setTranslation(0, surface + .5, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  world.step()
  step(rey, 80)
  expect(rey.isHoverboarding).toBe(false)
})

it('still enters water on foot, paddles and can stow a manually mounted board', () => {
  const { rey, input, step } = pool(1.5, 0, 'water')
  input.state.y = 1
  let enteredAt: number | undefined
  for (let i = 0; i < 100; i++) {
    step(rey)
    expect(rey.isHoverboarding).toBe(false)
    if (rey.liquidState.wasImmersed) enteredAt ??= rey.body.translation().z
  }
  expect(enteredAt).toBeDefined()
  expect(rey.body.translation().z).toBeLessThan(enteredAt! - 1)
  input.pressSpecial()
  step(rey)
  expect(rey.isHoverboarding).toBe(true)
  input.pressSpecial()
  step(rey)
  expect(rey.isHoverboarding).toBe(false)
})
