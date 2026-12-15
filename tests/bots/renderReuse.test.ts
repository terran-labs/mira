import { beforeAll, expect, it, vi } from 'vitest'
import { Mesh, Object3D, PerspectiveCamera, Scene, Vector3, type Material } from 'three/webgpu'
import { params } from '../../shared/params'
import { BotRenderWarm } from '../../src/bots/BotRenderWarm'
import type { Game } from '../../src/core/Game'
import { vehicleShading } from '../../src/core/quality'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import * as vehicles from '../../src/vehicles'
import { Cyber, cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)

it('submits the close-up of every playable bot before secondary looks and skips only confirmed ones', async () => {
  const world = createWorld(9.81), scene = new Scene()
  const game = { world, scene, camera: new PerspectiveCamera(), tick: 0, time: 0, frames: 1, precompile() {},
    input: { state: emptyInput(), external: {}, suspended: false } } as unknown as Game
  const terrain: Terrain = { size: 200, heightAt: () => 0, normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new Vector3(0, 2, 0), heading: 0 }), dispose() {} }
  // Node's ordinary factory omits buggy/cyber skins. Install the same generated skins as the browser.
  const create = vehicles.createVehicle
  const factory = vi.spyOn(vehicles, 'createVehicle').mockImplementation((game, terrain, kind, position, heading, config = 0) => {
    if (kind === 'buggy') return new MiraBuggy(game, terrain, position, heading, kind, () => new MiraBuggySkin())
    if (kind === 'cyber') {
      const build = cyberBuildFor(config)
      return new Cyber(game, terrain, position, heading, () => new CyberSkin(build.wheels, build.shape, build.config), build.config)
    }
    return create(game, terrain, kind, position, heading, config)
  })
  const pool = new BotRenderWarm(game, terrain)
  const submitted: string[] = [], confirmed = new Set<string>()
  const warm = { yieldFrame: async () => {}, prepared: (key: string) => confirmed.has(key),
    draw(_kind?: string, root?: Object3D, key?: string) {
      expect(root?.parent).toBe(scene)
      submitted.push(key!)
      confirmed.add(key!)
    } }
  try {
    await pool.warmEntryFleet(warm)
    const near = vehicles.VEHICLE_KINDS.filter(({ kind }) => vehicles.isVehicleSelectable(kind)).map(({ kind }) => `bot:${kind}:near`)
    expect(submitted.slice(0, near.length)).toEqual(near)
    expect(submitted).toContain('bot:jet:near gear down')
    expect(submitted).not.toContain('bot:jet:medium gear down')
    // A tap after the first two kinds were confirmed must still submit the final bot.
    confirmed.delete(near[near.length - 1]); submitted.length = 0
    await pool.warmEntryFleet(warm)
    expect(submitted).toEqual(near.slice(-1))
    const selected: Object3D[][] = []
    pool.drawReliefFleet(true, roots => {
      expect(roots.every(root => root.parent === scene)).toBe(true)
      selected.push([...roots])
    })
    expect(selected[0]).toHaveLength(vehicles.VEHICLE_KINDS.filter(({ kind }) => vehicles.isVehicleSelectable(kind)).length)
    expect(selected.some(roots => roots.length === 1 && selected[0].includes(roots[0]))).toBe(true)
  } finally { pool.dispose(); factory.mockRestore(); world.free() }
})

it('keeps a real reserve body through regeneration during setup and frees it once on final disposal', async () => {
  const world = createWorld(9.81), scene = new Scene()
  const game = { world, scene, camera: new PerspectiveCamera(), tick: 0, frames: 1, precompile() {},
    input: { state: emptyInput(), external: {}, suspended: false } } as unknown as Game
  const terrain: Terrain = { size: 200, heightAt: () => 0, normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new Vector3(0, 2, 0), heading: 0 }), dispose() {} }
  const pool = new BotRenderWarm(game, terrain)
  const bodies = () => Array.from(world.bodies.getAll(), body => body.handle)
  try {
    let reserved: number[] = []
    const pending = pool.warm({
      yieldFrame: async () => {},
      draw() { throw new Error('A changing world must not draw the loading skin') },
      wait: async body => {
        reserved = bodies()
        pool.worldChanged()
        return body
      },
    })
    await pending
    expect(reserved.length).toBeGreaterThan(0)
    expect(bodies()).toEqual(reserved)
    pool.worldChanged()
    expect(bodies()).toEqual(reserved)
    const live = pool.acquire('buggy', new Vector3(), 0)
    try {
      expect(reserved).not.toContain(live.body.handle)
      pool.dispose()
      pool.dispose()
      expect(bodies()).toEqual([live.body.handle])
    } finally { live.dispose() }
  } finally { pool.dispose(); world.free() }
})

