/**
 * Glacial Yeti colony open-meadow vista, mountain backdrop, distant space base harmony,
 * and ramp/monument exclusion invariants (#1276).
 *
 * Bugs this file catches:
 * - A launch ramp, spine ramp, sky overlook, split kickers, or monument spawning inside or
 *   directly in front of the Yeti camp yard or approach corridor (as happened on Nymlineth
 *   seed 526290 in v26.12.2510, where a sky-overlook ramp stood 64 m in front of parking).
 * - The Yeti colony slammed tightly up against a cramped sheer ice cliff face instead of
 *   sitting in an open snowy meadow with a drivable approach corridor.
 * - The public Glacial world (seed 526290) losing its distant space base sightline across
 *   the open meadow or its majestic mountain range backdrop.
 */
import { describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import { spaceBaseTop } from '../../src/world/architecture/baseFootprint'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import {
  YETI_ARCH_CLEAR,
  YETI_BASE_MIN_EDGE,
  YETI_MONUMENT_CLEAR,
  curvedSightline,
  evaluateMeadowVista,
  yetiStructureClearance,
} from '../../src/world/creatures/glacialFauna/yetiVista'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { SEA_LEVEL, generateTerrain } from '../../src/world/terrain/generate'
import { glacialFieldPhases, sampleGlacialField } from '../../src/world/terrain/glacialFields'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'

const glacial = planetById('ice')!
const PUBLIC_GLACIAL_SEED = canonicalSeed('ice') // 526290 (Nymlineth)
const GLACIAL_SEEDS = [PUBLIC_GLACIAL_SEED, 373048, 1, 25, 58, 64, 91] as const
/** No cave of world 91 both keeps the whole distance from its ramps and can be driven to. This is the most it has, m. */
const RAMP_CLEAR: Partial<Record<number, number>> = { 91: 157 }

describe('Glacial Yeti colony open-meadow vista (#1276)', () => {
  it.each(GLACIAL_SEEDS)(
    'places the Yeti colony in an open meadow clear of all ramps and monuments on Glacial seed %i',
    seed => {
      const data = generateTerrain(seed, settingsForRecipe(glacial))
      sealSeam(data)
      applyRealHoleOpenings(data)
      const sampler = new HeightSampler(data)
      const plans = planResidents(data, sampler)
      const { yeti, gathering } = plans

      expect(yeti, `seed ${seed}: Yeti family found a home`).toBeDefined()
      expect(gathering, `seed ${seed}: Yeti family found a gathering camp`).toBeDefined()

      const { hearth, approach, parking } = gathering!
      const land = (x: number, z: number) => sampler.heightAt(x, z)

      // 1. Generous exclusion zone: zero secondary architectures (launch ramps, sky overlooks,
      //    spine ramps, split kickers) or monuments inside the yard or 60 m approach corridor.
      const hearthClear = yetiStructureClearance(data, hearth.x, hearth.z)
      expect(hearthClear.archEdge, `seed ${seed}: architecture intrudes on Yeti hearth`).toBeGreaterThanOrEqual(RAMP_CLEAR[seed] ?? YETI_ARCH_CLEAR)
      expect(hearthClear.monumentEdge, `seed ${seed}: monument intrudes on Yeti hearth`).toBeGreaterThanOrEqual(YETI_MONUMENT_CLEAR)

      for (const d of [12, 24, 40, 60]) {
        const ax = hearth.x + d * approach.x, az = hearth.z + d * approach.z
        const stepClear = yetiStructureClearance(data, ax, az)
        expect(stepClear.archEdge, `seed ${seed}: architecture intrudes ${d} m along Yeti approach`).toBeGreaterThanOrEqual(YETI_ARCH_CLEAR - 20)
        expect(stepClear.monumentEdge, `seed ${seed}: monument intrudes ${d} m along Yeti approach`).toBeGreaterThanOrEqual(YETI_MONUMENT_CLEAR - 20)
      }

      // 2. Open meadow clearance: never slammed tightly against a sheer ice cliff face right
      //    behind the huts (the old 526290 camp had a +30 m wall at 30 m and +76 m at 50 m).
      const behind30 = land(hearth.x - 30 * approach.x, hearth.z - 30 * approach.z) - hearth.y
      const behind45 = land(hearth.x - 45 * approach.x, hearth.z - 45 * approach.z) - hearth.y
      expect(behind30, `seed ${seed}: sheer cliff 30 m behind camp`).toBeLessThan(18)
      expect(behind45, `seed ${seed}: sheer cliff 45 m behind camp`).toBeLessThan(26)

      // 3. Smooth drivable approach apron through the full approach (supports #1275 drive-up suspense).
      for (const d of [12, 24, 36, 44, 48, 52]) {
        const px = hearth.x + d * approach.x, pz = hearth.z + d * approach.z
        const gy = land(px, pz)
        expect(gy, `seed ${seed}: approach ${d} m above sea level`).toBeGreaterThan(SEA_LEVEL + 0.5)
        expect(Math.abs(gy - hearth.y) / d, `seed ${seed}: gentle approach slope at ${d} m`).toBeLessThan(0.32)
      }

      // 4. Majestic distant mountain backdrop exists in the meadow vista.
      const vista = evaluateMeadowVista(data, land, hearth.x, hearth.z)
      expect(vista.openness, `seed ${seed}: open meadow surrounding hearth`).toBeGreaterThanOrEqual(0.65)
      expect(vista.mtnMassifDeg, `seed ${seed}: distant mountain range rises above horizon`).toBeGreaterThan(6)

      // 5. Respectful clearance from every space base (never invading their yard).
      for (const b of data.spaceBases ?? []) {
        const dist = Math.hypot(wrapDelta(hearth.x, b.x, data.size), wrapDelta(hearth.z, b.z, data.size))
        const edge = dist - Math.max(b.footprintRadius, b.gradeRadius ?? 0)
        expect(edge, `seed ${seed}: space base does not invade Yeti yard`).toBeGreaterThanOrEqual(YETI_BASE_MIN_EDGE)
      }

      // 6. Deterministic across independent clients.
      const again = planResidents(data, new HeightSampler(data))
      expect(again.gathering?.hearth).toEqual(hearth)
      expect(again.gathering?.parking).toEqual(parking)

      console.info('[yeti-vista-1276]', {
        seed,
        hearth: { x: +hearth.x.toFixed(1), y: +hearth.y.toFixed(1), z: +hearth.z.toFixed(1) },
        approach: { x: +approach.x.toFixed(2), z: +approach.z.toFixed(2) },
        archEdge: +hearthClear.archEdge.toFixed(0),
        behind30: +behind30.toFixed(1),
        behind45: +behind45.toFixed(1),
        openness: +vista.openness.toFixed(2),
        mtnMassifDeg: +vista.mtnMassifDeg.toFixed(1),
        spaceBase: vista.spaceBase ? {
          dist: +vista.spaceBase.dist.toFixed(0),
          edgeGap: +vista.spaceBase.edgeGap.toFixed(0),
          marginDeg: +vista.spaceBase.marginDeg.toFixed(1),
        } : null,
      })
    },
    120_000,
  )

  it('frames a distant Glacial space base across the open meadow with majestic mountains on public Nymlineth (526290)', () => {
    const data = generateTerrain(PUBLIC_GLACIAL_SEED, settingsForRecipe(glacial))
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    // Check the finished layout. Spacing can move a stem after its initial placement.
    const plants = planGlacialFlora(sampler).map(glacialFootprint)
    expect(plants.length).toBeGreaterThan(0)
    expect(plants.filter(p => nearCavern(data, p.x, p.z, 10))).toEqual([])
    const plans = planResidents(data, sampler, 1, undefined, undefined, plants)
    const gathering = plans.gathering!
    expect(gathering).toBeDefined()
    expect(gathering.local, 'public Glacial family walks its daytime round and gathers at dusk').not.toBe(true)

    const { hearth, approach } = gathering
    // A new grove must not shift the public hearth or turn its approach.
    for (const site of [gathering, planResidents(data, sampler, 1, undefined, undefined, []).gathering!]) {
      expect(site.hearth.x).toBeCloseTo(-580.5, 5)
      expect(site.hearth.z).toBeCloseTo(-199.4774941164094, 5)
      expect(site.hearth.y).toBeCloseTo(4.024149512164896, 5)
      expect(site.approach).toEqual({ x: 0, z: -1 })
    }
    const snow = sampleGlacialField(hearth.x, hearth.z, data.size, glacialFieldPhases(PUBLIC_GLACIAL_SEED))
    expect(snow, 'public Glacial camp sits on bright white glacial snow, not bare brown lunar rock').toBeGreaterThanOrEqual(0.85)
    const land = (x: number, z: number) => sampler.heightAt(x, z)
    const bases = data.spaceBases ?? []
    expect(bases.length, 'public Glacial has its featured space base').toBeGreaterThan(0)

    const b = bases[0]
    const dist = Math.hypot(wrapDelta(hearth.x, b.x, data.size), wrapDelta(hearth.z, b.z, data.size))
    const edgeGap = dist - Math.max(b.footprintRadius, b.gradeRadius ?? 0)
    expect(edgeGap, 'space base sits respectfully across the meadow').toBeGreaterThanOrEqual(YETI_BASE_MIN_EDGE)
    expect(dist, 'space base is close enough to see across the curved planet').toBeLessThanOrEqual(650)

    const sight = curvedSightline(land, data.size, hearth.x, hearth.y + 2.5, hearth.z, b.x, spaceBaseTop(b), b.z, b.footprintRadius)
    expect(sight.marginDeg, 'space base rises cleanly above the curved snowy horizon').toBeGreaterThan(0.8)

    // Verify the space base sits within the forward panoramic hemisphere of the camp vista (not behind the player's back).
    const vx = -approach.x, vz = -approach.z
    const bdx = wrapDelta(hearth.x, b.x, data.size) / dist
    const bdz = wrapDelta(hearth.z, b.z, data.size) / dist
    const offDeg = Math.acos(Math.max(-1, Math.min(1, vx * bdx + vz * bdz))) * (180 / Math.PI)
    expect(offDeg, 'space base lies within the forward vista from the camp approach').toBeLessThan(35)
  }, 120_000)
})
