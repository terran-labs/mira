import { describe, expect, it } from 'vitest'
import { generateBaseArchetype, generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import { ARES_BASE_IDS, BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS, MAX_DRIVABLE_RAMP_TAN, type DeckSpec, type RampSpec, type SkybridgeSpec } from '../../src/world/architecture/grammar'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { anchorRampPointsToTerrain } from '../../src/world/architecture/rampGrounding'
import { resolveDeckLandings, resolveRoads } from '../../src/world/architecture/roadLanding'
import { ribbonEdges, ribbonNormals, ribbonTriangles, skybridgeCenterline, type RoadPoint, type RoadVertex } from '../../src/world/architecture/roadRibbon'

function surfaceHits(vertices: Float32Array, indices: Uint32Array, x: number, z: number, edges = false): number[] {
  const hits: number[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ux = vertices[b] - vertices[a], uz = vertices[b + 2] - vertices[a + 2]
    const vx = vertices[c] - vertices[a], vz = vertices[c + 2] - vertices[a + 2]
    const area = uz * vx - ux * vz
    if (area <= 1e-7) continue
    const dx = x - vertices[a], dz = z - vertices[a + 2]
    const u = (dz * vx - dx * vz) / area, v = (uz * dx - ux * dz) / area
    if (edges ? u >= -1e-7 && v >= -1e-7 && u + v <= 1 + 1e-7 : u > 0 && v > 0 && u + v < 1) {
      hits.push(vertices[a + 1] * (1 - u - v) + vertices[b + 1] * u + vertices[c + 1] * v)
    }
  }
  return hits
}

const deck: DeckSpec = { kind: 'deck', x: 0, y: 9, z: 0, radius: 10, sides: 24, thickness: 0.9 }
const ramp: RampSpec = {
  kind: 'ramp', points: [[-22, 6, 0], [-18, 7, 0], [-13, 8.5, 0], [-9.9, 9.02, 0]],
  thickness: 0.9, halfWidth: 3.5, supportEvery: 0, curbHeight: 0,
}

describe('Space base road landings', () => {
  it('keeps the Geodesic ramp shoulders from doubling back into the lane', () => {
    const { primitives } = generateBaseArchetype('geodesic-overpass', 42)
    const roads = resolveRoads(primitives, 0)
    for (const [id, road] of roads) {
      if (primitives[id].kind !== 'ramp') continue
      for (const side of [road.edges.left, road.edges.right]) {
        for (let i = 1; i < side.length - 1; i++) {
          const a = side[i - 1], b = side[i], c = side[i + 1]
          const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[2] - a[2]) * (c[2] - b[2])
          expect(dot, `Ramp ${id} shoulder at station ${i}`).toBeGreaterThanOrEqual(0)
        }
      }
    }
  })

  it.each([0, 1, 2, 3] as const)('has one flush drivable surface through both lanes at LOD %i', lod => {
    const joined = resolveDeckLandings(ramp.points, ramp.halfWidth, [deck], lod)
    expect(joined.landings).toHaveLength(1)
    expect(joined.points.at(-1)![0]).toBeGreaterThan(-9.9)

    const plan = { ...generateBaseArchetype('mire-spire-atrium', 42), primitives: [deck, ramp] }
    const { meshes, collider } = buildSpaceBaseGeometry(plan, lod)
    for (const z of [-3.2, -1.6, 0.37, 1.71, 3.24]) {
      // Sweep each tire line from the stationary part of the ramp into the terrace.
      for (let x = -12.93; x < -8; x += 0.13) {
        const visible = surfaceHits(meshes.deck.positions, meshes.deck.indices, x, z)
        const physical = surfaceHits(collider.vertices, collider.indices, x, z)
        expect(visible, `visual roof at (${x}, ${z})`).toHaveLength(1)
        expect(physical, `collider roof at (${x}, ${z})`).toHaveLength(1)
        expect(visible[0]).toBeCloseTo(deck.y)
        expect(physical[0]).toBeCloseTo(visible[0], 5)
      }
    }
  })

  it('keeps both sides of a bank-free bend upward-facing with shared lighting', () => {
    const points = [[0, 3, 0], [6, 4, 0], [9, 6, 4], [9, 6, 9]] as const
    const { left, right } = ribbonEdges(points, 2, false)
    const faces = points.slice(1).flatMap((_, i) => ribbonTriangles(left[i], right[i], right[i + 1], left[i + 1]))
    expect(faces).toHaveLength(6)
    const normals = ribbonNormals(faces)
    for (const p of [...left, ...right]) {
      const normal = normals.get(p)!
      expect(normal[1]).toBeGreaterThan(0)
      expect(Math.hypot(...normal)).toBeCloseTo(1)
    }

    const plan = {
      ...generateBaseArchetype('mire-spire-atrium', 42),
      primitives: [{ ...ramp, points, halfWidth: 2 }],
    }
    const deckMesh = buildSpaceBaseGeometry(plan).meshes.deck
    const atStation = new Set<string>()
    let occurrences = 0
    for (let i = 0; i < deckMesh.positions.length; i += 3) {
      if (!left[1].every((value, j) => Math.fround(value) === deckMesh.positions[i + j])) continue
      atStation.add(deckMesh.normals.slice(i, i + 3).join(','))
      occurrences++
    }
    expect(occurrences).toBeGreaterThan(1)
    expect(atStation.size).toBe(1)
  })

  it('lights coincident landing cuts continuously across separately clipped faces', () => {
    const a: RoadVertex = [0, 8, 1]
    const b: RoadVertex = [2, 8, 1]
    const cutA: RoadVertex = [0, 8, 1 + 1e-12]
    const cutB: RoadVertex = [2, 8, 1 + 1e-12]
    const normals = ribbonNormals([[a, b, [0, 7, 0]], [cutB, cutA, [2, 8, 2]]])
    expect(normals.get(cutA)).toEqual(normals.get(a))
    expect(normals.get(cutB)).toEqual(normals.get(b))
    const normal = normals.get(a)!
    expect(normal[1]).toBeGreaterThan(0)
    expect(Math.hypot(...normal)).toBeCloseTo(1)
  })

  it('joins a rotated hangar flank at roof height across both wheel tracks', () => {
    const base = generateBaseArchetype('pavilion-hangar', 42)
    const roof = base.primitives.find(p => p.kind === 'room')!
    const y = roof.y + roof.ceilingHeight + 1
    const cos = Math.cos(roof.yaw), sin = Math.sin(roof.yaw)
    const p = (x: number, z: number, height: number): RoadPoint => [roof.x + x * cos + z * sin, height, roof.z + z * cos - x * sin]
    const rim = roof.halfWidth * 0.98
    const approach = { ...ramp, points: [
      p(rim + 12, 0, y - 1.8), p(rim + 7, 0, y - 0.8),
      p(rim + 3, 0, y - 0.4), p(rim - 1, 0, y + 0.02),
    ] }
    const built = buildSpaceBaseGeometry({ ...base, primitives: [roof, approach] })
    for (const across of [-3.13, 0.17, 3.21]) {
      for (const outward of [-0.71, -0.31, 0.19, 0.61]) {
        const [x, , z] = p(rim + outward, across, y)
        const upper = surfaceHits(built.meshes.deck.positions, built.meshes.deck.indices, x, z)
          .filter(height => Math.abs(height - y) < 1)
        expect(upper).toHaveLength(1)
        expect(upper[0]).toBeCloseTo(y, 5)
      }
    }
  })

  it('preserves the far landing while seating a short ground approach', () => {
    const points = [[0, 0.2, 0], [10, 2, 0]] as const
    const grounded = anchorRampPointsToTerrain(points, 2, (x, z) => x < 1 && z > 0 ? 1 : 0.19, true)
    expect(grounded[0][1]).toBeGreaterThan(points[0][1])
    expect(grounded.at(-1)).toEqual(points.at(-1))
  })

  it('does not turn a short bridge between level decks into an undrivable crest', () => {
    const shape = skybridgeCenterline([0, 8, 0], [1.95, 8, 0], 4.5)
    for (let i = 1; i < shape.length; i++) {
      const [x, y] = shape[i], [px, py] = shape[i - 1]
      expect(Math.abs(y - py)).toBeLessThan((x - px) * MAX_DRIVABLE_RAMP_TAN)
    }
  })

  it('seats both Spiral mouths across the shoulders on the actual polygon deck', () => {
    const base = generateWorldSpaceBase('spiral-skydeck', 3, 42)
    const roads = resolveRoads(base.primitives, 1)
    const built = buildSpaceBaseGeometry(base)
    const { deck: surface } = built.meshes
    for (const [index, receiver] of [[2, 9], [3, 4]] as const) {
      const road = roads.get(index)!
      const l = road.edges.left.at(-1)!, r = road.edges.right.at(-1)!
      const tip = road.points.at(-1)!
      const deckOnly = buildSpaceBaseGeometry({ ...base, primitives: [base.primitives[receiver]] }).meshes.deck
      for (const t of [0.075, 0.49, 0.925]) {
        const x = l[0] + (r[0] - l[0]) * t, z = l[2] + (r[2] - l[2]) * t
        expect(surfaceHits(deckOnly.positions, deckOnly.indices, x, z, true).some(y => Math.abs(y - tip[1]) < 1e-5)).toBe(true)
        const upper = surfaceHits(surface.positions, surface.indices, x, z, true)
          .filter(y => Math.abs(y - tip[1]) < 0.12)
        expect(upper.length, `Spiral route ${index} cross-section ${t}`).toBeGreaterThan(0)
        expect(Math.max(...upper) - Math.min(...upper)).toBeLessThan(1e-5)
        expect(upper[0]).toBeCloseTo(tip[1], 5)
      }
    }
  })

  it('matches the crown of a transverse bridge at both wheel tracks', () => {
    const bridge: SkybridgeSpec = {
      kind: 'skybridge', from: [-14, 9, 0], to: [14, 9, 0],
      halfWidth: 4.6, thickness: 0.9, guardRails: false,
    }
    const approach: RampSpec = { ...ramp, points: [[0, 7.2, -17], [0, 8.7, -11], [0, 8.98, -7.2], [0, 9.015, -4.6]] }
    const base = generateBaseArchetype('pavilion-hangar', 42)
    const built = buildSpaceBaseGeometry({ ...base, primitives: [bridge, approach] })
    const { deck: surface } = built.meshes
    for (const x of [-2.91, 0.11, 2.87]) {
      const at = (z: number) => {
        const visual = surfaceHits(surface.positions, surface.indices, x, z)
        const physics = surfaceHits(built.collider.vertices, built.collider.indices, x, z)
        expect(visual).toHaveLength(1)
        expect(physics).toHaveLength(1)
        expect(physics[0]).toBeCloseTo(visual[0], 5)
        return visual[0]
      }
      const ingress = at(-4.61), receiver = at(-4.59)
      expect(Math.abs(ingress - receiver)).toBeLessThan(0.02 * MAX_DRIVABLE_RAMP_TAN + 1e-5)
      expect(receiver).toBeGreaterThan(approach.points.at(-1)![1])
    }
  })
})

