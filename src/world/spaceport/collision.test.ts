import { expect, it } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../core/physics'
import { portCollision } from './collision'
import { canonical, portSite } from './site'

it('leaves no invisible pad or tower on a cancelled town visit', async () => {
  await initPhysics()
  const world = createWorld(0)
  const site = portSite({ x: -656, y: 10, z: 564 }, .31, 2048, { x: -588, y: 4, z: -736 }, 140)
  try {
    for (const finish of [false, true]) {
      const port = portCollision(world, site, true)
      if (finish) port.stand()
      world.step()
      const origin = canonical(site, { ...site.town, y: site.town.y + .5 })
      const hit = world.castRay(new RAPIER.Ray(origin, { x: 0, y: -1, z: 0 }), 2, true)
      expect(Boolean(hit)).toBe(finish)
      port.dispose()
      expect(world.colliders.len()).toBe(0)
    }
  } finally { world.free() }
})

it('keeps both lanes clear and never closes a stationary hull around a passing vehicle', async () => {
  await initPhysics()
  const world = createWorld(0)
  const home = { x: -656, y: 10, z: 564 }
  const town = { x: -588, y: 4, z: -736 }
  const site = portSite(home, .31, 2048, town, 140)
  const port = portCollision(world, site)
  const rot = { x: 0, y: Math.sin(.155), z: 0, w: Math.cos(.155) }
  const at = (p: typeof home, y: number) => canonical(site, { ...p, y: p.y + y })
  const solid = (p: typeof home, y: number) => !!world.intersectionWithShape(at(p, y), rot,
    new RAPIER.Ball(.1), RAPIER.QueryFilterFlags.ONLY_FIXED)
  const [a, b] = site.mounts
  try {
    port.update(1199)
    world.step()
    for (const pad of [...site.pads, site.town]) {
      const top = at(pad, .5)
      const hit = world.castRay(new RAPIER.Ray(top, { x: 0, y: -1, z: 0 }), 2, true,
        RAPIER.QueryFilterFlags.ONLY_FIXED)
      expect(hit?.timeOfImpact).toBeCloseTo(.5, 2)
    }
    expect(solid(a, 22)).toBe(false)
    expect(solid(b, 22)).toBe(true)
    expect(solid(site.pads[0], 3)).toBe(true)
    const jet = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    jet.setTranslation(at(a, 24), true)
    world.createCollider(RAPIER.ColliderDesc.ball(1), jet)
    world.step()
    port.update(0)
    world.step()
    expect(solid(a, 24)).toBe(false)
    world.removeRigidBody(jet)
    world.step()
    for (const t of [1, 6, 17, 51, 72, 140, 164, 300]) {
      port.update(t)
      world.step()
      expect(solid(a, 24)).toBe(t < 5 || (t >= 17 && t < 300))
      expect(solid(a, 13)).toBe(t >= 17 && t < 300)
      expect(solid(site.town, 3)).toBe((t >= 70 && t < 124) || t === 300)
      expect(solid(site.pads[0], 3)).toBe(t < 42)
      for (const p of site.mounts) {
        expect(world.intersectionWithShape(at(p, 3.5), rot, new RAPIER.Cuboid(5, 3.5, 32))).toBeNull()
      }
    }
    port.dispose()
    expect(world.colliders.len()).toBe(0)
  } finally {
    world.free()
  }
})
