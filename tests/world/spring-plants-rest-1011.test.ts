/**
 * Every vehicle driven at the three plants that push back (issue 1011), and Rey walking at them, from eight sides, at
 * the smallest and the largest size the worlds plant. The bugs this catches: a stem that throws a car, leaves it on its
 * side, or holds it off with clear air between nose and bark, and one that lets Rey into the wood. An accepted version
 * once held a Hovercraft 81 cm short of the wood, and the next let Rey run 43 cm into it.
 */
import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER, TIMBER_GROUPS } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { reyWalkSpeed } from '../../src/vehicles/rey/params'
import { AstraFloraPhysics, cachedAstraChainShape } from '../../src/world/terrain/astraFloraPhysics'
import { grow as fire } from '../../src/world/terrain/fireFlora/plants'
import type { HardShape } from '../../src/world/terrain/hardParts'
import { chainBentPoint, plantChain } from '../../src/world/terrain/plantChain'
import { bloomGeometry, bloomStem } from '../../src/world/terrain/starBloom/bloomGeometry'
import { timberOf } from '../../src/world/terrain/timber'
import { grow as tropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { harness } from '../vehicles2/harness'

interface Plant { name: string; key: string; wood(): HardShape; mesh(): THREE.BufferGeometry; reach: number; sizes: [small: number, large: number] }
const PLANTS: Plant[] = [
  { name: 'Sunscroll', key: 'tropic:sunscroll', wood: () => timberOf(tropic, 0), mesh: () => tropic(0, 1), reach: 4.6, sizes: [.84, 1.2] },
  { name: 'star-bloom', key: 'mire:star-bloom', wood: bloomStem, mesh: () => bloomGeometry('mid'), reach: 2.5, sizes: [.86, 1.02] },
  { name: "Fire's fern", key: 'fire:fern', wood: () => timberOf(fire, 'fern'), mesh: () => fire('fern', 1, 802), reach: 3.4, sizes: [.85, 1.37] },
]
/** The lane lead's rule: no view of more clear air than this between nose and wood, leaves aside. */
const CLEAR = .3
/** The one measured exception: the Jet's long nose at the smallest star-bloom, 35 cm off from two of its eight sides. */
const JET_AT_SMALL_BLOOM = .36
const upright = new THREE.Quaternion()

function stand(world: RAPIER.World, plant: Plant, yaw: number, size: number) {
  const physics = new AstraFloraPhysics(world, 1024), tilt = new THREE.Quaternion()
  const shape = cachedAstraChainShape(plant.key, plant.mesh()), wood = plant.wood()
  physics.setSites(1024, [], [{ x: 0, y: 0, z: 0, yaw, girth: size, scale: size, radius: plant.reach * size, tilt, shape, wood, bow: true }])
  const chain = plantChain(shape, size, size, yaw), p = wood.struts.find(t => t.role === 'trunk')!.points
  const c = Math.cos(yaw), s = Math.sin(yaw), at = new THREE.Vector3(), bent = new THREE.Vector3()
  return {
    physics,
    /** Metres from the hull to the nearest ring of drawn bark at the height of a bonnet, as the stem leans now. */
    gap(body: RAPIER.RigidBody) {
      const angle = tilt.angleTo(upright), k = angle ? angle / Math.sin(angle / 2) : 0
      let least = Infinity
      for (let j = 4; j < p.length; j += 4) for (let n = 0; n < 4; n++) {
        const along = (i: number) => p[j - 4 + i] + (p[j + i] - p[j - 4 + i]) * n / 4
        const x = along(0) * size, y = along(1) * size, z = along(2) * size
        if (y < .25 || y > 2.5) continue
        chainBentPoint(chain, -tilt.z * k, tilt.x * k, at.set(x * c + z * s, y, z * c - x * s), bent)
        const ring = new RAPIER.Cylinder(.01, along(3) * size)
        for (let i = 0; i < body.numColliders(); i++) {
          const part = body.collider(i)
          if (!part.isSensor()) least = Math.min(least, part.contactShape(ring, bent, upright, 6)?.distance ?? Infinity)
        }
      }
      return least
    },
  }
}

/** Eight metres of run-up with the throttle held, then the last second: how high, how level, how far off the bark. */
function drive(kind: VehicleKind, plant?: Plant, yaw = 0, size = 1) {
  const h = harness()
  const tree = plant && stand(h.world, plant, yaw, size)
  try {
    if (!tree) h.world.createCollider(RAPIER.ColliderDesc.cuboid(40, 4, 1).setCollisionGroups(TIMBER_GROUPS).setFriction(.05).setRestitution(0))
    const car = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 8), 0)
    car.isLocal = false
    const step = () => {
      const p = car.body.translation()
      tree?.physics.syncColliders(p.x, p.z)
      tree?.physics.stepSprings(car.body, FIXED_DT)
      h.step(car)
    }
    for (let i = 0; i < 60; i++) step()
    const rest = car.body.translation().y
    let rise = 0, tip = 0, gap = 0, coming = true
    for (let i = 0; i < 330; i++) {
      if (kind === 'jet') {
        // It has no driven wheels: carry it in at 8 m/s, then lean on it as hard as a Hovercraft leans on itself.
        const v = car.body.linvel()
        coming &&= car.body.translation().z > 5.5
        if (coming) car.body.setLinvel({ x: 0, y: Math.min(0, v.y), z: -8 }, true)
        else car.body.applyImpulse({ x: 0, y: 0, z: -4 * car.body.mass() * FIXED_DT }, true)
      } else car.input.y = 1
      step()
      const p = car.body.translation(), q = car.body.rotation(), v = car.body.linvel()
      expect(Number.isFinite(p.x + p.y + p.z + q.w + v.x), 'finite').toBe(true)
      rise = Math.max(rise, p.y - rest)
      if (i < 280) continue
      tip = Math.max(tip, Math.acos(THREE.MathUtils.clamp(1 - 2 * (q.x * q.x + q.z * q.z), -1, 1)))
      // One that has slid past the stem is no longer held by it.
      if (tree && p.z > 0 && Math.hypot(p.x, p.z) < 7 && Math.hypot(v.x, v.z) < .5) gap = Math.max(gap, tree.gap(car.body))
    }
    return { rise, tip: THREE.MathUtils.radToDeg(tip), gap }
  } finally {
    tree?.physics.dispose()
    h.world.free()
  }
}

