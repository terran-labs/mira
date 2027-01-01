/**
 * Where a world's prototype cavern goes, and the portal it cuts into the ground (issue #288).
 *
 * Layer 1 of the cave foundation, the part that touches the height grid. The pass picks one
 * hillside per world, keeps a copy of the ground under it, and carves the cavern's floor into
 * `data.heights`: a level-floored pit the shape of the tunnel and chamber, open to the slope at
 * the mouth. The drawn roof, walls and the hill's skin over the pit come from the rock field
 * (cavernVolume.ts), built from the copy.
 *
 * The floor stays in the height grid on purpose. `heightAt`, the Rapier heightfield, the chase
 * camera, bots and the nets for broken states (AGENTS.md, nothing but physics moves a player)
 * all read the grid, so inside the cavern the ground they know is the floor a vehicle is on.
 *
 * Behind `terrain.caves` (shared/previewParams.ts): off, this pass leaves `data.caverns` empty
 * and touches nothing.
 *
 * Pure TypeScript with zero Three.js, DOM or Rapier imports, deterministic (see ../noise.ts).
 */
import { type TerrainData, type TerrainPass, rimRadius } from '../generate'
import { smoothstep, subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { INSET_CARVE_ROAD_CLEAR } from '../terrainInsets'
import { HeightSampler } from '../sampler'
import { KIND_VOLCANIC } from '../settings'
import { wrapDelta } from '../../../../shared/wrap'
import { clearOfBase } from '../../architecture/baseFootprint'
import {
  CAVERN_REACH, FLOOR_MARGIN, PIT_EDGE, type CavernArchetype, type CavernPlacement,
  centreline, chamberCentreS, deriveOpeningParams, floorAt, groundBefore, hasChamber, magmaBasinDrop, springBed, outsidePlanReach, planDistance, planReachBoxes, planReachWindow, toLocal, toWorld, clearOfCaves
} from './cavernShape'
import { findVolcanoChambers } from './volcanoChambers'
import { approachRefusedAt, MAX_MOUTH_LOWER, reachableMouthFloor, searchPoints } from './mouthApproach'
import { attachCavernBranches, attachCavernNetworkEnhancements, extendCavernDescent, flankCircuit, findHillsideBurrows, isPreSierraSavedAlpine } from './hillsideBurrows'
import { drivableReach, publicYetiMeadow } from '../../creatures/glacialFauna/yetiVista'
import { plantMarsRocks } from '../marsRockLayout'
import { LOOK_MARS } from '../marsRegolith'
import { LOOK_GLACIAL } from '../glacialFields'
import { bestWelcomeMeadow, planVillageHall, restoreGroundPatch, upgradeGlacialYetiHomeCave } from './yetiHomeCave'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

/**
 * Biomes that get carved hillside caverns and valley-to-valley through-mountain crystal tunnels
 * (#288, #662): Volcanic (0), Desert (1), Alpine (2), Archipelago (3), Ice (4), Obsidian (5),
 * Badlands (6), Mire (8), and Mars (9). Exterior mountain roofs use biome-matched ground shading
 * via `groundColourPair` while keeping dry-portal and water-clearance invariants on ocean/river worlds.
 */
export const CAVERN_LOOKS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 8, 9]
/** All 10 biome looks (including airless Moon = 7 regolith lava-tubes) eligible for hillside burrows (#705 Phase 4). */
export const BURROW_LOOKS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

/** Sizes of the prototype, in metres. */
const SHAPE = {
  length: 58, tunnelHalf: 6.5, tunnelHeight: 6.2,
  chamberLong: 19, chamberWide: 16, chamberHeight: 12, apron: 12, bend: 9,
} as const

/** The ground is sunk by up to this much in a ring round the pit, so the hill's skin stands clear of it. */
const RING_DEPTH = 1.2
const CHAMBER_RING_COS = new Float64Array(9)
const CHAMBER_RING_SIN = new Float64Array(9)
for (let k = 0; k < 8; k++) {
  const a = (k * Math.PI) / 4
  CHAMBER_RING_COS[k] = Math.cos(a) * 0.9
  CHAMBER_RING_SIN[k] = Math.sin(a) * 0.9
}
CHAMBER_RING_COS[8] = 0
CHAMBER_RING_SIN[8] = 0
const EMPTY_F32 = new Float32Array(0)

/** True where (x, z) is within `margin` metres of a cavern's cavity in plan. Scenery keeps out. */
const nearCavernLocal = { s: 0, t: 0 }

export function nearCavern(data: TerrainData, x: number, z: number, margin: number, belowRoofAt?: number): boolean {
  const caverns = data.caverns
  if (!caverns || caverns.length === 0) return false
  for (const c of caverns) {
    if (nearOneCavern(data, c, x, z, margin, belowRoofAt)) return true
    // Reserve the fire circle and graded drive for the family before scenery
    // scatters. A roof query still measures only the actual rock.
    const a = c.yetiSanctuary
    if (!a || belowRoofAt !== undefined) continue
    const dx = wrapDelta(a.terraceX, x, data.size), dz = wrapDelta(a.terraceZ, z, data.size)
    const along = Math.min(54, Math.max(-26, dx * a.outX + dz * a.outZ))
    if (dx * dx + dz * dz < (margin + 6) ** 2 ||
        (dx - along * a.outX) ** 2 + (dz - along * a.outZ) ** 2 < (margin * .55 + 2) ** 2) return true
  }
  return false
}

/** nearCavern for one placement; the cavern family's plan test in the terrain inset registry (#762). */
export function nearOneCavern(data: TerrainData, c: CavernPlacement, x: number, z: number, margin: number, belowRoofAt?: number): boolean {
  if (!Number.isFinite(x + z + margin) || (belowRoofAt !== undefined && !Number.isFinite(belowRoofAt))) return false
  const dx = wrapDelta(x, c.centreX, data.size), dz = wrapDelta(z, c.centreZ, data.size)
  if (dx * dx + dz * dz > (c.clearRadius + margin) * (c.clearRadius + margin)) return false
  const cx = c.centreX - dx, cz = c.centreZ - dz
  toLocal(c, cx, cz, nearCavernLocal)
  // Trees, stones and roads may stand over a deep room: for them a great cave is only where it comes near the land.
  if (c.deep?.near && belowRoofAt === undefined) {
    const { s, t } = nearCavernLocal
    return c.deep.near.some(k => (s - k.s) ** 2 + (t - k.t) ** 2 < (k.radius + margin) ** 2)
  }
  if (planDistance(c, nearCavernLocal.s, nearCavernLocal.t) >= margin) return false
  // From the entry portal to the exit portal (or chamber back), the hillside roofs the tunnel.
  // A vehicle on top of the mountain is in daylight.
  const insideSpan = nearCavernLocal.s >= c.portal && (c.exitPortal === undefined || nearCavernLocal.s <= c.exitPortal)
  return belowRoofAt === undefined || (insideSpan && belowRoofAt < groundBefore(c, data.cell, data.size / 2, cx, cz))
}

/**
 * True where (x, z) is by a cave whose rock is joined to the ground it stands in (a cavern, or a
 * spring cave welded into its slope with `terrain.caves` on). The drawn ground there must be
 * the ground the join was built on, so the terrain mesh keeps its plain cells (cliffSubdivision.ts).
 */
export function nearWeldedRock(data: TerrainData, x: number, z: number): boolean {
  if (!Number.isFinite(x + z)) return false
  // Bare terrain data (a tool or a test with heights alone) has no settings, and no caves.
  if (!data.settings?.caves) return false
  if (nearCavern(data, x, z, CAVERN_REACH + data.cell)) return true
  for (const c of data.caves ?? []) {
    const dx = wrapDelta(x, c.x, data.size), dz = wrapDelta(z, c.z, data.size)
    const r = c.clearRadius + 10
    if (dx * dx + dz * dz < r * r) return true
  }
  return false
}

