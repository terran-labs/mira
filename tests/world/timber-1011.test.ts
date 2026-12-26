import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { beforeAll, expect, it } from 'vitest'
import { AstraFloraPhysics, cachedAstraChainShape, forEachAstraSolidTrunkNear } from '../../src/world/terrain/astraFloraPhysics'
import { Quaternion, Vector3, Scene, PerspectiveCamera } from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER, TIMBER_GROUPS, WHEEL_GROUND_GROUPS } from '../../src/core/physics'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { grow as mire } from '../../src/world/terrain/mireFlora/flora'
import { plantTimber, timberImpact, timberOf, timberSite } from '../../src/world/terrain/timber'
import { grow } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { harness } from '../vehicles2/harness'
import { SolidAvoidBuffer } from '../../src/bots/mind/obstacleSteer'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'
import { chainBentPoint, plantChain } from '../../src/world/terrain/plantChain'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

it('the hull meets every fig root, while suspension still finds the ground', () => {
  const { world } = harness()
  try {
    const shape = timberOf(grow, 1, 803)
    const site = timberSite({ x: 0, y: 0, z: 0, yaw: Math.PI / 2 }, shape, 1)
    const wood = plantTimber(world, site, 0, 0)
    world.step()
    const roots = shape.struts.filter(s => s.role === 'root')
    expect(roots.length).toBeGreaterThan(0)
    for (const { points: p } of roots) {
      for (let i = 0; i < p.length; i += 4) {
        if (p[i + 1] < 0.5 || p[i + 1] > 1.55) continue
        const x = p[i + 2], z = -p[i]
        const bark = new RAPIER.Ball(p[i + 3] + 0.01)
        expect(wood.some(c => c.intersectsShape(bark, { x, y: p[i + 1], z }, new Quaternion()))).toBe(true)
        const ray = new RAPIER.Ray({ x, y: 2, z }, { x: 0, y: -1, z: 0 })
        expect(world.castRay(ray, 3, true, undefined, WHEEL_GROUND_GROUPS)?.timeOfImpact).toBeCloseTo(2)
      }
    }
  } finally {
    world.free()
  }
})

// Drive outside the central trunk, into the hanging roots, then back out without rescue.
it.each([0, 1, 2, 3])('a Buggy can reverse out of the fig at quarter turn %i', turn => {
  const h = harness()
  try {
    const fig = timberSite({ x: 0, y: 0, z: 0, yaw: turn * Math.PI / 2 }, timberOf(grow, 1, 803), 1)
    plantTimber(h.world, fig, 0, 0)
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(3.4, 1, 12), 0)
    car.isLocal = false
    h.step(car, 40)
    let closest = Infinity, upright = 1
    for (let i = 0; i < 250; i++) {
      car.input.y = i < 80 ? .35 : 1
      h.step(car)
      const q = car.body.rotation()
      closest = Math.min(closest, car.body.translation().z)
      upright = Math.min(upright, 1 - 2 * (q.x ** 2 + q.z ** 2))
    }
    const stopped = car.body.translation().z
    car.input.y = -1
    h.step(car, 200)
    console.log('fig', { turn, closest, stopped, upright, reversed: car.body.translation().z })
    expect(closest).toBeGreaterThan(0)
    expect(closest).toBeLessThan(10)
    expect(upright).toBeGreaterThan(0.5)
    expect(car.body.translation().z).toBeGreaterThan(12)
  } finally {
    h.world.free()
  }
})

it('leaves open air under an arch clear up to the actual root', () => {
  const { world } = harness()
  try {
    const points = Float32Array.of(-4, 0, 0, .2, -3, 3, 0, .2, 0, 4, 0, .2)
    const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, { height: 4, struts: [{ role: 'root', points }] }, 1)
    const wood = plantTimber(world, site, 0, 0)
    const fits = (y: number) => !wood.some(c => c.intersectsShape(new RAPIER.Cuboid(1.4, .9, 2.1), { x: 0, y, z: 0 }, new Quaternion()))
    expect(fits(1)).toBe(true)
    expect(wood.some(c => c.containsPoint({ x: -3.7, y: 1, z: 0 }))).toBe(true)
  } finally {
    world.free()
  }
})

