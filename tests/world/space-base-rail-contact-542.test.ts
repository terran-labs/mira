import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, GROUP_VEHICLE, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle } from '../../src/vehicles'
import { reyRunSpeed } from '../../src/vehicles/rey/params'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { featured } from '../../src/world/architecture/featuredBase'
import { BASE_ARCHETYPE_IDS } from '../../src/world/architecture/grammar'
import type { ArchPrimitive, DeckSpec, DomeSpec, OverpassSpec, RampSpec, RoomSpec, SpaceBasePlan, SpireSpec } from '../../src/world/architecture/grammar'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, removeSpaceBaseCollider } from '../../src/world/architecture/meshBuilder'
import { guardChains } from '../../src/world/architecture/guardChains'
import { RouteGuards } from '../../src/world/architecture/routeJoins'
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
  it('keeps a visible handrail at collider height across a welded seam and leaves a sightline below', () => {
    const plan = fixture({ ...RAMP, points: [[0, ROAD_Y, -14], [0, ROAD_Y, 0], [0, ROAD_Y, 16]] })
    const { world } = harness(9.81, false)
    const built = buildSpaceBaseGeometry(plan)
    attachSpaceBaseCollider(world, built)
    world.step()
    const meshHit = (ray: THREE.Ray, geometry: typeof built) => {
      let distance = Infinity
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3()
      for (const role of ['trim', 'shell', 'glow'] as const) {
        const { positions, indices } = geometry.meshes[role]
        for (let i = 0; i < indices.length; i += 3) {
          a.fromArray(positions, 3 * indices[i])
          b.fromArray(positions, 3 * indices[i + 1])
          c.fromArray(positions, 3 * indices[i + 2])
          if (ray.intersectTriangle(a, b, c, false, hit)) distance = Math.min(distance, ray.origin.distanceTo(hit))
        }
      }
      return distance
    }
    try {
      for (const geometry of [buildSpaceBaseGeometry(plan, 0), built]) {
        for (const z of [-0.2, 0, 0.2]) {
          const at = new THREE.Vector3(HALF_WIDTH, ROAD_Y + 3, z)
          const top = world.castRay(new RAPIER.Ray(at, down), 2, true)
          expect(top).not.toBeNull()
          if (top) expect(meshHit(new THREE.Ray(at, new THREE.Vector3(0, -1, 0)), geometry)).toBeCloseTo(top.timeOfImpact, 3)
          const eye = new THREE.Vector3(HALF_WIDTH - 1, ROAD_Y + 1, z)
          expect(meshHit(new THREE.Ray(eye, new THREE.Vector3(1, 0, 0)), geometry)).toBeGreaterThan(2)
          expect(world.castRay(new RAPIER.Ray(eye, { x: 1, y: 0, z: 0 }), 2, true)).not.toBeNull()
        }
      }
    } finally {
      world.free()
    }
  })

  it('guards both sides of a level bend before the climb and keeps the entry open', () => {
    const plan = fixture({
      ...RAMP, halfWidth: 4, terrainSeated: true,
      points: [[0, 0.15, -32], [0, 0.15, -20], [0, 0.15, -8], [6, 0.15, 0], [16, 0.15, 2], [28, 3, 2]],
    })
    const { world } = harness(9.81, false)
    try {
      attachSpaceBaseCollider(world, buildSpaceBaseGeometry(plan, 1, true, () => 0))
      world.step()
      const bend = { x: 3, y: 1, z: -4 }
      for (const side of [-1, 1]) {
        const across = new RAPIER.Ray(bend, { x: 0.8 * side, y: 0, z: -0.6 * side })
        expect(world.castRay(across, 6, true)).not.toBeNull()
      }
      const entry = new RAPIER.Ray({ x: 0, y: 1, z: -36 }, { x: 0, y: 0, z: 1 })
      expect(world.castRay(entry, 26, true)).toBeNull()
    } finally {
      world.free()
    }
  })

  it.each([0, 1] as const)('joins both rails of each Geodesic ramp to the ring at LOD %i', lod => {
    // A ramp running underneath the ring left two rail caps poking through the lane.
    // Count actual connections in the chains used for the visible and solid rails.
    const exposed = vi.spyOn(RouteGuards.prototype, 'exposedEdges')
    try {
      buildSpaceBaseGeometry(PLAN, lod, lod === 1, () => 0)
      const connections: number[] = []
      for (const edges of exposed.mock.results) {
        if (edges.type !== 'return') continue
        for (const chain of guardChains(edges.value)) {
          const closed = chain.points[0] === chain.points.at(-1)
          for (let i = closed ? 0 : 1; i < chain.edges.length; i++) {
            const a = chain.edges.at(i - 1)!.owner, b = chain.edges[i].owner
            if (a === b) continue
            if (PLAN.primitives[a].kind === 'overpass') connections.push(b)
            if (PLAN.primitives[b].kind === 'overpass') connections.push(a)
          }
        }
      }
      PLAN.primitives.forEach((road, i) => {
        if (road.kind === 'ramp') expect(connections.filter(id => id === i), 'ramp ' + i).toHaveLength(2)
      })
    } finally {
      exposed.mockRestore()
    }
  })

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

  it('opens a marked plaza rail for a road still coming down to it, and only there', () => {
    // The Arrival Court and Oasis loops crossed their plaza's rim 0.7 m above its deck, beyond the
    // level join above, and met the plaza's own rail across the lane.
    const lane = 5, rim = 20
    const plaza: DeckSpec = { kind: 'deck', x: 0, y: ROAD_Y, z: 0, radius: rim, sides: 40, thickness: 0.6, guardRails: true }
    // An overpass, as theirs are: a ramp is fitted to its deck and is already level at the rim.
    const road: OverpassSpec = {
      kind: 'overpass', halfWidth: lane, thickness: 0.6, underClearance: 6, guardRails: true,
      points: [[0, ROAD_Y + 4.8, -44], [0, ROAD_Y + 0.8, -rim], [0, ROAD_Y, -12], [0, ROAD_Y, 0]],
    }
    const railAcross = (deck: DeckSpec, x: number) => {
      const { world } = harness(9.81, false)
      try {
        const surface = attachSpaceBaseCollider(world, buildSpaceBaseGeometry(fixture(deck, road)))
        world.step()
        return world.castRay(new RAPIER.Ray({ x, y: ROAD_Y + 1.5, z: -rim - 3 }, { x: 0, y: 0, z: 1 }),
          6, true, undefined, groups(GROUP_VEHICLE, GROUP_ALL), surface) !== null
      } finally {
        world.free()
      }
    }
    const marked: DeckSpec = { ...plaza, railGaps: [{ x: 0, z: -rim, radius: lane + 2.5 }] }
    for (const x of [-lane + 0.6, 0, lane - 0.6]) expect(railAcross(marked, x), `lane x=${x}`).toBe(false)
    // Inside the mark but beside the road the drop is still there, and so is the rail.
    for (const x of [-lane - 1, lane + 1]) expect(railAcross(marked, x), `beside x=${x}`).toBe(true)
    // An unmarked road that close is only passing over: the plaza keeps its rail.
    expect(railAcross(plaza, 0), 'unmarked').toBe(true)
  })

  // The bug this catches: a 7 m truck across a 5.4 m lane, nose on the glass and tail on the rail, that neither reverse nor steering moves (#1172).
  it('leaves a truck room to turn between every glasshouse and the rail of its deck', () => {
    const designs = [...new Set(Object.values(featured)), ...BASE_ARCHETYPE_IDS], tight: string[] = []
    let asked = 0
    for (const design of designs) for (const seed of [1, 7, 42, 101, 207, 1337]) {
      const plan = design === 'arrival-court' ? buildArrivalCourtPlan(0, seed, () => 0) : generateWorldSpaceBase(design, 1, seed)
      const decks = plan.primitives.filter((p): p is DeckSpec => p.kind === 'deck' && !!p.guardRails && !p.innerRadius)
      for (const dome of plan.primitives) if (dome.kind === 'dome') {
        const deck = decks.find(d => Math.hypot(d.x - dome.x, d.z - dome.z) < 1 && Math.abs(d.y - dome.y) < 1)
        if (!deck) continue
        asked++
        // Nothing stuck in the 6.6 m that Alpine's larger deck leaves (#1115).
        if (deck.radius - dome.radius < 6.5) tight.push(`${design}, seed ${seed}: ${(deck.radius - dome.radius).toFixed(1)} m`)
      }
    }
    expect(asked, 'glasshouses on railed decks').toBeGreaterThan(60)
    expect(tight).toEqual([])
  })

  it('lets a truck that rammed the rail round either Alpine glasshouse drive out of the lane', () => {
    // #1115: it slid round until it stood across the lane between glass and rail, and rocking it moved it 0.3 m.
    const plan = buildArrivalCourtPlan(0, 7, () => 0), built = buildSpaceBaseGeometry(plan, 1, true, () => 0)
    const decks = plan.primitives.filter((p): p is DeckSpec => p.kind === 'deck'), held: string[] = []
    const glasshouses = plan.primitives.filter((p): p is DomeSpec => p.kind === 'dome')
    expect(glasshouses).toHaveLength(2)
    for (const dome of glasshouses) for (let k = 0; k < 8; k++) for (const way of [1, -1]) {
      for (const [kind, config, name] of [['omega', 0, 'Omega'], ['cyber', 3, 'Leviathan']] as const) {
        const deck = decks.find(d => Math.hypot(d.x - dome.x, d.z - dome.z) < 1)!, a = k * Math.PI / 4
        const mid = (deck.radius + dome.radius) / 2, out = [Math.sin(a), Math.cos(a)], along = [out[1] * way, -out[0] * way]
        const lean = 40 * Math.PI / 180, x = along[0] * Math.cos(lean) + out[0] * Math.sin(lean), z = along[1] * Math.cos(lean) + out[1] * Math.sin(lean)
        const h = harness(9.81, true), input = new Input(new EventTarget() as unknown as Window)
        const game = h.game as unknown as { input: Input; time: number }
        game.input = input; game.time = 0
        attachSpaceBaseCollider(h.world, built)
        h.world.step()
        try {
          const at = new THREE.Vector3(deck.x + out[0] * mid, deck.y + 1.4, deck.z + out[1] * mid)
          const v = createVehicle(h.game, h.terrain, kind, at, 0, config, false)
          v.isLocal = true
          v.teleport(at, Math.atan2(-x, -z))
          h.step(v, 40)
          const drive = (throttle: number, steer: number, seconds: number) => {
            input.state.y = throttle; input.state.x = steer
            for (let i = 0; i < seconds / FIXED_DT; i++) { h.step(v); game.time += FIXED_DT }
          }
          drive(1, 0, 4)
          const from = { ...v.body.translation() }
          let far = 0
          // Back, then ahead and back with the wheels turned each way, as a player rocks a car loose.
          for (const [throttle, steer] of [[-1, 0], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
            for (let i = 0; i < 20 && far < 4; i++) {
              drive(throttle, steer, 0.1)
              const p = v.body.translation()
              far = Math.max(far, Math.hypot(p.x - from.x, p.z - from.z))
            }
          }
          if (far < 4) held.push(`${name} at ${k * 45} degrees, way ${way}, radius ${dome.radius}: ${far.toFixed(1)} m`)
        } finally {
          h.world.free()
        }
      }
    }
    expect(held, held.join('\n')).toEqual([])
  })

  it('stands a tower at the rail that is solid right through', () => {
    // #1115: it was a hollow shell. A truck sliding along the rail got a corner inside, was pushed from both faces at once and stayed.
    const at = { x: HALF_WIDTH, z: 20 }
    const tower: SpireSpec = { kind: 'spire', ...at, y: ROAD_Y, baseRadius: 1.9, height: 26, fins: 3, haloRings: 0 }
    const { world } = harness(9.81, false)
    try {
      attachSpaceBaseCollider(world, buildSpaceBaseGeometry(fixture(RAMP, tower)))
      world.step()
      const corner = new RAPIER.Ball(0.2)
      for (const up of [0.7, 1.5, 2.5]) {
        expect(world.intersectionWithShape({ ...at, y: ROAD_Y + up }, { x: 0, y: 0, z: 0, w: 1 }, corner), `${up} m up`).not.toBeNull()
      }
    } finally {
      world.free()
    }
  })

  it('stands every part of a base even when one piece is too flat to be solid', () => {
    // #1115: the physics refuses a solid with no volume, which would have left the whole base without its towers.
    const { collider } = buildSpaceBaseGeometry(fixture(RAMP)), n = collider.vertices.length / 3
    const at = { x: 60, z: 20 }, flat = [[at.x - 1, 0, at.z], [at.x + 1, 0, at.z], [at.x + 1, 4, at.z], [at.x - 1, 4, at.z]]
    const vertices = new Float32Array([...collider.vertices, ...flat.flat()])
    const indices = new Uint32Array([...collider.indices, n, n + 1, n + 2, n, n + 2, n + 3])
    const { world } = harness(9.81, false), others = world.colliders.len()
    try {
      const solids = [...collider.solids ?? [], [indices.length - 6, indices.length]] as const
      const surface = attachSpaceBaseCollider(world, { collider: { ...collider, vertices, indices, solids } } as unknown as Parameters<typeof attachSpaceBaseCollider>[1])
      world.step()
      expect(world.intersectionWithShape({ ...at, y: 2 }, { x: 0, y: 0, z: 0, w: 1 }, new RAPIER.Ball(0.2))).not.toBeNull()
      removeSpaceBaseCollider(world, surface)
      expect(world.colliders.len()).toBe(others)
    } finally {
      world.free()
    }
  })

  it('keeps the cut-back Pavilion roof approach open while retaining the guard beside it', () => {
    const roof: RoomSpec = {
      kind: 'room', x: 0, y: 1, z: 0, yaw: 0, halfWidth: 18, length: 56, ceilingHeight: 6,
      wallThickness: 0.4, portalHalfWidth: 6, portalHeight: 4, skylight: true,
    }
    const approach: RampSpec = {
      ...RAMP, halfWidth: 5,
      points: [[45, ROAD_Y - 2, 0], [30, ROAD_Y - 1, 0], [21, ROAD_Y, 0], [12, ROAD_Y, 0]],
    }
    const { world } = harness(9.81, false)
    try {
      const ground = attachSpaceBaseCollider(world, buildSpaceBaseGeometry(fixture(roof, approach)))
      world.step()
      const crossMouth = (z: number) => world.castRay(new RAPIER.Ray(
        { x: 28, y: ROAD_Y + 0.8, z }, { x: -1, y: 0, z: 0 },
      ), 15, true, undefined, groups(GROUP_VEHICLE, GROUP_ALL), ground)
      for (const z of [-4, 0, 4]) expect(crossMouth(z), `shoulder z=${z}`).toBeNull()
      for (const z of [-8, 8]) expect(crossMouth(z), `adjacent guard z=${z}`).not.toBeNull()
      expect(groundHeight(world, 16, 0)).toBeCloseTo(ROAD_Y, 3)
      expect(groundHeight(world, 20, 0)).toBeCloseTo(ROAD_Y, 2)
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
  })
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

function chassisColliders(v: Vehicle): RAPIER.Collider[] {
  return Array.from({ length: v.body.numColliders() }, (_, i) => v.body.collider(i)).filter(c => !c.isSensor())
}

function groupsOverlap(a: number, b: number): boolean {
  const accepts = (member: number, filter: number) => ((member >>> 16) & (filter & 0xffff)) !== 0
  return accepts(a, b) && accepts(b, a)
}

const still = { x: 0, y: 0, z: 0 }

function secondsToGuard(shapes: readonly RAPIER.Collider[], guard: RAPIER.Collider, velocity: RAPIER.Vector): number {
  const limit = HALF_WIDTH / Math.abs(velocity.x)
  return Math.min(...shapes.map(shape => shape.castCollider(velocity, guard, still, 0, limit, true)?.time_of_impact ?? Infinity))
}

function supportedLaunch(v: Vehicle, world: RAPIER.World, position: THREE.Vector3, yaw: number): boolean {
  const wheels = v.getWaterWheels(), q = v.body.rotation()
  const rotation = new THREE.Quaternion(q.x, q.y, q.z, q.w)
  if (!wheels.length) {
    // Repulsors have no tires. Keep the whole physical hull over the roadway at launch.
    return chassisColliders(v).every(shape => {
      const box = localBox(shape), offset = shape.translationWrtParent(), local = shape.rotationWrtParent()
      if (!box || !offset || !local) return false
      const shapeRotation = new THREE.Quaternion(local.x, local.y, local.z, local.w)
      for (const side of [-1, 1]) for (const end of [-1, 1]) {
        const at = new THREE.Vector3(box.c.x + side * box.h.x, box.c.y, box.c.z + end * box.h.z)
          .applyQuaternion(shapeRotation).add(offset).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(position)
        if (groundHeight(world, at.x, at.z) < ROAD_Y - 0.1) return false
      }
      return true
    })
  }
  return wheels.every(w => {
    for (const side of [-1, 1]) for (const end of [-1, 1]) {
      const at = new THREE.Vector3(w.x + side * w.width * 0.5, w.y, w.z + end * (w.length ?? w.radius) * 0.5)
        .applyQuaternion(rotation).add(position)
      const ground = groundHeight(world, at.x, at.z)
      if (ground < ROAD_Y - 0.1 || at.y - w.radius - ground > w.radius * 0.5) return false
    }
    return true
  })
}

function wheelClearance(v: Vehicle, world: RAPIER.World): number[] {
  const p = v.body.translation(), q = v.body.rotation()
  const rotation = new THREE.Quaternion(q.x, q.y, q.z, q.w)
  return v.getWaterWheels().map(w => {
    const hub = new THREE.Vector3(w.x, w.y, w.z).applyQuaternion(rotation).add(p)
    return hub.y - w.radius - groundHeight(world, hub.x, hub.z)
  })
}

function touchingGuard(world: RAPIER.World, shapes: readonly RAPIER.Collider[], guard: RAPIER.Collider): boolean {
  let touching = false
  for (const shape of shapes) {
    world.contactPair(shape, guard, manifold => {
      // As in MiraBuggy.selfRight, the solver count can be zero for a trimesh.
      // Keep the distance gate so predicted contacts alone cannot pass.
      for (let i = 0; i < manifold.numContacts(); i++) {
        if (manifold.contactDist(i) <= 0.002) touching = true
      }
    })
  }
  return touching
}

const BRUSHES = VEHICLES.flatMap(([kind, config, name]) => [-1, 1].map(direction =>
  ({ kind, config, name, direction })))

describe.each(brushScenes)('shallow $label brush', scene => {
  it.each(BRUSHES)('$name stays supported toward $direction', ({ kind, config, name, direction }) => {
    const built = buildSpaceBaseGeometry(scene.plan)
    const h = harness(9.81, true)
    const input = new Input(new EventTarget() as unknown as Window)
    const game = h.game as unknown as { input: Input; time: number }
    game.input = input
    game.time = 0
    const surface = attachSpaceBaseCollider(h.world, built)
    h.world.step()
    try {
      const guard = h.world.castRay(new RAPIER.Ray(
        { x: scene.edgeX - scene.side * 2, y: ROAD_Y + 0.8, z: 0 }, { x: scene.side, y: 0, z: 0 },
      ), 4, true, undefined, groups(GROUP_VEHICLE, GROUP_ALL), surface)?.collider
      expect(guard, scene.label).toBeDefined()
      if (!guard) return
      expect(guard.handle).not.toBe(surface.handle)
      expect(groupsOverlap(guard.collisionGroups(), groundGroups)).toBe(false)

      const origin = new THREE.Vector3(scene.edgeX - scene.side * HALF_WIDTH, ROAD_Y, -direction * 12)
      origin.y = groundHeight(h.world, origin.x, origin.z) + 1.6
      const v = createVehicle(h.game, h.terrain, kind, origin, 0, config, false)
      v.isLocal = true
      const velocity = { x: 1.75 * scene.side, y: 0, z: direction * PACE }
      const yaw = Math.atan2(-velocity.x, -velocity.z)
      v.teleport(origin, yaw)
      h.step(v, 65)

      const shapes = chassisColliders(v)
      expect(shapes.length).toBeGreaterThan(0)
      expect(shapes.every(shape => groupsOverlap(shape.collisionGroups(), guard.collisionGroups())
        && groupsOverlap(shape.solverGroups(), guard.solverGroups()))).toBe(true)

      // Position the whole, settled chassis a few physics ticks before the first real
      // shape hit. A one-shot sideways velocity from farther inboard can be erased by tire
      // side grip before a brush happens. The sweep sets the starting pose, never the result.
      const sweep = secondsToGuard(shapes, guard, velocity)
      expect(sweep, `${name} geometric approach toward ${direction}`).toBeGreaterThan(3 * FIXED_DT)
      expect(Number.isFinite(sweep), `${name} chassis can physically reach the selected guard`).toBe(true)
      const pose = v.body.translation(), q = v.body.rotation()
      const originalGround = groundHeight(h.world, pose.x, pose.z)
      const launch = [3, 5, 7, 9].map(ticks => {
        const lead = sweep - ticks * FIXED_DT
        const x = pose.x + velocity.x * lead, z = pose.z + velocity.z * lead
        const height = groundHeight(h.world, x, z)
        return new THREE.Vector3(x, pose.y + height - originalGround, z)
      }).find(at => Number.isFinite(at.y) && supportedLaunch(v, h.world, at, yaw))
      expect(launch, `${name} starts with its entire support footprint over the road`).toBeDefined()
      if (!launch) return
      const height = groundHeight(h.world, launch.x, launch.z)
      expect(height).toBeGreaterThan(ROAD_Y - 0.1)
      v.snapPose(launch, new THREE.Quaternion(q.x, q.y, q.z, q.w))
      h.world.propagateModifiedBodyPositionsToColliders()
      const checkedLead = secondsToGuard(shapes, guard, velocity)
      expect(checkedLead, `${name} starts off the guard`).toBeGreaterThan(0)
      expect(checkedLead, `${name} starts within a brief glancing approach`).toBeLessThan(12 * FIXED_DT)
      expect(touchingGuard(h.world, shapes, guard)).toBe(false)
      const bodyRest = launch.y - height
      const wheelRest = wheelClearance(v, h.world)
      v.body.setLinvel(velocity, true)

      let contact = -1, contactSpeed = NaN, outgoingSpeed = NaN
      let rise = 0, wheelRise = 0, maxAcross = -Infinity
      let furthestApproach = -Infinity
      // The approach is faster than a walk. Match the launch speed with a partial
      // sprint so Rey neither brakes before the guard nor accelerates through it.
      if (kind === 'rey') input.state.sprint = true
      const forwardInput = kind === 'rey' ? Math.min(1, Math.hypot(velocity.x, velocity.z) / reyRunSpeed.value) : 0.35
      for (let step = 0; step < 55; step++) {
        input.state.y = v.body.linvel().z * direction < PACE ? forwardInput : 0
        h.step(v)
        game.time += FIXED_DT
        const p = v.body.translation()
        furthestApproach = Math.max(furthestApproach, (p.x - launch.x) * scene.side)
        if (contact === -1 && touchingGuard(h.world, shapes, guard)) {
          contact = step
          contactSpeed = v.body.linvel().z * direction
        }
        if (contact < 0) continue
        if (step === contact + 8) outgoingSpeed = v.body.linvel().z * direction
        maxAcross = Math.max(maxAcross, (p.x - scene.edgeX) * scene.side)
        rise = Math.max(rise, p.y - groundHeight(h.world, p.x, p.z) - bodyRest)
        wheelClearance(v, h.world).forEach((clearance, i) => {
          wheelRise = Math.max(wheelRise, clearance - wheelRest[i])
        })
        if (step >= contact + 18) break
      }

      const detail = contact < 0
        ? `${name} direction ${direction}, no guard contact, approach ${furthestApproach.toFixed(2)} m after a ${checkedLead.toFixed(3)} s shape cast`
        : `${name} direction ${direction}, contact ${contact}, body rise ${rise.toFixed(2)} m, ` +
          `tread rise ${wheelRise.toFixed(2)} m, along guard ${contactSpeed.toFixed(2)} to ${outgoingSpeed.toFixed(2)} m/s`
      if (process.env.BASE_TRACE) console.info(`${scene.label} ${detail}`)
      expect(contact, detail).toBeGreaterThanOrEqual(0)
      expect(contact, detail).toBeLessThan(36)
      expect(maxAcross, detail).toBeLessThan(0)
      const wheelRadius = Math.min(...v.getWaterWheels().map(w => w.radius))
      const kickHeight = Math.min(0.65, wheelRadius)
      expect(rise, detail).toBeLessThan(kickHeight)
      expect(wheelRise, detail).toBeLessThan(kickHeight)
      expect(outgoingSpeed, detail).toBeGreaterThan(PACE * 0.5)
    } finally {
      h.world.free()
    }
  })
})