/**
 * How much rock stands over the cavern's floor at local (s, t), or -1 where the site fails.
 * Reads the uncarved ground.
 */
function cover(s: HeightSampler, c: CavernPlacement, ls: number, lt: number, w: { x: number; z: number }): number {
  toWorld(c, ls, lt, w)
  return s.heightAt(w.x, w.z) - floorAt(c, ls)
}

function clearOfEverything(data: TerrainData, x: number, z: number): boolean {
  const size = data.size
  const far = (ox: number, oz: number, r: number) => {
    const dx = wrapDelta(x, ox, size), dz = wrapDelta(z, oz, size)
    return dx * dx + dz * dz >= r * r
  }
  const n = data.resolution, half = size / 2
  const ix = Math.min(n - 1, Math.max(0, Math.round((x + half) / data.cell)))
  const iz = Math.min(n - 1, Math.max(0, Math.round((z + half) / data.cell)))
  if (data.roadDist[iz * n + ix] < 34) return false
  const v = data.layout.volcano
  if (!far(v.x, v.z, rimRadius(v) * 2.2 + 70)) return false
  const lake = data.lava.lake
  if (lake && !far(lake.x, lake.z, lake.radius + 45)) return false
  for (const p of data.lava.pools) if (!far(p.x, p.z, p.radius + 34)) return false
  for (const r of data.lava.rivers) {
    const pad = r.cascade ? 56 : 40
    const b = r.bounds
    if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
      const minR = r.cascade ? r.width * 0.5 + 48 : r.width * 0.5 + 34
      if (distanceToPolylineCapped(r.points, false, x, z, minR) < minR) return false
    }
    if (r.source && !far(r.source.x, r.source.z, r.source.radius + 36)) return false
    if (r.pool && !far(r.pool.x, r.pool.z, r.pool.radius + 36)) return false
  }
  for (const pad of data.layout.spawns) if (!far(pad.x, pad.z, 120)) return false
  if (data.monument && !far(data.monument.x, data.monument.z, data.monument.radius + 60)) return false
  for (const a of data.architectures ?? []) if (!far(a.x, a.z, a.radius * a.scale + 60)) return false
  for (const a of data.arches ?? []) if (!far(a.x, a.z, a.halfSpan + 60)) return false
  for (const sb of data.spaceBases ?? []) if (!clearOfBase(sb, x, z, 50, size)) return false
  for (const cave of data.caves ?? []) if (!far(cave.x, cave.z, cave.clearRadius + 50)) return false
  return true
}

/** The best hillside for a cavern on this world, or null where none qualifies. */
export function findCavernSite(data: TerrainData, existing: readonly CavernPlacement[] = []): CavernPlacement | null {
  const village = data.settings.look === LOOK_GLACIAL && !publicYetiMeadow(data.seed)
  return surveyHillsides(data, existing, village ? 8 : 20)
}

function surveyHillsides(data: TerrainData, existing: readonly CavernPlacement[], step: number): CavernPlacement | null {
  const s = new HeightSampler(data)
  const half = data.size / 2
  const seed = subSeed(data.seed, 288)
  const pad = data.layout.spawns[0]
  const edge = SHAPE.length + SHAPE.chamberLong + CAVERN_REACH + 40
  const w = { x: 0, z: 0 }
  let best: CavernPlacement | null = null
  let bestScore = Infinity
  const reach = step < 20 ? drivableReach(data, s) : undefined

  const bend = ((seed >>> 3) & 1 ? 1 : -1) * SHAPE.bend
  const maxG = data.layout.summitHeight * 0.6
  const tunnelOff = SHAPE.tunnelHalf + 3
  const chamberLongPad = SHAPE.chamberLong + 4
  const chamberWidePad = SHAPE.chamberWide + 4
  const midOff = (SHAPE.length + SHAPE.chamberLong - SHAPE.apron) / 2
  const candClearRadius = (SHAPE.length + SHAPE.chamberLong + SHAPE.apron) / 2 + Math.abs(bend) + SHAPE.chamberWide
  const cand: CavernPlacement = {
    x: 0, z: 0, y: 0, dirX: 0, dirZ: 0, ...SHAPE,
    bend, portal: 0, centreX: 0, centreZ: 0, clearRadius: 0, seed,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  const n = data.resolution, invCell = 1 / data.cell
  const roadDist = data.roadDist
  for (let z = -half + edge; z <= half - edge; z += step) {
    const iz = Math.min(n - 1, Math.max(0, Math.round((z + half) * invCell)))
    const rdRow = iz * n
    for (let x = -half + edge; x <= half - edge; x += step) {
      // O(1) road-corridor pre-check: clearOfEverything checks roadDist < 34 at ls = ±6, li = 0
      // (within 6 m of mouth); by the parallelogram law min(d(-6), d(+6)) <= sqrt(d^2 + 36), so
      // roadDist < 31 (allowing half-cell grid rounding) guarantees clearOfEverything rejects.
      const ix = Math.min(n - 1, Math.max(0, Math.round((x + half) * invCell)))
      if (roadDist[rdRow + ix] < 31) continue
      const g = s.heightAt(x, z)
      if (g < 12 || g > maxG) continue
      const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
      const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
      const slopeSq = gx * gx + gz * gz
      if (slopeSq < 0.25 || slopeSq > 2.89) continue
      const slope = Math.sqrt(slopeSq)
      cand.x = x; cand.z = z; cand.dirX = gx / slope; cand.dirZ = gz / slope
      // Lowering the floor can only reduce the drop to the open ground.
      // Reject a blocked apron before sampling the full lane.
      cand.y = g - 0.4
      if (cover(s, cand, -12, 0, w) > -2 || cover(s, cand, -26, 0, w) > -4) continue
      // A mouth every vehicle can drive up to from the open ground in front (#720).
      const floor = reachableMouthFloor(s, x, z, cand.dirX, cand.dirZ, g - 0.4)
      if (floor === null) continue
      cand.y = floor

      if (existing.length > 0 || data.springRooms?.length) {
        toWorld(cand, midOff, bend * 0.5, w)
        if (!clearOfCaves(data, existing, w.x, w.z, candClearRadius, 40)) continue
      }

      // Open, falling ground in front of the mouth, and a mouth that is not on a knife edge.
      if (cover(s, cand, -12, 0, w) > -2) continue
      const c26 = cover(s, cand, -26, 0, w)
      if (c26 > -4 || c26 < -34) continue
      if (Math.abs(cover(s, cand, 0, 10, w)) > 6.5 || Math.abs(cover(s, cand, 0, -10, w)) > 6.5) continue

      // Rock over the tunnel from a few metres in, and over the whole chamber.
      let ok = true
      for (let ls = 10; ls <= cand.length && ok; ls += 6) {
        const mid = centreline(cand, ls)
        const need = ls < 20 ? 3.5 : cand.tunnelHeight + 3.5
        const h0 = cover(s, cand, ls, mid - tunnelOff, w)
        if (h0 < need || h0 > 95) { ok = false; break }
        const h1 = cover(s, cand, ls, mid, w)
        if (h1 < need || h1 > 95) { ok = false; break }
        const h2 = cover(s, cand, ls, mid + tunnelOff, w)
        if (h2 < need || h2 > 95) { ok = false; break }
      }
      for (let k = 0; k < 9 && ok; k++) {
        const cs = cand.length + CHAMBER_RING_COS[k] * chamberLongPad
        const ct = cand.bend + CHAMBER_RING_SIN[k] * chamberWidePad
        const h = cover(s, cand, cs, ct, w)
        if (h < cand.chamberHeight + 4 || h > 95) ok = false
      }
      if (!ok) continue

      // Clear of roads, liquid, the pad, the summit and every built thing, across the footprint.
      for (let ls = -30; ls <= cand.length + cand.chamberLong + 24 && ok; ls += 12) {
        const mid = centreline(cand, ls)
        for (let li = -1; li <= 1; li++) {
          toWorld(cand, ls, li * 40 + mid, w)
          if (s.heightAt(w.x, w.z) < 4 || !clearOfEverything(data, w.x, w.z)) { ok = false; break }
        }
      }
      if (!ok) continue

      // Near the arrival pad, with the mouth turned toward it, on a slope near 42 degrees.
      let score = 60 * Math.abs(slope - 0.9)
      if (pad) {
        const dx = wrapDelta(pad.x, x, data.size), dz = wrapDelta(pad.z, z, data.size)
        const dist = Math.sqrt(dx * dx + dz * dz)
        score += dist - 150 * ((dx * cand.dirX + dz * cand.dirZ) / (dist || 1))
      }
      // The usual pad-facing choice can discard the only hillside facing a base.
      if (reach) {
        const meadow = bestWelcomeMeadow(data, s, cand, reach, -10000 - bestScore)
        if (meadow && planVillageHall(data, s, cand)) {
          score = -10000 - meadow.score
        }
      }
      if (score < bestScore) {
        bestScore = score
        best = { ...cand, ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 } }
      }
    }
  }
  // Refine a sparse search only if every yard is blocked or cut off from the pad.
  if (step === 8 && bestScore > -9900) return surveyHillsides(data, existing, 2)
  if (!best) return null

  // Where the hill first covers the crown: the portal.
  const c = best
  c.portal = 4
  for (let ls = 0; ls <= 30; ls += 0.5) {
    if (cover(s, c, ls, centreline(c, ls), w) >= c.tunnelHeight + 1.5) { c.portal = ls; break }
  }
  const mid = (c.length + c.chamberLong - c.apron) / 2
  toWorld(c, mid, c.bend * 0.5, w)
  c.centreX = w.x
  c.centreZ = w.z
  c.clearRadius = (c.length + c.chamberLong + c.apron) / 2 + Math.abs(c.bend) + c.chamberWide
  c.archetype = 'cavern'
  c.kind = 'cavern'
  Object.assign(c, deriveOpeningParams(seed, 'cavern', data.settings.look))
  c.hasCrystals = true
  c.crystalTheme = (seed >>> 5) & 3
  return c
}

