import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import type { ArchPrimitive, DeckSpec, RampSpec, SpaceBasePlan } from '../../src/world/architecture/grammar'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, removeSpaceBaseCollider } from '../../src/world/architecture/meshBuilder'
import { localBox } from '../../src/world/water/vehicleWaterFx'
import { harness } from '../vehicles2/harness'
import { PACE, VEHICLES, followRoute, type P } from './spaceBaseDriver'

beforeAll(initPhysics)

const ROAD_Y = 8
const HALF_WIDTH = 8
const RING = {
  kind: 'deck', x: 0, y: ROAD_Y, z: 0, radius: 78, innerRadius: 50,
  sides: 8, yaw: Math.PI / 8, thickness: 0.6, guardRails: true,
} satisfies DeckSpec
const RAMP = {
  kind: 'ramp', guardRails: true, supportEvery: 0, halfWidth: HALF_WIDTH, thickness: 0.6,
  points: [[0, ROAD_Y, -48], [0, ROAD_Y, -16], [0, ROAD_Y, 16], [0, ROAD_Y, 48]],
} satisfies RampSpec
const PLAN = generateWorldSpaceBase('geodesic-overpass', 1, 42)
const fixture = (...primitives: ArchPrimitive[]): SpaceBasePlan => ({ ...PLAN, primitives })
const groundGroups = groups(GROUP_ALL, GROUP_TERRAIN)
const down = { x: 0, y: -1, z: 0 }

function groundHeight(world: RAPIER.World, x: number, z: number): number {
  const top = ROAD_Y + 6
  const hit = world.castRay(new RAPIER.Ray({ x, y: top, z }, down), 16, true, undefined, groundGroups)
  return hit ? top - hit.timeOfImpact : -Infinity
}

const landing = fixture(
  { ...RAMP, points: [[0, ROAD_Y, -45], [0, ROAD_Y, -12], [0, ROAD_Y, 20], [0, ROAD_Y, 38]] },
  { ...RING, z: 38, radius: 28, innerRadius: 0 },
  // Its low guard must stay intact where the deck passes overhead.
  { ...RAMP, halfWidth: 17, points: [[0, 2, -55], [0, 2, 0], [0, 2, 55], [0, 2, 80]] },
)

describe('Space-base guardrails (#542)', () => {
  it('opens only the level road join and removes all of the base contacts together', () => {
    const { world } = harness(9.81, false)
    const built = buildSpaceBaseGeometry(landing)
    const ground = attachSpaceBaseCollider(world, built)
    world.step()
    try {
      const cast = (origin: { x: number; y: number; z: number }, direction: { x: number; y: number; z: number }, reach: number) =>
        world.castRay(new RAPIER.Ray(origin, direction), reach, true)
      const forward = { x: 0, y: 0, z: 1 }
      const outward = { x: 1, y: 0, z: 0 }
      // Both shoulders of the entry fit through the receiving boundary, with no rail left across it.
      for (const x of [-HALF_WIDTH + 0.5, 0, HALF_WIDTH - 0.5]) {
        expect(cast({ x, y: ROAD_Y + 1, z: -6 }, forward, 34)).toBeNull()
      }
      expect(cast({ x: 0, y: ROAD_Y + 1, z: -10 }, outward, 9)?.collider.handle).not.toBeUndefined()
      // On the plaza the ramp's former guard would cut through the traffic area.
      expect(cast({ x: 0, y: ROAD_Y + 1, z: 30 }, outward, 15)).toBeNull()
      expect(cast({ x: 0, y: ROAD_Y + 1, z: 38 }, outward, 31)).not.toBeNull()
      expect(cast({ x: 0, y: 3, z: 38 }, outward, 19)).not.toBeNull()

      // The identical spot has a tall physical barrier and an ordinary drivable ground ray.
      const onRoadSideOfRail = HALF_WIDTH - 0.08
      expect(cast({ x: onRoadSideOfRail, y: ROAD_Y + 4, z: -20 }, down, 6)?.collider.handle).not.toBe(ground.handle)
      expect(groundHeight(world, onRoadSideOfRail, -20)).toBeCloseTo(ROAD_Y, 3)
      removeSpaceBaseCollider(world, ground)
      world.step()
      expect(cast({ x: 0, y: ROAD_Y + 1, z: -10 }, outward, 9)).toBeNull()
      expect(cast({ x: 0, y: ROAD_Y + 4, z: -20 }, down, 6)).toBeNull()
      expect(ground.isValid()).toBe(false)
    } finally {
      world.free()
    }
  })

  it('keeps both sides of the upper landing drivable by the fleet', () => {
    const path: P[] = [[0, ROAD_Y, -30], [0, ROAD_Y, -10], [0, ROAD_Y, 15], [0, ROAD_Y, 42]]
    const built = buildSpaceBaseGeometry(landing)
    const faults: string[] = []
    for (const [kind, cfg, name] of VEHICLES) {
      for (const points of [path, [...path].reverse()]) {
        const h = harness()
        attachSpaceBaseCollider(h.world, built)
        h.world.step()
        try {
          const fault = followRoute(h, points, name, kind, cfg, 9.81)
          if (fault) faults.push(`${name} from z=${points[0][2]} ${fault}`)
        } finally {
          h.world.free()
        }
      }
    }
    expect(faults, faults.join('\n')).toEqual([])
  }, 30_000)
})

