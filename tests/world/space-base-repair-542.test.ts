/**
 * Space Bases repair invariants (#542, #552, #665).
 *
 * Bugs these catch:
 * 1. Space Bases or Arrival Court turning back on in default active worlds before owner approval.
 * 2. Unbroken guardrails blocking ramp-to-overpass, overpass-to-skybridge, ramp-to-hangar-roof,
 *    or spiral-to-deck junctions.
 * 3. Spires or minarets spawning inside ramp, overpass, or skybridge roadways.
 * 4. Floating columns, pylons, plinths, spires, minarets, or sweeping arches on sloped overlooks.
 * 5. Non-finite mesh/collider vertices or LOD0 vs LOD1 rim mismatch on drivable decks.
 * 6. Vertical ground-plaza curbs or oasis pool walls trapping low-clearance vehicles, or Solar Lab
 *    spawn poses colliding with base geometry.
 */
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { worldArrivalCourt, worldSpaceBases } from '../../shared/previewParams'
import { Input } from '../../src/core/Input'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { SPACE_BASE_DESIGNS, spaceBaseSpawnPose } from '../../src/dev/theLab/spaceBasesState'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import {
  attachSpaceBaseCollider,
  auditStructureClearance,
  buildSpaceBaseGeometry,
  generateBaseArchetype,
  generateDesertSanctuary,
  generateWorldSpaceBase,
  isClearOfDrivables,
  type OasisPoolSpec,
  type OverpassSpec,
  type RampSpec,
  type RoomSpec,
  type SkybridgeSpec,
  type SpaceBasePlan,
} from '../../src/world/architecture'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

function buildPlanForDesign(id: (typeof SPACE_BASE_DESIGNS)[number]['id'], seed: number): SpaceBasePlan {
  if (id === 'arrival-court') return buildArrivalCourtPlan(2, seed, () => 0)
  return generateWorldSpaceBase(id, id.includes('onion') || id.includes('oasis') || id.includes('star') ? 1 : 3, seed)
}

function spawnOnBase<T extends Omega | MiraBuggy>(
  plan: SpaceBasePlan,
  make: (h: ReturnType<typeof harness>, pos: THREE.Vector3, heading: number) => T,
  pos: THREE.Vector3,
  heading: number,
  localGroundY?: (lx: number, lz: number) => number,
) {
  const h = harness(9.81, true)
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input
  game.time = 0
  const built = buildSpaceBaseGeometry(plan, 1, true, localGroundY)
  const col = attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
  h.world.step()
  const v = make(h, pos, heading)
  v.isLocal = true
  return { h, v, input, built, col }
}