interface TunnelArchetypeSpec {
  archetype: CavernArchetype
  seedSalt: number
  minLen: number
  maxLen: number
  tunnelHalf: number
  tunnelHeight: number
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  apron: number
  bendMag: number
  minOverburden: number
  maxGrade: number
}

const GRAND_CATHEDRAL_EPIC_SPEC: TunnelArchetypeSpec = {
  archetype: 'grand-cathedral',
  seedSalt: 6621,
  minLen: 155,
  maxLen: 255,
  tunnelHalf: 6.2,
  tunnelHeight: 12.2,
  chamberLong: 26,
  chamberWide: 22,
  chamberHeight: 21.5,
  apron: 12,
  bendMag: 14,
  minOverburden: 8.5,
  maxGrade: 0.11,
}

const GRAND_CATHEDRAL_SPEC: TunnelArchetypeSpec = {
  archetype: 'grand-cathedral',
  seedSalt: 6621,
  minLen: 130,
  maxLen: 250,
  tunnelHalf: 5.8,
  tunnelHeight: 11.2,
  chamberLong: 20,
  chamberWide: 16,
  chamberHeight: 16.0,
  apron: 12,
  bendMag: 12,
  minOverburden: 8.5,
  maxGrade: 0.11,
}

const GRAND_CATHEDRAL_FALLBACK_SPEC: TunnelArchetypeSpec = {
  archetype: 'grand-cathedral',
  seedSalt: 6623,
  minLen: 115,
  maxLen: 220,
  tunnelHalf: 5.4,
  tunnelHeight: 10.0,
  chamberLong: 17,
  chamberWide: 14,
  chamberHeight: 13.5,
  apron: 12,
  bendMag: 10,
  minOverburden: 8.0,
  maxGrade: 0.11,
}

const ISLAND_CATHEDRAL_SPEC: TunnelArchetypeSpec = {
  archetype: 'grand-cathedral',
  seedSalt: 6624,
  minLen: 88,
  maxLen: 180,
  tunnelHalf: 5.2,
  tunnelHeight: 8.6,
  chamberLong: 14,
  chamberWide: 12,
  chamberHeight: 11.5,
  apron: 10,
  bendMag: 8,
  minOverburden: 6.5,
  maxGrade: 0.11,
}

const TIGHT_BORE_SPEC: TunnelArchetypeSpec = {
  archetype: 'tight-tunnel',
  seedSalt: 6622,
  minLen: 70,
  maxLen: 130,
  tunnelHalf: 4.8,
  tunnelHeight: 5.2,
  chamberLong: 0,
  chamberWide: 0,
  chamberHeight: 0,
  apron: 10,
  bendMag: 6.5,
  minOverburden: 8.0,
  maxGrade: 0.11,
}

const TIGHT_BORE_FALLBACK_SPEC: TunnelArchetypeSpec = {
  archetype: 'tight-tunnel',
  seedSalt: 6625,
  minLen: 54,
  maxLen: 110,
  tunnelHalf: 4.6,
  tunnelHeight: 5.0,
  chamberLong: 0,
  chamberWide: 0,
  chamberHeight: 0,
  apron: 10,
  bendMag: 5.5,
  minOverburden: 6.5,
  maxGrade: 0.11,
}

/**
 * Scan mountain ridges separating two valley floors for a valley-to-valley through-tunnel matching
 * `spec`, verifying drivable grade, rock overburden across the ridge (and over any mid-mountain
 * cathedral chamber), and open drivable valley aprons on both sides (#662).
 */
