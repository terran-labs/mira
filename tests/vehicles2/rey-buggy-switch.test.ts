import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { buggyTyreSize } from '../../src/vehicles/buggyParams'
import type { System } from '../../src/core/Game'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, markTerrainFloor, RAPIER } from '../../src/core/physics'
import { castWheelGround } from '../../src/vehicles/chassis/WheelContact'
import { RayCaster } from '../../src/vehicles/rayCast'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { drawPlayerVehicleWarm } from '../../src/vehicles/PlayerVehicleWarm'
import type { Rey } from '../../src/vehicles/rey/Rey'
import { REY_REST_HEIGHT, reyJumpSpeed } from '../../src/vehicles/rey/params'
import { BUGGY_EXIT_SECONDS } from '../../src/vehicles/rey/buggyExit'
import { BUGGY_ENTRY_SECONDS } from '../../src/vehicles/rey/buggyClimb'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'

beforeAll(initPhysics)

async function park(incline = 0, downhill = false) {
  const { game, world, terrain, step } = harness(9.81, false)
  const axis = downhill ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 0, 1)
  const q = new T.Quaternion().setFromAxisAngle(axis, incline)
  const up = new T.Vector3(0, 1, 0).applyQuaternion(q)
  terrain.heightAt = (x, z) => -((x - 11) * up.x + (z - 5) * up.z) / up.y
  terrain.normalAt = (_x, _z, out) => out.copy(up)
  markTerrainFloor(world.createCollider(RAPIER.ColliderDesc.cuboid(100, .5, 100).setRotation(q)
    .setTranslation(11 - up.x / 2, -up.y / 2, 5 - up.z / 2).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
  world.step()
  const systems = new Set<System>()
  Object.assign(game, {
    add(system: System) { systems.add(system); return system },
    remove(system: System) { systems.delete(system) },
  })
  const car = new MiraBuggy(game, terrain, new T.Vector3(11, .69, 5), .8, 'buggy', () => new MiraBuggySkin())
  car.isLocal = true
  const slot = new PlayerSlot(car)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  onTestFinished(() => { swapper.dispose(); slot.current.dispose(); world.free() })
  expect(await car.waitForCoveredBody()).toBe(true)
  // Larger tyres raise the body during construction, before the first render.
  car.object.position.copy(car.body.translation())
  if (incline) {
    car.snapPose(car.object.position, q)
    car.object.quaternion.copy(q)
  }
  car.wheelsGrounded = 4
  const begin = vi.fn()
  const presentation = { wasHeld: false, isHeld: () => false, permitted: () => true,
    materialize: { begin, depart: vi.fn(), cancel: vi.fn() } }
  const frame = (dt = 1 / 60) => {
    for (const system of systems) if (system !== slot.current) system.update?.(dt, 1)
  }
  const swap = () => {
    const pose = capturePlayerSwap(slot.current, world)
    begin.mockClear()
    swapper.swap(slot.current === car ? 'rey' : 'buggy', 0, pose, presentation)
    return begin.mock.calls.length === 0
  }
  const sample = () => {
    for (const system of systems) if (system !== slot.current) system.postPhysics?.(FIXED_DT)
  }
  return { game, car, terrain, slot, presentation, frame, swap, world, sample, step }
}

async function besideBuggy(pitch = 0) {
  const scene = await park(pitch, true)
  expect(scene.swap()).toBe(true)
  scene.frame(BUGGY_EXIT_SECONDS + .1)
  const rey = scene.slot.current as Rey
  rey.wheelsGrounded = 2
  return { ...scene, rey }
}

it('keeps Skin Tone live on the attached rider during entry, driving and exit', async () => {
  const { car, rey, slot, swap, frame } = await besideBuggy()
  const checkSkin = (hex: number) => {
    expect(rey.rig.object.parent).toBe(car.object)
    for (const name of ['rey-sculpt-head', 'rey-sculpt-body']) {
      const mesh = rey.rig.object.getObjectByName(name) as T.Mesh
      expect(mergedSurfaces.get(mesh.material as T.Material)?.map(m => m.color.getHex())).toContain(hex)
    }
  }
  expect(swap()).toBe(true)
  frame(.3)
  checkSkin(0xef7719)
  slot.current.setColors('#175555', '#12aa55', '#333333', '#ab674f')
  checkSkin(0xab674f)
  for (let i = 0; i < 180; i++) frame()
  slot.current.setColors('#456789', '#bb2211', '#000000', '#e4b487')
  checkSkin(0xe4b487)
  car.wheelsGrounded = 4
  expect(swap()).toBe(true)
  frame(.3)
  checkSkin(0xe4b487)
  slot.current.setColors('#456789', '#bb2211', '#000000', '#864522')
  checkSkin(0x864522)
  frame(BUGGY_EXIT_SECONDS)
  expect(rey.rig.object.parent).toBe(rey.object)
  expect(car.boardedDriver).toBeUndefined()
})

it('leaves the same Buggy parked, pauses without advancing the rig and boards it again', async () => {
  const { game, car, slot, swap, frame } = await park()
  const wheels = car.body.translation()
  expect(swap()).toBe(true)
  const rey = slot.current as Rey
  expect(rey.rig.object.parent).toBe(car.object)
  expect(car.body.isEnabled()).toBe(false)
  const placed = car.object.worldToLocal(rey.object.position.clone())
  expect(placed.x).toBeLessThan(-1)
  expect(rey.body.translation().y).toBeCloseTo(REY_REST_HEIGHT)
  const landings = rey.footfalls
  frame(.4)
  const body = () => rey.rig.transferJoints.map(bone => bone.getWorldPosition(new T.Vector3()).toArray())
  const paused = body()
  Object.assign(game, { isPaused: true })
  frame(1)
  expect(body()).toEqual(paused)
  Object.assign(game, { isPaused: false })
  for (let i = 0; i < 160; i++) frame()
  expect(rey.footfalls - landings).toBe(2)
  expect(rey.rig.object.parent).toBe(rey.object)
  expect(car.object.parent).toBe(game.scene)
  Object.assign(game, { camera: new T.PerspectiveCamera() })
  drawPlayerVehicleWarm(game, rey, car, { draw: () => {} })
  expect(car.object.parent).toBe(game.scene)
  rey.wheelsGrounded = 2
  expect(swap()).toBe(true)
  expect(car.body.isEnabled()).toBe(true)
  expect(car.body.translation()).toEqual(wheels)
  for (let i = 0; i < 180; i++) frame()
  expect(rey.rig.object.parent).toBe(car.object)
  expect(rey.rig.object.position.distanceTo(car.getEntryPoints()!.seat.position)).toBeLessThan(.001)
})

it.each(['rolling', 'airborne', 'tilted', 'wet', 'ledge', 'reduced motion', 'out of reach', 'cache only'])(
  'keeps the ordinary swap when %s', async mode => {
    const { car, terrain, slot, presentation, swap, frame } = await park()
    if (mode === 'rolling') car.body.setLinvel({ x: .1, y: 0, z: 0 }, true)
    if (mode === 'airborne') car.wheelsGrounded = 0
    if (mode === 'wet') terrain.liquidHeightAt = () => .04
    if (mode === 'ledge') terrain.heightAt = (x, z) => Math.hypot(x - 11, z - 5) > 1 ? -3 : 0
    if (mode === 'tilted') car.body.setRotation(new T.Quaternion().setFromEuler(new T.Euler(.9, 0, 0)), true)
    if (mode === 'reduced motion' || mode === 'cache only') presentation.permitted = () => false
    if (mode === 'out of reach' || mode === 'cache only') {
      swap()
      frame(BUGGY_EXIT_SECONDS + .4)
      const rey = slot.current
      rey.teleport(new T.Vector3(mode === 'cache only' ? 10 : 4, REY_REST_HEIGHT, 5))
      rey.wheelsGrounded = 2
      presentation.permitted = () => true
    }
    expect(swap()).toBe(false)
  })

function snapshot(car: Pick<MiraBuggy, 'body'>) {
  const body = car.body
  const { x, y, z } = body.translation(), q = body.rotation(), v = body.linvel(), w = body.angvel()
  return new Uint8Array(new Float64Array([x, y, z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, w.x, w.y, w.z]).buffer)
}

it('interrupts both directions at forty points without losing a press or moving the parked car', async () => {
  const { car, slot, swap, frame } = await park()
  const rest = snapshot(car)
  for (let i = 0; i < 40; i++) {
    const fraction = i / 40
    const control = (['x', 'y', 'z', 'w'] as const)[i % 4]
    car.wheelsGrounded = 4
    expect(swap()).toBe(true)
    const rey = slot.current as Rey
    frame(fraction * BUGGY_EXIT_SECONDS)
    expect(rey.rig.object.parent).toBe(car.object)
    rey.input[control] = 1
    frame()
    expect(rey.input[control]).toBe(1)
    expect(rey.rig.object.parent).toBe(rey.object)
    expect(snapshot(car)).toEqual(rest)
    rey.input[control] = 0
    rey.wheelsGrounded = 2
    expect(swap()).toBe(true)
    // Sample the approach as well as the climb, at the same cadence as play.
    const frames = Math.floor(fraction * (BUGGY_ENTRY_SECONDS + .36) * 60)
    for (let j = 0; j < frames; j++) frame()
    const seat = car.getEntryPoints()!.seat.position
    car.input[control] = -1
    frame()
    expect(car.input[control]).toBe(-1)
    expect(rey.rig.object.parent).toBe(car.object)
    expect(rey.rig.object.position.distanceTo(seat)).toBeLessThan(.001)
    expect(snapshot(car)).toEqual(rest)
    car.input[control] = 0
  }
})

it('starts with an empty cabin, hides the driver in Ride and draws him once at distance', async () => {
  const { game, car, slot, presentation, swap, frame } = await park()
  expect(car.object.getObjectByName('rey-rig')).toBeUndefined()
  swap()
  const rey = slot.current as Rey
  frame(BUGGY_EXIT_SECONDS + .4)
  rey.wheelsGrounded = 2
  swap()
  car.input.y = 1
  frame()
  expect(rey.rig.object.userData.rideDriver).toBe(true)
  presentation.permitted = () => false
  frame()
  presentation.permitted = () => true
  frame()
  expect(rey.rig.object.parent).toBe(car.object)
  const camera = new T.PerspectiveCamera()
  Object.assign(game, { camera })
  camera.position.copy(car.object.position).x += 18
  car.update(1 / 60, 1)
  expect(rey.rig.detail).toBe(1)
  let draws = 0
  rey.rig.object.traverseVisible(node => {
    if (node instanceof T.Mesh && node.geometry.drawRange.count) {
      draws += Array.isArray(node.material) ? node.geometry.groups.length : 1
    }
  })
  expect(draws).toBe(1)
  camera.position.copy(car.object.position)
  car.update(1 / 60, 1)
  expect(rey.rig.detail).toBe(0)
  expect(rey.rig.object.position.distanceTo(car.getEntryPoints()!.seat.position)).toBeLessThan(.001)
})

it('keeps an apparently quiet Buggy on the usual switch until the suspension really settles', async () => {
  const { car, world, swap } = await park()
  car.body.setLinvel({ x: 0, y: .0023, z: 0 }, true)
  expect(capturePlayerSwap(car, world).atRest).toBe(false)
  expect(swap()).toBe(false)
})

it.each(['quiet', 'driving', 'pushed', 'rocking', 'one wheel up'] as const)(
  'answers the press immediately when the Buggy is %s', async mode => {
    const { car, slot, sample, swap, world } = await park()
    const p = car.body.translation()
    car.body.setLinvel({ x: 0, y: .0004, z: 0 }, true)
    for (let i = 0; i < 30; i++) {
      if (mode === 'rocking') car.body.setTranslation({ ...p, y: p.y + (i % 2) * .0003 }, true)
      sample()
    }
    // A nudge after the last physics tick must win over the quiet interval.
    if (mode === 'driving') car.input.y = .3
    if (mode === 'pushed') car.body.setLinvel({ x: .07, y: 0, z: 0 }, true)
    if (mode === 'one wheel up') car.wheelsGrounded = 3
    expect(capturePlayerSwap(car, world).atRest).toBe(false)
    expect(swap()).toBe(mode === 'quiet')
    expect(slot.current.kind).toBe('rey')
    if (mode === 'pushed') expect(slot.current.body.linvel().x).toBeCloseTo(.07)
    if (mode === 'driving') expect(slot.current.input.y).toBe(.3)
  })

it.each([
  { travelMm: 1.5, speedMmS: .4, climbs: false },
  { travelMm: 1.5, speedMmS: 0, climbs: false },
  { travelMm: .5, speedMmS: .4, climbs: true },
  { travelMm: .5, speedMmS: 5, climbs: false },
])('checks planted Rey’s recent $travelMm mm and current $speedMmS mm/s before boarding',
  async ({ travelMm, speedMmS, climbs }) => {
    const { car, slot, swap, frame, sample } = await park()
    expect(swap()).toBe(true)
    frame(BUGGY_EXIT_SECONDS + .1)
    const rey = slot.current
    expect(rey.standHold).toBe(true)
    rey.wheelsGrounded = 2
    for (let i = 0; i < 30; i++) sample()
    const p = rey.body.translation()
    rey.body.setTranslation({ ...p, x: p.x + travelMm / 1000 }, true)
    sample()
    rey.body.setLinvel({ x: speedMmS / 1000, y: 0, z: 0 }, true)
    expect(swap()).toBe(climbs)
    expect(slot.current).toBe(car)
  })

it.each(['wall', 'cave', 'occupied'] as const)('never climbs through a %s at the landing', async mode => {
  const { terrain, swap, car, slot, frame } = await park()
  if (mode === 'cave') terrain.supportBelow = () => -4
  if (mode === 'wall') terrain.meetClear = () => false
  if (mode === 'occupied') {
    expect(swap()).toBe(true)
    frame(BUGGY_EXIT_SECONDS + .1)
    slot.current.wheelsGrounded = 2
    terrain.meetClear = (x, z) => Math.hypot(x - car.object.position.x, z - car.object.position.z) > 1
  }
  expect(swap()).toBe(false)
})

it.each([0, 15, -15])('finishes the hop clear of the parked hull and boards again on a %s degree grade', async angle => {
  const { game, car, terrain, slot, swap, frame, step, sample } = await park(angle * Math.PI / 180)
  const rest = snapshot(car)
  expect(swap()).toBe(true)
  const rey = slot.current as Rey
  expect(rey.object.position.y).toBeCloseTo(terrain.heightAt(rey.object.position.x, rey.object.position.z) + REY_REST_HEIGHT)
  const landings = rey.footfalls
  for (let time = 0; time < BUGGY_EXIT_SECONDS + FIXED_DT; time += FIXED_DT) {
    step(rey)
    sample()
    frame(FIXED_DT)
    if (time + FIXED_DT < BUGGY_EXIT_SECONDS) expect(rey.rig.object.parent === car.object).toBe(true)
  }
  expect(rey.rig.object.parent === rey.object).toBe(true)
  expect(rey.footfalls - landings).toBe(2)
  expect(game.scene.userData.playerVehicleCache.boardingStill).toBe(true)
  expect(car.object.worldToLocal(new T.Vector3().copy(rey.body.translation())).length()).toBeLessThan(3)
  expect(swap()).toBe(true)
  expect(snapshot(car)).toEqual(rest)
})

it('remembers a planted step across a one tick fire tap even at zero speed', async () => {
  const { car, slot, rey, sample, swap } = await besideBuggy()
  expect(rey.standHold).toBe(true)
  for (let i = 0; i < 30; i++) sample()
  const p = rey.body.translation()
  rey.body.setTranslation({ ...p, x: p.x + .0015 }, true)
  sample()
  rey.input.fire = true
  sample()
  rey.input.fire = false
  sample()
  expect(swap()).toBe(false)
  expect(slot.current).toBe(car)
})

it.each([.45, 1])('stops Rey at his parked hull at throttle %s without pushing the empty car', async throttle => {
  const { game, car, rey, step, sample, swap } = await besideBuggy()
  const rest = snapshot(car)
  const landing = new T.Vector3().copy(rey.body.translation())
  const approach = car.object.localToWorld(new T.Vector3(-3, 0, 0)).setY(REY_REST_HEIGHT)
  rey.teleport(approach, car.object.rotation.y - Math.PI / 2)
  game.input.state.y = throttle
  let closest = -Infinity
  for (let i = 0; i < 75; i++) {
    step(rey)
    const p = car.object.worldToLocal(new T.Vector3().copy(rey.body.translation()))
    closest = Math.max(closest, p.x)
  }
  expect(closest).toBeGreaterThan(-2.5)
  expect.soft(closest).toBeLessThan(0)
  expect.soft(snapshot(car)).toEqual(rest)
  game.input.state.y = rey.input.y = 0
  rey.teleport(landing)
  rey.wheelsGrounded = 2
  for (let i = 0; i < 30; i++) sample()
  expect(swap()).toBe(true)
  expect(snapshot(car)).toEqual(rest)
})

it('keeps the parked car and Rey when every return is blocked, then lets him retry', async () => {
  const { car, rey, game, slot, swap, terrain, presentation } = await besideBuggy()
  terrain.meetClear = () => false
  swap()
  expect(slot.current).toBe(rey)
  expect(presentation.materialize.begin).not.toHaveBeenCalled()
  expect(rey.object.parent === game.scene).toBe(true)
  expect(car.object.parent === game.scene).toBe(true)
  expect(car.object.visible).toBe(true)
  terrain.meetClear = () => true
  expect(swap()).toBe(true)
  expect(slot.current).toBe(car)
})

it('lets Rey land and jump again from his own parked roof without a wheel seeing the roof', async () => {
  const { car, game, rey, world, step } = await besideBuggy()
  const p = car.object.localToWorld(new T.Vector3(0, 1.5 + REY_REST_HEIGHT, 0))
  rey.teleport(p)
  step(rey, 60)
  const onRoof = rey.body.translation()
  expect(onRoof.y - REY_REST_HEIGHT).toBeGreaterThan(car.object.position.y)
  const floor = castWheelGround(new RayCaster(), world, onRoof, { x: 0, y: -1, z: 0 }, 5, rey.body)
  expect(floor?.timeOfImpact).toBeCloseTo(onRoof.y)
  expect.soft(rey.wheelsGrounded).toBe(2)
  game.input.state.brakes = true
  step(rey)
  expect(rey.body.translation().y).toBeGreaterThan(onRoof.y)
  expect(rey.body.linvel().y).toBeGreaterThan(reyJumpSpeed.value / 2)
})

async function approachBuggy(scale: number, x: number, z: number) {
  const old = buggyTyreSize.value
  onTestFinished(() => { params.set(buggyTyreSize.def.id, old) })
  params.set(buggyTyreSize.def.id, scale)
  const scene = await besideBuggy()
  const { car, rey, step } = scene
  step(rey)
  rey.teleport(car.object.localToWorld(new T.Vector3(x, 0, z)).setY(REY_REST_HEIGHT))
  rey.wheelsGrounded = 2
  return scene
}

it.each([[1, 1], [-1, 1], [1, 1.25], [-1, 1.25]])('clears both tyres via end %s at scale %s', async (end, scale) => {
  const { car, rey, frame, swap } = await approachBuggy(scale, 2.5, end * .4)
  const radius = rey.body.collider(0).radius()
  const tyres = car.getWaterWheels().filter(w => end * w.z > 0)
  expect(swap()).toBe(true)
  const passed = new Set<number>()
  let gap = Infinity
  const seat = car.getEntryPoints()!.seat.position
  for (let i = 0; i < 600; i++) {
    frame()
    const p = rey.rig.object.position
    if (p.distanceTo(seat) < .001) break
    for (const w of tyres) {
      if (Math.sign(p.x) !== Math.sign(w.x) || Math.abs(p.z - w.z) > w.radius) continue
      passed.add(Math.sign(w.x))
      gap = Math.min(gap, Math.abs(p.x) - Math.abs(w.x) - w.width / 2 - radius)
    }
  }
  expect(passed.size).toBe(2)
  expect.soft(gap).toBeGreaterThanOrEqual(-1e-6)
  expect(rey.rig.object.position.distanceTo(seat)).toBeLessThan(.001)
})

it.each([
  [2.4, 2.5, .4], [2.4, 2.5, -.4], // The centre fits between the tyres but the capsule does not.
  [1.85, 2.5, .4], // The drawn tread reaches further than the physics radius.
  [1.55, -1.94, .35], // Both ends of this diagonal step are clear. The rear tyre catches him midway.
])('uses the ordinary switch when tyres at %s block the step from (%s, %s)', async (scale, x, z) => {
  const { car, rey, swap, slot, presentation } = await approachBuggy(scale, x, z)
  expect(swap()).toBe(false)
  expect(slot.current).toBe(car)
  expect(presentation.materialize.begin).toHaveBeenCalledOnce()
  expect(rey.rig.object.parent === car.object).toBe(false)
})

it('uses the ordinary switch when releasing full lock closes the gap at the sill', async () => {
  const old = buggyTyreSize.value
  onTestFinished(() => { params.set(buggyTyreSize.def.id, old) })
  params.set(buggyTyreSize.def.id, 1.85)
  const { car, game, step, slot, sample, frame, swap, presentation } = await park()
  const tick = (alpha = 1) => {
    step(slot.current)
    sample()
    slot.current.update(FIXED_DT, alpha)
    frame(FIXED_DT)
  }
  const input = game.input.state
  input.x = -1
  input.brakes = true
  for (let i = 0; i < 140; i++) tick()
  input.x = 0
  input.brakes = false
  tick(0) // The first frame after release still shows the held turn.
  expect(car.drawnSteer(0)).not.toBe(0)
  expect(swap()).toBe(true)
  const rey = slot.current as Rey
  for (let t = 0; t < BUGGY_EXIT_SECONDS + .2; t += FIXED_DT) tick()
  expect(rey.parkedSupport).toBeDefined()
  expect(game.scene.userData.playerVehicleCache.boardingStill).toBe(true)
  expect(swap()).toBe(false)
  expect(slot.current).toBe(car)
  expect(presentation.materialize.begin).toHaveBeenCalledOnce()
  expect(rey.rig.object.parent === car.object).toBe(false)
})

it.each(['water', 'missing ground', 'tilted ground', 'flooded axle'])('retires the parked car and its surfaces after a completed exit on %s', async hazard => {
  const { car, rey, world, frame, sample, terrain, slot } = await besideBuggy(hazard === 'flooded axle' ? Math.PI / 12 : 0)
  const before = snapshot(rey), count = world.colliders.len()
  const surfaces = rey.parkedSupport!.length
  expect(surfaces).toBeGreaterThan(0)
  if (hazard === 'water') terrain.liquidHeightAt = () => 1
  else if (hazard === 'flooded axle') terrain.liquidHeightAt = () => -.18
  else if (hazard === 'tilted ground') {
    const axle = Math.abs(car.getWaterWheels()[0].z)
    terrain.heightAt = (x, z) => .4 * car.object.worldToLocal(new T.Vector3(x, 0, z)).z / axle
  } else terrain.heightAt = () => -4
  sample()
  frame()
  expect(snapshot(rey)).toEqual(before)
  expect(slot.current).toBe(rey)
  expect.soft(rey.parkedSupport === undefined).toBe(true)
  expect.soft(car.object.parent === null).toBe(true)
  expect(world.colliders.len()).toBe(count - surfaces)
})

it.each([true, false])('checks the passenger detour around the rear (post present %s)', async blocked => {
  const { car, rey, world, slot, swap } = await besideBuggy()
  const passenger = car.object.localToWorld(new T.Vector3(2.5, 0, .4)).setY(REY_REST_HEIGHT)
  rey.teleport(passenger)
  if (blocked) {
    const post = car.object.localToWorld(new T.Vector3(1.32, 0, 2.28))
    world.createCollider(RAPIER.ColliderDesc.cuboid(.04, 1, .04).setTranslation(post.x, post.y, post.z)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    world.step()
    rey.teleport(passenger)
  }
  rey.wheelsGrounded = 2
  expect(swap()).toBe(!blocked)
  expect(slot.current).toBe(car)
})

it.each(['exit', 'parked', 'entry'])('leaves neither an old parked car nor a borrowed rig on world change during %s', async phase => {
  const { car, slot, swap, frame, world } = await park()
  expect(swap()).toBe(true)
  const rey = slot.current as Rey
  if (phase !== 'exit') frame(BUGGY_EXIT_SECONDS + .1)
  if (phase === 'entry') {
    rey.wheelsGrounded = 2
    expect(swap()).toBe(true)
  }
  frame(.2)
  const colliders = world.colliders.len()
  slot.current.resetForWorld()
  frame(.1)
  if (phase !== 'entry') expect(world.colliders.len()).toBeLessThan(colliders)
  expect(rey.rig.object.parent === rey.object).toBe(true)
  expect(car.object.parent !== null).toBe(phase === 'entry')
})

it.each(['water', 'missing floor'])('ends the transfer safely when the ground changes to %s', async hazard => {
  for (const entering of [false, true]) {
    const { car, slot, terrain, swap, frame } = await park()
    expect(swap()).toBe(true)
    const rey = slot.current as Rey
    if (entering) {
      frame(BUGGY_EXIT_SECONDS + .1)
      rey.wheelsGrounded = 2
      expect(swap()).toBe(true)
    }
    frame(.2)
    const before = snapshot(slot.current)
    if (hazard === 'water') terrain.liquidHeightAt = () => 1
    else terrain.supportBelow = () => -4
    frame(.1)
    expect(snapshot(slot.current)).toEqual(before)
    if (entering) {
      expect(rey.rig.object.parent === car.object).toBe(true)
      expect.soft(rey.rig.object.position.distanceTo(car.getEntryPoints()!.seat.position)).toBeLessThan(.001)
    } else {
      expect.soft(rey.rig.object.parent === rey.object).toBe(true)
      expect.soft(car.object.parent === null).toBe(true)
    }
  }
})
