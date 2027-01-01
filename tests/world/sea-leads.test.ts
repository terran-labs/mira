/**
 * Open leads in the Glacial sea ice (#892).
 *
 * Bugs these catch: two players seeing different leads; ice a vehicle drives on where the water
 * says liquid, or water where the ice is solid (the collider and the liquid disagreeing); a lead
 * cut through a spawn pad, a road or a base; a lead in water too shallow for the whales it is for.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { surfaceIceGrip, surfaceIceSlabGrip, surfaceSeaIceFriction, surfaceSeaIceGrip, worldGravity } from '../../shared/params'
import { Omega } from '../../src/vehicles/omega/Omega'
import { gripAt, surfaceGrip, wetGrip } from '../../src/vehicles/surfaceGrip'
import { glacialFieldPhases } from '../../src/world/terrain/glacialFields'
import { harness } from '../vehicles2/harness'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import {
  GREAT_MIN_LENGTH, LEAD_KIND, LEAD_LAND_CLEAR, LEAD_MIN_DEPTH, LEAD_SITE_CLEAR, LEAD_WATER_EPS, RAGGED_AMP, SHELF_BED_CLEAR, SHELF_UNDER_BED, leadOpenAt, leadRawEdgeAt, raggedHash, raggedNoise, iceTopAt, iceTopGrid, leadEdgeAt, nearestLead, planLeads, shelfGeometry,
  type LeadOptions, type LeadPlan, type LeadPoint,
} from '../../src/world/terrain/seaLeads'
import { seaFloeBasinSize, seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadGreatLength, seaLeadGreatWidth, seaLeadLength, seaLeadPools, seaLeadRagged, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { createSeaIceColliders, seaLeadEdgeFromSlots, updateSeaLeadSlots } from '../../src/world/terrain/seaIce'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
const options = (): LeadOptions => ({
  leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value, length: seaLeadLength.value, shelf: seaLeadShelf.value,
  great: seaLeadGreatCount.value, greatLength: seaLeadGreatLength.value, greatWidth: seaLeadGreatWidth.value,
  basins: seaFloeBasins.value, basinSize: seaFloeBasinSize.value, ragged: seaLeadRagged.value,
})

beforeAll(initPhysics)
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function glacial(seed: number) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  return { data, sea: seaLevel() }
}
const wrap = (d: number, size: number) => d - size * Math.round(d / size)

describe('leads are seeded and the same for everyone', () => {
  it.each(SEEDS)('seed %i plans leads, and two plans built apart are identical', seed => {
    const { data, sea } = glacial(seed)
    const a = planLeads(data, sea, options()), b = planLeads(data, sea, options())
    expect(a.count).toBeGreaterThan(0)
    expect(Array.from(b.caps)).toEqual(Array.from(a.caps))
  })
})

describe('leads keep their distance', () => {
  it.each(SEEDS)('seed %i: deep water under every lead, and well clear of land, pads, roads and bases', seed => {
    const { data, sea } = glacial(seed)
    const plan = planLeads(data, sea, options())
    const sampler = new HeightSampler(data)
    const sites: [number, number][] = []
    for (const p of [...data.layout.spawns, ...data.layout.routeAnchors]) sites.push([p.x, p.z])
    for (const r of data.roads) for (const p of r.points) sites.push([p.x, p.z])
    for (const b of data.spaceBases ?? []) sites.push([b.x, b.z])
    for (let c = 0; c < plan.count; c++) {
      const [ax, az, bx, bz, r] = Array.from(plan.caps.subarray(c * 5, c * 5 + 5))
      for (const u of [0, 0.5, 1]) {
        const x = ax + (bx - ax) * u, z = az + (bz - az) * u
        expect(sampler.heightAt(x, z)).toBeLessThan(sea - LEAD_MIN_DEPTH)
        // Every site lies outside the lead by the clearance (a site point against the capsule).
        for (const [sx, sz] of sites) expect(Math.hypot(wrap(sx - x, data.size), wrap(sz - z, data.size)) - r).toBeGreaterThan(LEAD_SITE_CLEAR - (u === 0.5 ? Math.hypot(bx - ax, bz - az) / 2 : 0) - 1e-6)
        // No land within the land clearance of the lead's edge, sampled round it.
        for (let k = 0; k < 16; k++) {
          const ang = k / 16 * Math.PI * 2
          expect(sampler.heightAt(x + Math.cos(ang) * (r + LEAD_LAND_CLEAR * 0.9), z + Math.sin(ang) * (r + LEAD_LAND_CLEAR * 0.9))).toBeLessThan(sea)
        }
      }
    }
  })
})

describe('what you drive on and where the water is agree', () => {
  it.each([373048, 4242])('seed %i: a ray onto the ice collider lands on the ice top, and the ice top is below the sea exactly where a lead is', seed => {
    const { data, sea } = glacial(seed)
    const plan: LeadPlan = planLeads(data, sea, options())
    const tops = iceTopGrid(data, plan)
    const world = createWorld(9.81)
    try {
      createTerrainCollider(world, data, 0, 0)
      createSeaIceColliders(world, data, 0, 0, sea, tops)
      world.step()
      const sampler = new HeightSampler(data)
      let inWater = 0
      for (let c = 0; c < plan.count; c++) {
        const [ax, az, bx, bz, r] = Array.from(plan.caps.subarray(c * 5, c * 5 + 5))
        // A cross through the capsule's middle, out past its edge: open water, shelf and solid ice.
        const mx = (ax + bx) / 2, mz = (az + bz) / 2
        for (let k = -24; k <= 24; k++) {
          // On the tile: a wide basin by its edge reaches past the window the test's colliders cover.
          const x = wrap(mx + k * (r + 12) / 24, data.size), z = wrap(mz + (k % 3) * 1.7, data.size)
          const ray = new RAPIER.Ray({ x, y: sea + 50, z }, { x: 0, y: -1, z: 0 })
          const hit = world.castRay(ray, 200, true)
          expect(hit).not.toBeNull()
          const top = Math.max(sampler.heightAt(x, z), iceTopAt(data, tops, x, z))
          expect(Math.abs(sea + 50 - hit!.timeOfImpact - top)).toBeLessThan(0.02)
          // Below the sea is water, and only inside a lead.
          const water = iceTopAt(data, tops, x, z) < sea - LEAD_WATER_EPS
          if (water) {
            inWater++
            expect(leadEdgeAt(plan, x, z)).toBeLessThan(data.cell * 1.5)
            expect(hit!.collider.friction()).toBeCloseTo(1)
          } else expect(leadEdgeAt(plan, x, z)).toBeGreaterThan(-data.cell * 1.5)
        }
      }
      expect(inWater).toBeGreaterThan(0)
    } finally { world.free() }
  })
})

describe('great leads and floe basins (#1019)', () => {
  it('every shape has a kind, every test world has a great lead of 400 m or more, and basins are planned', () => {
    let great = 0, basins = 0
    const perSeed: string[] = []
    for (const seed of SEEDS) {
      const { data, sea } = glacial(seed)
      const plan = planLeads(data, sea, options())
      expect(plan.kinds.length).toBe(plan.shapes.length - 1)
      // Reported, not asserted: the counts are tuning (sea.leads.greatCount, sea.floes.basins).
      const lengths: number[] = []
      for (let s = 0; s < plan.kinds.length; s++) {
        const k = plan.kinds[s]
        if (k === LEAD_KIND.great) {
          great++
          let len = 0
          for (let c = plan.shapes[s]; c < plan.shapes[s + 1]; c++) len += Math.hypot(plan.caps[c * 5 + 2] - plan.caps[c * 5], plan.caps[c * 5 + 3] - plan.caps[c * 5 + 1])
          expect(len).toBeGreaterThanOrEqual(GREAT_MIN_LENGTH)
          lengths.push(Math.round(len))
        }
        if (k === LEAD_KIND.basin) basins++
      }
      // The owner asked for "giant cracks in this ice": a Glacial world without one falls short.
      expect(lengths.length, `seed ${seed}: great leads`).toBeGreaterThan(0)
      perSeed.push(`seed ${seed}: ${lengths.length} great leads [${lengths.join(', ')} m], ${plan.kinds.filter(k => k === LEAD_KIND.basin).length} basins`)
    }
    // The bug: with the length slider at its least, every complete crack fell under the 400 m floor and was dropped.
    const { data, sea } = glacial(SEEDS[0])
    expect([...planLeads(data, sea, { ...options(), greatLength: 300 }).kinds]).toContain(LEAD_KIND.great)
    console.info(`great leads and basins per seed:\n${perSeed.join('\n')}`)
    expect(great).toBeGreaterThan(0)
    expect(basins).toBeGreaterThan(0)
  })

  it('leadOpenAt is deep water inside, ice outside, and never changes faster than a metre a metre', () => {
    const { data, sea } = glacial(373048)
    const plan = planLeads(data, sea, options())
    const [ax, az, bx, bz, r] = Array.from(plan.caps.subarray(0, 5))
    const mx = (ax + bx) / 2, mz = (az + bz) / 2
    let prev = NaN
    for (let k = 0; k <= 80; k++) {
      const x = mx + (k / 80) * (r + 20), v = leadOpenAt(plan, x, mz, 3)
      if (Number.isFinite(prev)) expect(Math.abs(v - prev)).toBeLessThanOrEqual((r + 20) / 80 + 1e-9)
      prev = v
    }
    expect(leadOpenAt(plan, mx + r + 20, mz, 3)).toBeLessThan(0)
  })
})

describe('the cast can find a lead cheaply', () => {
  it('nearestLead reports a point on the lead, its heading and the distance to its edge', () => {
    const { data, sea } = glacial(373048)
    const plan = planLeads(data, sea, options())
    const [ax, az, bx, bz] = Array.from(plan.caps.subarray(0, 4))
    const out: LeadPoint = { x: 0, z: 0, hx: 0, hz: 0, edge: 0, open: 0 }
    const got = nearestLead(plan, (ax + bx) / 2 + 3, (az + bz) / 2, 200, out)
    expect(got).not.toBeNull()
    expect(Math.hypot(out.hx, out.hz)).toBeCloseTo(1, 6)
    expect(out.edge).toBeCloseTo(leadRawEdgeAt(plan, (ax + bx) / 2 + 3, (az + bz) / 2), 6)
  })
})

describe('what is drawn open is what the physics calls water', () => {
  it.each([373048, 4242])('seed %i: across each lead and its shelf, the ice is cut exactly where the water is liquid', seed => {
    const { data, sea } = glacial(seed)
    const plan = planLeads(data, sea, options())
    const tops = iceTopGrid(data, plan)
    let checked = 0
    for (let c = 0; c < plan.count; c++) {
      const [ax, az, bx, bz, r] = Array.from(plan.caps.subarray(c * 5, c * 5 + 5))
      const mx = (ax + bx) / 2, mz = (az + bz) / 2
      // The look's uniforms as the camera standing at this lead would set them.
      updateSeaLeadSlots(plan.caps, plan.shapes, plan.shelf, data.size, mx, mz, sea, plan)
      for (let k = -30; k <= 30; k++) {
        const x = mx + k * (r + 8) / 30, z = mz + (k % 4) * 1.3
        const edge = leadEdgeAt(plan, x, z)
        if (Math.abs(edge) < 0.12) continue // the 8 cm band where the shelf meets the surface
        const drawnOpen = seaLeadEdgeFromSlots(x, z) < 0
        const water = iceTopAt(data, tops, x, z) < sea - LEAD_WATER_EPS
        // The hole is drawn exactly at the plan's edge.
        expect(drawnOpen).toBe(edge < 0)
        // Water to the physics only inside the drawn hole, and everywhere past its first cell: ice
        // is never drawn over water, and the first cell is the shelf showing just under the surface.
        if (water) expect(edge).toBeLessThan(0)
        if (edge < -data.cell - 0.12) expect(water).toBe(true)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(100)
  })

  it('the shelf mesh never lies on the bed: clear above it, or sunk under the ground', () => {
    // The bug: shelf and ground on one plane cut through each other in grey and pale triangles.
    // At the default grade no lead on these worlds is wide enough to reach the floor, so one world
    // also has the steepest shelf the slider allows, where the broad basins do.
    let floor = 0
    for (const [seed, grade] of [...SEEDS.map(s => [s, seaLeadShelf.value]), [4242, 6]]) {
      const { data, sea } = glacial(seed)
      const plan = planLeads(data, sea, { ...options(), shelf: grade })
      const shelf = shelfGeometry(data, plan, iceTopGrid(data, plan))
      expect(shelf).not.toBeNull()
      const p = shelf!.positions, n = data.resolution, half = data.size / 2
      for (let v = 0; v < p.length; v += 3) {
        const i = Math.round((p[v + 2] + half) / data.cell) * n + Math.round((p[v] + half) / data.cell)
        const above = p[v + 1] - data.heights[i]
        if (above < 0) { expect(above).toBeCloseTo(-SHELF_UNDER_BED, 5); floor++ } else expect(above).toBeGreaterThan(SHELF_BED_CLEAR - 1e-4)
        expect(p[v + 1]).toBeLessThan(sea)
      }
    }
    expect(floor).toBeGreaterThan(0)
  })

  it.each(SEEDS)('seed %i: wherever the ice is cut away and there is ice underfoot, that ice is drawn', seed => {
    // The bug: a dark sawtooth of deep water along every edge, up to a grid cell wide, that a buggy drove across.
    const { data, sea } = glacial(seed)
    const plan = planLeads(data, sea, options()), tops = iceTopGrid(data, plan), shelf = shelfGeometry(data, plan, tops)!
    const n = data.resolution, half = data.size / 2, drawn = new Uint8Array(n * n)
    for (let t = 0; t < shelf.indices.length; t += 6) {
      // The first corner of each cell's first triangle is the cell's own corner (00).
      const v = shelf.indices[t] * 3
      drawn[Math.round((shelf.positions[v + 2] + half) / data.cell) * n + Math.round((shelf.positions[v] + half) / data.cell)] = 1
    }
    let beside = 0
    for (let c = 0; c < plan.count; c++) for (let k = 0; k < 64; k++) {
      // Out from the capsule's middle and ends, to just inside the drawn edge.
      const [ax, az, bx, bz, r] = plan.caps.subarray(c * 5, c * 5 + 5), along = (k % 3) / 2, turn = k * 2.399963
      const ox = ax + (bx - ax) * along, oz = az + (bz - az) * along
      let reach = 0
      while (reach < r + 8 && leadEdgeAt(plan, ox + Math.cos(turn) * (reach + 0.5), oz + Math.sin(turn) * (reach + 0.5)) < 0) reach += 0.5
      const x = ox + Math.cos(turn) * reach, z = oz + Math.sin(turn) * reach
      const wrap = (v: number) => v - data.size * Math.floor((v + half) / data.size)
      const ix = Math.floor((wrap(x) + half) / data.cell), iz = Math.floor((wrap(z) + half) / data.cell)
      if (ix > n - 2 || iz > n - 2 || leadEdgeAt(plan, x, z) >= 0) continue
      expect(drawn[iz * n + ix], `${x.toFixed(1)}, ${z.toFixed(1)}`).toBe(1)
      beside++
    }
    expect(beside).toBeGreaterThan(100)
  })

  it.each(SEEDS)('seed %i: the shelf tiles hold every triangle once, each inside its own circle', seed => {
    // The bug: a tile hidden as over the horizon or behind the camera while ice of its own is in view.
    const { data, sea } = glacial(seed)
    const plan = planLeads(data, sea, options()), { positions: p, indices, tiles } = shelfGeometry(data, plan, iceTopGrid(data, plan))!
    let next = 0
    for (const t of tiles) {
      expect(t.start).toBe(next)
      next += t.count
      for (let i = t.start; i < next; i++) {
        const v = indices[i] * 3
        if (Math.hypot(p[v] - t.cx, p[v + 2] - t.cz) > t.radius + 1e-3 || p[v + 1] < t.bottom - 1e-4) throw new Error(`a point of the tile at ${t.cx}, ${t.cz} lies outside it`)
      }
    }
    expect(next).toBe(indices.length)
  })

  it('with no leads planned, nothing is cut and there is no shelf', () => {
    const { data, sea } = glacial(373048)
    const plan = planLeads(data, sea, { ...options(), leads: 0, pools: 0, great: 0, basins: 0 })
    expect(plan.count).toBe(0)
    updateSeaLeadSlots(plan.caps, plan.shapes, plan.shelf, data.size, 0, 0, sea, plan)
    expect(seaLeadEdgeFromSlots(0, 0)).toBeGreaterThan(0)
    expect(shelfGeometry(data, plan, iceTopGrid(data, plan))).toBeNull()
  })
})

describe('the ragged edge (#892)', () => {
  it('hashes exactly as the shader does in unsigned 32-bit arithmetic', () => {
    // The shader's u32 multiply and shifts, written with BigInt modulo 2^32.
    const M = 0xffffffffn
    const mul = (a: bigint, b: bigint) => (a * b) & M
    const ref = (i: number, j: number, s: number): number => {
      let h = mul(BigInt(i), 0x27d4eb2dn) ^ mul(BigInt(j), 0x165667b1n) ^ BigInt(s)
      h = mul(h ^ (h >> 15n), 0x2c1b3c6dn)
      h = mul(h ^ (h >> 12n), 0x297a2d39n)
      h ^= h >> 15n
      return Number(h >> 8n) * (2 / 16777216) - 1
    }
    for (let k = 0; k < 2000; k++) {
      const i = (k * 7919) % 760, j = (k * 104729) % 760, s = (k * 2654435761) % 16777216
      expect(raggedHash(i, j, s)).toBe(ref(i, j, s))
    }
  })

  it('wraps with the world: no seam at the tile edge, and the same edge at x and x plus the tile', () => {
    const { data, sea } = glacial(373048)
    const plan = planLeads(data, sea, options())
    const size = data.size, half = size / 2
    for (let k = 0; k < 200; k++) {
      const z = -half + (k + 0.37) * size / 200
      // Across the seam the noise is continuous.
      expect(Math.abs(raggedNoise(half - 1e-7, z, size, plan.raggedCells, plan.raggedSeeds) - raggedNoise(-half, z, size, plan.raggedCells, plan.raggedSeeds))).toBeLessThan(1e-4)
      expect(Math.abs(raggedNoise(z, half - 1e-7, size, plan.raggedCells, plan.raggedSeeds) - raggedNoise(z, -half, size, plan.raggedCells, plan.raggedSeeds))).toBeLessThan(1e-4)
    }
    for (let c = 0; c < plan.count; c += 3) {
      const x = plan.caps[c * 5] + 1.7, z = plan.caps[c * 5 + 1] - 2.3
      const e = leadEdgeAt(plan, x, z)
      expect(leadEdgeAt(plan, x + size, z)).toBeCloseTo(e, 6)
      expect(leadEdgeAt(plan, x, z - size)).toBeCloseTo(e, 6)
    }
  })

  it('moves the edge by no more than its amplitude, and by metres where it counts', () => {
    const { data, sea } = glacial(4242)
    const plan = planLeads(data, sea, options())
    let most = 0
    for (let c = 0; c < plan.count; c++) for (let k = 0; k < 12; k++) {
      const x = plan.caps[c * 5] + (k - 6) * 3.1, z = plan.caps[c * 5 + 1] + (k % 5) * 2.9
      const raw = leadRawEdgeAt(plan, x, z)
      if (raw > 14) continue
      const moved = Math.abs(leadEdgeAt(plan, x, z) - raw)
      expect(moved).toBeLessThanOrEqual(RAGGED_AMP * plan.ragged + 1e-9)
      most = Math.max(most, moved)
    }
    expect(most).toBeGreaterThan(1.5)
    // A clean cut when turned off.
    const clean = planLeads(data, sea, { ...options(), ragged: 0 })
    const [ax, az] = clean.caps
    expect(leadEdgeAt(clean, ax + 3, az)).toBe(leadRawEdgeAt(clean, ax + 3, az))
  })
})

describe('where a frozen sea has water', () => {
  function frozenSea(seed: number) {
    const { data, sea } = glacial(seed)
    const leads = new LeadKeeper()
    leads.sync(data, 1, true)
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data, sampler: new HeightSampler(data), version: 1, leads, iceTop: sea, restSurface: 0, restGround: 0,
      game: {}, surfaceNormal: new Vector3(), surfaceQuery: {}, snowQuery: {}, glacialPhases: glacialFieldPhases(seed),
      inlandBoundsVer: -1, hasInland: false, inlandMinX: Infinity, inlandMaxX: -Infinity, inlandMinZ: Infinity, inlandMaxZ: -Infinity,
      liquidCacheX: new Float64Array(8), liquidCacheZ: new Float64Array(8), liquidCacheSurf: new Float64Array(8), liquidCacheGround: new Float64Array(8),
      liquidCacheCode: new Int8Array(8), liquidCacheCount: 0, liquidCacheHead: 0, liquidCacheSea: NaN, liquidCacheVer: -1, liquidCacheKind: -1,
      liquidCacheFrozen: false, liquidCacheSeated: false, riversCacheSea: NaN, riversCacheVer: -1, riversCacheSeated: false, riversCacheLines: undefined,
      bodies: {
        sea: { kind: 'sea', liquid: 'water', frozen: true }, inland: { kind: 'inland', liquid: 'water', frozen: false },
        lead: { kind: 'sea', liquid: 'water', frozen: false, still: true },
      },
    }) as ProceduralTerrain
    return { data, sea, terrain, leads }
  }

  it('keeps the ice sheet, floating slab, frozen river and land ice slippery but wets the bed below', () => {
    const { terrain, sea, data, leads } = frozenSea(634380)
    const sampler = new HeightSampler(data)
    let sheet = false, land = false
    for (let i = 0; i < data.heights.length && !(sheet && land); i += 7) {
      const x = (i % data.resolution) * data.cell - data.size / 2
      const z = Math.floor(i / data.resolution) * data.cell - data.size / 2
      const bed = sampler.heightAt(x, z)
      if (!land && bed > sea + 2 && terrain.groundAt(x, bed, z) === 'ice') {
        expect(gripAt(terrain, x, z, bed)).toBeCloseTo(surfaceIceGrip.value)
        land = true
      }
      if (sheet || bed >= sea - 2 || !terrain.isSeaIceAt(x, z, sea)) continue
      expect(gripAt(terrain, x, z, sea)).toBeCloseTo(surfaceSeaIceGrip.value)
      expect(terrain.surfaceAt(x, z)).toBe('ice')
      sheet = true
      const kind = terrain.groundAt(x, bed, z)
      expect(['sand', 'rock']).toContain(kind)
      expect(gripAt(terrain, x, z, bed)).toBeCloseTo(surfaceGrip[kind].value * wetGrip.value)
    }
    expect({ sheet, land }).toEqual({ sheet: true, land: true })
    const x = 600.7, z = -733
    // Opposite shelves can meet above the bed across an entire lead. Put this fixture's
    // shelf below the actual bed to exercise open water independently of lead width.
    const bed = sampler.heightAt(x, z)
    leads.tops!.fill(bed - 1)
    expect(terrain.heightAt(x, z)).toBeCloseTo(bed)
    expect(terrain.liquidKindAt(x, z)).toBe('water')
    const kind = terrain.groundAt(x, bed, z)
    expect(['sand', 'rock']).toContain(kind)
    expect(gripAt(terrain, x, z, bed)).toBeCloseTo(surfaceGrip[kind].value * wetGrip.value)
    terrain.slabGripAt = (_x, y) => y === sea ? 1 : 0
    expect(gripAt(terrain, x, z, sea)).toBeCloseTo(surfaceIceSlabGrip.value)
    expect(gripAt(terrain, x, z, bed)).toBeCloseTo(surfaceGrip[kind].value * wetGrip.value)
    Object.assign(terrain, { inlandIceHeightAt: () => sea + 5 })
    expect(gripAt(terrain, x, z, sea + 5)).toBeCloseTo(surfaceIceGrip.value)
  })

  it('leaves the ice as solid as it was when somebody shapes the land, and cuts it again over a lead they shape (#1504)', () => {
    const { terrain, data, sea, leads } = frozenSea(634380), world = createWorld(-9.81)
    const its = Object.assign(terrain, {
      game: { world }, ice: [], iceGrid: 0, iceFrozen: false, iceBuiltTops: null, colliderX: 0, colliderZ: 0, *handOverLeads() {},
    }) as unknown as { data: typeof data; version: number; ice: RAPIER.Collider[]; syncIce(): void }
    const { resolution: n, cell, size } = data, solid = () => its.ice.map(c => c.handle)
    /** The same world with a hill 3 m high round the point `i` of its grid. */
    const shape = (i: number) => {
      const heights = data.heights.slice()
      for (const j of [i, i - 1, i + 1, i - n, i + n]) heights[j] += 3
      its.data = { ...data, heights, made: data }
      its.version++
      its.syncIce()
    }
    try {
      its.syncIce()
      const first = solid()
      expect(first.length).toBeGreaterThan(0)
      shape(data.heights.findIndex((h, i) => h > sea + 5 && i > 2 * n))
      expect(solid()).toEqual(first)
      shape(Math.round((-733 + size / 2) / cell) * n + Math.round((600.7 + size / 2) / cell))
      expect(solid()).not.toEqual(first)
      expect(leads.tops).toEqual(iceTopGrid(its.data, leads.plan))
      const fresh = createSeaIceColliders(createWorld(-9.81), its.data, 0, 0, leads.plan.sea, leads.tops)
      expect(its.ice.map(c => c.vertices())).toEqual(fresh.map(c => c.vertices()))
      surfaceSeaIceFriction.value = 0.5
      its.syncIce()
      expect(its.ice.some(c => Math.abs(c.friction() - 0.5) < 1e-6), 'the host makes the ice less slippery').toBe(true)
    } finally { world.free(); surfaceSeaIceFriction.value = surfaceSeaIceFriction.def.default }
  })

  it('Omega climbs the submerged hill on Lunoix IX from rest under throttle (#1471)', () => {
    const { terrain, data, leads, sea } = frozenSea(634380)
    const h = harness(worldGravity.value, false)
    try {
      createTerrainCollider(h.world, data)
      const [sheet] = createSeaIceColliders(h.world, data, 0, 0, sea, leads.tops)
      expect(sheet.friction()).toBeCloseTo(surfaceSeaIceFriction.value)
      h.world.step()
      const x = 600.7, z = -733, y = -2.8
      const height = terrain.heightAt.bind(terrain)
      const dx = height(x + 2, z) - height(x - 2, z), dz = height(x, z + 2) - height(x, z - 2)
      const heading = Math.atan2(-dx, -dz)
      expect(terrain.liquidKindAt(x, z)).toBe('water')
      expect(terrain.groundAt(x, y, z)).not.toBe('ice')
      expect(gripAt(terrain, x, z, height(x, z))).toBeCloseTo(surfaceGrip.sand.value * wetGrip.value)
      Object.assign(h.terrain, {
        size: data.size, heightAt: height, normalAt: terrain.normalAt.bind(terrain),
        liquidHeightAt: terrain.liquidHeightAt.bind(terrain), liquidKindAt: terrain.liquidKindAt.bind(terrain),
        groundAt: terrain.groundAt.bind(terrain), isSeaIceAt: terrain.isSeaIceAt.bind(terrain),
        slabGripAt: terrain.slabGripAt.bind(terrain), iceSurfaceLevel: sea,
      })
      const omega = new Omega(h.game, h.terrain, new Vector3(x, y, z), heading, 3)
      omega.isLocal = false
      h.step(omega, 55)
      expect(omega.wheelsGrounded).toBeGreaterThan(0)
      omega.input.y = 1
      // Reach the lip under power. Leave acceleration and top speed free to change.
      for (let i = 0; i < 500; i++) {
        h.step(omega)
        const p = omega.body.translation()
        if (height(p.x, p.z) >= sea - LEAD_WATER_EPS) return
      }
      throw new Error('Omega could not drive out of the lead')
    } finally { h.world.free() }
  })

  it('its resting level is there in the open leads and nowhere on solid ice, as its live surface is', () => {
    // Bug caught: the resting level was the sea's over solid ice too, so no bot planned a way across the ice.
    const { terrain, sea, leads } = frozenSea(373048)
    const { plan } = leads
    let open = 0, solid = 0
    for (let c = 0; c < plan.count; c++) {
      const [ax, az, bx, bz, r] = Array.from(plan.caps.subarray(c * 5, c * 5 + 5)), x = (ax + bx) / 2, z = (az + bz) / 2
      for (const px of [x, x + r + 30, x - r - 30]) {
        const water = terrain.liquidKindAt(px, z) === 'water', level = terrain.liquidLevelAt(px, z)
        if (water) { expect(level).toBeCloseTo(sea, 6); open++ } else { expect(level).toBe(-Infinity); solid++ }
      }
    }
    expect(open).toBeGreaterThan(20)
    expect(solid).toBeGreaterThan(20)
  })
})