beforeAll(initPhysics)

it.each(VEHICLE_KINDS.map(v => v.kind).filter(kind => kind !== 'rey'))('a %s rests at the bark, level and on the ground', kind => {
  const wall = drive(kind).rise
  for (const plant of PLANTS) for (const size of plant.sizes) for (let turn = 0; turn < 8; turn++) {
    const run = drive(kind, plant, turn * Math.PI / 4, size), what = `${plant.name} ${size}, side ${turn}`
    expect(run.rise, `${what}: rise`).toBeLessThan(wall + .2)
    expect(run.tip, `${what}: degrees off level at the end`).toBeLessThan(28)
    const small = kind === 'jet' && plant.name === 'star-bloom' && size === plant.sizes[0]
    expect(run.gap, `${what}: clear air before the bark`).toBeLessThan(small ? JET_AT_SMALL_BLOOM : CLEAR)
  }
})

/** Rey's capsule may touch the drawn bark this deep, metres: the bark they meet is cut from the same drawing in flat faces. */
const INTO_BARK = .06

const reyAt = (h: ReturnType<typeof harness>, x: number, z: number) => {
  const rey = createVehicle(h.game, h.terrain, 'rey', new THREE.Vector3(x, 1.2, z), 0)
  rey.isLocal = false
  return rey
}

