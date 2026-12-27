/**
 * Trade Wind Harbour (#542): the only base that stands over water. Bugs caught: a court, ramp or
 * arrival pad under the sea; a causeway over water too deep or too steep-sided to leave; a mast in
 * a lane; a sail hung low enough to hit; and a sail that reads as flat facets.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Scene } from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { seaSettled, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { sunCoverAt, syncSunCover } from '../../src/world/water/sunCover'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { auditStructureClearance, isClearOfDrivables, LEVIATHAN_ENVELOPE, LEVIATHAN_MIN_CEILING } from '../../src/world/architecture/grammar'
import { HARBOUR_MAX_DEPTH, HARBOUR_SCALES, harbourAudit, harbourReachesCourt, type HarbourAudit } from '../../src/world/architecture/harbourSite'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { groundFeatures } from '../../src/world/architecture/siteGrading'
import { buildTropicHarbour, HARBOUR_COURT_RADIUS } from '../../src/world/architecture/tropicHarbour'
import { settingsForRecipe } from '../../src/world/planetMap'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { PAD_DECK_RADIUS } from '../../src/world/terrain/roadConstants'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

const SEA = 0

beforeAll(initPhysics)

describe('Trade Wind Harbour', () => {
  it.each(HARBOUR_SCALES)('keeps masts out of the lanes and sails above them at scale %s', scale => {
    for (const seed of [1, 7, 42, 101, 207]) {
      const plan = buildTropicHarbour(seed, scale)
      expect(auditStructureClearance(plan)).toEqual([])
      const roadTop = Math.max(...plan.primitives.flatMap(p => p.kind === 'ramp' ? p.points.map(q => q[1]) : []))
      const sails = plan.primitives.filter(p => p.kind === 'sail')
      expect(sails).toHaveLength(3)
      for (const s of sails) {
        expect(isClearOfDrivables(s.x, s.z, s.mastRadius * 1.7, plan.primitives), `mast, seed ${seed}`).toBe(true)
        expect(s.y + s.foot - roadTop).toBeGreaterThan(LEVIATHAN_MIN_CEILING)
      }
    }
  })

  it('lights each sail as one curve at every level of detail', () => {
    const plan = buildTropicHarbour(42)
    const only = { ...plan, primitives: plan.primitives.filter(p => p.kind === 'sail').slice(0, 1) }
    for (const lod of [0, 1, 2, 3] as const) {
      const { positions, normals } = buildSpaceBaseGeometry(only, lod, false).meshes.shell
      // Skip the capped footing below the cloth. Each cloth vertex has one normal per face.
      const seen = new Map<string, Set<string>>()
      const sail = only.primitives[0]
      if (sail.kind !== 'sail') throw Error('Missing sail')
      for (let i = 0; i < positions.length; i += 3) {
        if (positions[i + 1] < sail.y + sail.foot) continue
        // A zero normal draws the cloth beside the mast as a flat dark strip.
        expect(Math.hypot(normals[i], normals[i + 1], normals[i + 2])).toBeCloseTo(1, 3)
        const key = [0, 1, 2].map(k => positions[i + k].toFixed(3)).join()
        const set = seen.get(key) ?? new Set()
        set.add([0, 1, 2].map(k => Math.abs(normals[i + k]).toFixed(3)).join())
        seen.set(key, set)
      }
      expect(seen.size).toBeGreaterThan(12)
      expect([...seen.values()].every(set => set.size === 1), `LOD${lod}`).toBe(true)
    }
  })

  it('stands on a dry beach over a lagoon a vehicle can leave', () => {
    const recipe = lobbyOrbitPlanets().find(p => p.id === 'archipelago')!
    let words = 0
    const data = generateTerrain(canonicalSeed('archipelago'), { ...settingsForRecipe(recipe), spaceBases: 2 }, { onPass: name => { if (name === 'spaceBases') words++ } })
    // A page that hears nothing for six seconds makes the world itself, frozen. The beach has a search of its own.
    expect(words, 'reports from the search for a beach').toBeGreaterThan(50)
    const site = data.spaceBases?.[0]
    expect(site?.archetype).toBe('tropic-harbour')
    const plan = site!.plan!, s = new HeightSampler(data)
    const c = Math.cos(site!.yaw), sn = Math.sin(site!.yaw)
    const ground = (x: number, z: number) => s.heightAt(site!.x + x * c + z * sn, site!.z - x * sn + z * c)
    const ring = (x: number, z: number, r: number) => {
      for (let i = 0; i < 24; i++) {
        const a = i * Math.PI / 12
        expect(ground(x + r * Math.cos(a), z + r * Math.sin(a))).toBeGreaterThan(SEA + 0.8)
      }
    }
    ring(0, 0, HARBOUR_COURT_RADIUS)
    for (const { toe, dir, halfWidth } of groundFeatures(plan).ramps) {
      for (let d = 0; d <= 28; d += 2) for (const side of [-halfWidth, 0, halfWidth]) {
        expect(ground(toe[0] + dir[0] * d - dir[1] * side, toe[1] + dir[1] * d + dir[0] * side)).toBeGreaterThan(SEA + 0.8)
      }
    }
    ring(plan.arrivalDisc!.x, plan.arrivalDisc!.z, PAD_DECK_RADIUS)
    const beds = plan.primitives.flatMap(p =>
      p.kind === 'ramp' ? p.points.filter(q => q[1] > 7).map(q => ground(q[0], q[2]))
        : p.kind === 'sail' ? [ground(p.x, p.z)] : [])
    expect(Math.min(...beds)).toBeGreaterThan(SEA - HARBOUR_MAX_DEPTH)
    expect(beds.filter(y => y < SEA).length).toBeGreaterThan(beds.length / 2)
    // From anywhere under or beside the crescent, between the real columns, back to the court.
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    try {
      const local = (x: number, z: number) => ground(x, z) - site!.y
      attachSpaceBaseCollider(world, buildSpaceBaseGeometry(plan, 1, true, local), { x: 0, y: 0, z: 0 }, 0)
      world.step()
      // A Leviathan's half width, at the height it floats or stands.
      const hull = new RAPIER.Cylinder(0.6, LEVIATHAN_ENVELOPE.width / 2)
      const blocked = (x: number, z: number) => {
        // The court is a deck to drive onto; the walk ends there.
        if (Math.hypot(x, z) < HARBOUR_COURT_RADIUS + 6) return false
        const y = Math.max(local(x, z), SEA - site!.y - 1) + 1.3
        return world.intersectionWithShape({ x, y, z }, { x: 0, y: 0, z: 0, w: 1 }, hull) !== null
      }
      expect(harbourReachesCourt(plan, ground, SEA, blocked)).toBe(true)
    } finally {
      world.free()
    }
    // The bed in the shade of its roads takes no caustics (#1085), on the side the base is turned to; ground
    // the sea floods in play joins it; and a world without the base keeps none of its shade.
    const shadeWorld = new RAPIER.World({ x: 0, y: 0, z: 0 }), bases = new SpaceBaseSystem(new Scene(), shadeWorld, s)
    const shade = (x: number, z: number, sea = SEA) => {
      const wx = site!.x + x * c + z * sn, wz = site!.z - x * sn + z * c
      syncSunCover(undefined, 0, wx, wz, sea, { x: 0, y: 1, z: 0 }, data.size)
      return sunCoverAt(wx, ground(x, z), wz)
    }
    const road = plan.primitives.flatMap(p => p.kind === 'ramp' ? p.points.map(q => ({ x: q[0], z: q[2], clear: site!.y + q[1] - p.thickness - ground(q[0], q[2]) })) : [])
    const wet = road.filter(q => q.clear > 2 && ground(q.x, q.z) < SEA - 1), dry = road.filter(q => q.clear > 2 && ground(q.x, q.z) > SEA + 0.3 && ground(q.x, q.z) < SEA + 2)
    const lagoon = Math.max(...plan.primitives.flatMap(p => p.kind === 'deck' ? [p.x] : [])) / 2
    const altitude = worldLavaAltitude.value
    let clock = 0
    try {
      expect(wet.length).toBeGreaterThan(3)
      for (const q of wet) expect(shade(q.x, q.z)).toBeGreaterThan(0.9)
      expect(shade(lagoon, 0)).toBe(0)
      expect(dry.length).toBeGreaterThan(0)
      setSeaClock(() => clock)
      params.set(worldLavaAltitude.def.id, altitude + 4)
      clock = 1000
      expect(seaSettled()).toBe(true)
      for (const q of dry) expect(shade(q.x, q.z, SEA + 4)).toBeGreaterThan(0.9)
      data.spaceBases = []
      bases.rebuild()
      for (const q of wet) expect(shade(q.x, q.z)).toBe(0)
    } finally {
      params.set(worldLavaAltitude.def.id, altitude)
      setSeaClock()
      snapSeaLevel()
      bases.dispose()
      shadeWorld.free()
    }
  }, 60_000)

  it('refuses a lagoon with a wall round it, and a sea too deep to leave', () => {
    const plan = buildTropicHarbour(42)
    const bowl = (edge: number, bed: number) => (x: number, z: number) => {
      const d = Math.hypot(x, z)
      return d < 24 ? 2.5 : Math.max(bed, 2.5 - (d - 24) * edge)
    }
    expect(harbourReachesCourt(plan, bowl(0.3, -5), SEA)).toBe(true)
    expect(harbourReachesCourt(plan, bowl(8, -5), SEA)).toBe(false)
    expect(harbourReachesCourt(plan, bowl(0.3, -20), SEA)).toBe(false)
  })

  // Report only: HARBOUR_SEEDS=lobby,1,2,3 prints which worlds have a beach, and how large a crescent.
  it.skipIf(!process.env.HARBOUR_SEEDS)('reports how many worlds have a beach that fits', () => {
    const recipe = lobbyOrbitPlanets().find(p => p.id === 'archipelago')!
    const seeds = process.env.HARBOUR_SEEDS!.split(',').map(s => s === 'lobby' ? canonicalSeed('archipelago') : Number(s))
    let fits = 0
    for (const seed of seeds) {
      const start = performance.now()
      const data = generateTerrain(seed, { ...settingsForRecipe(recipe), spaceBases: 2 })
      const base = data.spaceBases?.[0]
      let wet = 0
      if (base) {
        const s = new HeightSampler(data)
        const c = Math.cos(base.yaw), sn = Math.sin(base.yaw)
        const raised = base.plan!.primitives.flatMap(p => p.kind === 'ramp' ? p.points.filter(q => q[1] > 7) : [])
        wet = raised.filter(([x, , z]) =>
          s.heightAt(base.x + x * c + z * sn, base.z - x * sn + z * c) < SEA).length / raised.length
      }
      if (wet > 0.5) fits++
      // The sails shrink with the crescent, so the tallest one gives the size that was chosen.
      const tallest = Math.max(0, ...base?.plan?.primitives.flatMap(p => p.kind === 'sail' ? [p.height] : []) ?? [])
      const seconds = ((performance.now() - start) / 1000).toFixed(1)
      console.log(`harbour seed ${seed}: ${base ? `${wet > 0.5 ? 'lagoon' : 'dry ground'}, ${Math.round(wet * 100)}% over water, footprint ${base.footprintRadius} m, size ${Math.round(tallest / 0.72)}%` : 'no site'}, ${seconds} s`)
    }
    console.log(`harbour over a lagoon on ${fits} of ${seeds.length}`)
    for (const design of ['tropic-harbour', 'geodesic-overpass'] as const) {
      const base = generateWorldSpaceBase(design, 3, 42)
      const plan = withSpaceBaseDistrict(base, design, () => 0)
      const { detail } = gardenDesign('archipelago', plan)
      console.log(design, 'triangles', [0, 1, 2, 3].map(lod =>
        buildSpaceBaseGeometry(plan, lod as 0 | 1 | 2 | 3, false, undefined, detail).triangleCount).join(' '))
    }
  }, 900_000)

  // Report only: HARBOUR_AUDIT=1 checks every pose on the lobby world and says why each was refused.
  it.skipIf(!process.env.HARBOUR_AUDIT)('reports why the lobby world refuses each size', () => {
    const recipe = lobbyOrbitPlanets().find(p => p.id === 'archipelago')!
    const audit: HarbourAudit = { counts: {}, closest: {} }
    harbourAudit.current = audit
    try {
      generateTerrain(canonicalSeed('archipelago'), { ...settingsForRecipe(recipe), spaceBases: 2 })
    } finally {
      harbourAudit.current = null
    }
    for (const scale of HARBOUR_SCALES) {
      const size = `audit ${Math.round(scale * 100)}%`
      console.log(`${size} fits ${audit.counts[scale]?.fits ?? 0}`)
      for (const [why, count] of Object.entries(audit.counts[scale] ?? {}).sort((a, b) => b[1] - a[1])) {
        if (why !== 'fits') console.log(`${size} refused ${count}: ${why}`)
      }
      const best = audit.closest[scale]
      if (!best) { console.log(`${size} no pose reached the way-back check`); continue }
      const at = `closest pose at ${best.x}, ${best.z}, yaw ${best.yaw.toFixed(2)}`
      if (!best.traps.length) { console.log(`${size} ${at}: no traps`); continue }
      const say = (label: string, w: (typeof best.traps)[number]) => console.log(
        `${size} ${at}: ${best.traps.length} trapped spots, ${label} is ${w.why}, depth ${w.depth.toFixed(1)} m, `
        + `slope ${(Math.atan(w.slope) * 180 / Math.PI).toFixed(0)} degrees, ${w.fromEdge.toFixed(1)} m past the edge`)
      say('deepest', best.traps.reduce((a, b) => b.depth > a.depth ? b : a))
      say('steepest', best.traps.reduce((a, b) => b.slope > a.slope ? b : a))
    }
  }, 900_000)
})