function findThroughTunnel(
  data: TerrainData,
  s: HeightSampler,
  spec: TunnelArchetypeSpec,
  existing: readonly CavernPlacement[],
  /** Search grid (m). A world with no reachable site at the usual 24 m is searched again finer (#720). */
  STEP = 24,
  /** Search only round these points (where the usual grid's sites failed the approach rule). */
  around?: readonly [number, number][],
  survey = false,
  coneSites?: Iterable<[number, number]>,
): CavernPlacement | null {
  const half = data.size / 2
  const legacy = isPreSierraSavedAlpine(data.settings)
  if (!legacy && !survey && spec.archetype === 'tight-tunnel') {
    // The old low crown pinched the outer wheel tracks against the
    // weathered jambs. Survey for the wider envelope from the outset.
    spec = { ...spec, tunnelHeight: 6.6, tunnelHalf: 5.3 }
  }
  const seed = subSeed(data.seed, spec.seedSalt)
  const pad = data.layout.spawns[0]
  const edge = spec.maxLen + spec.apron + CAVERN_REACH + 36
  if (edge >= half - 24) return null
  const maxG = data.layout.summitHeight * 0.62
  const w = { x: 0, z: 0 }
  const tunnelOff = spec.tunnelHalf + 3
  const chamberLongPad = spec.chamberLong + 3.5
  const chamberWidePad = spec.chamberWide + 3.5
  const bendSigns = ((seed >>> 2) & 1) ? [1, -1] : [-1, 1]

  let best: CavernPlacement | null = null
  let bestScore = Infinity

  const cand: CavernPlacement = {
    x: 0, z: 0, y: 0, dirX: 0, dirZ: 0,
    length: spec.minLen, bend: spec.bendMag,
    tunnelHalf: spec.tunnelHalf, tunnelHeight: spec.tunnelHeight,
    chamberLong: spec.chamberLong, chamberWide: spec.chamberWide, chamberHeight: spec.chamberHeight,
    apron: spec.apron, exitApron: spec.apron, portal: 0, exitPortal: 0,
    centreX: 0, centreZ: 0, clearRadius: 0, seed,
    archetype: spec.archetype, kind: 'through-tunnel', through: true, exitY: 0, chamberS: 0,
    ...deriveOpeningParams(seed, 'through-tunnel', data.settings.look),
    hasCrystals: true, crystalTheme: (seed >>> 5) & 3,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  const n = data.resolution, invCell = 1 / data.cell
  const roadDist = data.roadDist
  for (const [x, z] of coneSites ?? searchPoints(half, edge, STEP, around)) {
    // O(1) road-corridor pre-check: clearOfEverything checks roadDist < 34 at ls = -6 and +8, li = 0;
    // roadDist < 26 at the entry mouth guarantees clearOfEverything will reject.
    const ix = Math.min(n - 1, Math.max(0, Math.round((x + half) * invCell)))
    const iz = Math.min(n - 1, Math.max(0, Math.round((z + half) * invCell)))
    if (roadDist[iz * n + ix] < 26) continue
    const gA = s.heightAt(x, z)
    if (gA < 6 || gA > maxG) continue
    const gx = (s.heightAt(x + 8, z) - s.heightAt(x - 8, z)) / 16
    const gz = (s.heightAt(x, z + 8) - s.heightAt(x, z - 8)) / 16
    const slopeSq = gx * gx + gz * gz
    if (slopeSq < 0.06 || slopeSq > 6.25) continue
    const slope = Math.sqrt(slopeSq)
    const dirX = gx / slope, dirZ = gz / slope

    // Open Valley A approach apron in front of entry mouth, not a vertical cliff or knife edge.
    const ap12 = s.heightAt(x - dirX * 12, z - dirZ * 12)
    if (ap12 > gA - 1.0 || ap12 < gA - 18 || ap12 < 3.5) continue
    const ap24 = s.heightAt(x - dirX * 24, z - dirZ * 24)
    if (ap24 > gA + 1.5 || ap24 < 3.5) continue
    const sideL = s.heightAt(x - dirZ * 10, z + dirX * 10)
    const sideR = s.heightAt(x + dirZ * 10, z - dirX * 10)
    if (Math.abs(sideL - gA) > 9.0 || Math.abs(sideR - gA) > 9.0) continue

    // Quick ridge probe: ground must rise meaningfully above gA along the forward chord.
    let sawRidge = false
    for (let d = 24; d <= spec.maxLen - 20; d += 16) {
      if (s.heightAt(x + dirX * d, z + dirZ * d) >= gA + spec.tunnelHeight + spec.minOverburden - 2) {
        sawRidge = true
        break
      }
    }
    if (!sawRidge) continue

    // Only the coarse search uses rejected entries to choose the next
    // grid. On that grid wait for a plausible exit before testing the lane.
    let entryFloor = around || coneSites ? undefined : reachableMouthFloor(s, x, z, dirX, dirZ, gA - 0.35)
    if (entryFloor === null) {
      approachRefusedAt.push([x, z])
      continue
    }
    cand.x = x; cand.z = z; cand.dirX = dirX; cand.dirZ = dirZ

    // Search candidate exit mouth lengths where the mountain drops back down to a Valley B floor.
    let retry = !around && !coneSites
    const margin = coneSites ? CONE_MARGIN : 36
    for (let L = spec.minLen; L <= spec.maxLen; L += coneSites ? 6 : 12) {
      const exX = x + dirX * L, exZ = z + dirZ * L
      if (Math.abs(exX) > half - margin || Math.abs(exZ) > half - margin) break
      const gB = s.heightAt(exX, exZ)
      if (gB < 6 || gB > maxG) continue
      const dH = Math.abs(gB - gA)
      if (dH > 18 || dH / L > spec.maxGrade) continue
      // Confirm mountain descends toward Valley B at exit mouth, and exit apron stays open.
      const beforeExit = s.heightAt(x + dirX * (L - 12), z + dirZ * (L - 12))
      if (beforeExit < gB + 2.2) continue
      const out12 = s.heightAt(x + dirX * (L + 12), z + dirZ * (L + 12))
      if (out12 > gB + 0.8 || out12 < gB - 18 || out12 < 3.5) continue
      const out24 = s.heightAt(x + dirX * (L + 24), z + dirZ * (L + 24))
      if (out24 > gB + 2.5 || out24 < 3.5) continue
      const exSideL = s.heightAt(exX - dirZ * 10, exZ + dirX * 10)
      const exSideR = s.heightAt(exX + dirZ * 10, exZ - dirX * 10)
      if (Math.abs(exSideL - gB) > 9.0 || Math.abs(exSideR - gB) > 9.0) continue

      // On the fine search, reject a thin roof before sampling all three
      // wheel tracks. The first cross section must cover even the lowest
      // legal floor. Keep the coarse pass intact: it records failed lanes
      // to choose the next grid. Both bends must fail to rule out a chord.
      if (around || coneSites) {
        cand.length = L
        cand.bend = spec.bendMag
        cand.y = gA - 0.35 - MAX_MOUTH_LOWER
        cand.exitY = gB - 0.35 - MAX_MOUTH_LOWER
        const offset = centreline(cand, 14)
        const need = spec.tunnelHeight + 2.8 - 1e-6
        if ((cover(s, cand, 14, offset - tunnelOff, w) < need || cover(s, cand, 14, offset + tunnelOff, w) < need)
          && (cover(s, cand, 14, -offset - tunnelOff, w) < need || cover(s, cand, 14, -offset + tunnelOff, w) < need)) continue
      }
      entryFloor ??= reachableMouthFloor(s, x, z, dirX, dirZ, gA - 0.35)
      if (entryFloor === null) break
      cand.y = entryFloor
      cand.length = L
      // The exit mouth faces the other way: its approach lane lies beyond it, along +dir.
      const exitFloor = reachableMouthFloor(s, exX, exZ, -dirX, -dirZ, gB - 0.35)
      if (exitFloor === null) {
        if (retry) approachRefusedAt.push([x, z])
        retry = false
        continue
      }
      cand.exitY = exitFloor
      cand.chamberS = spec.chamberLong > 0 ? L * 0.5 : L

      for (let bi = 0; bi < bendSigns.length; bi++) {
        const bend = bendSigns[bi] * spec.bendMag
        cand.bend = bend
        const clearRadius = (L + spec.apron * 2) * 0.5 + Math.abs(bend) + Math.max(spec.chamberWide, spec.tunnelHalf * 1.25)
        const mid = L * 0.5
        toWorld(cand, mid, bend * 0.5, w)
        const candCX = w.x, candCZ = w.z
        if (!clearOfCaves(data, existing, candCX, candCZ, clearRadius, 40)) continue

        // Verify solid rock overburden across the full interior ridge and over any cathedral chamber.
        let ok = true
        let coreCount = 0
        let peakCover = 0
        const coreStart = Math.min(28, L * 0.22)
        const coreEnd = L - coreStart
        for (let ls = 14; ls <= L - 14 && ok; ls += 10) {
          const cMid = centreline(cand, ls)
          const inCore = ls >= coreStart && ls <= coreEnd
          const need = inCore ? spec.tunnelHeight + spec.minOverburden : spec.tunnelHeight + 2.8
          const h0 = cover(s, cand, ls, cMid - tunnelOff, w)
          if (h0 < need || h0 > 130) { ok = false; break }
          const h1 = cover(s, cand, ls, cMid, w)
          if (h1 < need || h1 > 130) { ok = false; break }
          const h2 = cover(s, cand, ls, cMid + tunnelOff, w)
          if (h2 < need || h2 > 130) { ok = false; break }
          if (inCore) coreCount++
          if (h1 > peakCover) peakCover = h1
        }
        if (!ok || coreCount < 2) continue

        if (hasChamber(cand)) {
          const cs = cand.chamberS!
          const ct = centreline(cand, cs)
          for (let k = 0; k < 9 && ok; k++) {
            const rs = cs + CHAMBER_RING_COS[k] * chamberLongPad
            const rt = ct + CHAMBER_RING_SIN[k] * chamberWidePad
            const h = cover(s, cand, rs, rt, w)
            if (h < spec.chamberHeight + 5.5 || h > 135) ok = false
          }
          if (!ok) continue
        }

        // Clear of roads, liquid, spawns, volcano rim, and built landmarks across the full corridor.
        // Check dry ground (`>= 3.5 m`) across the full carved reach (`CAVERN_REACH + 4 m`) in 5
        // lateral lanes every 14 m, and check `clearOfEverything` (which already carries 34..120 m
        // radial margins for roads, rivers, cascades, pools, monuments, arches, architectures, and
        // Space Bases) across the actual local cavity width (`tunnelHalf` along bores/portals,
        // `chamberWide` at the chamber) so narrow portals do not double-count clearance margins (#662).
        const hasCh = hasChamber(cand)
        const chS = cand.chamberS ?? L * 0.5
        for (let ls = -20; ls <= L + 20 && ok; ls += 14) {
          const cMid = centreline(cand, ls)
          const inCh = hasCh && Math.abs(ls - chS) <= spec.chamberLong + 10
          const halfCav = inCh ? spec.chamberWide : spec.tunnelHalf
          const dryHalf = halfCav + CAVERN_REACH + 4
          for (let li = -2; li <= 2; li++) {
            toWorld(cand, ls, cMid + li * 0.5 * dryHalf, w)
            if (s.heightAt(w.x, w.z) < 3.5) { ok = false; break }
          }
          if (!ok) break
          const clearHalf = halfCav + 6
          for (let li = -1; li <= 1; li++) {
            toWorld(cand, ls, cMid + li * clearHalf, w)
            if (!clearOfEverything(data, w.x, w.z)) { ok = false; break }
          }
        }
        if (!ok) continue

        // Locate exact entry and exit portals where rock cover first/last clears the tunnel crown.
        let entryPortal = 4
        for (let ls = 1; ls <= L * 0.4; ls += 0.5) {
          if (cover(s, cand, ls, centreline(cand, ls), w) >= spec.tunnelHeight + 1.5) { entryPortal = ls; break }
        }
        let exitPortal = L - 4
        for (let ls = L - 1; ls >= L * 0.6; ls -= 0.5) {
          if (cover(s, cand, ls, centreline(cand, ls), w) >= spec.tunnelHeight + 1.5) { exitPortal = ls; break }
        }
        if (exitPortal - entryPortal < Math.max(24, spec.chamberLong * 2 + 6)) continue

        // Prefer accessible ridges near spawn with dramatic rock overburden and gentle grades.
        let score = 40 * Math.abs(slope - 0.75) + 180 * (dH / L) - Math.min(35, peakCover) * 1.4
        if (pad) {
          const dx = wrapDelta(pad.x, candCX, data.size), dz = wrapDelta(pad.z, candCZ, data.size)
          score += Math.sqrt(dx * dx + dz * dz) * 0.55
        }
        if (score < bestScore) {
          const candidate = {
            ...cand,
            portal: entryPortal,
            exitPortal,
            centreX: candCX,
            centreZ: candCZ,
            clearRadius,
            ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
          }
          // Test the complete network before committing the cut. A rejected
          // isolated bore must not displace the next viable ridge.
          if (!legacy && !survey) {
            attachCavernBranches(data, s, candidate, existing)
            if ((candidate.branches?.length ?? 0) < 2) continue
            attachCavernNetworkEnhancements(data, s, candidate, existing)
            if (!candidate.loops?.length) continue
          }
          best = candidate
          bestScore = score
        }
        break // First valid bend sign at this (x, z, L) suffices
      }
    }
  }
  return best
}

// A cone can stand in the outer band excluded by the whole-tile search.
// Check both actual mouths with room for the apron, branches and carve
// instead of charging the maximum bore length against the entry twice.
const CONE_MARGIN = CAVERN_REACH + 56
function* coneMouths(data: TerrainData): Generator<[number, number]> {
  const limit = data.size / 2 - CONE_MARGIN
  for (const p of data.layout.peaks) {
    const r = p.radius
    const x0 = Math.max(-limit, 4 * Math.floor((p.x - r) / 4) + 2)
    const z0 = Math.max(-limit, 4 * Math.floor((p.z - r) / 4) + 2)
    for (let z = z0; z <= p.z + r && z <= limit; z += 4) {
      for (let x = x0; x <= p.x + r && x <= limit; x += 4) {
        const d2 = (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z)
        if (d2 >= .25 * r * r && d2 <= r * r) yield [x, z]
      }
    }
  }
}

/** Find valley-to-valley through-mountain tunnels (grand cathedral + tight bore) alongside existing caverns (#662). */
export function findMountainTunnels(data: TerrainData, existing: readonly CavernPlacement[], survey = false): CavernPlacement[] {
  const s = new HeightSampler(data)
  const placed: CavernPlacement[] = []
  const all = [...existing]
  // Place the larger grand vaulted cathedral tunnel first so it gets the premier mountain ridge
  // (falling back to more compact cathedral bores on lower-relief ridges like Archipelago/Mire/Badlands),
  // then place the tight exploratory bore on a second distinct ridge.
  // Every spec on the usual grid first. Where that finds no site but refused some for their
  // approach (#720), search finer round those refusals only: the ridges are there, their mouths
  // just need a better spot.
  const first = <T>(steps: readonly number[], tries: ((step: number, around?: readonly [number, number][]) => T | null)[]): T | null => {
    approachRefusedAt.length = 0
    for (const t of tries) { const r = t(steps[0]); if (r) return r }
    const around = approachRefusedAt.slice()
    if (around.length === 0) return null // Nothing refused for its approach: no site to find.
    for (const step of steps.slice(1)) for (const t of tries) { const r = t(step, around); if (r) return r }
    return null
  }
  const preSierra = isPreSierraSavedAlpine(data.settings)
  const grandSpecs: ((step: number, around?: readonly [number, number][]) => CavernPlacement | null)[] = preSierra
    ? [
      (st, ar) => findThroughTunnel(data, s, GRAND_CATHEDRAL_SPEC, all, st, ar, survey),
      (st, ar) => findThroughTunnel(data, s, GRAND_CATHEDRAL_FALLBACK_SPEC, all, st, ar, survey),
      (st, ar) => findThroughTunnel(data, s, ISLAND_CATHEDRAL_SPEC, all, st, ar, survey),
    ]
    : [
      (st, ar) => findThroughTunnel(data, s, GRAND_CATHEDRAL_EPIC_SPEC, all, st, ar, survey),
      (st, ar) => findThroughTunnel(data, s, GRAND_CATHEDRAL_SPEC, all, st, ar, survey),
      (st, ar) => findThroughTunnel(data, s, GRAND_CATHEDRAL_FALLBACK_SPEC, all, st, ar, survey),
      (st, ar) => findThroughTunnel(data, s, ISLAND_CATHEDRAL_SPEC, all, st, ar, survey),
    ]
  // The closely spaced Fire folds reject many tunnel aprons in the
  // same trough. Start one fold apart and refine around usable ridges.
  const steps = data.fireRegions ? [44, 24, 16] : [24, 12, 8]
  const cone = (spec: TunnelArchetypeSpec) => data.fireRegions
    ? findThroughTunnel(data, s, spec, all, 4, undefined, survey, coneMouths(data))
    : null
  const grand = cone(GRAND_CATHEDRAL_EPIC_SPEC) ?? first(steps, grandSpecs)
  if (grand) {
    placed.push(grand)
    all.push(grand)
  }
  const tight = first(steps, [
    (st, ar) => findThroughTunnel(data, s, TIGHT_BORE_SPEC, all, st, ar, survey),
    (st, ar) => findThroughTunnel(data, s, TIGHT_BORE_FALLBACK_SPEC, all, st, ar, survey),
  ]) ?? cone({ ...TIGHT_BORE_SPEC, maxLen: 220 })
  if (tight) {
    placed.push(tight)
    all.push(tight)
  }
  return placed
}

/** The bank a steep hill is eased to: from this far past its foot (m), steepening over about this far, to this rise over run. */
const LIP_START = 2.5, LIP_TOE = 4, LIP_GRADE = 0.3
/** Height of the eased bank `run` metres past its foot, over the foot. */
export function lipBank(run: number): number {
  const r = Math.max(0, run - LIP_START)
  return LIP_GRADE * r * r / (r + LIP_TOE)
}
/**
 * What a car leaving from rest climbs (#1178): no rise of more than CLIMB_STEP over 2 m, and nowhere
 * higher over the lowest ground behind it than CLIMB_SLACK plus CLIMB_GRADE times the run from
 * LIP_START past it. In the live game the Omega stopped on 1.4 m over 2 m (35 degrees), four vehicles of
 * five on 1.5 m, and three on a 0.44 climb out of a gully on Swamp 5.
 */
const CLIMB_STEP = 1, CLIMB_GRADE = 0.4, CLIMB_SLACK = 0.3, CLIMB_LOOK = 20
/**
 * The eased bank is held out to this far past the cut's end (m), then handed back to the hill by this
 * far: inside CAVERN_REACH of the cave's plan even at the lane's edge, the ground a cave may change
 * (tests/world/caves.test.ts), since the cut's end is where the plan stops.
 */
const BANK_HELD = 14, BANK_FADE = 22
/** Across the lane, the points the climb is read on (m from the centre line): the widest vehicle's wheel tracks. */
const CLIMB_TRACKS = [-2, 0, 2]

/**
 * The ground a car leaving a mouth drives over, every metre from the mouth out to `to` metres past the
 * end of its open cut, on each wheel track: the hill as it stands before the carve, and inside the cut
 * no higher than the floor, which the carve cuts it down to. Ground below the floor stays: the carve
 * never raises, so the approach rule's allowance (0.44 down a metre) can leave a gully in the apron.
 */
function exitLane(s: HeightSampler, c: CavernPlacement, exit: boolean, to: number): { floor: number; end: number; tracks: Float64Array[] } {
  const floor = exit ? c.exitY ?? c.y : c.y
  const end = (exit ? c.exitApron ?? c.apron : c.apron) + c.tunnelHalf
  const n = Math.floor(end + to) + 1, w = { x: 0, z: 0 }
  const tracks = CLIMB_TRACKS.map(t => {
    const g = new Float64Array(n)
    for (let u = 0; u < n; u++) {
      toWorld(c, exit ? c.length + u : -u, t, w)
      const h = s.heightAt(w.x, w.z)
      g[u] = u < end && h > floor ? floor : h
    }
    return g
  })
  return { floor, end, tracks }
}

/**
 * The lowest the ground at each metre may stand for a car to climb to it from anywhere behind it on
 * the lane: for each point the least, over every point behind it, of that point's ground plus `rise`
 * over the run between them. Every point behind counts, not only the lowest: a level cut's end, at
 * the floor, holds the bank down where a shallow dip near the mouth, lower but far back, would not.
 */
function climbable(g: ArrayLike<number>, rise: (run: number) => number): Float64Array {
  const out = new Float64Array(g.length)
  for (let u = 0; u < g.length; u++) {
    let best = g[u]
    for (let p = 0; p < u; p++) { const v = g[p] + rise(u - p); if (v < best) best = v }
    out[u] = best
  }
  return out
}
/** The steepest a car leaving from rest is asked to climb: CLIMB_SLACK, then CLIMB_GRADE past LIP_START. */
const climbLimit = (run: number): number => CLIMB_SLACK + CLIMB_GRADE * Math.max(0, run - LIP_START)

/**
 * True where the ground in front of a mouth is more than a car leaving the cave from rest can climb
 * (#1178): a level cut ending at the hill the cave draws back over the pit, or a gully in the apron
 * whose far side is too steep. Each point is read against every point behind it on its track.
 */
export function lipTooSteep(s: HeightSampler, c: CavernPlacement, exit: boolean): boolean {
  for (const g of exitLane(s, c, exit, CLIMB_LOOK).tracks) {
    const limit = climbable(g, climbLimit)
    for (let u = 1; u < g.length; u++) {
      if (u >= 2 && g[u] - g[u - 2] > CLIMB_STEP) return true
      if (g[u] > limit[u] + 1e-9) return true
    }
  }
  return false
}

/**
 * Ease the ground in front of a mouth where a car could drive in and not back out (#1009, #1178). A
 * mouth is placed on the ground at its own spot, and its floor is then cut level out to the end of the
 * apron. Where the hill in front climbs away, the cut ends below it: 3.4 m up in 2 m on Desert 2, which
 * a car dropped down on the way in and four vehicles of five could not climb back out over; in the live
 * game 33 mouths on 100 worlds held some vehicle in. Where the climb is more than a car manages from
 * rest (`lipTooSteep`), the lane is lowered to a bank a car climbs from every point behind it
 * (`climbable` with `lipBank`): level for LIP_START from the cut's end or a gully's bed, then steepening
 * to LIP_GRADE, held out to BANK_HELD past the cut so the climb does not end in a fresh wall. Runs
 * before the carve, so the hill drawn over the pit is the eased one. Only ever lowers, moves no cave,
 * and leaves roads alone; further than one cell diagonal inside the cut it acts only below the floor,
 * since the carve takes everything above it and only cells straddling the cut's end lift the hill outside.
 */
function easeLips(data: TerrainData, s: HeightSampler, c: CavernPlacement): void {
  if (isPreSierraSavedAlpine(data.settings)) return
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const w = { x: 0, z: 0 }, local = { s: 0, t: 0 }
  for (const exit of c.through ? [false, true] : [false]) {
    if (!lipTooSteep(s, c, exit)) continue
    const { floor, end, tracks } = exitLane(s, c, exit, BANK_FADE)
    // The bank, every metre out of the mouth: climbable from every point behind it, on the lowest track.
    const low = tracks[0].map((h, u) => Math.min(h, tracks[1][u], tracks[2][u]))
    const bank = climbable(low, lipBank)
    // Every cell of the lane from the mouth out to BANK_FADE past the cut lies within this of its middle.
    const mid = (end + BANK_FADE) / 2, r = mid + c.tunnelHalf + 3 * cell
    toWorld(c, exit ? c.length + mid : -mid, 0, w)
    for (let iz = Math.max(0, Math.floor((w.z - r + half) / cell)); iz <= Math.min(n - 1, (w.z + r + half) / cell); iz++) {
      for (let ix = Math.max(0, Math.floor((w.x - r + half) / cell)); ix <= Math.min(n - 1, (w.x + r + half) / cell); ix++) {
        toLocal(c, -half + ix * cell, -half + iz * cell, local)
        const u = exit ? local.s - c.length : -local.s, out = u - end, i = iz * n + ix
        if (u < 0 || out > BANK_FADE) continue
        const k = Math.min(bank.length - 2, Math.floor(u)), f = Math.min(1, u - k)
        const to = bank[k] + (bank[k + 1] - bank[k]) * f
        // Keep one cell diagonal back into the open cut lowered too so no pre-carve vertex
        // straddling the cut's end lifts the restored hillside just outside it into a ridge.
        if (data.heights[i] <= to || (out < -Math.SQRT2 * cell && to >= floor - 0.05)) continue
        const lane = smoothstep(c.tunnelHalf + 2 * cell, c.tunnelHalf, Math.abs(local.t)) * smoothstep(BANK_FADE, BANK_HELD, out)
        data.heights[i] -= (data.heights[i] - to) * lane * smoothstep(10, 16, data.roadDist[i])
      }
    }
  }
}

/** Keep coarse terrain diagonals below the sculpted organic stone terraces and
 * dry coastal beach entrance causeway, while keeping the incoming ocean channel
 * and the coastal grotto's turnaround room (radius TURN_ROOM_RADIUS around
 * s = c.length, t = hall.t, plus a full 4 m cell diagonal) smoothly at `bed`
 * (~sea - 4.5) so no seabed step lifts a turning Cyber Leviathan into the
 * underside of the stone entrance causeway (#1690, #705). */
function tidalBed(c: CavernPlacement, s: number, t: number, bed: number): number {
  const hall = c.tidalHall!
  const x = t - hall.t
  const z = hall.s - s
  const turnZ = hall.s - c.length
  const turnClear = smoothstep(13.6, 15.0, Math.hypot(x, z - turnZ))
  if (turnClear <= 0) return bed
  // Inside the multi-alcove hall: gentle tidal basin below the sculpted stone ledges,
  // slightly above sea under the central stage and right promenade (+x flank) so
  // Meet sees dry ground under the sculpted stone deck, smoothly descending into
  // the real incoming ocean channel on the sea flank and mouth.
  const dryProm = smoothstep(3.2, 5.4, x) * smoothstep(-14, -8, z) * smoothstep(16.5, 11.5, z)
  const shallows = hall.sea - 0.105 + 0.18 * Math.max(smoothstep(6.8, 4.8, Math.hypot(x, z)), dryProm)
  const channelCut = smoothstep(3.6, 1.4, x) * smoothstep(6.5, hall.radiusLong + 2, z)
  const mouthDrop = smoothstep(hall.radiusLong - 1, hall.radiusLong + 3, z)
  const inner = shallows + (bed - shallows) * Math.max(channelCut, mouthDrop)
  return bed + (inner - bed) * turnClear
}

/** Keep the ground under the cavern, then cut the cavern's floor and the ring round it. */
export function carveCavern(data: TerrainData, c: CavernPlacement, survey = false): void {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const reach = c.clearRadius + CAVERN_REACH + 3 * cell
  const ix0 = Math.max(0, Math.floor((c.centreX - reach + half) / cell))
  const ix1 = Math.min(n - 1, Math.ceil((c.centreX + reach + half) / cell))
  const iz0 = Math.max(0, Math.floor((c.centreZ - reach + half) / cell))
  const iz1 = Math.min(n - 1, Math.ceil((c.centreZ + reach + half) / cell))
  const nx = ix1 - ix0 + 1, nz = iz1 - iz0 + 1
  const heights = new Float32Array(nx * nz), volcanic = new Float32Array(nx * nz)
  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      heights[(iz - iz0) * nx + (ix - ix0)] = data.heights[iz * n + ix]
      volcanic[(iz - iz0) * nx + (ix - ix0)] = data.volcanic[iz * n + ix]
    }
  }
  c.ground = { ix0, iz0, nx, nz, heights, volcanic }

  const local = { s: 0, t: 0 }
  const crossing = !survey && c.kind === 'through-tunnel' && c.loops?.length && !c.yetiSanctuary && !isPreSierraSavedAlpine(data.settings)
  // Nearly every cell of this square is far from the cavity; the boxes answer those (#840).
  const near = planReachBoxes(c, CAVERN_REACH)
  const [jx0, jz0, jx1, jz1] = planReachWindow(c, near, cell, half, ix0, iz0, ix1, iz1)
  for (let iz = jz0; iz <= jz1; iz++) {
    const wz = -half + iz * cell
    for (let ix = jx0; ix <= jx1; ix++) {
      const wx = -half + ix * cell
      toLocal(c, wx, wz, local)
      if (outsidePlanReach(near, local.s, local.t)) continue
      const d = planDistance(c, local.s, local.t)
      if (d >= CAVERN_REACH) continue
      const i = iz * n + ix
      const before = data.heights[i]
      if (crossing) {
        if (data.roadDist[i] < INSET_CARVE_ROAD_CLEAR) continue
        // The real opening restores the saved hillside. Ease its outer track
        // into both thresholds too, otherwise a lip comes back on restore.
        const out = Math.max(-local.s, local.s - c.length)
        const mix = smoothstep(INSET_CARVE_ROAD_CLEAR, INSET_CARVE_ROAD_CLEAR + 6, data.roadDist[i])
          * smoothstep(-5, -1, out) * smoothstep(23, 9, out)
          * smoothstep(c.tunnelHalf + 5, 3.5, Math.abs(local.t))
        if (mix > 0) {
          const grade = floorAt(c, local.s) - Math.max(0, out) * 0.19
          heights[(iz - iz0) * nx + ix - ix0] = before + (grade - before) * mix
        }
      }
      // The floor inside, the pit's side out to PIT_EDGE, then a shallow ring that fades out.
      // No ring where the hill is no higher than the floor: nothing is roofed over there.
      const bed = floorAt(c, local.s)
      const floor = c.tidalHall ? tidalBed(c, local.s, local.t, bed) : springBed(c, wx, wz, bed) - magmaBasinDrop(c, wx, wz)
      const ring = before - RING_DEPTH * smoothstep(CAVERN_REACH, PIT_EDGE, d) * smoothstep(0.15, 1.5, before - floor)
      const target = floor + (ring - floor) * smoothstep(FLOOR_MARGIN, PIT_EDGE, d)
      // Only ever downward: the cut never raises ground, so nothing is buried by it.
      if (target < before) data.heights[i] = target
      // Dark, damp rock underfoot once inside either open portal.
      const distIn = c.through && c.exitPortal !== undefined
        ? Math.min(local.s - c.portal, c.exitPortal - local.s)
        : local.s - c.portal
      // Expose lighter bands on the dry limestone shelves. Leave the
      // submerged channel in the same damp shade as the other grottos.
      const mask = c.tidalHall ? .9 - .66 * smoothstep(-1, 0, floor - c.tidalHall.floorY)
        * (.7 + .3 * Math.cos(6 * floor + .14 * local.t)) : .9
      const dark = mask * smoothstep(4, -1, d) * smoothstep(-4, 6, distIn)
      if (dark > data.volcanic[i]) data.volcanic[i] = dark
    }
  }
}