it.each([{ pace: 'walking', pedal: .3 }, { pace: 'running', pedal: 1 }])('Rey, $pace, is stopped by the bark, not before it, and stays on the ground', ({ pedal }) => {
  // Keep the nonlocal collision probe independent of automatic wall climbs.
  // Give the partial walk time to cover the approach plus two seconds at the stem.
  const start = 6
  const approach = pedal < 1 ? start / (reyWalkSpeed.value * pedal) : 0
  const steps = Math.max(300, 50 + Math.ceil((approach + 2) / FIXED_DT))
  for (const plant of PLANTS) for (const size of plant.sizes) for (let turn = 0; turn < 8; turn++) {
    const h = harness(), tree = stand(h.world, plant, turn * Math.PI / 4, size)
    try {
      // Every other side a little off the middle, where a stem is easiest to slip into.
      const rey = reyAt(h, turn % 2 ? .3 : 0, start)
      let near = Infinity, rest = 0, rise = 0
      for (let i = 0; i < steps; i++) {
        rey.input.y = i < 50 ? 0 : pedal
        tree.physics.syncColliders(0, 0)
        tree.physics.stepSprings(rey.body, FIXED_DT)
        h.step(rey)
        const p = rey.body.translation()
        if (i < 50) { rest = p.y; continue }
        rise = Math.max(rise, p.y - rest)
        if (Math.hypot(p.x, p.z) < 4) near = Math.min(near, tree.gap(rey.body))
      }
      const into = Math.max(0, -near)
      const what = `${plant.name} ${size}, side ${turn}`
      expect(into, `${what}: metres inside the bark`).toBeLessThan(INTO_BARK)
      expect(near, `${what}: clear air before the bark`).toBeLessThan(CLEAR)
      expect(rise, `${what}: rise`).toBeLessThan(.2)
    } finally {
      tree.physics.dispose()
      h.world.free()
    }
  }
})

it('a stem that is pushed at Rey, and swings back, neither swallows nor throws them', () => {
  let touched = 0
  for (const plant of PLANTS) for (let turn = 0; turn < 8; turn++) {
    const h = harness(), tree = stand(h.world, plant, turn * Math.PI / 4, 1)
    try {
      // Rey leans on the bark. A car leans on the far side for a second and a half and is gone, and Rey lets go with it.
      const rey = reyAt(h, 0, 2.5)
      const car = h.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1, -12))
      h.world.createCollider(RAPIER.ColliderDesc.cuboid(1, .5, 1.8), car)
      let into = 0, rise = 0, rest = 0, near = Infinity
      const met = () => {
        // What Rey can touch of the stem: its bark, leaves and foot, which move with it.
        let least = Infinity
        h.world.forEachCollider(c => {
          if (c.isSensor() || c.parent()?.isKinematic() !== true || c.parent()!.handle === car.handle || c.collisionGroups() === TIMBER_GROUPS) return
          least = Math.min(least, rey.body.collider(0).contactCollider(c, 3)?.distance ?? Infinity)
        })
        return least
      }
      for (let i = 0; i < 300; i++) {
        rey.input.y = i < 165 ? .3 : 0
        if (i === 90) { rest = rey.body.translation().y; car.setTranslation({ x: 0, y: 1, z: -2.1 }, true) }
        if (i === 165) car.setTranslation({ x: 0, y: 1, z: -12 }, true)
        tree.physics.syncColliders(0, 0)
        tree.physics.stepSprings(rey.body, FIXED_DT, [car])
        h.step(rey)
        const p = rey.body.translation(), v = rey.body.linvel()
        expect(Number.isFinite(p.x + p.y + p.z + v.x), 'finite').toBe(true)
        if (i < 90) continue
        near = Math.min(near, met()); into = Math.max(into, -tree.gap(rey.body)); rise = Math.max(rise, p.y - rest)
      }
      const what = `${plant.name}, side ${turn}`
      if (near < .02) touched++
      expect(into, `${what}: metres inside the bark`).toBeLessThan(INTO_BARK)
      expect(rise, `${what}: rise`).toBeLessThan(.3)
    } finally {
      tree.physics.dispose()
      h.world.free()
    }
  }
  // The stem really came to Rey, and not only near.
  expect(touched).toBeGreaterThan(12)
})