it('sees the foot of a root on a bank even when approaching from above or below', () => {
  const { world } = harness()
  const stand = new AstraFloraPhysics(world, 1024)
  try {
    // Root four metres uphill from the trunk, bottom buried in the bank.
    const points = Float32Array.of(4, 3.5, 0, .2, 4, 6, 0, .2)
    const shape = { height: 6, struts: [{ role: 'root' as const, points }] }
    const ground = { heightAt: (x: number) => x }
    const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, shape, 1, 1, ground)
    stand.setSites(1024, [site], [])
    for (const x of [-2, 10]) {
      let found = false
      stand.forEachSolidTrunkNear(x, 0, 10, (ox, oz, r) => { if (Math.hypot(ox - 4, oz) <= r) found = true }, true)
      expect(found).toBe(true)
    }
    const wood = plantTimber(world, site, 0, 0)
    expect(wood.some(c => c.containsPoint({ x: 4, y: 5, z: 0 }))).toBe(true)
  } finally {
    stand.dispose()
    world.free()
  }
})

it('lets a Zorb bounce off standing wood', () => {
  const h = harness()
  try {
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(0, 2, 0), 0)
    car.isLocal = false
    h.step(car, 50)
    car.input.zorb = true
    h.step(car, 450)
    expect(car.zorbed).toBe(true)
    const centre = car.zorb.centre(new Vector3())
    h.world.createCollider(RAPIER.ColliderDesc.cylinder(10, .5)
      .setTranslation(centre.x, centre.y, centre.z - car.zorb.radius - 1.5).setCollisionGroups(TIMBER_GROUPS))
    car.body.setLinvel({ x: 0, y: 0, z: -20 }, true)
    let rebound = 0
    for (let i = 0; i < 20; i++) {
      const before = car.body.linvel().z
      timberImpact(h.world, car.body, FIXED_DT, car.zorbed)
      expect(car.body.linvel().z).toBe(before)
      h.step(car)
      rebound = Math.max(rebound, car.body.linvel().z)
    }
    expect(rebound).toBeGreaterThan(0)
  } finally { h.world.free() }
})

// The low ribs of the Mire crown used to pitch a Buggy onto its roof.
// Drive the line that flipped it, then let go without steering or resetting it.
it('meets a low crown root without vaulting over it', () => {
  function run(crown: boolean) {
    const h = harness()
    try {
      if (crown) {
        const site = timberSite({ x: 0, y: 0, z: 0, yaw: Math.PI / 4 }, timberOf(mire, 'crown'), 1)
        plantTimber(h.world, site, 0, 0)
      } else {
        h.world.createCollider(RAPIER.ColliderDesc.cuboid(40, 4, 1)
          .setCollisionGroups(TIMBER_GROUPS).setFriction(0.05).setRestitution(0))
      }
      const car = new MiraBuggy(h.game, h.terrain, new Vector3(.5, 1.5, 30), 0)
      car.isLocal = false
      h.step(car, 60)
      const rest = car.body.translation().y
      let rise = 0, upright = 1, touched = false
      for (let i = 0; i < 430; i++) {
        car.input.y = i < 330 ? 1 : 0
        if (crown) timberImpact(h.world, car.body, FIXED_DT)
        h.step(car)
        const q = car.body.rotation()
        upright = Math.min(upright, 1 - 2 * (q.x * q.x + q.z * q.z))
        rise = Math.max(rise, car.body.translation().y - rest)
        touched ||= car.touchingSolid(true)
      }
      expect(touched).toBe(true)
      expect(upright).toBeGreaterThan(0)
      expect(car.wheelsGrounded).toBeGreaterThan(0)
      return rise
    } finally {
      h.world.free()
    }
  }
  expect(run(true)).toBeLessThanOrEqual(Math.min(1.6, run(false) + .2))
})

