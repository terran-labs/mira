import { afterEach, beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { hoverSubMode } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { swell } from '../../shared/hoverSubParams'
import { initPhysics } from '../../src/core/physics'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { params.set(hoverSubMode.def.id, hoverSubMode.def.default); params.set(swell.def.id, swell.def.default) })

function scene(position: Vector3) {
  const h = harness()
  h.terrain.liquidKindAt = x => x < -10 ? 'lava' : x < 0 ? null : 'water'
  h.terrain.liquidHeightAt = x => x < -10 || x >= 0 ? 12 : -Infinity
  const v = new Hovercraft(h.game, h.terrain, position)
  v.isLocal = false
  return { ...h, v, dispose() { v.dispose(); h.world.free() } }
}

it('keeps the production hop and never deploys sub mode with the feature off', () => {
  params.set(hoverSubMode.def.id, 0)
  const h = scene(new Vector3(5, 13, 0))
  try {
    h.step(h.v, 40)
    expect(h.v.canEnterSub).toBe(false)
    h.v.input.special = true
    h.step(h.v)
    expect(h.v.wingsOpen).toBe(false)
    expect(h.v.body.linvel().y).toBeGreaterThan(0)
  } finally { h.dispose() }
})

it('accepts a water-bound arc and rejects arcs stopped by dry land or lava', () => {
  params.set(hoverSubMode.def.id, 1)
  const h = scene(new Vector3(-5, 17, 0))
  try {
    h.step(h.v)
    h.v.body.setLinvel({ x: 18, y: -5, z: 0 }, true)
    expect(h.v.canEnterSub).toBe(true)
    h.terrain.heightAt = x => x < 0 ? 16 : 0
    expect(h.v.canEnterSub).toBe(false)
    h.terrain.heightAt = () => 0
    h.v.body.setLinvel({ x: -18, y: -5, z: 0 }, true)
    expect(h.v.canEnterSub).toBe(false)
    h.v.body.setLinvel({ x: 18, y: -5, z: 0 }, true)
    h.v.input.special = true
    h.step(h.v)
    expect(h.v.wingsOpen).toBe(true)
  } finally { h.dispose() }
})

it('dives, steers and breaches under its own power', () => {
  params.set(hoverSubMode.def.id, 1)
  const h = scene(new Vector3(100, 10, 0))
  try {
    h.step(h.v)
    h.v.input.special = true
    h.v.input.y = 1
    h.v.input.z = -1
    h.v.input.x = .4
    h.step(h.v, 45)
    expect(h.v.wingsOpen).toBe(true)
    expect(h.v.body.translation().y).toBeLessThan(10)
    expect(h.v.body.angvel().y).toBeLessThan(0)
    expect(h.v.padForces.every(force => force === 0)).toBe(true)
    h.v.input.x = 0
    h.v.input.z = 1
    for (let i = 0; i < 240 && h.v.body.translation().y <= 12; i++) h.step(h.v)
    expect(h.v.body.translation().y).toBeGreaterThan(12)
    expect(h.v.body.linvel().y).toBeGreaterThan(0)
    expect(h.v.wingsOpen).toBe(true)
    h.v.input.special = false
    h.step(h.v)
    expect(h.v.wingsOpen).toBe(false)
  } finally { h.dispose() }
})

it('returns to hover on a dry shore without moving the hull', () => {
  params.set(hoverSubMode.def.id, 1)
  const h = scene(new Vector3(.3, 11, 0))
  try {
    h.step(h.v)
    h.v.input.special = true
    h.step(h.v)
    expect(h.v.wingsOpen).toBe(true)
    h.terrain.heightAt = x => x < 0 ? 10.4 : 0
    const before = h.v.body.translation()
    h.v.body.setLinvel({ x: -12, y: 0, z: 0 }, true)
    for (let i = 0; i < 10 && h.v.wingsOpen; i++) h.step(h.v)
    expect(h.v.wingsOpen).toBe(false)
    const after = h.v.body.translation()
    expect(after.x).toBeLessThan(0)
    expect(new Vector3(after.x - before.x, after.y - before.y, after.z - before.z).length()).toBeLessThan(3)
  } finally { h.dispose() }
})