it.skipIf(process.env.BASE_LANDING_WIDTH_AUDIT !== '1')('reports elevated landing width coverage for all eight districts', () => {
  const seed = Number(process.env.BASE_LANDING_SEED ?? 42)
  const ground = () => 0
  const ids = [...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS, 'arrival-court',
    'shard-crown',
  const ids = [
    ...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS,
    ...ARES_BASE_IDS,
    'arrival-court',
  ] as const
  for (const id of ids) {
    const base = id === 'arrival-court' ? buildArrivalCourtPlan(2, seed, ground) : generateWorldSpaceBase(id, 1, seed)
    const plan = withSpaceBaseDistrict(base, id, ground)
    const resolved = resolveRoads(plan.primitives, 1)
    const receivers = plan.primitives.flatMap((p, index) => {
      if (p.kind !== 'deck' && p.kind !== 'overpass' && p.kind !== 'room' && p.kind !== 'skybridge') return []
      const mesh = buildSpaceBaseGeometry({ ...plan, primitives: [p] }, 1, false).meshes.deck
      return [{ kind: p.kind, index, mesh }]
    })
    const mesh = buildSpaceBaseGeometry(plan, 1, false).meshes.deck
    const height = (data: typeof mesh, x: number, z: number, near: number) =>
      surfaceHits(data.positions, data.indices, x, z, true).filter(y => Math.abs(y - near) < 1.25).sort((a, b) => b - a)[0]
    for (const [index, route] of plan.primitives.entries()) {
      if (route.kind !== 'ramp' && route.kind !== 'skybridge') continue
      const points = resolved.get(index)!.points
      const authored = route.kind === 'ramp' ? route.points : skybridgeCenterline(route.from, route.to, route.halfWidth)
      for (const end of [0, points.length - 1]) {
        const tip = points[end], previous = points[end === 0 ? 1 : end - 1]
        if (!previous || tip[1] <= 1.5 || (route.kind === 'ramp' && route.openTip && end !== 0)) continue
        const run = Math.hypot(tip[0] - previous[0], tip[2] - previous[2])
        if (run < 1e-6) continue
        const tx = (tip[0] - previous[0]) / run, tz = (tip[2] - previous[2]) / run
        const sample = (distance: number, across: number): [number, number] =>
          [tip[0] + tx * distance - tz * across, tip[2] + tz * distance + tx * across]
        const candidates = receivers.filter(receiver => receiver.index !== index && [-4, -2, 0, 2].some(distance =>
          height(receiver.mesh, ...sample(distance, 0), tip[1]) !== undefined))
        const tracks = [-0.85, 0, 0.85].map(scale => {
          const across = route.halfWidth * scale
          const hits = Array.from({ length: 33 }, (_, i) => {
            const distance = -4 + i * 0.25
            const p = sample(distance, across)
            const levels = surfaceHits(mesh.positions, mesh.indices, ...p, true).filter(y => Math.abs(y - tip[1]) < 1.25)
            const floor = levels.length ? Math.max(...levels) : undefined
            return { distance, floor, overlap: levels.length > 1 ? Math.max(...levels) - Math.min(...levels) : 0,
              receives: candidates.some(candidate => height(candidate.mesh, ...p, tip[1]) !== undefined) }
          })
          const first = hits.findIndex(hit => hit.receives)
          const before = hits[first - 1]?.floor
          const at = hits[first]?.floor
          return {
            scale, firstReceiver: hits[first]?.distance ?? null,
            gapBeforeReceiver: first > 0 && hits.slice(0, first).some(hit => hit.floor === undefined),
            heightChange: before === undefined || at === undefined ? null : Math.round((at - before) * 1000) / 1000,
            maxOverlap: Math.round(Math.max(...hits.map(hit => hit.overlap)) * 1000) / 1000,
          }
        })
        console.log(JSON.stringify({ id, seed, route: index, kind: route.kind, end, authoredTip: authored[end], fittedTip: tip,
          receivers: candidates.map(({ kind, index }) => ({ kind, index })), tracks }))
      }
    }
  }
})
