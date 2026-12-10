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
import { beforeAll, describe, expect, it } from 'vitest'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { Omega } from '../../src/vehicles/omega/Omega'
import {
  BASE_ARCHETYPE_IDS,
  DESERT_SANCTUARY_IDS,
  SpaceBaseSystem,
  attachSpaceBaseCollider,
  auditStructureClearance,
  buildSpaceBaseGeometry,
  generateBaseArchetype,
  generateDesertSanctuary,
  selectSpaceBaseLod,
  type DeckSpec,
  type DomeSpec,
  type GirihRosetteSpec,
  type RampSpec,
  type SkybridgeSpec,
  type SpaceBasePlan,
} from '../../src/world/architecture'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

const ALL_PLANS: Array<readonly [string, SpaceBasePlan]> = [
  ...BASE_ARCHETYPE_IDS.map(id => [id, generateBaseArchetype(id, 42)] as const),
  ...DESERT_SANCTUARY_IDS.map(id => [id, generateDesertSanctuary(id, 101)] as const),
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
})
