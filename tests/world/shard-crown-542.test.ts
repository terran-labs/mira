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
import { SPACE_BASE_FINISH, buildMergedSolidBuffer, buildSpaceBaseGeometry, type SpaceBaseLod } from '../../src/world/architecture/meshBuilder'
import { emitShard } from '../../src/world/architecture/shardMesh'
import { paintOf } from './basePaint'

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
        // Below the base's own ground too, where the land falls away under it.
        for (let y = -8; y <= 6; y += 1) {
          const f = y / b.height
          expect(isClearOfDrivables(b.x + b.leanX * f, b.z + b.leanZ * f, b.width * 0.5 + 1, plan.primitives),
            `seed ${seed} blade at (${b.x.toFixed(1)}, ${b.z.toFixed(1)}) height ${y}`).toBe(true)
        }
        // It leans away from the base, never back over the gallery.
        expect(b.x * b.leanX + b.z * b.leanZ, `seed ${seed} blade leans outward`).toBeGreaterThan(0)
      }
    }
  })

  it.each([0, -10])('stands every level of detail of a blade on the plan\'s own line, with the ground at %i m', ground => {
    for (const b of blades(generateWorldSpaceBase('shard-crown', 0, 42))) for (const lod of LODS) {
      const cut: [number, number][] = [], y = ground + 3
      const edge = (a: number[], c: number[]) => {
        if ((a[1] - y) * (c[1] - y) >= 0) return
        const t = (y - a[1]) / (c[1] - a[1]); cut.push([a[0] + (c[0] - a[0]) * t, a[2] + (c[2] - a[2]) * t])
      }
      const mesh = { addBeam() {}, addTri: (role: string, p: number[], q: number[], r: number[]) => { if (role === 'trim') { edge(p, q); edge(q, r); edge(r, p) } } }
      emitShard(mesh as unknown as Parameters<typeof emitShard>[0], b, lod, () => ground)
      const nx = Math.cos(b.yaw), nz = Math.sin(b.yaw), f = y / b.height
      const middle = (dx: number, dz: number) => { const along = cut.map(([x, z]) => (x - b.x - b.leanX * f) * dx + (z - b.z - b.leanZ * f) * dz); return (Math.min(...along) + Math.max(...along)) / 2 }
      const at = `${b.height.toFixed(0)} m blade, level ${lod}`
      expect(cut.length, at).toBeGreaterThan(3)
      expect(Math.abs(middle(-nz, nx)), `${at}, across`).toBeLessThan(0.3)
      // The kite's outer ridge is nearer its middle than its inner one.
      expect(Math.abs(middle(nx, nz) + b.depth * 0.12), `${at}, through`).toBeLessThan(0.3)
    }
  })

  it('ends a blade on a raised deck inside the deck, at every level of detail', () => {
    const [b] = blades(generateWorldSpaceBase('shard-crown', 0, 42)), y = 12
    for (const lod of LODS) {
      let low = Infinity
      const mesh = { addBeam() {}, addTri: (_role: string, ...corners: number[][]) => { for (const c of corners.slice(0, 3)) low = Math.min(low, c[1]) } }
      emitShard(mesh as unknown as Parameters<typeof emitShard>[0], { ...b, y }, lod, () => 0)
      expect(low, `level ${lod}`).toBeLessThan(y)
      expect(low, `level ${lod}`).toBeGreaterThan(y - 2)
    }
  })

  // The blades once wore the railings' weathered satin and read as dark planks.
  it('makes the blades of glass and nothing else, at every level of detail', () => {
    const plan = generateWorldSpaceBase('shard-crown', 0, 42)
    const glass = (primitives: SpaceBasePlan['primitives'], lod: SpaceBaseLod) => {
      const built = buildSpaceBaseGeometry({ ...plan, primitives }, lod, false), solid = buildMergedSolidBuffer(built), paint = paintOf(solid)
      const count = Array.from({ length: solid.getAttribute('aPaint').count }, (_, i) => paint(i).finish).filter(v => v === SPACE_BASE_FINISH.volcanicGlass).length
      solid.dispose()
      return { count, trim: built.meshes.trim.positions.length / 3 }
    }
    for (const lod of LODS) {
      const only = glass(blades(plan), lod)
      expect(only.trim, `level ${lod}`).toBeGreaterThan(0)
      expect(only.count, `level ${lod}`).toBe(only.trim)
      expect(glass(plan.primitives, lod).count, `level ${lod}, in the base`).toBe(only.count)
      expect(glass(plan.primitives.filter(p => p.kind !== 'shard'), lod).count, `level ${lod}, without them`).toBe(0)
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