type BrushScene = {
  readonly label: string
  readonly plan: SpaceBasePlan
  readonly edgeX: number
  readonly side: number
}
const ringFace = Math.cos(RING.yaw)
const brushScenes: BrushScene[] = [
  { label: 'ramp', plan: fixture(RAMP), edgeX: HALF_WIDTH, side: 1 },
  {
    label: 'overpass bend', edgeX: HALF_WIDTH, side: 1,
    plan: fixture({
      kind: 'overpass', halfWidth: HALF_WIDTH, thickness: RAMP.thickness,
      underClearance: ROAD_Y - RAMP.thickness, guardRails: true,
      points: [[-2, ROAD_Y, -48], [0, ROAD_Y, -14], [0, ROAD_Y, 14], [-2, ROAD_Y, 48]],
    }),
  },
  {
    label: 'skybridge', edgeX: HALF_WIDTH, side: 1,
    plan: fixture({ kind: 'skybridge', from: [0, ROAD_Y, -48], to: [0, ROAD_Y, 48], halfWidth: HALF_WIDTH, thickness: 0.6, pylons: 0 }),
  },
  { label: 'deck perimeter', plan: fixture(RING), edgeX: RING.radius * ringFace, side: 1 },
  { label: 'atrium rim', plan: fixture(RING), edgeX: RING.innerRadius * ringFace, side: -1 },
]

function projectedExtents(vehicle: Vehicle, side: number): { hull: number; tread: number } {
  const q = vehicle.body.rotation()
  const rotation = new THREE.Quaternion(q.x, q.y, q.z, q.w)
  const lateral = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(rotation).x * side
  let hull = 0, tread = 0
  for (let i = 0; i < vehicle.body.numColliders(); i++) {
    const collider = vehicle.body.collider(i)
    const box = localBox(collider), t = collider.translationWrtParent()
    if (collider.isSensor() || !box || !t) continue
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      hull = Math.max(hull, lateral(t.x + box.c.x + sx * box.h.x, 0, t.z + box.c.z + sz * box.h.z))
    }
  }
  for (const w of vehicle.getWaterWheels()) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      tread = Math.max(tread, lateral(w.x + sx * w.width * 0.5, w.y, w.z + sz * (w.length ?? w.radius) * 0.5))
    }
  }
  return { hull, tread }
}

function wheelClearance(v: Vehicle, world: RAPIER.World): number[] {
  const p = v.body.translation(), q = v.body.rotation()
  const rotation = new THREE.Quaternion(q.x, q.y, q.z, q.w)
  return v.getWaterWheels().map(w => {
    const hub = new THREE.Vector3(w.x, w.y, w.z).applyQuaternion(rotation).add(p)
    return hub.y - w.radius - groundHeight(world, hub.x, hub.z)
  })
}

function touchingGuard(world: RAPIER.World, v: Vehicle, guard: RAPIER.Collider): boolean {
  let touching = false
  for (let i = 0; i < v.body.numColliders(); i++) {
    world.contactPair(v.body.collider(i), guard, manifold => {
      touching ||= manifold.numSolverContacts() > 0
    })
  }
  return touching
}