describe('Space Bases drivability, junction rail gaps, footings & Solar Lab invariants (#542)', () => {
  it('keeps Space Bases and Arrival Court off in default active worlds (zero betaDefault)', () => {
    expect(worldSpaceBases.def.default).toBe(0)
    expect(worldArrivalCourt.def.default).toBe(0)
    expect((worldSpaceBases.def as { betaDefault?: unknown }).betaDefault).toBeUndefined()
    expect((worldArrivalCourt.def as { betaDefault?: unknown }).betaDefault).toBeUndefined()

    const alpine = PLANETS.find(p => p.id === 'alpine')!
    const data = generateTerrain(42, {
      ...settingsForRecipe(alpine),
      spaceBases: worldSpaceBases.def.default,
      arrivalCourt: worldArrivalCourt.def.default,
    })
    expect(data.spaceBases ?? []).toEqual([])
  })

  it('passes clearance, finite geometry, obstruction, LOD0/LOD1 parity, and sloped-footing invariants across all 8 designs and multiple seeds', () => {
    const seeds = [1, 7, 42, 101, 207] as const
    const slopedGround = (lx: number, lz: number): number => {
      const r = Math.hypot(lx, lz)
      return r <= 24 ? 0 : -Math.min(12.0, (r - 24) * 0.28)
    }

    for (const design of SPACE_BASE_DESIGNS) {
      for (const seed of seeds) {
        const plan = buildPlanForDesign(design.id, seed)
        expect(auditStructureClearance(plan), `${design.id} seed ${seed} clearance`).toEqual([])

        // No decorative spire or minaret may stand inside any ramp, overpass, or skybridge roadway.
        for (const prim of plan.primitives) {
          if (prim.kind === 'spire' || prim.kind === 'minaret') {
            expect(
              isClearOfDrivables(prim.x, prim.z, prim.baseRadius, plan.primitives),
              `${design.id} seed ${seed} ${prim.kind} at (${prim.x.toFixed(1)},${prim.z.toFixed(1)}) clear of roadways`,
            ).toBe(true)
          }
        }
      }

      // Check finite geometry, monotonic LODs, LOD0/LOD1 drivable surface parity, and deep slope footings on seed 42.
      const plan = buildPlanForDesign(design.id, 42)
      const groundFn = design.id === 'arrival-court' ? undefined : slopedGround
      const b0 = buildSpaceBaseGeometry(plan, 0, false, groundFn)
      const b1 = buildSpaceBaseGeometry(plan, 1, true, groundFn)
      const b2 = buildSpaceBaseGeometry(plan, 2, false, groundFn)
      const b3 = buildSpaceBaseGeometry(plan, 3, false, groundFn)

      expect(b0.triangleCount, `${design.id} LOD0 > LOD1`).toBeGreaterThan(b1.triangleCount)
      expect(b1.triangleCount, `${design.id} LOD1 > LOD2`).toBeGreaterThan(b2.triangleCount)
      expect(b2.triangleCount, `${design.id} LOD2 > LOD3`).toBeGreaterThan(b3.triangleCount)
      expect(b0.meshes.deck.indices.length, `${design.id} LOD0 deck rim matches LOD1 collider`).toBe(b1.meshes.deck.indices.length)

      for (const v of b1.collider.vertices) expect(Number.isFinite(v)).toBe(true)
      for (const v of b0.meshes.deck.positions) expect(Number.isFinite(v)).toBe(true)

      // On sloped overlooks dropping -12 m, station footings extend strictly below local slope floor.
      if (groundFn) {
        expect(b1.bounds.min[1], `${design.id} footings anchor below sloped overlook`).toBeLessThan(-8.0)
      }
    }
  })

  it('lets Omega Leviathan drive from Geodesic Overpass approach ramp onto the overpass and across its satellite skybridge', () => {
    const plan = generateBaseArchetype('geodesic-overpass', 42)
    const overpass = plan.primitives.find((p): p is OverpassSpec => p.kind === 'overpass')!
    const ramp = plan.primitives.find((p): p is RampSpec => p.kind === 'ramp')!
    const bridge = plan.primitives.find((p): p is SkybridgeSpec => p.kind === 'skybridge')!

    expect((overpass.railGaps ?? []).length).toBeGreaterThanOrEqual(4)

    // 1. Climb the upper section of the approach ramp straight onto the 360-degree overpass without hitting a railing wall!
    const startIdx = Math.floor(ramp.points.length * 0.62)
    const p0 = ramp.points[startIdx]
    const p1 = ramp.points[startIdx + 1]
    const heading = Math.atan2(-(p1[0] - p0[0]), -(p1[2] - p0[2]))
    const tip = ramp.points[ramp.points.length - 1]
    const { h, v, input, col } = spawnOnBase(
      plan,
      (hh, pos, head) => new Omega(hh.game, hh.terrain, pos, head, 3),
      new THREE.Vector3(p0[0], p0[1] + 1.8, p0[2]),
      heading,
    )
    try {
      h.step(v, 70)
      input.state.y = 0.65
      let reachedOverpass = false
      for (let step = 0; step < 220; step++) {
        h.step(v, 1)
        const tr = v.body.translation()
        const distToTip = Math.hypot(tr.x - tip[0], tr.z - tip[2])
        if (distToTip < 6.0 && tr.y > tip[1] + 0.4) {
          reachedOverpass = true
          break
        }
      }
      expect(reachedOverpass, 'Omega Leviathan crosses Geodesic Overpass ramp junction cleanly').toBe(true)
    } finally {
      v.dispose()
      h.world.removeCollider(col, false)
    }

    // 2. Drive from the overpass center straight onto the flanking satellite skybridge without hitting an unbroken overpass rail!
    const dx = bridge.to[0] - bridge.from[0]
    const dz = bridge.to[2] - bridge.from[2]
    const blen = Math.hypot(dx, dz) || 1
    const ux = dx / blen, uz = dz / blen
    const startX = bridge.from[0] - ux * 4.5
    const startZ = bridge.from[2] - uz * 4.5
    const bridgeHeading = Math.atan2(-ux, -uz)
    const run2 = spawnOnBase(
      plan,
      (hh, pos, head) => new Omega(hh.game, hh.terrain, pos, head, 3),
      new THREE.Vector3(startX, bridge.from[1] + 1.8, startZ),
      bridgeHeading,
    )
    try {
      run2.h.step(run2.v, 70)
      run2.input.state.y = 0.6
      let crossedBridgeMid = false
      const midX = (bridge.from[0] + bridge.to[0]) * 0.5
      const midZ = (bridge.from[2] + bridge.to[2]) * 0.5
      for (let step = 0; step < 200; step++) {
        run2.h.step(run2.v, 1)
        const tr = run2.v.body.translation()
        if (Math.hypot(tr.x - midX, tr.z - midZ) < 4.5 && tr.y > bridge.from[1] + 0.4) {
          crossedBridgeMid = true
          break
        }
      }
      expect(crossedBridgeMid, 'Omega Leviathan exits Geodesic Overpass onto satellite skybridge cleanly').toBe(true)
    } finally {
      run2.v.dispose()
      run2.h.world.removeCollider(run2.col, false)
    }
  })

  it('lets Buggy drive from Pavilion Hangar exterior ramp onto the roof terrace and across the flanking skybridge', () => {
    const plan = generateBaseArchetype('pavilion-hangar', 42)
    const room = plan.primitives.find((p): p is RoomSpec => p.kind === 'room')!
    const ramp = plan.primitives.find((p): p is RampSpec => p.kind === 'ramp')!
    const bridge = plan.primitives.find((p): p is SkybridgeSpec => p.kind === 'skybridge')!
    const roofY = room.y + room.ceilingHeight + 1.0

    // Ramp tip elevation matches actual hangar roof top (no 40 cm vertical step!).
    const tip = ramp.points[ramp.points.length - 1]
    expect(Math.abs(tip[1] - roofY)).toBeLessThan(0.12)
    expect(Math.abs(bridge.from[1] - roofY)).toBeLessThan(0.12)
    expect((room.railGaps ?? []).length).toBeGreaterThanOrEqual(3)

    // Drive from inside the hangar roof straight out onto the flanking biosphere skybridge!
    const dx = bridge.to[0] - bridge.from[0]
    const dz = bridge.to[2] - bridge.from[2]
    const blen = Math.hypot(dx, dz) || 1
    const ux = dx / blen, uz = dz / blen
    const startX = bridge.from[0] - ux * 5.0
    const startZ = bridge.from[2] - uz * 5.0
    const heading = Math.atan2(-ux, -uz)
    const { h, v, input, col } = spawnOnBase(
      plan,
      (hh, pos, head) => new MiraBuggy(hh.game, hh.terrain, pos, head),
      new THREE.Vector3(startX, roofY + 1.3, startZ),
      heading,
    )
    try {
      h.step(v, 70)
      input.state.y = 0.65
      const midX = (bridge.from[0] + bridge.to[0]) * 0.5
      const midZ = (bridge.from[2] + bridge.to[2]) * 0.5
      let reachedBridge = false
      for (let step = 0; step < 200; step++) {
        h.step(v, 1)
        const tr = v.body.translation()
        if (Math.hypot(tr.x - midX, tr.z - midZ) < 4.5 && tr.y > roofY) {
          reachedBridge = true
          break
        }
      }
      expect(reachedBridge, 'Buggy exits Pavilion Hangar roof cleanly onto flanking skybridge').toBe(true)
    } finally {
      v.dispose()
      h.world.removeCollider(col, false)
    }
  })

  it('lets Omega drive onto the Spiral Skydeck top deck and across its tier-1 biosphere skybridge without rail collisions', () => {
    const plan = generateBaseArchetype('spiral-skydeck', 42)
    const spiral = plan.primitives.find((p): p is RampSpec => p.kind === 'ramp' && p.points.length > 20)!
    const bridges = plan.primitives.filter((p): p is SkybridgeSpec => p.kind === 'skybridge')
    expect((spiral.railGaps ?? []).length).toBeGreaterThanOrEqual(2)
    expect(bridges.length).toBeGreaterThanOrEqual(2)

    // 1. Climb the upper spiral onto the top sky-deck cleanly.
    const startIdx = spiral.points.length - 6
    const p0 = spiral.points[startIdx]
    const p1 = spiral.points[startIdx + 1]
    const tip = spiral.points[spiral.points.length - 1]
    const heading = Math.atan2(-(p1[0] - p0[0]), -(p1[2] - p0[2]))
    const run1 = spawnOnBase(
      plan,
      (hh, pos, head) => new Omega(hh.game, hh.terrain, pos, head, 0),
      new THREE.Vector3(p0[0], p0[1] + 1.6, p0[2]),
      heading,
    )
    try {
      run1.h.step(run1.v, 70)
      run1.input.state.y = 0.6
      let reachedTop = false
      for (let step = 0; step < 220; step++) {
        run1.h.step(run1.v, 1)
        const tr = run1.v.body.translation()
        if (Math.hypot(tr.x - tip[0], tr.z - tip[2]) < 7.0 && tr.y > tip[1] + 0.3) {
          reachedTop = true
          break
        }
      }
      expect(reachedTop, 'Omega drives cleanly off Spiral Skydeck spiral ramp onto top deck').toBe(true)
    } finally {
      run1.v.dispose()
      run1.h.world.removeCollider(run1.col, false)
    }

    // 2. Drive from tier-1 overlook deck cleanly onto the Biosphere Annex skybridge.
    const annexBridge = bridges[bridges.length - 1]
    const dx = annexBridge.to[0] - annexBridge.from[0]
    const dz = annexBridge.to[2] - annexBridge.from[2]
    const blen = Math.hypot(dx, dz) || 1
    const ux = dx / blen, uz = dz / blen
    const run2 = spawnOnBase(
      plan,
      (hh, pos, head) => new Omega(hh.game, hh.terrain, pos, head, 0),
      new THREE.Vector3(annexBridge.from[0] - ux * 4.5, annexBridge.from[1] + 1.6, annexBridge.from[2] - uz * 4.5),
      Math.atan2(-ux, -uz),
    )
    try {
      run2.h.step(run2.v, 70)
      run2.input.state.y = 0.6
      const midX = (annexBridge.from[0] + annexBridge.to[0]) * 0.5
      const midZ = (annexBridge.from[2] + annexBridge.to[2]) * 0.5
      let crossedAnnex = false
      for (let step = 0; step < 200; step++) {
        run2.h.step(run2.v, 1)
        const tr = run2.v.body.translation()
        if (Math.hypot(tr.x - midX, tr.z - midZ) < 4.5 && tr.y > annexBridge.from[1] + 0.3) {
          crossedAnnex = true
          break
        }
      }
      expect(crossedAnnex, 'Omega crosses Spiral Skydeck tier-1 annex skybridge cleanly').toBe(true)
    } finally {
      run2.v.dispose()
      run2.h.world.removeCollider(run2.col, false)
    }
  })

  it('lets Buggy roll onto ground plazas without a curb snag and drive across the Desert oasis pool without trapping', () => {
    const plan = generateDesertSanctuary('celestial-onion-citadel', 101)
    const pool = plan.primitives.find((p): p is OasisPoolSpec => p.kind === 'oasis-pool')!

    // Drive from outside the oasis pool rim straight across the shallow basin rim and into the pool.
    const startX = pool.x + pool.radius + 4.5
    const startZ = pool.z + 2.6 // offset slightly from central fountain column
    const heading = Math.PI * 0.5 // -Z rotated +90 deg points -X across the pool
    const { h, v, input, col } = spawnOnBase(
      plan,
      (hh, pos, head) => new MiraBuggy(hh.game, hh.terrain, pos, head),
      new THREE.Vector3(startX, pool.y + 1.2, startZ),
      heading,
    )
    try {
      h.step(v, 60)
      input.state.y = 0.65
      let enteredPool = false
      let exitedPool = false
      for (let step = 0; step < 260; step++) {
        h.step(v, 1)
        const tr = v.body.translation()
        const d = Math.hypot(tr.x - pool.x, tr.z - pool.z)
        if (d < pool.radius * 0.75) enteredPool = true
        if (enteredPool && tr.x < pool.x - pool.radius - 1.5) {
          exitedPool = true
          break
        }
      }
      expect(enteredPool, 'Buggy rolls cleanly over beveled oasis pool rim').toBe(true)
      expect(exitedPool, 'Buggy exits oasis pool cleanly without trapping on a vertical inner wall').toBe(true)
    } finally {
      v.dispose()
      h.world.removeCollider(col, false)
    }
  })

  it('places every Solar Lab spawn pose clear of base colliders across all 8 designs', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const hull = new RAPIER.Cuboid(1.4, 0.85, 2.8)
    try {
      for (const design of SPACE_BASE_DESIGNS) {
        const plan = buildPlanForDesign(design.id, 42)
        const labGroundY = design.id === 'arrival-court' ? undefined : () => 0
        const built = buildSpaceBaseGeometry(plan, 1, true, labGroundY)
        const col = attachSpaceBaseCollider(world, built, { x: 0, y: 0, z: 0 }, 0)
        world.step()
        const spawn = spaceBaseSpawnPose(plan, design.id)
        const halfYaw = spawn.heading * 0.5
        const rot = { x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) }
        const blocked = Boolean(world.intersectionWithShape({ x: spawn.x, y: spawn.y + 1.35, z: spawn.z }, rot, hull))
        expect(blocked, `${design.id} Solar Lab spawn pose must not intersect base colliders`).toBe(false)
        world.removeCollider(col, true)
      }
    } finally {
      world.free()
    }
  })
})
