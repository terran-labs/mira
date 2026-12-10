/**
 * Futuristic Arabian Nights Desert Sanctuary procedural architecture tests (#546).
 *
 * Verifies:
 *  - classical bulbous onion-dome profile mathematics (`onionDomeProfile`);
 *  - deterministic seeded generation & genuine multi-seed distinctness across all 3 archetypes;
 *  - Omega Leviathan clearance (`halfWidth >= 4.2 m`, `ceiling >= 4.0 m`, `slope <= 26 deg`)
 *    on every pointed ogee arch, onion-dome portal, skybridge, deck, and ramp across seeds;
 *  - finite indexed triangle buffers (zero NaNs / out-of-range indices), merged 1-draw solid
 *    buffer, OBJ export, and Rapier static trimesh collision on drivable decks;
 *  - previews-first isolation: default live Desert world generation remains unchanged until approval.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import {
  BASE_ARCHETYPE_IDS,
  DESERT_SANCTUARY_IDS,
  LEVIATHAN_MIN_CEILING,
  LEVIATHAN_MIN_HALF_WIDTH,
  MAX_DRIVABLE_RAMP_SLOPE_DEG,
  attachSpaceBaseCollider,
  auditStructureClearance,
  buildGlassBuffer,
  buildMergedSolidBuffer,
  buildSpaceBaseGeometry,
  exportSpaceBaseObj,
  generateDesertSanctuary,
  onionDomeProfile,
  selectSpaceBaseArchetype,
  type DesertSanctuaryId,
} from '../../src/world/architecture'

beforeAll(initPhysics)

const SEEDS = [101, 207, 314, 420, 589, 777, 902, 1337]

describe('Arabian Nights futuristic desert sanctuaries (#546)', () => {
  it('sculpts a genuine bulbous onion-dome profile with swell > 1.15 and pointed lotus apex', () => {
    const base = onionDomeProfile(0, 1.2)
    const belly = onionDomeProfile(0.28, 1.2)
    const upper = onionDomeProfile(0.64, 1.2)
    const apex = onionDomeProfile(1.0, 1.2)

    expect(base).toBeGreaterThan(0.85)
    expect(base).toBeLessThan(1.0)
    expect(belly).toBeGreaterThanOrEqual(1.18)
    expect(upper).toBeGreaterThan(0.45)
    expect(upper).toBeLessThan(0.70)
    expect(apex).toBe(0)
  })

  it('generates deterministically and varies meaningfully across seeds for all 3 desert sanctuaries', () => {
    for (const id of DESERT_SANCTUARY_IDS) {
      const a = generateDesertSanctuary(id, 101)
      const b = generateDesertSanctuary(id, 101)
      expect(a).toEqual(b)

      const other = generateDesertSanctuary(id, 207)
      expect(JSON.stringify(a.primitives)).not.toEqual(JSON.stringify(other.primitives))

      const ga = buildSpaceBaseGeometry(a)
      const gb = buildSpaceBaseGeometry(other)
      const delta =
        Math.abs(ga.bounds.max[0] - gb.bounds.max[0]) +
        Math.abs(ga.bounds.max[1] - gb.bounds.max[1]) +
        Math.abs(ga.bounds.max[2] - gb.bounds.max[2]) +
        Math.abs(ga.triangleCount - gb.triangleCount)
      expect(delta, `${id} varies geometrically between seeds 101 and 207`).toBeGreaterThan(0.5)
    }
  })

  it.each(DESERT_SANCTUARY_IDS)('%s holds Omega Leviathan clearance and Arabian Nights motif invariants across seeds', (id: DesertSanctuaryId) => {
    for (const seed of SEEDS) {
      const plan = generateDesertSanctuary(id, seed)
      const issues = auditStructureClearance(plan)
      expect(issues, `${id} seed=${seed} issues: ${issues.map(i => i.message).join('; ')}`).toEqual([])

      let onionDomes = 0
      let ogeeArches = 0
      let minarets = 0
      let biospheres = 0

      for (const prim of plan.primitives) {
        if (prim.kind === 'onion-dome') {
          onionDomes++
          expect(prim.ribs).toBeGreaterThanOrEqual(12)
          if (prim.portalHalfWidth !== undefined) expect(prim.portalHalfWidth).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          if (prim.portalHeight !== undefined) expect(prim.portalHeight).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
        }
        if (prim.kind === 'ogee-arch') {
          ogeeArches++
          expect(prim.halfSpan).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          expect(prim.height).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
        }
        if (prim.kind === 'minaret') {
          minarets++
          expect(prim.height).toBeGreaterThanOrEqual(35)
        }
        if (prim.kind === 'dome' && prim.biosphere) {
          biospheres++
        }
      }

      expect(onionDomes, `${id} includes ribbed onion dome(s)`).toBeGreaterThanOrEqual(1)
      expect(ogeeArches, `${id} includes pointed ogee drive-through arch(es)`).toBeGreaterThanOrEqual(2)
      expect(minarets, `${id} includes towering fluted minarets`).toBeGreaterThanOrEqual(4)
      if (id === 'star-pavilion-biosphere') {
        expect(biospheres, `${id} pairs onion dome with twin Buckminster biosphere domes`).toBeGreaterThanOrEqual(2)
      }
    }
    expect(MAX_DRIVABLE_RAMP_SLOPE_DEG).toBeLessThanOrEqual(26)
  })

  it('builds finite buffers, valid indices, OBJ export, and drivable Rapier colliders for all 3 sanctuaries', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      for (const id of DESERT_SANCTUARY_IDS) {
        const plan = generateDesertSanctuary(id, 101)
        const built = buildSpaceBaseGeometry(plan)
        expect(built.triangleCount).toBeGreaterThan(2000)

        for (const [role, mesh] of Object.entries(built.meshes)) {
          const vertCount = mesh.positions.length / 3
          expect(mesh.normals.length, `${id}.${role} normals match positions`).toBe(mesh.positions.length)
          let badPos = 0, badNorm = 0, badIdx = 0
          for (let i = 0; i < mesh.positions.length; i++) {
            if (!Number.isFinite(mesh.positions[i])) badPos++
            if (!Number.isFinite(mesh.normals[i])) badNorm++
          }
          for (let i = 0; i < mesh.indices.length; i++) {
            if (mesh.indices[i] >= vertCount) badIdx++
          }
          expect(badPos, `${id}.${role} finite positions`).toBe(0)
          expect(badNorm, `${id}.${role} finite normals`).toBe(0)
          expect(badIdx, `${id}.${role} indices in range`).toBe(0)
        }

        const solid = buildMergedSolidBuffer(built)
        expect(solid.getAttribute('position').count).toBeGreaterThan(1000)
        solid.dispose()

        const glass = buildGlassBuffer(built)
        expect(glass, `${id} includes glass / oasis water geometry`).not.toBeNull()
        glass!.dispose()

        const obj = exportSpaceBaseObj(built, true)
        expect(obj).toContain('o base_shell')
        expect(obj).toContain('o base_accent')
        expect(obj).toContain('o leviathan_accent')

        const col = attachSpaceBaseCollider(world, built, { x: 0, y: 0, z: 0 })
        world.step()
        const deck = plan.primitives.find(p => p.kind === 'deck')!
        const ray = new RAPIER.Ray({ x: deck.x, y: 70, z: deck.z }, { x: 0, y: -1, z: 0 })
        const hit = world.castRay(ray, 140, true, undefined, groups(GROUP_ALL, GROUP_TERRAIN))
        expect(hit, `${id} collider catches raycast onto sanctuary deck`).not.toBeNull()
        world.removeCollider(col, false)
      }
    } finally {
      world.free()
    }
  })

  it('keeps live default Desert world archetype selection untouched during Phase 1 previews', () => {
    for (const seed of SEEDS) {
      const livePick = selectSpaceBaseArchetype(1, 0, seed)
      expect(BASE_ARCHETYPE_IDS).toContain(livePick)
    }
  })
})