describe.each(brushScenes)('shallow $label brush', scene => {
  it.each(VEHICLES)('%s config %i (%s) stays supported in both directions', (kind, cfg, name) => {
    const built = buildSpaceBaseGeometry(scene.plan)
    for (const direction of [-1, 1]) {
      const h = harness(9.81, true)
      const input = new Input(new EventTarget() as unknown as Window)
      const game = h.game as unknown as { input: Input; time: number }
      game.input = input
      game.time = 0
      attachSpaceBaseCollider(h.world, built)
      h.world.step()
      try {
        const guard = h.world.castRay(new RAPIER.Ray(
          { x: scene.edgeX - scene.side * 2, y: ROAD_Y + 0.8, z: 0 }, { x: scene.side, y: 0, z: 0 },
        ), 4, true)?.collider
        expect(guard, scene.label).toBeDefined()
        if (!guard) continue
        const start = new THREE.Vector3(scene.edgeX - scene.side * 5, ROAD_Y + 1.6, -direction * 12)
        const v = createVehicle(h.game, h.terrain, kind, start, 0, cfg, false)
        v.isLocal = true
        const orientation = v.body.rotation()
        const f = new THREE.Vector3(0, 0, -1)
          .applyQuaternion(new THREE.Quaternion(orientation.x, orientation.y, orientation.z, orientation.w))
        const lateralSpeed = 1.35 * scene.side
        const yaw = Math.atan2(lateralSpeed, direction * PACE) - Math.atan2(f.x, f.z)
        v.teleport(start, yaw)
        const { hull, tread } = projectedExtents(v, scene.side)
        start.x = scene.edgeX - scene.side * (Math.max(hull, tread) + 0.72)
        start.y = groundHeight(h.world, start.x, start.z) + 1.6
        v.teleport(start, yaw)
        h.step(v, 65)
        const initial = v.body.translation()
        const bodyRest = initial.y - groundHeight(h.world, initial.x, initial.z)
        const wheelRest = wheelClearance(v, h.world)
        expect(groundHeight(h.world, initial.x, initial.z)).toBeGreaterThan(ROAD_Y - 0.1)
        expect(wheelRest.every(height => Number.isFinite(height) && height < 0.35)).toBe(true)
        expect(touchingGuard(h.world, v, guard)).toBe(false)

        // Seed a single glancing approach velocity at a supported pose. Let the live vehicle
        // suspension and Rapier solve every following step, with no velocity or pose correction.
        v.body.setLinvel({ x: lateralSpeed, y: 0, z: direction * PACE }, true)
        let contact = -1
        let contactSpeed = PACE, outgoingSpeed = PACE
        let rise = 0, wheelRise = 0, maxAcross = -Infinity
        const entrySpeed = PACE
        for (let step = 0; step < 105; step++) {
          input.state.y = v.body.linvel().z * direction < entrySpeed ? 0.35 : 0
          h.step(v)
          game.time += FIXED_DT
          if (contact === -1 && touchingGuard(h.world, v, guard)) {
            contact = step
            contactSpeed = v.body.linvel().z * direction
          }
          if (contact < 0) continue
          if (step === contact + 8) outgoingSpeed = v.body.linvel().z * direction
          const p = v.body.translation()
          maxAcross = Math.max(maxAcross, (p.x - scene.edgeX) * scene.side)
          rise = Math.max(rise, p.y - groundHeight(h.world, p.x, p.z) - bodyRest)
          const wheels = wheelClearance(v, h.world)
          wheels.forEach((height, index) => { wheelRise = Math.max(wheelRise, height - wheelRest[index]) })
          if (step >= contact + 18) break
        }

        const detail = `${name} direction ${direction}, contact ${contact}, body rise ${rise.toFixed(2)} m, ` +
          `tread rise ${wheelRise.toFixed(2)} m, along guard ${contactSpeed.toFixed(2)} to ${outgoingSpeed.toFixed(2)} m/s`
        if (process.env.BASE_TRACE) console.info(`${scene.label} ${detail}`)
        expect(contact, detail).toBeGreaterThanOrEqual(0)
        expect(contact, detail).toBeLessThan(86)
        expect(maxAcross, detail).toBeLessThan(0)
        const wheelRadius = Math.min(...v.getWaterWheels().map(w => w.radius))
        const kickHeight = Math.min(0.65, wheelRadius)
        expect(rise, detail).toBeLessThan(kickHeight)
        expect(wheelRise, detail).toBeLessThan(kickHeight)
        expect(outgoingSpeed, detail).toBeGreaterThan(entrySpeed * 0.5)
      } finally {
        h.world.free()
      }
    }
  })
})
