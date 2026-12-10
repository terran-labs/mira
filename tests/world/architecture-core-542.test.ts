/**
 * Procedural architectural grammar core invariants (#542).
 *
 * Verifies:
 *  - deterministic seeded generation across all 4 utopian sci-fi archetypes;
 *  - genuine structural distinctness across different seeds (no fixed boilerplate);
 *  - Omega Leviathan clearance invariants (ramp/bridge halfWidth >= 4.2 m, ceiling >= 4.0 m,
 *    drivable ramp slope <= 26 deg) hold across a broad sweep of seeds;
 *  - finite indexed triangle geometry, Three.js group assembly, and Rapier static trimesh
 *    colliders that reliably catch a vertical raycast onto drivable decks.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import {
  BASE_ARCHETYPE_IDS,
  LEVIATHAN_MIN_CEILING,
  LEVIATHAN_MIN_HALF_WIDTH,
  MAX_DRIVABLE_RAMP_SLOPE_DEG,
  attachSpaceBaseCollider,
  auditStructureClearance,
  buildSpaceBaseGeometry,
  buildSpaceBaseThreeGroup,
  exportSpaceBaseObj,
  generateBaseArchetype,
  type BaseArchetypeId,
} from '../../src/world/architecture'

beforeAll(initPhysics)

const SEEDS = [101, 207, 314, 420, 589, 777, 902, 1337]

describe('procedural architectural grammar core (#542)', () => {
  it('generates deterministically for any archetype and seed', () => {
    for (const archetype of BASE_ARCHETYPE_IDS) {
      const a = generateBaseArchetype(archetype, 101)
      const b = generateBaseArchetype(archetype, 101)
      expect(a).toEqual(b)
      const geomA = buildSpaceBaseGeometry(a)
      const geomB = buildSpaceBaseGeometry(b)
      expect(geomA.triangleCount).toBe(geomB.triangleCount)
      expect(geomA.bounds).toEqual(geomB.bounds)
    }
  })

  it('produces genuinely distinct layouts across different seeds for every archetype', () => {
    for (const archetype of BASE_ARCHETYPE_IDS) {
      const p1 = generateBaseArchetype(archetype, 101)
      const p2 = generateBaseArchetype(archetype, 207)
      expect(JSON.stringify(p1.primitives)).not.toEqual(JSON.stringify(p2.primitives))
      const g1 = buildSpaceBaseGeometry(p1)
      const g2 = buildSpaceBaseGeometry(p2)
      const diffBounds =
        Math.abs(g1.bounds.max[0] - g2.bounds.max[0]) +
        Math.abs(g1.bounds.max[1] - g2.bounds.max[1]) +
        Math.abs(g1.bounds.max[2] - g2.bounds.max[2]) +
        Math.abs(g1.triangleCount - g2.triangleCount)
      expect(diffBounds).toBeGreaterThan(0.5)
    }
  })

  it.each(BASE_ARCHETYPE_IDS)('%s holds Omega Leviathan clearance and ramp-slope invariants across seeds', (archetype: BaseArchetypeId) => {
    for (const seed of SEEDS) {
      const plan = generateBaseArchetype(archetype, seed)
      const issues = auditStructureClearance(plan)
      expect(issues, `${archetype} seed=${seed} clearance issues: ${issues.join('; ')}`).toEqual([])

      // Verify explicit clearance thresholds are actively exercised on primitives.
      for (const prim of plan.primitives) {
        if (prim.kind === 'ramp' || prim.kind === 'overpass') {
          expect(prim.halfWidth).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
        }
        if (prim.kind === 'room') {
          expect(prim.ceilingHeight).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
          expect(prim.portalHalfWidth).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          expect(prim.portalHeight).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
        }
        if (prim.kind === 'arch') {
          expect(prim.halfSpan).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          expect(prim.height).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
        }
      }
    }
    expect(MAX_DRIVABLE_RAMP_SLOPE_DEG).toBeLessThanOrEqual(26)
  })

  it('builds finite Three.js geometry, OBJ export, and a Rapier trimesh collider that supports driving', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      for (const archetype of BASE_ARCHETYPE_IDS) {
        const plan = generateBaseArchetype(archetype, 101)
        const built = buildSpaceBaseGeometry(plan)
        expect(built.triangleCount).toBeGreaterThan(200)
        expect(built.collider.vertices.length).toBeGreaterThan(90)
        expect(built.collider.indices.length).toBeGreaterThan(30)

        for (let i = 0; i < built.collider.vertices.length; i++) {
          expect(Number.isFinite(built.collider.vertices[i])).toBe(true)
        }

        const group = buildSpaceBaseThreeGroup(built)
        expect(group.children.length).toBeGreaterThanOrEqual(4)

        const obj = exportSpaceBaseObj(built, true)
        expect(obj).toContain('o base_shell')
        expect(obj).toContain('o leviathan_accent')

        const col = attachSpaceBaseCollider(world, built, { x: 0, y: 0, z: 0 })
        world.step()
        // Raycast downward from high above the first deck/room center; must strike drivable geometry.
        const target = plan.primitives.find(p => p.kind === 'deck' || p.kind === 'room')!
        const ray = new RAPIER.Ray({ x: target.x, y: 60, z: target.z }, { x: 0, y: -1, z: 0 })
        const hit = world.castRay(ray, 120, true, undefined, groups(GROUP_ALL, GROUP_TERRAIN))
        expect(hit, `${archetype} collider missed deck raycast`).not.toBeNull()
        world.removeCollider(col, false)
      }
    } finally {
      world.free()
    }
  })
})
