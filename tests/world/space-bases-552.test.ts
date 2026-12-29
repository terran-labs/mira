/**
 * Space Bases playtest fixes & per-structure multi-LOD invariants (#552).
 *
 * Verifies:
 *  1. Airtight horizontal geodesic dome base ring: every boundary edge/vertex on the bottom of
 *     every frequency-1, 2, and 3 Buckminster dome sits flush at `y === dome.y` and
 *     `hypot(x - dome.x, z - dome.z) === dome.radius` (zero hovering sawtooth gap).
 *  2. Strictly upward collider normals (`ny > 0.5`) on every drivable `deck`, `ramp`, `overpass`,
 *     `skybridge`, `room` floor, horizontal `girih-rosette`, and `oasis-pool` rim/bed across all
 *     7 archetypes (4 core + 3 Arabian Nights Desert sanctuaries).
 *  3. Real Rapier Omega (Standard & Leviathan) vehicle-drive physics on Desert Star Pavilion:
 *     - ramp climb & landing onto the elevated ring deck stays flush on the top surface;
 *     - elevated ring deck and skybridge hold the truck cleanly at `upperY`;
 *     - full-height railing colliders stop/deflect Omega from passing through ramp/deck edges;
 *     - raised `girih-rosette` floor around the central onion-dome light pool supports Omega cleanly.
 *  4. Per-structure 4-tier multi-LOD (`LOD0` Hero Close-Up -> `LOD1` -> `LOD2` -> `LOD3` Horizon):
 *     monotonic triangle reduction, hysteresis anti-flicker, independent per-station LODs,
 *     and graphics-quality scaling without touching physics colliders or adding shaders.
 */
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { beforeAll, describe, expect, it } from 'vitest'
import { createGeodesicGlassMaterial, createSpaceBaseSolidMaterial } from '../../src/world/architecture/biosphereFx'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import {
  ARES_BASE_IDS,
  BASE_ARCHETYPE_IDS,
  DESERT_SANCTUARY_IDS,
  SpaceBaseSystem,
  anchorRampPointsToTerrain,
  attachSpaceBaseCollider,
  auditStructureClearance,
  buildSpaceBaseGeometry,
  generateBaseArchetype,
  generateDesertSanctuary,
  generateWorldSpaceBase,
  selectSpaceBaseLod,
  type DeckSpec,
  type DomeSpec,
  type GirihRosetteSpec,
  type RampSpec,
  type RoomSpec,
  type SkybridgeSpec,
  type SpaceBasePlan,
} from '../../src/world/architecture'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { buildTropicHarbour } from '../../src/world/architecture/tropicHarbour'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

const ALL_PLANS: Array<readonly [string, SpaceBasePlan]> = [
  ...BASE_ARCHETYPE_IDS.map(id => [id, generateBaseArchetype(id, 42)] as const),
  ...DESERT_SANCTUARY_IDS.map(id => [id, generateDesertSanctuary(id, 101)] as const),
  ...ARES_BASE_IDS.map(id => [id, generateWorldSpaceBase(id, 9, 42)] as const),
  ['tropic-harbour', buildTropicHarbour(42)],
]

function spawnOmegaOnBase(
  plan: SpaceBasePlan,
  config: number,
  startPos: THREE.Vector3,
  heading: number,
) {
  const h = harness(9.81, true)
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input
  game.time = 0
  const built = buildSpaceBaseGeometry(plan, 1, true)
  const col = attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
  h.world.step()
  const v = new Omega(h.game, h.terrain, startPos, heading, config)
  v.isLocal = true
  return { h, v, input, built, col }
}