// Sloping root faces threw the Buggy eight metres up at ordinary speeds.
it.each([[1, 30], [1, 16], [.6, 30]])('figs stop the Buggy without launching it at throttle %f from %i m', (throttle, from) => {
  const shape = timberOf(grow, 1, 803)
  let rise = 0, upright = 1, closest = Infinity, impact = 0
  for (let k = 0; k < 12; k++) {
    const h = harness()
    try {
      const site = timberSite({ x: 0, y: 0, z: 0, yaw: k * Math.PI / 6 }, shape, 1)
      plantTimber(h.world, site, 0, 0)
      const car = new MiraBuggy(h.game, h.terrain, new Vector3(0, 1, from), 0)
      car.isLocal = false
      h.step(car, 40)
      let touched = false
      const rest = car.body.translation().y
      for (let i = 0; i < 300; i++) {
        car.input.y = throttle
        h.step(car)
        const p = car.body.translation(), q = car.body.rotation()
        impact = Math.max(impact, -car.body.linvel().z)
        rise = Math.max(rise, p.y - rest)
        upright = Math.min(upright, 1 - 2 * (q.x * q.x + q.z * q.z))
        touched ||= car.touchingSolid(true)
        // The trunk line spans the full root spread. A glancing hit can
        // deflect a Buggy metres outside that span and past the tree.
        if (Math.abs(p.x) <= site.radius) closest = Math.min(closest, p.z)
      }
      expect(touched, 'no wood contact at heading ' + k * 30).toBe(true)
    } finally {
      h.world.free()
    }
  }
  console.log('12 headings', { throttle, from, impact, rise, upright, closest })
  expect(closest).toBeLessThan(10)
  expect(closest).toBeGreaterThan(0)
  expect(rise).toBeLessThanOrEqual(1.5)
  expect(upright).toBeGreaterThan(0)
})