// A level pool occupies one flank of the vault, or a side gallery on
// narrower ridges. Keep it away from the two flared pillar feet and lanes.
function placeSpring(c: CavernPlacement): void {
  if (c.magmaPool || c.yetiSanctuary || !c.branches?.length) return
  const side = Math.sign(c.bend || 1)
  const cs = chamberCentreS(c)
  const b = c.branches.reduce((a, b) => a.pocketRadius > b.pocketRadius ? a : b)
  const main = c.through && c.chamberWide >= 19 && c.chamberLong >= 21
  const s = main ? cs + c.chamberLong * 0.36 : b.startS + b.length * b.dirS
  const t = main ? centreline(c, cs) + side * c.chamberWide * 0.5 : b.startT + b.length * b.dirT
  const radius = main ? c.chamberWide * 0.36 : b.pocketRadius * 0.64
  const p = toWorld(c, s, t, { x: 0, z: 0 })
  const fall = toWorld(c, s, t + Math.sign(main ? side : b.dirT) * radius * 0.56, { x: 0, z: 0 })
  if (c.skylights?.some(sk => Math.hypot(sk.worldX - fall.x, sk.worldZ - fall.z) < sk.radius + 1.8)) return
  // Set the overflow below the downhill lip so the disc ends under rock.
  const surface = Math.min(floorAt(c, s - radius), floorAt(c, s + radius)) - 0.12
  c.mineralPool = { ...p, radius, surface, fallX: fall.x, fallZ: fall.z }
}

