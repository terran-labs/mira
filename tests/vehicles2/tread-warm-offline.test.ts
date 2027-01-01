import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { warmAlternateTreads } from '../../src/vehicles/treadWarm'
import { Omega } from '../../src/vehicles/omega/Omega'
import * as shapes from '../../src/vehicles/omega/stockBase'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { Cyber, cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { detailLevel } from '../../src/vehicles/skins/mergeStatic'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps Standard shells and wheels out of the shared variant sources in either order', async () => {
  const [omega] = shapes.generatedOmegaShape(1)
  const [cyber] = await loadCyberShape(3)
  const [road] = shapes.generatedOmegaShape(0)
  const [aero] = await loadCyberShape(0)
  expect(road.getObjectByName('omega-body')).toBeDefined()
  expect(aero.getObjectByName('Wheel_Spin')).toBeDefined()
  for (const config of [1, 2, 3]) {
    const [base] = shapes.generatedOmegaShape(config)
    expect(base).toBe(omega)
    expect(base.getObjectByName('omega-body')).toBeUndefined()
    expect(base.getObjectByName('omega-wheel')).toBeDefined()
    const [other] = await loadCyberShape(config)
    expect(other).toBe(cyber)
    expect(other.getObjectByName('Wheel_Spin')).toBeUndefined()
    expect(other.getObjectByName('LOD0_Steel')).toBeUndefined()
  }
})

it('can warm the fleet and mount all running gear after the optional Omega request fails', async () => {
  await warmAlternateTreads(['cyber', 'omega'], async () => {})
  const h = harness()
  vi.stubGlobal('window', globalThis)
  const load = vi.spyOn(shapes, 'loadOmegaShape').mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'))
  for (const config of [0, 1, 3, 2, 0]) {
    const truck = new Omega(h.game, h.terrain, new T.Vector3(0, 2, 0), 0, config)
    try {
      expect(await truck.waitForCoveredBody()).toBe(true)
      expect(truck.craft.sculpted).toBe(true)
      expect(truck.gear.mounted).toBe(true)
      expect(truck.gear.hasGlbPods).toBe(config === 2)
    } finally { truck.dispose() }
  }
  expect(load).toHaveBeenCalledTimes(5)
  h.world.free()
})

it('mounts before the first visible update even when a sculpt never answers', async () => {
  const h = harness()
  vi.stubGlobal('window', globalThis)
  let release!: (shape: ReturnType<typeof shapes.generatedOmegaShape>) => void
  vi.spyOn(shapes, 'loadOmegaShape').mockReturnValueOnce(new Promise(resolve => { release = resolve }))
  const truck = new Omega(h.game, h.terrain, new T.Vector3(0, 2, 0), 0, 1)
  try {
    Object.assign(h.game, { worldInView: true, camera: new T.PerspectiveCamera() })
    h.game.camera.position.set(10000, 0, 0)
    truck.update(0, 1)
    expect(truck.bodyReady).toBe(true)
    const wheel = truck.gear.meshes[0]
    truck.isLocal = false
    truck.update(0, 1)
    expect(truck.gear.object.visible).toBe(false)
    truck.isLocal = true
    truck.update(0, 1)
    expect(truck.gear.object.visible).toBe(true)
    expect(truck.craft.level).toBe(0)
    release(shapes.generatedOmegaShape(1))
    await Promise.resolve()
    expect(await truck.waitForCoveredBody()).toBe(true)
    expect(truck.gear.meshes[0]).toBe(wheel)
  } finally { truck.dispose(); h.world.free() }
})

it('refuses empty tyres before replacing a complete model or retiring the stand-in', async () => {
  const h = harness()
  const truck = new Omega(h.game, h.terrain, new T.Vector3(0, 2, 0))
  const [source] = shapes.generatedOmegaShape(0)
  const broken = source.clone()
  broken.getObjectByName('omega-wheel')!.clear()
  const build = cyberBuildFor(0)
  const skin = new CyberSkin(build.wheels, build.shape, build.config)
  try {
    expect(() => truck.mountSculpted(broken)).toThrow()
    expect(truck.craft.sculpted).toBe(false)
    truck.mountSculpted(source)
    expect(truck.bodyReady).toBe(true)
    const [body, delta, wheels] = await loadCyberShape(0)
    skin.attachGlbAssets(body, wheels!, delta)
    const wheel = skin.object.getObjectByName('cyber-wheel-0')
    expect(wheel).toBeDefined()
    expect(() => skin.attachGlbAssets(body, new T.Group())).toThrow()
    expect(skin.object.getObjectByName('cyber-wheel-0')).toBe(wheel)
  } finally { skin.dispose(); truck.dispose(); h.world.free() }
})

it.each(['buggy', 'cyber'])('%s waits through a rejected skin and removes the failed object', async kind => {
  const h = harness()
  const build = cyberBuildFor(0)
  const first = new T.Group()
  const factory = vi.fn()
    .mockImplementationOnce(() => ({ object: first, ready: Promise.reject(new Error('transient failure')), dispose() {} }))
    .mockImplementation(() => kind === 'buggy' ? new MiraBuggySkin() : new CyberSkin(build.wheels, build.shape, 0))
  const at = new T.Vector3(0, 2, 0)
  const vehicle = kind === 'buggy' ? new MiraBuggy(h.game, h.terrain, at, 0, 'buggy', factory)
    : new Cyber(h.game, h.terrain, at, 0, factory, 0)
  try {
    expect(await vehicle.waitForCoveredBody()).toBe(true)
    expect(first.parent).toBeNull()
    expect(vehicle.bodyReady).toBe(true)
    expect(factory).toHaveBeenCalledTimes(2)
  } finally { vehicle.dispose(); h.world.free() }
})

it('never carries a remote detail level onto a local vehicle', () => {
  for (const last of [0, 1, 2] as const) expect(detailLevel(1e6, false, last)).toBe(0)
})