it('wakes the fig before a Buggy approaching at full throttle reaches it', () => {
  const h = harness()
  const stand = new AstraFloraPhysics(h.world, 1024)
  try {
    const shape = timberOf(grow, 1, 803)
    const sites = Array.from({ length: 21 }, (_, i) =>
      timberSite({ x: i === 0 ? 0 : (i % 2 ? -1 : 1) * 13, y: 0, z: 8 * i / 2, yaw: 0 }, shape, 1))
    stand.setSites(1024, sites, [])
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(0, 1, 130), 0)
    car.isLocal = false
    h.step(car, 40)
    let closest = Infinity, speed = 0
    for (let i = 0; i < 600; i++) {
      const { x, z } = car.body.translation()
      stand.syncColliders(x, z)
      car.input.y = 1
      h.step(car)
      closest = Math.min(closest, car.body.translation().z)
      speed = Math.max(speed, -car.body.linvel().z)
    }
    console.log('full throttle', { speed, closest })
    expect(closest).toBeLessThan(10)
    expect(closest).toBeGreaterThan(0)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it('streams the public coastal grove over several steps', () => {
  const seed = canonicalSeed('archipelago')
  applyPlanet('archipelago', seed)
  snapSeaLevel()
  const sampler = new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const flora = new TropicFlora(new Scene(), sampler, new PerspectiveCamera(), undefined, world)
  try {
    // Locate the most crowded fig rather than borrowing coordinates from
    // the filmed world, which has a different coastline and fewer roots.
    const canopy = flora.getLayout().canopy
    const trees = canopy.filter(t => t.kind === 'cathedral-fig')
    const count = (p: typeof trees[number], radius: number) =>
      trees.filter(t => Math.hypot(t.x - p.x, t.z - p.z) <= radius).length
    const [{ site }] = trees.map(site => ({ site, close: count(site, 30), total: count(site, 90) }))
      .sort((a, b) => b.close - a.close || b.total - a.total)
    const near = canopy.filter(t => Math.hypot(t.x - site.x, t.z - site.z) <= 90)
    const figs = near.filter(t => t.kind === 'cathedral-fig')
    expect(figs.length).toBeGreaterThan(1)
    // Ask the driver about every clear heading in the actual mixed stand.
    // An enclosing circle rejects gaps between roots that a hull fits through.
    const terrain = {
      size: sampler.data.size, wrapSize: sampler.data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      normalAt: (x: number, z: number, out: Vector3) => sampler.normalAt(x, z, out),
      spawnPoint: () => ({ position: new Vector3(), heading: 0 }),
      dispose() {},
    }
    const driver = new SolidAvoidBuffer()
    let openings = 0, formerlyBlocked = 0
    for (let x = site.x - 20; x < site.x + 22; x += 2) {
      for (let z = site.z - 20; z < site.z + 20; z += 2) {
        driver.collect(terrain, x, z, 16, 2.05)
        const spread: { x: number; z: number; radius: number }[] = []
        forEachAstraSolidTrunkNear(x, z, 16, (ox, oz, radius) => spread.push({ x: ox - x, z: oz - z, radius }))
        if (!driver.trees) continue
        let pass = false, oldPass = false
        for (let k = 0; k < 24; k++) {
          const fx = Math.sin(Math.PI * k / 12), fz = Math.cos(Math.PI * k / 12)
          if (driver.firstHit(fx, fz, 10) === Infinity) pass = true
          if (spread.every(t => {
            const along = t.x * fx + t.z * fz, across = t.x * fz - t.z * fx
            if (along < -1.25 || along < 0 && Math.hypot(t.x, t.z) >= t.radius + 2.05) return true
            return Math.hypot(Math.max(0, along - 10), across) >= t.radius + 2.05
          })) oldPass = true
        }
        if (pass) openings++
        if (pass && !oldPass) formerlyBlocked++
      }
    }
    console.log('mixed grove', { openings, formerlyBlocked })
    expect(formerlyBlocked).toBeGreaterThan(0)
    const initial = world.colliders.len()
    let peak = 0, steps = 0
    for (let i = 0; i <= near.length * 40; i++) {
      const before = world.colliders.len()
      flora.syncColliders(site.x, site.z)
      const made = world.colliders.len() - before
      if (!made) break
      peak = Math.max(peak, made)
      steps++
    }
    const pieces = world.colliders.len() - initial
    const counts = figs.map(t => {
      const wood = plantTimber(world, timberSite(t, timberOf(grow, 1, 803), t.scale, t.scale, sampler), t.x, t.z)
      for (const c of wood) world.removeCollider(c, false)
      return wood.length
    })
    console.log('coastal grove', { trees: near.length, figs: figs.length, pieces, peak, steps,
      perFig: [Math.min(...counts), Math.max(...counts)] })
    expect(flora.colliderCount()).toBeGreaterThanOrEqual(figs.length)
    expect(peak).toBeLessThan(pieces)
    expect(flora.colliderCount()).toBe(near.length)
  } finally {
    flora.dispose()
    world.free()
  }
})

function sunscroll(world: RAPIER.World) {
  const stand = new AstraFloraPhysics(world, 1024)
  const mesh = grow(0, 1)
  const tilt = new Quaternion()
  const shape = cachedAstraChainShape('tropic:sunscroll', mesh)
  mesh.dispose()
  stand.setSites(1024, [], [{
    x: 0, y: 0, z: 0, yaw: 0, girth: 1, scale: 1, radius: 4.6, tilt,
    shape, wood: timberOf(grow, 0), bow: true,
  }])
  stand.syncColliders(0, 0)
  return { stand, tilt, shape }
}

// The first fern stopped the bumper in a single step. A driver must feel
// resistance before reaching the core. With the pedals up the plant still
// pushes back, but the parking brake may hold the car against the stem.
it.each([false, true])('the Sunscroll cushions the Buggy and releases it, full throttle %s', full => {
  const h = harness()
  const { stand, tilt } = sunscroll(h.world)
  try {
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(0, 1, full ? 30 : 7), 0)
    car.isLocal = false
    h.step(car, 50)
    const rest = car.body.translation().y, dt = h.world.timestep
    let start = 0, closest = Infinity, rise = 0, peak = 0, released = 0, maxSpeed = 0
    let since = 0, eased = 0, rebound = false, returnImpulse = 0
    for (let i = 0; i < 520; i++) {
      const body = car.body, before = -body.linvel().z
      car.input.y = since >= 100 ? 0 : full ? 1 : Math.min(.32, Math.max(0, (1.6 - before) * .6))
      stand.stepSprings(body, dt)
      if (since >= 100) returnImpulse += before + body.linvel().z
      if (since === 0 && before + body.linvel().z > .001) start = body.translation().z
      if (start) {
        since++
        if (before + body.linvel().z > .001 && -body.linvel().z > .1) eased++
        if (since === 100) released = body.translation().z
      }
      h.step(car)
      const p = body.translation()
      rise = Math.max(rise, p.y - rest)
      closest = Math.min(closest, p.z)
      peak = Math.max(peak, -2 * Math.asin(tilt.x))
      rebound ||= since > 100 && tilt.x > .001
      maxSpeed = Math.max(maxSpeed, before)
      if (since >= 260) break
    }
    const rollback = car.body.translation().z - released
    console.log('FERN', JSON.stringify({ full, maxSpeed, start, closest, travel: start - closest,
      rise, peak: peak * 180 / Math.PI, rollback, rebound, eased, returnImpulse, restingDegrees: -2 * Math.asin(tilt.x) * 180 / Math.PI }))
    expect(eased).toBeGreaterThan(1)
    expect(closest).toBeGreaterThan(0)
    expect(start - closest).toBeGreaterThan(.2)
    expect(peak).toBeGreaterThan(0)
    expect(rise).toBeLessThan(.25)
    expect(returnImpulse).toBeGreaterThan(0)
    expect(car.body.translation().z).toBeGreaterThan(closest)
    expect(Math.abs(2 * Math.asin(tilt.x))).toBeLessThan(peak)
    car.input.y = -1
    for (let i = 0; i < 120; i++) { stand.stepSprings(car.body, dt); h.step(car) }
    expect(car.body.translation().z).toBeGreaterThan(7)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it('a parked visitor holds the same steady bow on both screens, then the fronds settle', () => {
  const h = harness()
  const local = sunscroll(h.world), guest = sunscroll(h.world)
  try {
    const car = h.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1, 2.7))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(1, .5, 1.8), car)
    const observer = h.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(110, 1, 110))
    for (let i = 0; i < 180; i++) {
      local.stand.stepSprings(car, .02)
      guest.stand.stepSprings(observer, .02, [car])
      h.world.step()
    }
    const held = local.tilt.clone()
    expect(held.angleTo(guest.tilt)).toBeLessThan(.001)
    expect(held.x).toBeLessThan(0)
    for (let i = 0; i < 30; i++) local.stand.stepSprings(car, .02)
    expect(held.angleTo(local.tilt)).toBeLessThan(.001)
    // Keep the stand in view after the visitor drives off. Outside the
    // wake distance the spring is correctly discarded in a single step.
    observer.setTranslation({ x: 8, y: 1, z: 0 }, true)
    let overshoot = false
    for (let i = 0; i < 100; i++) {
      local.stand.stepSprings(observer, .02)
      overshoot ||= local.tilt.x > 0
    }
    console.log('PARKED', held.angleTo(new Quaternion()) * 180 / Math.PI)
    expect(overshoot).toBe(true)
    expect(Math.abs(local.tilt.x)).toBeLessThan(.001)
  } finally {
    local.stand.dispose()
    guest.stand.dispose()
    h.world.free()
  }
})