/** The original surface exclusions also seed the forest and the solid
 * boulders. Survey on scratch ground so a wider gallery cannot renumber
 * their slots or feed an excavated floor into the next site's search. */
export function surveyCavernSites(data: TerrainData, saveFirst?: (site: CavernPlacement | null) => void): TerrainData {
  const ground = { ...data, heights: data.heights.slice(), volcanic: data.volcanic.slice(), caverns: data.caverns?.slice() ?? [] }
  const options = ground.caverns
  const sampler = new HeightSampler(ground)
  const site = findCavernSite(ground, options)
  if (!site) saveFirst?.(null)
  const survey = (c: CavernPlacement) => {
    const first = c === site
    if (c.kind !== 'burrow') {
      attachCavernBranches(ground, sampler, c, options, true)
      if (first) c = extendCavernDescent(ground, sampler, c, options)
      attachCavernNetworkEnhancements(ground, sampler, c, options, true)
    }
    // This blind cavern sees the same uncut hill in both passes. The survey
    // exceptions apply only to through tunnels. Copy before shaping the lips
    // and capturing the ground patch. Later cuts depend on which sites survived.
    if (first && saveFirst) saveFirst(structuredClone(c))
    easeLips(ground, sampler, c)
    carveCavern(ground, c, true)
    options.push(c)
  }
  if (site) survey(site)
  for (const t of findMountainTunnels(ground, options, true)) survey(t)
  for (const v of findVolcanoChambers(ground, options)) survey(v)
  for (const b of findHillsideBurrows(ground, options)) survey(b)
  return ground
}

