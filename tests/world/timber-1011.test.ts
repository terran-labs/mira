import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { beforeAll, expect, it } from 'vitest'
import { AstraFloraPhysics, forEachAstraSolidTrunkNear } from '../../src/world/terrain/astraFloraPhysics'
import { Quaternion, Vector3, Scene, PerspectiveCamera } from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER, TIMBER_GROUPS, WHEEL_GROUND_GROUPS } from '../../src/core/physics'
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
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

it('the hull meets every fig root, and wheel probes feel drivable root ramps (#2092)', () => {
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
        const ray = new RAPIER.Ray({ x, y: 2.5, z }, { x: 0, y: -1, z: 0 })
        const hit = world.castRayAndGetNormal(ray, 3.5, true, undefined, WHEEL_GROUND_GROUPS)
        expect(hit).not.toBeNull()
        // Sweeping fig roots are drivable low-friction ramps (`ny >= 0.55`, including bevelled shoulders), or flat ground (`ny = 1`).
        expect(hit!.normal.y).toBeGreaterThanOrEqual(0.55)
      }
    }
  } finally {
    world.free()
  }
})

// Drive outside the central trunk, into the hanging roots, then back out without wedging or flipping.
it.each([0, 1, 2, 3])('a Buggy clears or reverses out of the fig upright at quarter turn %i (#2092)', turn => {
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
    const end = car.body.translation()
    console.log('fig', { turn, closest, stopped, upright, reversed: end.z, dist: Math.hypot(end.x, end.z) })
    expect(closest).toBeLessThan(10)
    expect(upright).toBeGreaterThan(0.5)
    expect(Math.abs(end.z - stopped)).toBeGreaterThan(1.5)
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

// Flared Cathedral Fig root skirts launch the Buggy cleanly upward instead of dead-stopping (#2092),
// while staying solid and preventing ghosting through the central trunk.
it.each([[1, 30], [1, 16], [.6, 30]])('figs ramp the Buggy cleanly across 12 headings at throttle %f from %i m (#2092)', (throttle, from) => {
  const shape = timberOf(grow, 1, 803)
  let rise = 0, maxVy = 0, closest = Infinity, impact = 0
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
        const p = car.body.translation(), v = car.body.linvel()
        expect(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)).toBe(true)
        impact = Math.max(impact, -v.z)
        maxVy = Math.max(maxVy, v.y)
        rise = Math.max(rise, p.y - rest)
        touched ||= car.touchingSolid(false)
        // The trunk line spans the full root spread. A glancing hit can
        // deflect a Buggy metres outside that span and past the tree.
        if (Math.abs(p.x) <= site.radius) closest = Math.min(closest, p.z)
      }
      expect(touched, 'no root/trunk contact at heading ' + k * 30).toBe(true)
    } finally {
      h.world.free()
    }
  }
  console.log('12 headings', { throttle, from, impact, maxVy, rise, closest })
  expect(closest).toBeLessThan(10)
  expect(rise).toBeGreaterThan(0.5)
  expect(maxVy).toBeGreaterThan(2.5)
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
