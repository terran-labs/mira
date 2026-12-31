/**
 * Space bases: organic curved railings, substantially banked turns, and flared junctions (#1696).
 *
 * Invariants verified:
 *  - Concave road-to-pad and road-to-road railing joins fillet smoothly into tangent-continuous
 *    curves with flush upward-wound drivable deck gussets (no abrupt ~90-degree corners).
 *  - Curved elevated space-base roads bank substantially inward (up to 19 degrees) with smooth
 *    roll entry/exit, unwinding to 0 degrees at flat pads, rail gaps, and ground approaches.
 *  - Roadways flare organically wider where they meet circular pads and road junctions while
 *    keeping clear of domes, spires, rooms, and shards.
 *  - Visual meshes and Rapier colliders stay finite, non-degenerate, and cleanly drivable by
 *    MiraBuggy across banked turns and flared junctions.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { bankedSurfaces, initPhysics } from '../../src/core/physics'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import {
  ARCH_PALETTES,
  type DeckSpec,
  type OverpassSpec,
  type RampSpec,
  type SpaceBasePlan,
} from '../../src/world/architecture/grammar'
import { filletGuardChain, guardChains } from '../../src/world/architecture/guardChains'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, type SpaceBaseLod } from '../../src/world/architecture/meshBuilder'
import { resolveRoads } from '../../src/world/architecture/roadLanding'
import {
  DEFAULT_MAX_BANK_RAD,
  computeJunctionFlares,
  computeRoadBanking,
  ribbonEdges,
  type RoadPoint,
} from '../../src/world/architecture/roadRibbon'
import { RouteGuards } from '../../src/world/architecture/routeJoins'
import { harness } from '../vehicles2/harness'
import { followRoute, type P } from './spaceBaseDriver'

beforeAll(initPhysics)

function maxConcaveCornerDeg(points: readonly (readonly [number, number, number])[], edges: readonly { outward: readonly [number, number] }[]): number {
  const closed = points.length > 2 && points[0] === points[points.length - 1]
  const nVerts = closed ? points.length - 1 : points.length
  const nSegs = edges.length
  let worst = 0
  const first = closed ? 0 : 1, last = closed ? nVerts - 1 : nVerts - 2
  for (let i = first; i <= last; i++) {
    const prevSeg = i === 0 ? nSegs - 1 : i - 1
    const nextSeg = i
    const a = points[prevSeg], p = points[i], b = points[nextSeg + 1]
    const d0x = p[0] - a[0], d0z = p[2] - a[2], l0 = Math.hypot(d0x, d0z)
    const d1x = b[0] - p[0], d1z = b[2] - p[2], l1 = Math.hypot(d1x, d1z)
    if (l0 < 0.05 || l1 < 0.05) continue
    const u0x = d0x / l0, u0z = d0z / l0, u1x = d1x / l1, u1z = d1z / l1
    const mx = -u0x + u1x, mz = -u0z + u1z, ml = Math.hypot(mx, mz)
    if (ml < 1e-6) continue
    const nx = edges[prevSeg].outward[0] + edges[nextSeg].outward[0]
    const nz = edges[prevSeg].outward[1] + edges[nextSeg].outward[1]
    if (mx * nx + mz * nz <= 0.15 * ml) continue
    const deg = (Math.acos(Math.max(-1, Math.min(1, u0x * u1x + u0z * u1z))) * 180) / Math.PI
    if (deg > worst) worst = deg
  }
  return worst
}

describe('Space bases organic railings, banked turns, and flared junctions (#1696)', () => {
  it('replaces a 90-degree concave railing join with a tangent-continuous curve and flush upward gusset', () => {
    // Road going +Z at x = 6 (drop on +X) meeting a pad edge going +X at z = 0 (drop on -Z).
    const chain = {
      points: [[6, 8, -16], [6, 8, -8], [6, 8, 0], [14, 8, 0], [22, 8, 0]] as [number, number, number][],
      edges: [
        { from: [6, 8, -16] as [number, number, number], to: [6, 8, -8] as [number, number, number], owner: 1, height: 1.8, curb: 0.4, glow: true, outward: [1, 0] as const },
        { from: [6, 8, -8] as [number, number, number], to: [6, 8, 0] as [number, number, number], owner: 1, height: 1.8, curb: 0.4, glow: true, outward: [1, 0] as const },
        { from: [6, 8, 0] as [number, number, number], to: [14, 8, 0] as [number, number, number], owner: 2, height: 1.8, curb: 0.4, glow: true, outward: [0, -1] as const },
        { from: [14, 8, 0] as [number, number, number], to: [22, 8, 0] as [number, number, number], owner: 2, height: 1.8, curb: 0.4, glow: true, outward: [0, -1] as const },
      ],
    }
    expect(maxConcaveCornerDeg(chain.points, chain.edges)).toBeCloseTo(90, 3)

    const { chain: smoothed, gussets } = filletGuardChain(chain, { segments: 8 })
    expect(gussets).toHaveLength(1)
    expect(gussets[0].triangles.length).toBeGreaterThanOrEqual(8)
    // Sharp 90-degree corner is replaced by smooth chords turning <= 20 deg per step.
    expect(maxConcaveCornerDeg(smoothed.points, smoothed.edges)).toBeLessThan(20)
    // Exact 1-to-1 owner transition from owner 1 -> owner 2 is preserved.
    let transitions = 0
    for (let i = 1; i < smoothed.edges.length; i++) {
      if (smoothed.edges[i - 1].owner !== smoothed.edges[i].owner) transitions++
    }
    expect(transitions).toBe(1)
    // Every gusset triangle is upward-wound (+Y) and finite.
    for (const [a, b, c] of gussets[0].triangles) {
      const area2 = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
      expect(area2).toBeGreaterThan(1e-5)
      for (const v of [a, b, c]) expect(v.every(Number.isFinite)).toBe(true)
    }
  })

  it('leaves convex circular deck perimeters untouched without cutting inward', () => {
    const sides = 16, r = 12
    const pts: [number, number, number][] = Array.from({ length: sides }, (_, i) => {
      const a = (i / sides) * Math.PI * 2
      return [Math.cos(a) * r, 8, Math.sin(a) * r]
    })
    pts.push(pts[0])
    const edges = Array.from({ length: sides }, (_, i) => {
      const a0 = ((i + 0.5) / sides) * Math.PI * 2
      return { from: pts[i], to: pts[i + 1], owner: 0, height: 1.8, curb: 0.4, glow: true, outward: [Math.cos(a0), Math.sin(a0)] as const }
    })
    const { chain, gussets } = filletGuardChain({ points: pts, edges }, { segments: 8 })
    expect(gussets).toHaveLength(0)
    expect(chain.points).toHaveLength(pts.length)
  })

  it('banks curved turns substantially inward and unwinds smoothly to 0 degrees at flat decks', () => {
    // 180-degree sweeping right turn (radius 30 m) at y = 10 m between two flat pads.
    const pts: RoadPoint[] = Array.from({ length: 49 }, (_, i) => {
      const a = (i / 48) * Math.PI
      // Starting at (-30, 10, 0) heading -Z, curving RIGHT (+X) through (0, 10, -30) to (30, 10, 0).
      return [-30 * Math.cos(a), 10, -30 * Math.sin(a)]
    })
    const flatZones = [
      { x: -30, y: 10, z: 0, radius: 10 },
      { x: 30, y: 10, z: 0, radius: 10 },
    ]
    const banks = computeRoadBanking(pts, 5.8, false, { flatZones })
    expect(banks[0]).toBe(0)
    expect(banks[banks.length - 1]).toBe(0)
    // Apex of a right turn must bank positively (left/outside edge higher than right/inside edge).
    const apexBank = banks[24]
    expect(apexBank).toBeGreaterThan((14 * Math.PI) / 180)
    expect(apexBank).toBeLessThanOrEqual(DEFAULT_MAX_BANK_RAD + 1e-6)
    // Smooth transitions: adjacent stations never jump sharply.
    for (let i = 1; i < banks.length; i++) {
      expect(Math.abs(banks[i] - banks[i - 1])).toBeLessThan((4.5 * Math.PI) / 180)
    }
    const { left, right } = ribbonEdges(pts, 5.8, false, { bankAngles: banks })
    expect(left[24][1]).toBeGreaterThan(right[24][1] + 2.5)
    expect(left[0][1]).toBeCloseTo(10, 5)
    expect(right[0][1]).toBeCloseTo(10, 5)
  })

  it('flares road decks organically wider approaching circular pads while respecting obstacles', () => {
    const pts: RoadPoint[] = Array.from({ length: 21 }, (_, i) => [0, 10, -40 + i * 2])
    const junctions = [{ x: 0, y: 10, z: 12.5, radius: 12.5, isDeck: true }]
    const open = computeJunctionFlares(pts, 5.8, false, junctions, [])
    // Far from the pad: nominal halfWidth.
    expect(open.leftHalfWidths[0]).toBeCloseTo(5.8, 3)
    expect(open.rightHalfWidths[0]).toBeCloseTo(5.8, 3)
    // At the pad rim: substantially flared wider (> +30%).
    expect(open.leftHalfWidths[20]).toBeGreaterThan(5.8 * 1.3)
    expect(open.rightHalfWidths[20]).toBeGreaterThan(5.8 * 1.3)

    // Heading +Z has rightVec = (-1, 0), so x = -9.5 sits on the right side (+rightVec) and x = +9.5 on the left.
    // An obstacle on the right side (-X) near z = 0 clamps right flare while left still flares freely.
    const blocked = computeJunctionFlares(pts, 5.8, false, junctions, [{ x: -9.5, z: 0, r: 2.5 }])
    expect(blocked.rightHalfWidths[20]).toBeLessThan(open.rightHalfWidths[20])
    expect(blocked.leftHalfWidths[20]).toBeGreaterThan(5.8 * 1.3)
  })

  it('applies substantial banking, flared junctions, and curved railings across real planetary districts', () => {
    const cases: Array<{ label: string; plan: SpaceBasePlan }> = [
      { label: 'Shard Crown (Veslanis Fire)', plan: withSpaceBaseDistrict(generateWorldSpaceBase('shard-crown', 0, 397952), 'shard-crown', () => 0) },
      { label: 'Arrival Court (Alpine)', plan: withSpaceBaseDistrict(buildArrivalCourtPlan(2, 42, () => 0), 'arrival-court', () => 0) },
      { label: 'Star Pavilion (Desert)', plan: withSpaceBaseDistrict(generateWorldSpaceBase('star-pavilion-biosphere', 1, 42), 'star-pavilion-biosphere', () => 0) },
      { label: 'Geodesic Overpass', plan: withSpaceBaseDistrict(generateWorldSpaceBase('geodesic-overpass', 3, 42), 'geodesic-overpass', () => 0) },
    ]
    for (const { label, plan } of cases) {
      const roads = resolveRoads(plan.primitives, 1, () => 0)
      let maxBankDeg = 0
      let maxFlareRatio = 1
      for (const [idx, road] of roads) {
        const spec = plan.primitives[idx]
        if (spec.kind !== 'ramp' && spec.kind !== 'overpass' && spec.kind !== 'skybridge') continue
        for (const b of road.bankAngles) maxBankDeg = Math.max(maxBankDeg, (Math.abs(b) * 180) / Math.PI)
        for (let i = 0; i < road.points.length; i++) {
          const w = 0.5 * Math.hypot(
            road.edges.right[i][0] - road.edges.left[i][0],
            road.edges.right[i][2] - road.edges.left[i][2],
          )
          maxFlareRatio = Math.max(maxFlareRatio, w / spec.halfWidth)
        }
      }
      expect(maxBankDeg, `${label} max bank deg`).toBeGreaterThan(12)
      expect(maxBankDeg, `${label} bank stays drivable`).toBeLessThanOrEqual(19.5)
      expect(maxFlareRatio, `${label} max junction flare ratio`).toBeGreaterThan(1.22)

      // Build every LOD and verify finite geometry + banked collider registration.
      for (const lod of [0, 1, 2, 3] as SpaceBaseLod[]) {
        const built = buildSpaceBaseGeometry(plan, lod, lod === 1, () => 0)
        expect(built.triangleCount, `${label} LOD ${lod}`).toBeGreaterThan(100)
        for (const mesh of Object.values(built.meshes)) {
          for (let i = 0; i < mesh.positions.length; i++) expect(Number.isFinite(mesh.positions[i])).toBe(true)
          for (let i = 0; i < mesh.normals.length; i++) expect(Number.isFinite(mesh.normals[i])).toBe(true)
        }
        if (lod === 1) {
          expect(built.collider.banked, `${label} marks collider banked`).toBe(true)
          for (let i = 0; i < built.collider.vertices.length; i++) {
            expect(Number.isFinite(built.collider.vertices[i])).toBe(true)
          }
          const h = harness(9.81, true)
          try {
            const surface = attachSpaceBaseCollider(h.world, built)
            expect(bankedSurfaces.has(surface), `${label} registers bankedSurfaces`).toBe(true)
          } finally {
            h.world.free()
          }
        }
      }
    }
  })

  it('lets MiraBuggy traverse Shard Crown banked district overpass and flared station cleanly', () => {
    const core = generateWorldSpaceBase('shard-crown', 0, 397952)
    const plan = withSpaceBaseDistrict(core, 'shard-crown', () => 0)
    const built = buildSpaceBaseGeometry(plan, 1, true, () => 0)
    const roads = resolveRoads(plan.primitives, 1, () => 0)
    const overpassIdx = plan.primitives.findIndex((p): p is OverpassSpec => p.kind === 'overpass')
    expect(overpassIdx).toBeGreaterThanOrEqual(0)
    const overpass = roads.get(overpassIdx)!
    expect(overpass.bankAngles.some(b => Math.abs(b) > (12 * Math.PI) / 180)).toBe(true)

    // Drive a MiraBuggy along the banked district crescent across a flared station and banked curves.
    const route: P[] = overpass.points.slice(0, 48).map(([x, y, z]) => [x, y, z])
    const h = harness(9.81, true)
    try {
      attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
      h.world.step()
      const fault = followRoute(h, route, 'shard-crown banked district', 'buggy', 0, 9.81)
      expect(fault).toBeNull()
    } finally {
      h.world.free()
    }
  }, 60_000)

  it('keeps RouteGuards.coversPoint consistent with added road triangles', () => {
    const guards = new RouteGuards()
    guards.addSurface(1, [0, 8, 0], [0, 8, 10], [10, 8, 0])
    expect(guards.coversPoint(2, 8, 2)).toBe(true)
    expect(guards.coversPoint(2, 14, 2)).toBe(false)
    expect(guards.coversPoint(9, 8, 9)).toBe(false)
  })

  it('keeps Rift terrainSeated ramps untouched by automatic banking and flaring', () => {
    const deck: DeckSpec = { kind: 'deck', x: 0, y: 12, z: 0, radius: 21, sides: 48, thickness: 1.5, guardRails: true }
    const seatedRamp: RampSpec = {
      kind: 'ramp',
      halfWidth: 8.5,
      thickness: 1.1,
      guardRails: true,
      terrainSeated: true,
      points: Array.from({ length: 24 }, (_, i) => {
        const a = (i / 23) * Math.PI * 0.9
        return [Math.cos(a) * 32, 12 + i * 0.8, Math.sin(a) * 32] as const
      }),
    }
    const plan: SpaceBasePlan = {
      archetype: 'geodesic-overpass', title: 'Seated test', subtitle: '', seed: 1,
      palette: ARCH_PALETTES.desert, footprintRadius: 60,
      scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
      primitives: [deck, seatedRamp],
    }
    const road = resolveRoads(plan.primitives, 1).get(1)!
    expect(road.bankAngles.every(b => b === 0)).toBe(true)
    for (let i = 0; i < road.points.length; i++) {
      const w = 0.5 * Math.hypot(
        road.edges.right[i][0] - road.edges.left[i][0],
        road.edges.right[i][2] - road.edges.left[i][2],
      )
      expect(w).toBeCloseTo(8.5, 4)
    }
  })
})
