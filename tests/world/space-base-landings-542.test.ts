import { describe, expect, it } from 'vitest'
import { generateBaseArchetype } from '../../src/world/architecture/archetypes'
import type { DeckSpec, RampSpec } from '../../src/world/architecture/grammar'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { anchorRampPointsToTerrain } from '../../src/world/architecture/rampGrounding'
import { resolveDeckLandings } from '../../src/world/architecture/roadLanding'
import { ribbonEdges, ribbonNormals, ribbonTriangles } from '../../src/world/architecture/roadRibbon'

function surfaceHits(vertices: Float32Array, indices: Uint32Array, x: number, z: number): number[] {
  const hits: number[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ux = vertices[b] - vertices[a], uz = vertices[b + 2] - vertices[a + 2]
    const vx = vertices[c] - vertices[a], vz = vertices[c + 2] - vertices[a + 2]
    const area = uz * vx - ux * vz
    if (area <= 1e-7) continue
    const dx = x - vertices[a], dz = z - vertices[a + 2]
    const u = (dz * vx - dx * vz) / area, v = (uz * dx - ux * dz) / area
    if (u > 0 && v > 0 && u + v < 1) {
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

  it('preserves the far landing while seating a short ground approach', () => {
    const points = [[0, 0.2, 0], [10, 2, 0]] as const
    const grounded = anchorRampPointsToTerrain(points, 2, (x, z) => x < 1 && z > 0 ? 1 : 0.19, true)
    expect(grounded[0][1]).toBeGreaterThan(points[0][1])
    expect(grounded.at(-1)).toEqual(points.at(-1))
  })
})
