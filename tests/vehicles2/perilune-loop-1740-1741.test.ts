import { beforeAll, expect, it } from 'vitest'
import { PerspectiveCamera, Quaternion, Vector3 } from 'three/webgpu'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, loopSurfaces, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { loopRows } from '../../src/world/architecture/lunarCircuit'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { periluneDetail, periluneSite } from '../../src/world/architecture/perilune'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { harness } from './harness'

beforeAll(initPhysics)

it('follows the inside of an overhead loop on acquisition and during a wheel unload', () => {
  const { world, game, terrain } = harness(1.62, false)
  const camera = new PerspectiveCamera(60, 16 / 9, .1, 20000)
  Object.assign(game, { camera })
  const deck = world.createCollider(RAPIER.ColliderDesc.cuboid(20, .1, 20)
    .setTranslation(0, 12.1, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  loopSurfaces.add(deck)
  world.step()
  const buggy = new MiraBuggy(game, terrain, new Vector3(0, 11.3, 0))
  buggy.object.position.set(0, 11.3, 0)
  buggy.object.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI)
  const chase = new ChaseCamera(game, terrain)
  chase.setVehicle(buggy)
  try {
    for (let i = 0; i < 45; i++) {
      buggy.onLoop = i > 0 && i < 10
      chase.update(FIXED_DT)
      expect(camera.position.y).toBeLessThan(buggy.object.position.y)
      expect(camera.position.distanceTo(buggy.object.position)).toBeGreaterThan(2)
      expect(new Vector3(0, 1, 0).applyQuaternion(camera.quaternion).y).toBeLessThan(0)
    }
  } finally {
    chase.dispose()
    world.free()
  }
})

it('drives the Moon circuit under lunar and Martian gravity and clears the far runout', () => {
  const sampler = new HeightSampler(generateTerrain(canonicalSeed('moon'), settingsForRecipe(planetById('moon')!)))
  const site = periluneSite(sampler)!
  const ground = (x: number, z: number) => sampler.heightAt(site.x + x, site.z + z) - site.y
  const built = buildSpaceBaseGeometry(site.plan!, 1, true, ground, periluneDetail(ground))
  const onCircuit = (gravity: number) => {
    const h = harness(gravity, false)
    h.terrain.heightAt = (x, z) => sampler.heightAt(x, z)
    attachSpaceBaseCollider(h.world, built, site)
    h.world.step()
    return h
  }
  const rows = loopRows()
  const exit = rows.at(-1)!.centre
  for (const gravity of [1.62, 3.72]) for (const pace of [0, 50, 70, 90]) {
    const { world, game, terrain, step } = onCircuit(gravity)
    const camera = new PerspectiveCamera(60, 16 / 9, .1, 20000)
    Object.assign(game, { camera })
    // Start at the actual meet point, or roll in with the motor matched to the tyres.
    const start = new Vector3(site.x, site.y + 1.15, site.z + rows[0].centre[2] + 8)
    const buggy = new MiraBuggy(game, terrain, start)
    buggy.isLocal = false
    const chase = new ChaseCamera(game, terrain)
    chase.setVehicle(buggy)
    try {
      step(buggy, 100)
      const rest = buggy.body.translation().y - site.y
      buggy.motorSpeed = pace
      buggy.body.setLinvel({ x: 0, y: 0, z: -pace }, true)
      buggy.input.y = 1
      const last = new Quaternion()
      const up = new Vector3(), arm = new Vector3()
      const origin = new Vector3(), direction = new Vector3()
      const ray = new RAPIER.Ray(origin, direction)
      const terrainGroups = groups(GROUP_ALL, GROUP_TERRAIN)
      let inverted = false, finished = false
      let clearance = Infinity, inside = Infinity, ride = Infinity, reach = Infinity, turn = 0
      let lastArm = 0, pop = 0
      const label = `gravity ${gravity}, start ${pace} m/s`
      const seq = buggy.teleportSeq
      for (let i = 0; i < 30 / FIXED_DT; i++) {
        step(buggy)
        buggy.update(FIXED_DT, 1)
        chase.update(FIXED_DT)
        const p = buggy.object.position
        const y = p.y - site.y, z = p.z - site.z
        const v = buggy.body.linvel()
        up.set(0, 1, 0).applyQuaternion(buggy.object.quaternion)
        arm.subVectors(camera.position, p)
        if (!Number.isFinite(p.lengthSq() + arm.lengthSq() + v.x + v.y + v.z + up.lengthSq())) {
          throw Error(`Non-finite transform at step ${i} for ${label}`)
        }

        // Probe back through the chassis from the open side. A missing
        // deck (driving off the edge) must not look like ample clearance.
        origin.copy(p).add(up)
        direction.copy(up).negate()
        const deck = world.castRay(ray, 6, false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, terrainGroups, undefined, buggy.body)
        if (!deck) throw Error(`Left the road at step ${i} for ${label}`)
        clearance = Math.min(clearance, deck.timeOfImpact - 1)
        if (i) {
          turn = Math.max(turn, last.angleTo(camera.quaternion))
          pop = Math.max(pop, Math.abs(arm.length() - lastArm))
        }
        lastArm = arm.length()
        last.copy(camera.quaternion)
        reach = Math.min(reach, arm.length())
        if (y > 10) inside = Math.min(inside, arm.dot(up))
        origin.copy(p)
        direction.copy(arm).normalize()
        if (world.castRay(ray, arm.length(), false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, terrainGroups, undefined, buggy.body)) {
          throw Error(`Camera crossed the road at step ${i} for ${label}`)
        }

        if (up.y < -.9 && buggy.onLoop) inverted = true
        // At maximum entry speed the unsteered car can leave the
        // outside edge. Line up on the straight with steering input.
        if (pace === 90 && inverted && up.y > 0 && y < 20) {
          buggy.input.x = Math.max(-1, Math.min(1, (site.x + exit[0] - p.x) * .04 - v.x * .035))
        }
        if (inverted && z < exit[2] - 90) {
          ride = Math.min(ride, y)
          if (z < exit[2] - 130) { finished = true; break }
        }
      }
      expect(finished, label).toBe(true)
      expect(buggy.teleportSeq, label).toBe(seq)
      const skid = buggy.chassis.skid
      expect(clearance, label).toBeGreaterThan(skid.half.y - skid.center.y)
      expect(ride, label).toBeGreaterThan(rest / 2)
      expect(Number.isFinite(inside), label).toBe(true)
      expect(inside, label).toBeGreaterThan(0)
      expect(reach, label).toBeGreaterThan(2)
      expect(pop, label).toBeLessThan(1)
      expect(turn, label).toBeLessThan(Math.PI / 12)
    } finally {
      chase.dispose()
      world.free()
    }
  }
  // Land hard on the thin exit mesh with no input or pose corrections.
  for (const gravity of [1.62, 3.72]) {
    const { game, world, terrain, step } = onCircuit(gravity)
    const position = new Vector3(site.x + exit[0], site.y + 2, site.z + exit[2] - 8)
    const buggy = new MiraBuggy(game, terrain, position)
    try {
      buggy.motorSpeed = 75
      buggy.body.setLinvel({ x: 0, y: -14, z: -75 }, true)
      const skid = buggy.chassis.skid
      let low = Infinity
      for (let i = 0; i < 2 / FIXED_DT; i++) {
        step(buggy)
        low = Math.min(low, buggy.body.translation().y - site.y + skid.center.y - skid.half.y)
      }
      expect(low).toBeGreaterThan(0)
      expect(low).toBeLessThan(buggy.suspensionRange)
      expect(buggy.body.translation().z).toBeLessThan(site.z + exit[2] - 100)
    } finally {
      world.free()
    }
  }
})