it('keeps the dry hop in beta and leaves the mode of a remote proxy to its owner', () => {
  params.set(hoverSubMode.def.id, 1)
  const dry = scene(new Vector3(-5, 2, 0))
  const remote = scene(new Vector3(5, 10, 0))
  try {
    dry.step(dry.v, 40)
    dry.v.input.special = true
    dry.step(dry.v)
    expect(dry.v.wingsOpen).toBe(false)
    expect(dry.v.body.linvel().y).toBeGreaterThan(0)

    remote.v.zorb.followsRemotePose = true
    remote.step(remote.v)
    remote.v.input.special = true
    remote.step(remote.v)
    expect(remote.v.wingsOpen).toBe(false)
    remote.v.wingsOpen = true
    remote.v.input.special = false
    remote.step(remote.v)
    expect(remote.v.wingsOpen).toBe(true)
    expect(remote.v.padForces.every(force => force === 0)).toBe(true)
  } finally {
    dry.dispose()
    remote.dispose()
  }
})

it('holds sub mode across a dry shoreline until the craft reaches the cushion', () => {
  params.set(hoverSubMode.def.id, 1)
  const h = scene(new Vector3(.3, 16, 0))
  try {
    h.step(h.v)
    h.v.input.special = true
    h.step(h.v)
    h.v.body.setLinvel({ x: -12, y: 0, z: 0 }, true)
    for (let i = 0; i < 10 && h.v.body.translation().x >= 0; i++) h.step(h.v)
    expect(h.v.body.translation().x).toBeLessThan(0)
    expect(h.v.wingsOpen).toBe(true)

    h.v.body.setLinvel({ x: 0, y: -4, z: 0 }, true)
    for (let i = 0; i < 240 && h.v.wingsOpen; i++) h.step(h.v)
    expect(h.v.wingsOpen).toBe(false)
  } finally { h.dispose() }
})

it('rejects entry directly over lava even on an arc that reaches water', () => {
  params.set(hoverSubMode.def.id, 1)
  const h = scene(new Vector3(-12, 17, 0))
  try {
    h.step(h.v)
    h.v.body.setLinvel({ x: 40, y: -5, z: 0 }, true)
    expect(h.v.canEnterSub).toBe(false)
  } finally { h.dispose() }
})

it('uses the legacy liquid path when a deployed craft touches lava', () => {
  params.set(hoverSubMode.def.id, 1)
  const h = scene(new Vector3(5, 16, 0))
  try {
    h.step(h.v)
    h.v.input.special = true
    h.step(h.v)
    expect(h.v.wingsOpen).toBe(true)
    h.v.body.setTranslation({ x: -12, y: 13, z: 0 }, true)
    h.step(h.v)
    expect(h.v.wingsOpen).toBe(true)
    h.v.body.setTranslation({ x: -12, y: 11, z: 0 }, true)
    h.step(h.v)
    expect(h.v.wingsOpen).toBe(false)
    expect(h.v.lavaDepth).toBeGreaterThan(0)
  } finally { h.dispose() }
})

it('holds depth when stationary and unpowered in still water', () => {
  params.set(hoverSubMode.def.id, 1)
  // Still water: no rocking swell (#716).
  params.set(swell.def.id, 0)
  const h = scene(new Vector3(5, 5, 0))
  try {
    h.step(h.v)
    h.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    const initialY = h.v.body.translation().y
    h.v.input.special = true
    let maxDepthChange = 0
    for (let i = 0; i < 1500; i++) {
      h.step(h.v)
      maxDepthChange = Math.max(maxDepthChange, Math.abs(h.v.body.translation().y - initialY))
    }
    expect(h.v.wingsOpen).toBe(true)
    expect(maxDepthChange).toBeLessThan(.05)
  } finally { h.dispose() }
})