/** Keep the crater field and its solid colliders fixed. Extend surveyed
 * mouths into the ridge only where galleries can form a covered circuit. */
function carveMarsNetworks(data: TerrainData, sampler: HeightSampler, placed: CavernPlacement[]): void {
  const survey = surveyCavernSites(data)
  data.marsRocks = plantMarsRocks(survey, new HeightSampler(survey))
  // Boulders outside the pit can still stand on the shallow outer ring.
  // Preserve the samples beneath each footprint, including its rim.
  const { size, cell, resolution } = data
  for (const rock of data.marsRocks) {
    const x = (rock.x + size / 2) / cell, z = (rock.z + size / 2) / cell
    const r = rock.radius / cell
    const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(resolution - 1, Math.ceil(x + r))
    const z0 = Math.max(0, Math.floor(z - r)), z1 = Math.min(resolution - 1, Math.ceil(z + r))
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const i = iz * resolution + ix
      data.heights[i] = survey.heights[i]
    }
  }
  for (const site of survey.caverns ?? []) {
    let c = site
    if (site.kind === 'burrow' || !site.loops?.length || (site.branches?.length ?? 0) < 2) {
      c = { ...site, kind: site.through ? 'through-tunnel' : 'cavern' }
      attachCavernBranches(data, sampler, c, placed)
      if (!c.through) c = extendCavernDescent(data, sampler, c, placed)
      attachCavernNetworkEnhancements(data, sampler, c, placed)
    }
    if (!c.loops?.length || (c.branches?.length ?? 0) < 2) {
      const flank = flankCircuit(data, sampler, site, placed)
      if (!flank) continue
      c = flank
    }
    easeLips(data, sampler, c)
    carveCavern(data, c)
    placed.push(c)
  }
}