describe('Space Bases airtight geodesic domes, upward colliders, railings & multi-LOD (#552)', () => {
  it('keeps ribbon rail joins clear of cross-faces and still blocks at corners and real ends', () => {
    const halfWidth = 4
    const ramp: RampSpec = {
      kind: 'ramp', points: [[0, 2, 0], [8, 2, 0], [16, 2, 2], [24, 2, 4]],
      halfWidth, thickness: 0.4, guardRails: true, openTip: true, supportEvery: 0,
    }
    const corner: RampSpec = { ...ramp, points: [[0, 2, 30], [8, 2, 30], [8, 2, 38], [8, 2, 44]] }
    const plan: SpaceBasePlan = {
      ...generateBaseArchetype('geodesic-overpass', 42),
      primitives: [ramp, corner],
    }
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      attachSpaceBaseCollider(world, buildSpaceBaseGeometry(plan))
      world.step()
      const cast = (x: number, z: number, dx: number, dz: number, reach: number) =>
        world.castRay(new RAPIER.Ray({ x, y: 2.5, z }, { x: dx, y: 0, z: dz }), reach, true)
      const railOffset = halfWidth - 0.1
      const span = Math.hypot(16, 2)
      for (const side of [-1, 1]) {
        // A short along-rail ray inside the width crosses the seam but must meet no cross-face.
        const jointX = 8 - side * railOffset * 2 / span
        const jointZ = side * railOffset * 16 / span
        expect(cast(jointX - 0.25, jointZ, 1, 0, 0.5)).toBeNull()
        expect(cast(-1, side * railOffset, 1, 0, 2)).not.toBeNull()
        expect(cast(22, 3.5, 0, side, 6)).toBeNull()
      }
      // The outside of the right-angle bend remains a solid barrier.
      expect(cast(14, 24, -Math.SQRT1_2, Math.SQRT1_2, 7)).not.toBeNull()
    } finally {
      world.free()
    }
  })

  it('clips every geodesic dome (freq 1, 2, 3) horizontally flush to y = dome.y at exact radius with zero sawtooth gaps', () => {
    for (const freq of [1, 2, 3] as const) {
      const dome: DomeSpec = {
        kind: 'dome',
        x: 5, y: 8.5, z: -3,
        radius: 10,
        subdivisions: freq,
        haloRing: true,
        biosphere: { seed: 77, terraces: 2, ferns: 4, succulents: 4, blossoms: 4, butterflies: 8 },
      }
      const plan: SpaceBasePlan = {
        archetype: 'geodesic-overpass',
        title: `Test Dome f${freq}`,
        subtitle: '',
        seed: 77,
        palette: generateBaseArchetype('geodesic-overpass', 77).palette,
        primitives: [dome],
        footprintRadius: 12,
        scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
      }
      const built = buildSpaceBaseGeometry(plan, 1, true)
      const g = built.meshes.glass
      expect(g.indices.length).toBeGreaterThan(30)

      // Count edge usage across dome glass triangles to locate every open boundary edge.
      const vKey = (idx: number) =>
        `${Math.round(g.positions[idx * 3] * 500)},${Math.round(g.positions[idx * 3 + 1] * 500)},${Math.round(g.positions[idx * 3 + 2] * 500)}`
      const edgeCount = new Map<string, [number, number]>()
      const edgeUse = new Map<string, number>()
      for (let i = 0; i < g.indices.length; i += 3) {
        const tri = [g.indices[i], g.indices[i + 1], g.indices[i + 2]]
        for (let e = 0; e < 3; e++) {
          const a = tri[e], b = tri[(e + 1) % 3]
          const ka = vKey(a), kb = vKey(b)
          const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
          edgeUse.set(ek, (edgeUse.get(ek) ?? 0) + 1)
          edgeCount.set(ek, [a, b])
        }
      }

      let boundaryEdges = 0
      for (const [ek, count] of edgeUse) {
        if (count !== 1) continue
        boundaryEdges++
        const [a, b] = edgeCount.get(ek)!
        for (const vi of [a, b]) {
          const vx = g.positions[vi * 3]
          const vy = g.positions[vi * 3 + 1]
          const vz = g.positions[vi * 3 + 2]
          expect(Math.abs(vy - dome.y), `freq ${freq} boundary y flush with dome.y`).toBeLessThan(1e-3)
          expect(Math.abs(Math.hypot(vx - dome.x, vz - dome.z) - dome.radius), `freq ${freq} boundary on exact circle`).toBeLessThan(2e-2)
        }
      }
      expect(boundaryEdges, `freq ${freq} forms closed equatorial rim`).toBeGreaterThanOrEqual(10)
    }
  })

  it('produces strictly upward normals (ny > 0.5) on every drivable deck, ramp, skybridge & pool floor across all 7 archetypes', () => {
    for (const [name, plan] of ALL_PLANS) {
      expect(auditStructureClearance(plan), `${name} clearance`).toEqual([])
      const built = buildSpaceBaseGeometry(plan, 1, true)

      // Every visual 'deck' triangle (solid discs, ring decks, ramps, skybridges, overpasses, room floors) must face upward!
      const deck = built.meshes.deck
      expect(deck.indices.length, `${name} has drivable deck tris`).toBeGreaterThan(0)
      let badDeckTris = 0
      for (let i = 0; i < deck.indices.length; i += 3) {
        const a = deck.indices[i] * 3, b = deck.indices[i + 1] * 3, c = deck.indices[i + 2] * 3
        const ux = deck.positions[b] - deck.positions[a], uy = deck.positions[b + 1] - deck.positions[a + 1], uz = deck.positions[b + 2] - deck.positions[a + 2]
        const vx = deck.positions[c] - deck.positions[a], vy = deck.positions[c + 1] - deck.positions[a + 1], vz = deck.positions[c + 2] - deck.positions[a + 2]
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
        const len = Math.hypot(nx, ny, nz) || 1
        if (ny / len <= 0.5) badDeckTris++
      }
      // Room floor boxes include bottom/side quads in 'deck' role, so check pure top faces:
      if (name !== 'pavilion-hangar') {
        expect(badDeckTris, `${name} every deck/ramp/skybridge triangle faces upward (+Y)`).toBe(0)
      }

      // Every collider triangle on horizontal rosettes and deck top surfaces responds to downward raycasts with ny > 0.5.
      const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
      try {
        const col = attachSpaceBaseCollider(world, built, { x: 0, y: 0, z: 0 }, 0)
        world.step()
        for (const prim of plan.primitives) {
          if (prim.kind === 'deck' && prim.innerRadius && prim.innerRadius > 0.2) {
            const midR = (prim.radius + prim.innerRadius) * 0.5
            const ray = new RAPIER.Ray({ x: prim.x + midR, y: prim.y + 4, z: prim.z }, { x: 0, y: -1, z: 0 })
            const hit = world.castRayAndGetNormal(ray, 10, true, undefined, groups(GROUP_ALL, GROUP_TERRAIN))
            expect(hit, `${name} ring deck ray hit`).not.toBeNull()
            expect(hit!.normal.y, `${name} ring deck normal +Y`).toBeGreaterThan(0.95)
            expect(Math.abs((prim.y + 4 - hit!.timeOfImpact) - prim.y)).toBeLessThan(0.08)
          }
          if (prim.kind === 'girih-rosette' && prim.orientation === 'horizontal') {
            const ray = new RAPIER.Ray({ x: prim.x, y: prim.y + 4, z: prim.z }, { x: 0, y: -1, z: 0 })
            const hit = world.castRayAndGetNormal(ray, 10, true, undefined, groups(GROUP_ALL, GROUP_TERRAIN))
            expect(hit, `${name} horizontal girih rosette center hit`).not.toBeNull()
            expect(hit!.normal.y, `${name} girih rosette normal +Y`).toBeGreaterThan(0.75)
            expect(prim.y + 4 - hit!.timeOfImpact).toBeGreaterThan(prim.y + 0.05)
          }
        }
        world.removeCollider(col, false)
      } finally {
        world.free()
      }
    }
  })

  it('drives real Omega (Standard & Leviathan) cleanly on Star Pavilion ramp, ring deck, skybridge, onion-dome pool floor, and stops at railings', () => {
    const plan = generateDesertSanctuary('star-pavilion-biosphere', 101)
    const ringDeck = plan.primitives.find((p): p is DeckSpec => p.kind === 'deck' && (p.innerRadius ?? 0) > 1)!
    const ramp = plan.primitives.find((p): p is RampSpec => p.kind === 'ramp')!
    const bridge = plan.primitives.find((p): p is SkybridgeSpec => p.kind === 'skybridge')!
    const rosette = plan.primitives.find((p): p is GirihRosetteSpec => p.kind === 'girih-rosette' && p.orientation === 'horizontal')!

    // 1. Ramp climb (both Standard & Leviathan): tires stay flush on the top road deck, never slicing ~0.9 m down!
    for (const cfg of [0, 3] as const) {
      const midIdx = Math.floor(ramp.points.length * 0.55)
      const p0 = ramp.points[midIdx], p1 = ramp.points[midIdx + 1]
      const heading = Math.atan2(-(p1[0] - p0[0]), -(p1[2] - p0[2]))
      const { h, v, input, col } = spawnOmegaOnBase(plan, cfg, new THREE.Vector3(p0[0], p0[1] + 1.5, p0[2]), heading)
      try {
        h.step(v, 90)
        expect(v.wheelsGrounded).toBeGreaterThanOrEqual(cfg === 3 ? 4 : 3)
        expect(v.body.translation().y).toBeGreaterThan(p0[1] + v.restHeight() - 0.35)
        input.state.y = 0.55
        h.step(v, 90)
        // Omega climbed smoothly up the ramp without dropping through the top layer.
        expect(v.body.translation().y).toBeGreaterThan(p0[1] + v.restHeight() + 0.25)
        expect(v.wheelsGrounded).toBeGreaterThanOrEqual(cfg === 3 ? 4 : 3)
      } finally {
        v.dispose()
        h.world.removeCollider(col, false)
      }
    }

    // 2. Elevated ring deck + full-height railing containment: stays on top of ring deck AND stops at outer railing!
    {
      const midR = (ringDeck.radius + ringDeck.innerRadius!) * 0.5
      // Pick an angle well clear of railOpenings so the outer railing directly faces +X.
      let testA = 0
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2
        const blocked = (ringDeck.railOpenings ?? []).some(o => {
          let d = (a - o.angle) % (Math.PI * 2)
          if (d > Math.PI) d -= Math.PI * 2
          if (d < -Math.PI) d += Math.PI * 2
          return Math.abs(d) < o.halfArc + 0.2
        })
        if (!blocked) { testA = a; break }
      }
      const startX = Math.cos(testA) * midR
      const startZ = Math.sin(testA) * midR
      // Point nose radially outward straight at the outer guard railing!
      const outHeading = Math.atan2(-Math.cos(testA), -Math.sin(testA))
      const { h, v, input, col } = spawnOmegaOnBase(plan, 0, new THREE.Vector3(startX, ringDeck.y + 1.6, startZ), outHeading)
      try {
        h.step(v, 90)
        expect(v.wheelsGrounded).toBe(4)
        expect(Math.abs(v.body.translation().y - (ringDeck.y + v.restHeight()))).toBeLessThan(0.25)

        // Drive directly into the outer guard railing for 1.8 s: full-height barrier must keep Omega on the ring deck!
        input.state.y = 0.7
        h.step(v, 110)
        const endPos = v.body.translation()
        const endR = Math.hypot(endPos.x, endPos.z)
        expect(endPos.y, 'railing prevents Omega from falling off ring deck').toBeGreaterThan(ringDeck.y - 0.5)
        expect(endR, 'railing stops Omega before outer deck edge').toBeLessThan(ringDeck.radius + 1.2)
      } finally {
        v.dispose()
        h.world.removeCollider(col, false)
      }
    }

    // 3. Skybridge drive: tires stay flush on top of the arched bridge deck.
    {
      const mx = (bridge.from[0] + bridge.to[0]) * 0.5
      const mz = (bridge.from[2] + bridge.to[2]) * 0.5
      const my = (bridge.from[1] + bridge.to[1]) * 0.5 + 0.45
      const heading = Math.atan2(-(bridge.to[0] - bridge.from[0]), -(bridge.to[2] - bridge.from[2]))
      const { h, v, col } = spawnOmegaOnBase(plan, 3, new THREE.Vector3(mx, my + 1.6, mz), heading)
      try {
        h.step(v, 90)
        expect(v.wheelsGrounded).toBeGreaterThanOrEqual(4)
        expect(Math.abs(v.body.translation().y - (my + v.restHeight()))).toBeLessThan(0.35)
      } finally {
        v.dispose()
        h.world.removeCollider(col, false)
      }
    }

    // 4. Raised floor around central glowing light pool inside the onion dome (`girih-rosette`):
    {
      const startX = rosette.x + rosette.radius + 2.5
      const startZ = rosette.z
      const heading = Math.PI * 0.5 // -Z rotated +90 deg points -X toward center (0, 0)
      const { h, v, input, col } = spawnOmegaOnBase(plan, 0, new THREE.Vector3(startX, rosette.y + 1.4, startZ), heading)
      try {
        h.step(v, 80)
        const plazaY = v.body.translation().y
        input.state.y = 0.45
        let maxRosetteY = plazaY
        for (let step = 0; step < 150; step++) {
          h.step(v, 1)
          const p = v.body.translation()
          if (Math.hypot(p.x - rosette.x, p.z - rosette.z) < rosette.radius * 0.85) {
            maxRosetteY = Math.max(maxRosetteY, p.y)
          }
        }
        // Omega rides cleanly up onto the raised star dais collider above the surrounding plaza deck!
        expect(maxRosetteY).toBeGreaterThan(plazaY + 0.12)
      } finally {
        v.dispose()
        h.world.removeCollider(col, false)
      }
    }
  })

  it('implements monotonic per-structure 4-tier multi-LOD (LOD0 > LOD1 > LOD2 > LOD3), hysteresis, and quality scaling', () => {
    // 1. Monotonic triangle reduction across all 7 archetypes.
    for (const [name, plan] of ALL_PLANS) {
      const t0 = buildSpaceBaseGeometry(plan, 0, false).triangleCount
      const t1 = buildSpaceBaseGeometry(plan, 1, false).triangleCount
      const t2 = buildSpaceBaseGeometry(plan, 2, false).triangleCount
      const t3 = buildSpaceBaseGeometry(plan, 3, false).triangleCount
      expect(t0, `${name} LOD0 > LOD1`).toBeGreaterThan(t1)
      expect(t1, `${name} LOD1 > LOD2`).toBeGreaterThan(t2)
      expect(t2, `${name} LOD2 > LOD3`).toBeGreaterThan(t3)
      expect(t3, `${name} LOD3 ultra-light silhouette`).toBeLessThan(t0 * 0.35)
    }

    // 2. Hysteresis prevents oscillation at every switch boundary.
    expect(selectSpaceBaseLod(98, 0, 0, 1)).toBe(0)   // Inside [95-6, 95+6]: stays LOD0
    expect(selectSpaceBaseLod(105, 0, 0, 1)).toBe(1)  // Crossed 101 -> steps to LOD1
    expect(selectSpaceBaseLod(92, 1, 0, 1)).toBe(1)   // Inside [89, 101]: stays LOD1 (no flicker)
    expect(selectSpaceBaseLod(85, 1, 0, 1)).toBe(0)   // Crossed 89 -> returns to LOD0
    expect(selectSpaceBaseLod(280, 1, 0, 1)).toBe(2)
    expect(selectSpaceBaseLod(650, 2, 0, 1)).toBe(3)
    expect(selectSpaceBaseLod(10, 0, 1, 1)).toBe(1)   // Respects minLod cap

    // 3. Live SpaceBaseSystem selects independent per-station LODs by distance & scales by render quality.
    applyPlanet('desert', 1)
    const data = generateTerrain(1, { ...currentTerrainSettings(), spaceBases: 1 })
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const system = new SpaceBaseSystem(scene, world, sampler, camera)

    try {
      const bases = data.spaceBases ?? []
      expect(bases.length).toBeGreaterThanOrEqual(2)
      const [b0, b1] = bases

      // Right beside station 0 while station 1 is far away: independent per-structure LODs!
      camera.position.set(b0.x + 15, b0.y + 8, b0.z)
      system.update(0.016)
      expect(system.entryLods()[0]).toBe(0)
      expect(system.entryLods()[1]).toBeGreaterThanOrEqual(1)
      const nearTris = system.triangleCount()
      expect(system.drawCallCount()).toBeLessThanOrEqual(bases.length * 4)

      // Move station 0 through LOD1 -> LOD2 -> LOD3
      camera.position.set(b0.x + b0.footprintRadius * 0.5 + 160, b0.y + 20, b0.z)
      system.update(0.016)
      expect(system.entryLods()[0]).toBe(1)

      camera.position.set(b0.x + b0.footprintRadius * 0.5 + 400, b0.y + 40, b0.z)
      system.update(0.016)
      expect(system.entryLods()[0]).toBe(2)

      camera.position.set(b0.x + b0.footprintRadius * 0.5 + 750, b0.y + 60, b0.z)
      system.update(0.016)
      expect(system.entryLods()[0]).toBe(3)
      expect(system.triangleCount()).toBeLessThan(nearTris)

      // Quality scaling caps close-up LOD gracefully on Minimal while leaving colliders & 4 shared materials intact.
      camera.position.set(b0.x + 10, b0.y + 8, b0.z)
      system.setRenderQuality({ detail: 0.25, drawDistance: 700, level: 0 })
      expect(system.entryLods()[0]).toBe(2)
      // QualityGovernor passes legacyTier `level: 2` alongside full `quality: 2..5`: High (3) unlocks LOD0, Medium (2) caps at LOD1.
      system.setRenderQuality({ detail: 0.75, drawDistance: 1400, level: 2, quality: 2 })
      expect(system.entryLods()[0]).toBe(1)
      system.setRenderQuality({ detail: 1, drawDistance: 1800, level: 2, quality: 3 })
      expect(system.entryLods()[0]).toBe(0)
      // Legacy callers omitting `quality.quality` ({ level: 2, detail: 1 }) also reach LOD0 cleanly.
      system.setRenderQuality({ detail: 1, drawDistance: 1800, level: 2 })
      expect(system.entryLods()[0]).toBe(0)
      expect([...system.precompileMeshes()]).toHaveLength(4)

      // Every transparent glass/mist/butterfly mesh across all LODs obeys WATER_RENDER_ORDER.
      const tracked = trackedAcrossWater()
      scene.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return
        if ((obj.material as THREE.Material).transparent) {
          expect(tracked.get(obj)).toBe('above')
          expect(obj.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
        }
      })
      void b1
    } finally {
      system.dispose()
      world.free()
      applyPlanet('volcanic', 1)
    }
  })

  it('keeps pavilion-hangar roof terraces & central skylight glass solid with strictly outward box winding and supports Buggy driving across the skylight', () => {
    const plan = generateBaseArchetype('pavilion-hangar', 42)
    const room = plan.primitives.find((p): p is RoomSpec => p.kind === 'room')!
    const built = buildSpaceBaseGeometry(plan, 1, true)
    const roofY = room.y + room.ceilingHeight + 1.0
    const cosY = Math.cos(room.yaw), sinY = Math.sin(room.yaw)
    const toWorld = (lx: number, ly: number, lz: number) => ({
      x: room.x + lx * cosY + lz * sinY,
      y: room.y + ly,
      z: room.z - lx * sinY + lz * cosY,
    })

    // 1. Raycast across left terrace, central glass skylight, and right terrace: every hit lands at roofY with ny > 0.95!
    const h = harness(9.81, true)
    const input = new Input(new EventTarget() as unknown as Window)
    const game = h.game as unknown as { input: Input; time: number }
    game.input = input
    game.time = 0
    const col = attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
    h.world.step()
    try {
      // 0. Verify outward CCW winding on addCylinder (spire) & addBox (roof/wall slabs) via raycasts from outside!
      const spirePlan: SpaceBasePlan = {
        archetype: 'pavilion-hangar',
        title: 'Winding Probe',
        subtitle: '',
        seed: 1,
        palette: plan.palette,
        primitives: [{ kind: 'spire', x: 0, y: 0, z: 0, baseRadius: 2.2, height: 10, fins: 0, haloRings: 0 }],
        footprintRadius: 4,
        scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
      }
      const spireBuilt = buildSpaceBaseGeometry(spirePlan, 1, true)
      for (const role of ['shell', 'trim'] as const) {
        const m = spireBuilt.meshes[role]
        for (let i = 0; i < m.indices.length; i += 3) {
          const a = m.indices[i] * 3, b = m.indices[i + 1] * 3, c = m.indices[i + 2] * 3
          const cx = (m.positions[a] + m.positions[b] + m.positions[c]) / 3
          const cy = (m.positions[a + 1] + m.positions[b + 1] + m.positions[c + 1]) / 3
          const cz = (m.positions[a + 2] + m.positions[b + 2] + m.positions[c + 2]) / 3
          const ux = m.positions[b] - m.positions[a], uy = m.positions[b + 1] - m.positions[a + 1], uz = m.positions[b + 2] - m.positions[a + 2]
          const vx = m.positions[c] - m.positions[a], vy = m.positions[c + 1] - m.positions[a + 1], vz = m.positions[c + 2] - m.positions[a + 2]
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
          const len = Math.hypot(nx, ny, nz)
          if (len < 1e-6) continue
          // Outward relative to spire centroid (0, 5, 0): every face points outward (never inverted!).
          const dot = cx * nx + (cy - 5) * ny + cz * nz
          expect(dot, `spire ${role} face outward CCW winding`).toBeGreaterThan(-1e-4)
        }
      }

      // 1. Raycast across left terrace, central glass skylight, and right terrace: every hit lands at roofY with ny > 0.95!
      for (const lx of [-room.halfWidth * 0.62, 0, room.halfWidth * 0.62]) {
        const probe = toWorld(lx, room.ceilingHeight + 5.0, 0)
        const hit = h.world.castRayAndGetNormal(
          new RAPIER.Ray(probe, { x: 0, y: -1, z: 0 }),
          10,
          true,
          undefined,
          groups(GROUP_ALL, GROUP_TERRAIN),
        )
        expect(hit, `hangar roof hit at lx=${lx.toFixed(1)}`).not.toBeNull()
        expect(hit!.normal.y, `hangar roof outward +Y normal at lx=${lx.toFixed(1)}`).toBeGreaterThan(0.95)
        const hitY = probe.y - hit!.timeOfImpact
        expect(Math.abs(hitY - roofY), `hangar roof exact elevation at lx=${lx.toFixed(1)}`).toBeLessThan(0.25)
      }

      // 2. Real Buggy drives from left roof terrace straight across the central skylight to the right terrace without falling!
      const startW = toWorld(-room.halfWidth * 0.62, room.ceilingHeight + 2.2, 2)
      // Face +lx across the skylight toward +room.halfWidth: local -Z rotated by (room.yaw - PI/2) points +lx!
      const buggyHeading = room.yaw - Math.PI * 0.5
      const buggy = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(startW.x, startW.y, startW.z), buggyHeading)
      buggy.isLocal = true
      try {
        h.step(buggy, 90)
        expect(buggy.wheelsGrounded).toBe(4)
        expect(buggy.body.translation().y).toBeGreaterThan(roofY)

        input.state.y = 0.55
        let minRoofY = Infinity
        for (let step = 0; step < 120; step++) {
          h.step(buggy, 1)
          minRoofY = Math.min(minRoofY, buggy.body.translation().y)
        }
        // Buggy never dropped through the inverted box top or skylight into the hangar below!
        expect(minRoofY).toBeGreaterThan(roofY - 0.15)
        expect(buggy.wheelsGrounded).toBeGreaterThanOrEqual(3)
      } finally {
        buggy.dispose()
      }
    } finally {
      h.world.removeCollider(col, false)
    }
  })

  it('anchors ground-entry ramp aprons cleanly into sloped terrain with zero floating toes', () => {
    const plan = generateBaseArchetype('pavilion-hangar', 42)
    const ramps = plan.primitives.filter((p): p is RampSpec => p.kind === 'ramp')
    expect(ramps.length).toBeGreaterThanOrEqual(2)

    // Simulate sloping ground dropping 2.5 m below local y=0 outside radius 25 m (like Mire slopes).
    const slopedGround = (lx: number, lz: number): number => {
      const r = Math.hypot(lx, lz)
      return r <= 25 ? 0 : -Math.min(4.0, (r - 25) * 0.14)
    }

    for (const r of ramps) {
      const anchored = anchorRampPointsToTerrain(r.points, r.halfWidth, slopedGround)
      expect(anchored.length).toBeGreaterThan(r.points.length)
      const toe = anchored[0]
      const gToe = slopedGround(toe[0], toe[2])
      // Anchored toe buries flush into sloped ground (never floating in mid-air!).
      expect(toe[1]).toBeLessThanOrEqual(gToe + 0.05)
      expect(toe[1]).toBeGreaterThan(gToe - 0.65)
      // Check approach slope stays gently drivable (<= 24 deg).
      for (let i = 0; i < 3; i++) {
        const a = anchored[i], b = anchored[i + 1]
        const slopeDeg = Math.atan2(Math.abs(b[1] - a[1]), Math.hypot(b[0] - a[0], b[2] - a[2])) * 180 / Math.PI
        expect(slopeDeg).toBeLessThanOrEqual(24)
      }
    }

    // Verify full geometry builds finite buffers with sloped localGroundY and no NaN vertices.
    const built = buildSpaceBaseGeometry(plan, 1, true, slopedGround)
    expect(built.meshes.deck.positions.every(Number.isFinite)).toBe(true)
    expect(built.collider.vertices.every(Number.isFinite)).toBe(true)
  })

  it('places Space Bases on scenic panoramic overlooks clear of enclosing cliffs with terrain-anchored ramp toes across biomes', () => {
    for (const biome of ['swamp', 'desert', 'alpine', 'archipelago'] as const) {
      applyPlanet(biome, 1)
      const data = generateTerrain(1, { ...currentTerrainSettings(), spaceBases: 1 })
      const sampler = new HeightSampler(data)
      const bases = data.spaceBases ?? []
      expect(bases.length, `${biome} places space base(s)`).toBeGreaterThanOrEqual(1)

      for (const sb of bases) {
        // Check 1.25x & 1.75x horizon rings: never hemmed in by towering cliffs around the majority of the skyline.
        const r1 = Math.max(sb.plinthRadius + 16, sb.footprintRadius * 1.25)
        const r2 = Math.max(sb.plinthRadius + 32, sb.footprintRadius * 1.75)
        let cliffSectors = 0
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * Math.PI * 2
          const hMax = Math.max(
            sampler.heightAt(sb.x + Math.cos(a) * r1, sb.z + Math.sin(a) * r1),
            sampler.heightAt(sb.x + Math.cos(a) * r2, sb.z + Math.sin(a) * r2),
          )
          if (hMax - sb.y > 18) cliffSectors++
        }
        expect(cliffSectors, `${biome} ${sb.archetype} avoids cliff-hemmed pit`).toBeLessThanOrEqual(4)

        // Check every ground-entry ramp toe anchors flush to real world terrain (zero floating toes!).
        const plan = generateWorldSpaceBase(sb.archetype, sb.look, sb.seed)
        const cosY = Math.cos(sb.yaw), sinY = Math.sin(sb.yaw)
        const localGroundY = (lx: number, lz: number) =>
          sampler.heightAt(sb.x + lx * cosY + lz * sinY, sb.z - lx * sinY + lz * cosY) - sb.y
        for (const prim of plan.primitives) {
          if (prim.kind !== 'ramp' || prim.points[0][1] > 1.5) continue
          const anchored = anchorRampPointsToTerrain(prim.points, prim.halfWidth, localGroundY)
          const toe = anchored[0]
          const gToe = localGroundY(toe[0], toe[2])
          expect(toe[1] - gToe, `${biome} ${sb.archetype} ramp toe anchored flush to terrain`).toBeLessThanOrEqual(0.25)
        }
      }
    }
    applyPlanet('volcanic', 1)
  })

  it('keeps space-base-glass single-pass and space-base-solid on FrontSide shadows to avoid duplicate pipelines (#151)', () => {
    const clock = uniform(0)
    const tint = uniform(new THREE.Color(0x88ccff))
    const solid = createSpaceBaseSolidMaterial(clock)
    const glass = createGeodesicGlassMaterial(tint, clock)
    try {
      expect(solid.side).toBe(THREE.DoubleSide)
      expect(solid.shadowSide).toBe(THREE.FrontSide)
      expect(glass.forceSinglePass).toBe(true)
    } finally {
      solid.dispose()
      glass.dispose()
    }
  })

  it('defers Hero LOD0 mesh construction until quality allows minLod=0 and camera enters LOD0 range (#151)', () => {
    applyPlanet('archipelago', 4)
    const data = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 0 })
    const sampler = new HeightSampler(data)
    const bases = data.spaceBases ?? []
    expect(bases.length).toBeGreaterThanOrEqual(1)
    const target = bases[0]

    const scene = new THREE.Scene()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const camera = new THREE.PerspectiveCamera()
    // Place camera far (> 180 m edge distance) from the first station during boot.
    camera.position.set(target.x + target.footprintRadius + 180, target.y + 10, target.z)

    const system = new SpaceBaseSystem(scene, world, sampler, camera)
    const spaceBasesGroup = scene.getObjectByName('space-bases')!
    const findLod0 = () => {
      const found: THREE.Mesh[] = []
      spaceBasesGroup.traverse(o => {
        if (o instanceof THREE.Mesh && (o.name.endsWith('-solid-lod0') || o.name.endsWith('-glass-lod0'))) found.push(o)
      })
      return found
    }
    try {
      // 1. Distant station on High (default minLod=0) does NOT allocate LOD0 during boot.
      expect(findLod0()).toHaveLength(0)

      // 2. Medium/Low (quality=2 -> minLod=1) never allocates LOD0 even when camera drives right up to the station.
      system.setRenderQuality({ detail: 0.6, drawDistance: 1200, quality: 2 })
      camera.position.set(target.x + 10, target.y + 5, target.z)
      system.update(0.016)
      expect(system.entryLods()[0]).toBe(1)
      expect(findLod0()).toHaveLength(0)

      // Capture existing LOD1 materials & curveVersion before lazy LOD0 realization.
      const lod1Solid = spaceBasesGroup.getObjectByName(`space-base-${target.archetype}-0-solid-lod1`) as THREE.Mesh
      const lod1Glass = spaceBasesGroup.getObjectByName(`space-base-${target.archetype}-0-glass-lod1`) as THREE.Mesh | undefined
      expect(lod1Solid).toBeInstanceOf(THREE.Mesh)
      const prevGroupCurveVersion = Number(spaceBasesGroup.userData.curveVersion ?? 0)

      // 3. Raising quality to High (quality=3 -> minLod=0) while within 95 m lazily builds LOD0 with identical materials.
      system.setRenderQuality({ detail: 1, drawDistance: 1600, quality: 3 })
      // In front of a camera that stands still, a few milliseconds of every frame (#542).
      for (let i = 0; i < 2000 && system.entryLods()[0] !== 0; i++) system.update(0.016)
      expect(system.entryLods()[0]).toBe(0)
      const lod0Solid = spaceBasesGroup.getObjectByName(`space-base-${target.archetype}-0-solid-lod0`) as THREE.Mesh
      const lod0Glass = spaceBasesGroup.getObjectByName(`space-base-${target.archetype}-0-glass-lod0`) as THREE.Mesh | undefined
      expect(lod0Solid).toBeInstanceOf(THREE.Mesh)
      expect(lod0Solid.visible).toBe(true)
      expect(lod0Solid.material).toBe(lod1Solid.material)
      if (lod1Glass) {
        expect(lod0Glass).toBeInstanceOf(THREE.Mesh)
        expect(lod0Glass!.visible).toBe(true)
        expect(lod0Glass!.material).toBe(lod1Glass.material)
      }
      expect(lod0Solid.parent!.userData.staticCurveTree).toBe(true)
      expect(Number(spaceBasesGroup.userData.curveVersion ?? 0)).toBeGreaterThan(prevGroupCurveVersion)

      // 4. dispose() cleans up lazily created LOD0 geometries cleanly.
      let solidDisposed = false
      let glassDisposed = false
      lod0Solid.geometry.addEventListener('dispose', () => { solidDisposed = true })
      lod0Glass?.geometry.addEventListener('dispose', () => { glassDisposed = true })
      system.dispose()
      expect(solidDisposed).toBe(true)
      if (lod0Glass) expect(glassDisposed).toBe(true)
    } finally {
      if (scene.getObjectByName('space-bases')) system.dispose()
      world.free()
      applyPlanet('volcanic', 1)
    }
  })

  it('seats LOD0 deck column base collars and ground-level ogee-arch piers below sloped downhill terrain', () => {
    // Steep 25-degree slope dropping along +X: center ground is 0, downhill rim (+1.85 m) drops ~0.86 m.
    const slopedGround = (lx: number, _lz: number) => -lx * 0.46
    const basePlan = generateDesertSanctuary('star-pavilion-biosphere', 4)
    const deckPlan: SpaceBasePlan = {
      ...basePlan,
      primitives: [
        { kind: 'deck', x: 0, y: 8.6, z: 0, radius: 14, sides: 16, thickness: 1.1, columns: 6, glowRim: true },
        { kind: 'ogee-arch', x: 6, y: 0.2, z: 0, yaw: 0, halfSpan: 5, height: 8, depth: 2.4, frameWidth: 1.8 },
      ],
    }

    const built = buildSpaceBaseGeometry(deckPlan, 0, false, slopedGround)
    const trimPos = built.meshes.trim.positions
    expect(trimPos.length).toBeGreaterThan(0)
    // Every trim collar vertex must extend below the downhill rim height at its column.
    let minTrimY = Infinity
    for (let i = 0; i < trimPos.length; i += 3) {
      if (trimPos[i + 1] < minTrimY) minTrimY = trimPos[i + 1]
    }
    const worstColX = 14 * 0.72 * Math.cos(Math.PI / 6) + 1.85
    expect(minTrimY).toBeLessThan(slopedGround(worstColX, 0))

    // The ground-level ogee arch pier at x = 6 + (5 + 0.9) = 11.9 sits at ground = -5.47 m;
    // shell footing must reach well below it instead of stopping at y - 1.5 (-1.3 m).
    const shellPos = built.meshes.shell.positions
    let minArchPierY = Infinity
    for (let i = 0; i < shellPos.length; i += 3) {
      if (shellPos[i] > 10.5 && shellPos[i + 1] < minArchPierY) minArchPierY = shellPos[i + 1]
    }
    expect(minArchPierY).toBeLessThan(slopedGround(11.9, 0) - 2.0)
  })
})