function firstMaterial(vehicle: Vehicle): Material | Material[] {
  let mesh: Mesh | undefined
  vehicle.object.traverse(node => { if (!mesh && node instanceof Mesh) mesh = node })
  if (!mesh) throw new Error('Expected a real hovercraft render mesh')
  return mesh.material
}

it('retains the render graph for a clean actor lifetime without lending live or fading vehicles', () => {
  const world = createWorld(9.81)
  const scene = new Scene()
  const clock = { frames: 1, world, scene, precompile() {} }
  const terrain: Terrain = {
    size: 200, heightAt: () => 0, normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new Vector3(0, 2, 0), heading: 0 }), dispose() {},
  }
  const pool = new BotRenderWarm(clock as unknown as Game, terrain)
  const active = new Set<Vehicle>()
  const acquire = (at: Vector3) => {
    const vehicle = pool.acquire('hovercraft', at, 0)
    active.add(vehicle)
    return vehicle
  }
  const release = (vehicle: Vehicle) => {
    expect(pool.release(vehicle)).toBe(true)
    active.delete(vehicle)
  }
  try {
    const first = acquire(new Vector3(0, 2, 0))
    const graph = firstMaterial(first)
    const second = acquire(new Vector3(10, 2, 0))
    expect(second).not.toBe(first)
    expect(second.input).not.toBe(first.input)
    expect(second.object).not.toBe(first.object)
    expect(second.body).not.toBe(first.body)

    first.id = 'bot-old'
    first.name = 'Old actor'
    first.input.brakes = true
    first.wind.set(1, 2, 3)
    first.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, false)
    first.body.setLinvel({ x: 10, y: 0, z: 0 }, false)
    const ghost = new Object3D()
    ghost.userData.arrivalGhost = true
    first.object.add(ghost)
    release(first)
    expect(first.object.parent).toBeNull()
    expect(first.body.isEnabled()).toBe(false)
    expect(pool.release(first)).toBe(false)

    clock.frames += 2
    const overlapping = acquire(new Vector3(20, 2, 0))
    expect(overlapping).not.toBe(first)
    ghost.removeFromParent()

    const reused = acquire(new Vector3(30, 2, 0))
    expect(reused).toBe(first)
    expect(firstMaterial(reused)).toBe(graph)
    expect(reused.body.isEnabled()).toBe(true)
    expect(reused.body.bodyType()).toBe(RAPIER.RigidBodyType.Dynamic)
    expect(reused.body.linvel()).toMatchObject({ x: 0, y: 0, z: 0 })
    expect(reused.body.translation()).toMatchObject({ x: 30, y: 2, z: 0 })
    expect(reused.wind.lengthSq()).toBe(0)
    expect(reused.input.brakes).toBe(false)
    expect(reused.id).toBe('')
    expect(reused.name).toBe('')

    const dispose = vi.spyOn(reused, 'dispose')
    release(reused)
    pool.dispose()
    pool.dispose()
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(second.body.isValid()).toBe(true)
    expect(overlapping.body.isValid()).toBe(true)
  } finally {
    pool.dispose()
    for (const vehicle of active) vehicle.dispose()
    world.free()
  }
})

it('skips plain-paint bot warm poses when vehicleShading >= 1 and includes them at shading 0 (#151)', async () => {
  const world = createWorld(9.81), scene = new Scene()
  const game = { world, scene, camera: new PerspectiveCamera(), tick: 0, time: 0, frames: 1, precompile() {},
    input: { state: emptyInput(), external: {}, suspended: false } } as unknown as Game
  const terrain: Terrain = { size: 200, heightAt: () => 0, normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new Vector3(0, 2, 0), heading: 0 }), dispose() {} }
  const savedShading = vehicleShading.value
  const pool = new BotRenderWarm(game, terrain)
  try {
    const submittedHigh: string[] = []
    params.set(vehicleShading.def.id, 2)
    await pool.warm({
      yieldFrame: async () => {},
      draw(_kind?: string, _root?: Object3D, key?: string) { submittedHigh.push(key!) },
    })
    expect(submittedHigh.some(k => k.includes('near plain paint'))).toBe(false)
    expect(submittedHigh).toContain('bot:jet:medium gear down')

    const submittedPlain: string[] = []
    params.set(vehicleShading.def.id, 0)
    await pool.warm({
      yieldFrame: async () => {},
      draw(_kind?: string, _root?: Object3D, key?: string) { submittedPlain.push(key!) },
    })
    expect(submittedPlain).toContain('bot:jet:near plain paint')
    expect(submittedPlain).toContain('bot:jet:near plain paint gear down')
  } finally {
    params.set(vehicleShading.def.id, savedShading)
    pool.dispose()
    world.free()
  }
})