// Every chassis gets the restoring force directly from the wood. None
// needs a change to its own idle, tyre or skirt controls.
it.each([Cyber, Omega, Hovercraft].map(make => ({ make, kind: make.name })))('$kind meets a spring before the rigid core', ({ make: VehicleType }) => {
  const h = harness()
  const { stand, tilt } = sunscroll(h.world)
  try {
    const car = new VehicleType(h.game, h.terrain, new Vector3(0, 1, 15), 0)
    car.isLocal = false
    h.step(car, 50)
    let contact = 0, closest = Infinity, pressed = 0, retreat = 0
    for (let i = 0; i < 500; i++) {
      const body = car.body
      car.input.y = contact >= 50 ? 0 : .6
      const before = body.linvel().z
      stand.stepSprings(body, h.world.timestep)
      if (body.linvel().z > before + .001) pressed++
      if (pressed) contact++
      h.step(car)
      const z = body.translation().z
      closest = Math.min(z, closest)
      if (contact >= 50) retreat = Math.max(retreat, z - closest)
      if (contact >= 180) break
    }
    console.log('STEM', VehicleType.name, { pressed, closest, retreat, lean: -2 * Math.asin(tilt.x) * 180 / Math.PI })
    expect(pressed).toBeGreaterThan(1)
    expect(closest).toBeGreaterThan(0)
    expect(retreat).toBeGreaterThan(0)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it('pressing the brake still holds a Buggy against a lightly loaded stem', () => {
  const h = harness()
  const { stand, tilt } = sunscroll(h.world)
  try {
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(0, 1, 2.95), 0)
    car.isLocal = false
    car.input.brakes = true
    for (let i = 0; i < 100; i++) {
      stand.stepSprings(car.body, h.world.timestep)
      h.step(car)
    }
    expect(car.brakes).toBe(true)
    expect(car.drive).not.toBe('coast')
    expect(tilt.x).toBeLessThan(0)
    expect(Math.abs(car.body.linvel().z)).toBeLessThan(.1)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it('the upper stalk follows the bow and leaves its old place clear', () => {
  const h = harness()
  const { stand, tilt, shape } = sunscroll(h.world)
  try {
    const car = h.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1, 2))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(1, .5, 1.8), car)
    const chain = plantChain(shape, 1, 1, 0)
    const p = timberOf(grow, 0).struts.find(t => t.role === 'trunk')!.points
    const rest = new Vector3().fromArray(p, p.length - 4)
    const solidAt = (point: Vector3) => {
      let solid = false
      h.world.forEachCollider(c => { if (!c.isSensor() && c.containsPoint(point)) solid = true })
      return solid
    }
    for (let i = 0; i < 80; i++) {
      stand.stepSprings(car, .02)
      h.world.step()
    }
    const bent = chainBentPoint(chain, 0, 2 * Math.asin(tilt.x), rest, new Vector3())
    expect(solidAt(bent)).toBe(true)
    expect(solidAt(rest)).toBe(false)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it.each([
  { where: 'flyby', x: 3.5, z: 0, speed: 40 },
  { where: 'upper stalk', x: .5, z: 1.8, speed: 8 },
])('a Sunscroll sways after a $where pass above the bumper', ({ x, z, speed }) => {
  const h = harness()
  const { stand, tilt } = sunscroll(h.world)
  try {
    const plane = h.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 5, z))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(.9, .5, .9), plane)
    plane.setLinvel({ x: 0, y: 0, z: -speed }, true)
    stand.stepSprings(plane, .02)
    expect(tilt.angleTo(new Quaternion())).toBeGreaterThan(0)
  } finally {
    stand.dispose()
    h.world.free()
  }
})

it.each([1.6, 8, Infinity])('the leaning Sunscroll stays out of the Omega bonnet at a target of %s m/s', target => {
  const h = harness()
  const { stand, tilt, shape } = sunscroll(h.world)
  try {
    const car = new Omega(h.game, h.terrain, new Vector3(0, 1, target < 2 ? 7 : 30), 0)
    car.isLocal = false
    h.step(car, 50)
    const chain = plantChain(shape, 1, 1, 0)
    const p = timberOf(grow, 0).struts.find(t => t.role === 'trunk')!.points
    const centre = new Vector3(), bent = new Vector3(), q = new Quaternion()
    let worst = 0, parked = 0, closest = Infinity, peak = 0
    for (let i = 0; i < 340; i++) {
      const speed = -car.body.linvel().z
      car.input.y = i < 240 ? Math.min(target < 2 ? .32 : 1, Math.max(0, (target - speed) * .6)) : 0
      stand.stepSprings(car.body, h.world.timestep)
      h.step(car)
      const z = car.body.translation().z
      closest = Math.min(closest, z)
      if (z > 6) continue
      const a = tilt.angleTo(q), k = a ? a / Math.sin(.5 * a) : 0
      peak = Math.max(peak, a)
      // Sample the drawn rings independently of the pressure bands.
      for (let j = 4; j < p.length && p[j - 3] < 2.5; j += 4) {
        for (let n = 0; n < 12; n++) {
          const lerp = (axis: number) => p[j - 4 + axis] + (p[j + axis] - p[j - 4 + axis]) * n / 12
          centre.set(lerp(0), lerp(1), lerp(2))
          if (centre.y < .25 || centre.y > 2.5) continue
          chainBentPoint(chain, -tilt.z * k, tilt.x * k, centre, bent)
          const ring = new RAPIER.Cylinder(.01, lerp(3))
          for (let c = 0; c < car.body.numColliders(); c++) {
            const part = car.body.collider(c)
            if (part.isSensor()) continue
            const overlap = -(part.contactShape(ring, bent, q, 0)?.distance ?? 0)
            worst = Math.max(worst, overlap)
            if (i >= 310) parked = Math.max(parked, overlap)
          }
        }
      }
    }
    console.log('OMEGA', { target, closest, worst, parked, peak })
    expect(peak).toBeGreaterThan(0)
    expect(closest).toBeGreaterThan(0)
    expect(worst).toBeLessThan(.1)
  } finally {
    stand.dispose()
    h.world.free()
  }
})
