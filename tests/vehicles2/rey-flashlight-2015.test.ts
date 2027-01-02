import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { lightTwilightReadability } from '../../shared/previewParams'
import type { System } from '../../src/core/Game'
import { initPhysics, RAPIER, WALKER_ONLY_GROUPS } from '../../src/core/physics'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { headlightFadeIn, headlightFadeOut, headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { getActivePoolLight } from '../../src/vehicles/effects/poolLight'
import { Rey } from '../../src/vehicles/rey/Rey'
import { setSkyAccessGrids } from '../../src/world/terrain/caves/skyAccessNodes'
import { harness } from './harness'

beforeAll(initPhysics)
const initial = [headlightFadeIn.value, headlightFadeOut.value, lightTwilightReadability.value]
const enabled = headlightsEnabled.value
beforeEach(() => {
  headlightsEnabled.value = true
  headlightFadeIn.value = headlightFadeOut.value = .3
  lightTwilightReadability.value = 1
})
afterEach(() => {
  headlightsEnabled.value = enabled
  ;[headlightFadeIn.value, headlightFadeOut.value, lightTwilightReadability.value] = initial
})

function setup() {
  const { game, terrain, world } = harness()
  const systems = new Set<System>()
  Object.assign(game, {
    add(s: System) { systems.add(s); return s },
    remove(s: System) { if (systems.delete(s)) s.dispose?.() },
    camera: new T.PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, frames: 0,
  })
  const rey = new Rey(game, terrain, new T.Vector3(0, 1, 0))
  const spots = [new T.SpotLight(), new T.SpotLight()]
  const detach = attachVehicleEffects(game, terrain, rey, { local: true, spots })
  const sky = game.scene.userData
  sky.headlightLevel = 1
  const tick = (dt = 1) => {
    game.frames++
    for (const system of systems) if (system !== rey) system.update?.(dt, 1)
    game.scene.updateMatrixWorld(true)
    return spots[0].intensity
  }
  const wall = () => {
    // The front face lies at z = -1. A nearer sensor must never eclipse the solid surface.
    world.createCollider(RAPIER.ColliderDesc.cuboid(2, 2, .1).setTranslation(0, 1, -1.1).setCollisionGroups(WALKER_ONLY_GROUPS))
    world.createCollider(RAPIER.ColliderDesc.cuboid(2, 2, .05).setTranslation(0, 1, -.3).setSensor(true))
    world.step()
  }
  const dispose = () => { detach(); for (const spot of spots) spot.dispose(); rey.dispose(); world.free() }
  return { sky, rey, terrain, tick, wall, dispose }
}

it('lights open night, enclosures and deep water without input, even across a cave mouth', ({ onTestFinished }) => {
  const { sky, terrain, tick, dispose } = setup()
  onTestFinished(dispose)
  // The camera is in a cave while the chest is still outside at noon.
  sky.outdoorHeadlightLevel = 0
  expect(tick()).toBe(0)
  let inside = false, depth = 0
  terrain.isInsideEnclosureAt = () => inside
  terrain.liquidKindAt = () => depth ? 'water' : null
  terrain.liquidHeightAt = () => depth
  for (const source of ['night', 'cave', 'water']) {
    sky.outdoorHeadlightLevel = Number(source === 'night')
    inside = source === 'cave'
    depth = source === 'water' ? 20 : 0
    const partial = tick(.05)
    expect(partial).toBeGreaterThan(0)
    const full = tick()
    expect(full).toBeGreaterThan(partial)
    sky.outdoorHeadlightLevel = 0
    inside = false
    depth = 0
    expect(tick(.05)).toBeLessThan(full)
    expect(tick()).toBe(0)
  }
})

it('senses low sky access at chest height before an enclosure flag is available', ({ onTestFinished }) => {
  const { sky, rey, tick, dispose } = setup()
  onTestFinished(() => { setSkyAccessGrids([], 0); dispose() })
  sky.headlightLevel = 0
  setSkyAccessGrids([{
    x: 0, z: 0, dirX: 1, dirZ: 0, s0: -1, t0: -1, ns: 3, nt: 3,
    baseY: 0, centreX: 0, centreZ: 0, radius: 2,
    d: new Float32Array(9).fill(80), roof: new Float32Array(9).fill(6),
  }], 0)
  expect(tick()).toBeGreaterThan(0)
  rey.object.position.y = 8
  expect(tick()).toBe(0)
})

it('damps a close face, rejects jitter and relights when turning away or stepping back', ({ onTestFinished }) => {
  const { rey, wall, tick, dispose } = setup()
  onTestFinished(dispose)
  const full = tick()
  expect(full).toBeGreaterThan(0)
  wall()
  const p = rey.object.position
  p.z = .8
  const near = tick()
  expect(near).toBeGreaterThan(0)
  expect(near).toBeLessThan(full)
  p.z = 0
  const falling = tick(.04)
  expect(falling).toBeGreaterThan(0)
  expect(falling).toBeLessThan(near)
  expect(tick()).toBe(0)
  for (const z of [.47, .38, .46, .37]) {
    p.z = z
    expect(tick()).toBe(0)
  }
  rey.object.rotation.y = Math.PI
  const rising = tick(.04)
  expect(rising).toBeGreaterThan(0)
  expect(rising).toBeLessThan(full)
  expect(tick()).toBeCloseTo(full)
  rey.object.rotation.y = 0
  p.z = 0
  expect(tick()).toBe(0)
  p.z = 2
  expect(tick()).toBeCloseTo(full)
})

it('fades fully out on ledges and cliff contact but allows free rope swings', ({ onTestFinished }) => {
  const { rey, tick, dispose } = setup()
  onTestFinished(dispose)
  const rider = rey as Rey & { traversal?: { attached: boolean; cliff: { mode?: string } } }
  if (!rider.traversal) Object.assign(rider, { traversal: { attached: true, cliff: {} } })
  const cliff: { mode?: string } = rider.traversal!.cliff
  const full = tick()
  expect(full).toBeGreaterThan(0)
  for (const mode of ['crawl', 'sprint', 'rappel']) {
    cliff.mode = mode
    const partial = tick(.05)
    expect(partial).toBeGreaterThan(0)
    expect(partial).toBeLessThan(full)
    expect(tick()).toBe(0)
    cliff.mode = undefined
    expect(tick()).toBeCloseTo(full)
  }
  Object.defineProperty(rey, 'climbing', { value: true })
  expect(tick()).toBe(0)
})

it('keeps the phone pool in open darkness and cuts it at a wall even with instant fades', ({ onTestFinished }) => {
  const { wall, tick, dispose } = setup()
  onTestFinished(dispose)
  headlightsEnabled.value = false
  expect(tick()).toBe(0)
  expect(getActivePoolLight().intensity).toBeGreaterThan(0)
  lightTwilightReadability.value = 0
  expect(tick()).toBe(0)
  expect(getActivePoolLight().intensity).toBe(0)
  lightTwilightReadability.value = 1
  headlightFadeIn.value = headlightFadeOut.value = 0
  tick()
  expect(getActivePoolLight().intensity).toBeGreaterThan(0)
  wall()
  tick()
  expect(getActivePoolLight().intensity).toBe(0)
  headlightsEnabled.value = true
  expect(tick()).toBe(0)
})