export const cavernPass = {
  name: 'caverns',
  run(data: TerrainData, _working?: () => void, forestSite?: CavernPlacement | null): void {
    const placed: CavernPlacement[] = data.caverns ? data.caverns.slice() : []
    if (!data.settings.caves) {
      data.caverns = placed
      return
    }
    const sampler = new HeightSampler(data)
    const legacy = isPreSierraSavedAlpine(data.settings)
    const canonCtx = resolveBiomeContext({ settings: data.settings })
    const wet = !legacy && !canonCtx.dry && !canonCtx.hasMoltenInland
    if (isFeaturePermitted(canonCtx, 'geology:caverns')) {
      if (data.settings.look === LOOK_MARS) {
        carveMarsNetworks(data, sampler, placed)
        data.caverns = placed
        return
      }
      // The fracture terrain has no older forest to reproduce. Its roots
      // reserve the actual portals instead of surveying a second set.
      const fractured = data.settings.kind === KIND_VOLCANIC && data.settings.look === 0 && data.layout.massif === 1
      if (!fractured && isFeaturePermitted(canonCtx, 'flora:fire-flora')) {
        // Only the footprint is used after generation. Drop the survey's
        // height patches before sending the plan to the main thread.
        data.firePlantingSites = surveyCavernSites(data).caverns?.map(c => ({
          ...c, ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
        }))
      }
      const site = forestSite === undefined ? findCavernSite(data, placed) : forestSite
      // The village survey scores access across carved terrain. Preserve
      // that survey, then undo the uninhabited sites in reverse cut order.
      // saveGrade keeps overlapping patches in sync with the new terrace.
      const glacial = data.settings.look === LOOK_GLACIAL
      if (glacial) {
        const options = placed.slice()
        // Disposable candidate survey: skip branch/loop generation on the ~10 candidates and
        // attach branches/enhancements only to the single winning Yeti home cavern (#1424).
        const survey = (c: CavernPlacement) => {
          const extended = c === site ? extendCavernDescent(data, sampler, c, options) : c
          carveCavern(data, extended)
          options.push(extended)
        }
        if (site) survey(site)
        for (const t of findMountainTunnels(data, options, true)) survey(t)
        for (const v of findVolcanoChambers(data, options)) survey(v)
        for (const b of findHillsideBurrows(data, options)) survey(b)
        const home = upgradeGlacialYetiHomeCave(data, options, carveCavern, chosen => {
          const idx = options.indexOf(chosen)
          const prior = idx >= 0 ? options.slice(0, idx) : placed
          attachCavernBranches(data, sampler, chosen, prior)
          attachCavernNetworkEnhancements(data, sampler, chosen, prior)
        })
        for (let i = options.length - 1; i >= placed.length; i--) {
          if (options[i] !== home) restoreGroundPatch(data, options[i])
        }
        if (home) {
          if (home.kind === 'burrow') home.kind = 'cavern'
          placed.push(home)
        }
      }
      if (site && !glacial) {
        let cavern = site
        if (forestSite === undefined) {
          attachCavernBranches(data, sampler, site, placed)
          cavern = extendCavernDescent(data, sampler, site, placed)
          attachCavernNetworkEnhancements(data, sampler, cavern, placed)
        }
        if (legacy || (cavern.loops?.length && (cavern.branches?.length ?? 0) >= 2)) {
          if (wet) placeSpring(cavern)
          easeLips(data, sampler, cavern)
          carveCavern(data, cavern)
          placed.push(cavern)
        }
      }
      const tunnels = findMountainTunnels(data, placed)
      for (const t of tunnels) {
        if (wet) placeSpring(t)
        easeLips(data, sampler, t)
        carveCavern(data, t)
        placed.push(t)
      }
      // On fractured ground a clear entrance can still leave no rock for
      // the return loop. Try another site before giving up the chamber.
      const complete = (vc: CavernPlacement, prior: readonly CavernPlacement[]) => {
        attachCavernBranches(data, sampler, vc, prior)
        if (fractured && (vc.branches?.length ?? 0) < 2) return false
        attachCavernNetworkEnhancements(data, sampler, vc, prior)
        return legacy || (!!vc.loops?.length && (vc.branches?.length ?? 0) >= 2)
      }
      const volcanoChambers = findVolcanoChambers(data, placed, fractured ? complete : undefined)
      for (const vc of volcanoChambers) {
        if (!fractured && !complete(vc, placed)) continue
        if (wet) placeSpring(vc)
        easeLips(data, sampler, vc)
        carveCavern(data, vc)
        placed.push(vc)
      }
    }
    if (legacy && isFeaturePermitted(canonCtx, 'geology:burrows')) {
      const burrows = findHillsideBurrows(data, placed)
      for (const b of burrows) {
        easeLips(data, sampler, b)
        carveCavern(data, b)
        placed.push(b)
      }
    }
    data.caverns = placed
  },
} satisfies TerrainPass
