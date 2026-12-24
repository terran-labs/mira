/**
 * The Shard Crown, Kalraith's featured base (#542).
 *
 * What a player would hit if these broke: a blade standing in or leaning low over a lane, a
 * blade a vehicle passes through, or a crown missing most of its blades. The triangle counts
 * are printed for the report beside the Geodesic Overpass it replaced; they are not pinned.
 */
import { describe, expect, it } from 'vitest'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import { featured } from '../../src/world/architecture/featuredBase'
import { isClearOfDrivables, type ShardSpec, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { buildSpaceBaseGeometry, type SpaceBaseLod } from '../../src/world/architecture/meshBuilder'

const LODS: readonly SpaceBaseLod[] = [0, 1, 2, 3]
const blades = (plan: SpaceBasePlan) => plan.primitives.filter((p): p is ShardSpec => p.kind === 'shard')

describe('Shard Crown (#542)', () => {
  it('is the base on Kalraith and on old Obsidian links', () => {
    expect(featured.volcanic).toBe('shard-crown')
    expect(featured.obsidian).toBe('shard-crown')
  })

  it('stands most of its blades clear of every lane, with nothing leaning low over one', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const plan = generateWorldSpaceBase('shard-crown', 0, seed)
      const crown = blades(plan)
      expect(crown.length, `seed ${seed} blades`).toBeGreaterThanOrEqual(7)
      for (const b of crown) {
        // Up to 6 m, half as high again as the tallest vehicle needs, the blade's axis keeps its
        // own half width and a metre from every ramp, bridge, approach lane and raised deck.
        for (let y = 0; y <= 6; y += 1) {
          const f = y / b.height
          expect(isClearOfDrivables(b.x + b.leanX * f, b.z + b.leanZ * f, b.width * 0.5 + 1, plan.primitives),
            `seed ${seed} blade at (${b.x.toFixed(1)}, ${b.z.toFixed(1)}) height ${y}`).toBe(true)
        }
        // It leans away from the base, never back over the gallery.
        expect(b.x * b.leanX + b.z * b.leanZ, `seed ${seed} blade leans outward`).toBeGreaterThan(0)
      }
    }
  })

  it('makes every blade solid', () => {
    const plan = generateWorldSpaceBase('shard-crown', 0, 42)
    const bare = { ...plan, primitives: plan.primitives.filter(p => p.kind !== 'shard') }
    const withBlades = buildSpaceBaseGeometry(plan, 1).collider.indices.length / 3
    const without = buildSpaceBaseGeometry(bare, 1).collider.indices.length / 3
    // A kite section with two rings and a chisel tip is at least twenty faces a blade.
    expect(withBlades - without).toBeGreaterThanOrEqual(blades(plan).length * 20)
  })

  it('thins at each level of detail, and reports its triangles beside the Geodesic Overpass', () => {
    const ground = () => 0
    for (const id of ['shard-crown', 'geodesic-overpass'] as const) {
      const base = generateWorldSpaceBase(id, 0, 42)
      const district = withSpaceBaseDistrict(base, id, ground)
      for (const [name, plan] of [['base', base], ['base + district', district]] as const) {
        const counts = LODS.map(lod => buildSpaceBaseGeometry(plan, lod, false).triangleCount)
        console.log(`TRIANGLES ${id} seed 42 ${name}: LOD0 ${counts[0]} LOD1 ${counts[1]} LOD2 ${counts[2]} LOD3 ${counts[3]}`)
        for (let i = 1; i < counts.length; i++) expect(counts[i], `${id} ${name} LOD${i}`).toBeLessThan(counts[i - 1])
      }
    }
    const crown = generateWorldSpaceBase('shard-crown', 0, 42)
    const only = { ...crown, primitives: blades(crown) }
    console.log(`TRIANGLES shard-crown seed 42 blades only (${only.primitives.length}): ${
      LODS.map(lod => `LOD${lod} ${buildSpaceBaseGeometry(only, lod, false).triangleCount}`).join(' ')}`)
  })
})
