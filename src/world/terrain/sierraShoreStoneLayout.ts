/**
 * Granite along the Alpine lake's waterline (issue 762).
 *
 * The reference shore is crowded: rounded granite boulders in clusters at the water's edge,
 * stones half out of the shallows, cobble aprons where the bank meets the water, and a few
 * low rocky islets standing out in the lake. This plants them from the visible heights, so
 * every seed's basin gets its own runs and gaps. The lake surface is the sea datum (y = 0).
 *
 * Stones are ranked: solid boulders always draw, other boulders and the shallows next, and
 * cobbles thin first when `terrain.sierraShoreStones` (a PRESET_TABLE row) lowers the share.
 */
import { wrapDelta } from '../../../shared/wrap'
import { nearCavern } from './caves/cavernLayout'
import { forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import type { MarsRock } from './marsRockLayout'
import { hash2, lerp, perlin, smoothstep, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { SceneryOccupancy, structuralOccupancy } from './sceneryOccupancy'
import { isGlacialBasin } from './sierraBasin'
import { sierraBasinFrame } from './sierraBasinFrame'
import { alpineRevision } from './settings'
import { sierraErraticClearsArrival } from './sierraErratics'
import { sierraShoreOpen } from './sierraShore'

/** 0: a boulder (rounded granite, fine and coarse meshes); 1: a cobble (small, drawn nearer). */
export type ShoreStoneKind = 0 | 1

export interface SierraShoreStone {
  x: number
  y: number
  z: number
  yaw: number
  pitch: number
  roll: number
  sx: number
  sy: number
  sz: number
  /** Horizontal footprint radius in metres. */
  radius: number
  kind: ShoreStoneKind
  /** Large stones carry a collider and a bot obstacle. Always drawn (rank 0). */
  solid: boolean
  /** Draws while rank <= the share for the quality level. */
  rank: number
}

export const SIERRA_SHORE_BOULDER_CAP = 900
export const SIERRA_SHORE_COBBLE_CAP = 2600
export const SIERRA_SHORE_SOLID_CAP = 320
/** The rim of the boulder mesh in units of its scale (see buildShoreStoneGeometry). */
export const SHORE_STONE_REACH = 1.12
/** Solid stones are at least this wide, so a buggy meets what it sees. */
const SOLID_RADIUS = 0.95
const SCAN_STEP = 2
const X_REACH = 170, Z_MIN = -396, Z_MAX = 14
const ISLET = { x: -41, z: -305 }
const TAU = Math.PI * 2
const GOLDEN_ANGLE = 2.39996323
// Ten bits of the hash from `shift`, rotated so shifts above 22 wrap round to the low bits
// instead of running out (a plain shift of 27 left five bits, so its values never passed 0.03).
const unit = (hash: number, shift: number) => (((hash >>> shift) | (hash << (32 - shift))) & 1023) / 1023

/** Plant every shore stone for a glacial basin. Deterministic in the world's data. */
export function plantSierraShoreStones(data: TerrainData, sampler: HeightSampler, erratics: readonly MarsRock[] = []): SierraShoreStone[] {
  // Solid shore boulders change collision: only worlds made at Alpine revision 1 or later get them.
  if (!isGlacialBasin(data) || alpineRevision(data.settings) < 1) return []
  const seed = subSeed(data.seed, 7621)
  const size = data.size, half = size / 2
  // The basin frame (#762): on a seeded world the lake, its islets and the pad move and turn by
  // seed. An unseeded frame is the identity, and the fixed basin rectangle and islet below apply.
  const frame = sierraBasinFrame(data)
  const seeded = frame.revision >= 1
  const isletCentres = seeded ? frame.islets : [{ ...ISLET, along: 0, across: 0, axis: { x: 0, z: -1 } }]
  /** 1 on and close round an islet, 0 well away from every islet. */
  const isletNear = (x: number, z: number): number => {
    let near = 0
    for (const islet of isletCentres) {
      if (!seeded) { near = Math.max(near, 1 - smoothstep(18, 34, Math.hypot(x - islet.x, (z - islet.z) * 0.85))); continue }
      // Its own ellipse, along and across its axis, with the old reach beyond the rim.
      const dx = wrapDelta(x, islet.x, size), dz = wrapDelta(z, islet.z, size)
      const u = dx * islet.axis.x + dz * islet.axis.z, v = -dx * islet.axis.z + dz * islet.axis.x
      const rim = Math.hypot(u / islet.along, v / islet.across)
      near = Math.max(near, 1 - smoothstep(0.85, 1.6, rim))
    }
    return near
  }
  const isletDistance = (x: number, z: number) =>
    Math.min(...isletCentres.map(islet => Math.hypot(wrapDelta(x, islet.x, size), wrapDelta(z, islet.z, size))))
  // The scan rectangle: today's basin, or the seeded lake's bounds with room for its banks.
  const reach = seeded ? frame.lake.radius + 26 : 0
  const scan = seeded
    ? { x0: frame.lake.centre.x - reach, x1: frame.lake.centre.x + reach, z0: frame.lake.centre.z - reach, z1: frame.lake.centre.z + reach }
    : { x0: -X_REACH, x1: X_REACH, z0: Z_MIN, z1: Z_MAX }
  const boulders: SierraShoreStone[] = [], cobbles: SierraShoreStone[] = []
  const forest = forestOccupancy(data)
  const structures = structuralOccupancy(data)
  const occupied = new SceneryOccupancy(size)
  for (const rock of erratics) occupied.register({ x: rock.x, z: rock.z, radius: rock.radius, clearance: 0, category: 'erratic' })
  const pools = data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools
  const normal = { x: 0, y: 1, z: 0 }
  let solids = 0

  /** Everything a stone of this reach must stay out of, whatever its size. */
  function siteClear(x: number, z: number, radius: number): boolean {
    if (Math.abs(x) + radius > half - data.cell || Math.abs(z) + radius > half - data.cell) return false
    if (sierraShoreOpen(x, z, frame) || !sierraErraticClearsArrival(x, z, radius, frame)) return false
    if (structures.overlaps(x, z, radius, 1.5)) return false
    for (const road of data.roads) {
      const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + radius + 2.5
      if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return false
    }
    for (const river of data.lava.rivers) {
      const clear = river.width * 0.5 + radius + 1.5
      if (distanceToPolylineCapped(river.points, false, x, z, clear) < clear) return false
    }
    if (pools.some(p => Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) < p.radius + radius + 2)) return false
    for (const cave of data.caves ?? []) {
      if (Math.hypot(wrapDelta(x, cave.x, size), wrapDelta(z, cave.z, size)) < cave.clearRadius + radius + 2) return false
    }
    for (const base of data.spaceBases ?? []) {
      if (Math.hypot(wrapDelta(x, base.x, size), wrapDelta(z, base.z, size)) < Math.max(base.footprintRadius, base.gradeRadius ?? 0) + radius + 4) return false
    }
    return !nearCavern(data, x, z, radius + 12)
  }

  /**
   * A rounded boulder. `crown` asks for the top to stand that far above the water (a stone in
   * the shallows); otherwise it is sunk into the ground by part of its height.
   */
  function boulder(x: number, z: number, s: number, bits: number, rank: number, crown?: number, minNormal = 0.55): SierraShoreStone | undefined {
    if (boulders.length >= SIERRA_SHORE_BOULDER_CAP) return
    const sx = s * lerp(1.0, 1.32, unit(bits, 3))
    const sz = s * lerp(0.78, 1.0, unit(bits, 13))
    const sy = s * lerp(0.56, 0.82, unit(bits, 23))
    const radius = SHORE_STONE_REACH * Math.max(sx, sz)
    if (!siteClear(x, z, radius)) return
    if (forest.overlaps(x, z, radius, 0.9)) return
    if (occupied.overlaps(x, z, radius * 0.5, 0)) return
    const ground = sampler.heightAndNormalAt(x, z, normal)
    if (!Number.isFinite(ground) || normal.y < minNormal || ground > 8 || ground < -2.6) return
    // Lowest and highest ground under the rim: a stone never floats over a hollow.
    let low = ground, high = ground
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6
      const foot = sampler.heightAt(x + Math.cos(a) * radius * 0.7, z + Math.sin(a) * radius * 0.7)
      if (!Number.isFinite(foot)) return
      low = Math.min(low, foot)
      high = Math.max(high, foot)
    }
    // Sunk by part of its height at the centre, and always deep enough that its underside
    // (0.62 of the vertical scale below the origin) reaches the lowest ground under the rim.
    // Uphill it may be buried into the bank, as a stone on a slope is.
    let y = Math.min(ground - sy * lerp(0.16, 0.34, unit(bits, 7)), low + sy * 0.52)
    if (crown !== undefined) {
      // Top of the welded mesh is about 0.86 of the vertical scale above its origin.
      y = crown - sy * 0.86
      if (y - sy * 0.6 > low || y + sy * 0.86 < high + 0.08) return
    }
    // A stone set into a steep face is buried uphill: it needs only to stand out of the slope
    // midway between its centre and its downhill rim.
    const exposed = y + sy * 0.86 - (minNormal < 0.5 ? 0.5 * (ground + low) : ground)
    if (exposed < sy * 0.36) return
    // A stone large enough to need a collider is left out once the colliders are spent, rather
    // than drawn as one a vehicle would pass through.
    const solid = radius >= SOLID_RADIUS && exposed > 0.42
    if (solid && solids >= SIERRA_SHORE_SOLID_CAP) return
    const stone: SierraShoreStone = {
      x, y, z, sx, sy, sz, radius, kind: 0, solid,
      yaw: unit(bits, 0) * TAU, pitch: (unit(bits, 9) - 0.5) * 0.36, roll: (unit(bits, 19) - 0.5) * 0.3,
      rank: solid ? 0 : rank,
    }
    // Register the core only: stones in a cluster lean on one another.
    occupied.register({ x, z, radius: radius * 0.7, clearance: 0, category: 'shore-stone' })
    boulders.push(stone)
    if (solid) solids++
    return stone
  }

  /** A small stone lying in the apron. Cobbles may touch each other but not sit inside a boulder. */
  function cobble(x: number, z: number, s: number, bits: number, rank: number): void {
    if (cobbles.length >= SIERRA_SHORE_COBBLE_CAP) return
    const radius = s * 1.1
    if (!siteClear(x, z, radius) || occupied.overlaps(x, z, radius * 0.3, 0)) return
    const ground = sampler.heightAt(x, z)
    if (!Number.isFinite(ground) || ground > 1.4 || ground < -1.1) return
    const sy = s * lerp(0.42, 0.72, unit(bits, 11))
    cobbles.push({
      x, y: ground - sy * lerp(0.25, 0.45, unit(bits, 21)), z,
      sx: s * lerp(0.9, 1.35, unit(bits, 1)), sy, sz: s * lerp(0.75, 1.05, unit(bits, 16)), radius,
      yaw: unit(bits, 5) * TAU, pitch: (unit(bits, 25) - 0.5) * 0.5, roll: (unit(bits, 15) - 0.5) * 0.5,
      kind: 1, solid: false, rank,
    })
  }

  /** The lakeward direction at a place: down the ground's slope. */
  function lakeward(x: number, z: number): [number, number] {
    const gx = sampler.heightAt(x + 1.5, z) - sampler.heightAt(x - 1.5, z)
    const gz = sampler.heightAt(x, z + 1.5) - sampler.heightAt(x, z - 1.5)
    const length = Math.hypot(gx, gz)
    return length > 1e-4 ? [-gx / length, -gz / length] : [0, -1]
  }

  /** A shore cluster: a primary boulder at the waterline, companions, stones out in the shallows and a cobble apron. */
  function cluster(x: number, z: number, key: number, strength: number): boolean {
    const form = hash2(key, 31, seed)
    const [wx, wz] = lakeward(x, z)
    const tx = -wz, tz = wx
    const s = lerp(0.8, 1.95, Math.pow(unit(form, 4), 1.4)) * lerp(0.85, 1.15, strength)
    let primary: SierraShoreStone | undefined
    for (let i = 0; i < 6 && !primary; i++) {
      const along = (unit(form, 14) - 0.5) * 2 + Math.cos(i * GOLDEN_ANGLE) * i * 0.6
      const across = lerp(-1.4, 0.6, unit(form, 24)) + Math.sin(i * GOLDEN_ANGLE) * i * 0.5
      primary = boulder(x + tx * along - wx * across, z + tz * along - wz * across, s, form, 0.02)
    }
    if (!primary) return false
    // Companions lean against the primary, mostly along the bank.
    const companions = 2 + Math.floor(unit(form, 8) * (2 + 3 * strength))
    let planted = 0
    for (let i = 0; i < 14 && planted < companions; i++) {
      const bits = hash2(key, 100 + i, seed)
      const cs = s * lerp(0.32, 0.78, unit(bits, 2))
      const angle = Math.atan2(tz, tx) + (unit(bits, 12) < 0.5 ? 0 : Math.PI) + (unit(bits, 22) - 0.5) * 2.2
      const gap = primary.radius * 0.8 + cs * SHORE_STONE_REACH * lerp(0.6, 1.1, unit(bits, 17))
      if (boulder(primary.x + Math.cos(angle) * gap, primary.z + Math.sin(angle) * gap, cs, bits, 0.12 + 0.78 * unit(bits, 27))) planted++
    }
    // Large stones up the dry bank behind the waterline: a cluster reads as half in the water
    // and half on the land, not as a rim of pebbles.
    // Every cluster sends at least one stone up the bank, so a bare turf face never runs far.
    const banked = 1 + Math.floor(unit(form, 26) * (0.6 + 1.6 * strength))
    for (let i = 0, made = 0; i < 14 && made < banked; i++) {
      const bits = hash2(key, 400 + i, seed)
      // Half of them on the first few metres of the face, where a steep bank rises from the water.
      const up = i % 2 === 0 ? lerp(1.5, 5, unit(bits, 4)) : lerp(4, 14, unit(bits, 4)), side = (unit(bits, 14) - 0.5) * 11
      const px = primary.x - wx * up + tx * side, pz = primary.z - wz * up + tz * side
      const ground = sampler.heightAt(px, pz)
      if (!(ground > 0.3 && ground < 7)) continue
      // Smaller on the face itself: a large stone there would bury its uphill side or float downhill.
      const bs = i % 2 === 0 ? lerp(0.65, 1.25, unit(bits, 24)) : s * lerp(0.7, 1.25, unit(bits, 24)) + 0.25
      // A stone may rest on a steep turf face, buried on its uphill side.
      if (boulder(px, pz, bs, bits, 0.04 + 0.5 * unit(bits, 8), undefined, 0.4)) made++
    }
    // Stones half out of the water, a few metres lakeward.
    const wading = 1 + Math.floor(unit(form, 18) * (1.5 + 2.5 * strength))
    for (let i = 0, made = 0; i < 10 && made < wading; i++) {
      const bits = hash2(key, 200 + i, seed)
      const out = lerp(1.5, 6.5, unit(bits, 3)), side = (unit(bits, 13) - 0.5) * 7
      const px = primary.x + wx * out + tx * side, pz = primary.z + wz * out + tz * side
      const depth = sampler.heightAt(px, pz)
      if (!(depth < -0.12 && depth > -1.5)) continue
      // Large enough to stand on the bed and break the surface.
      const crown = lerp(0.06, 0.38, unit(bits, 17))
      const ws = Math.max(lerp(0.4, 1.05, unit(bits, 23)) * Math.min(1, 0.55 + s * 0.3), (crown - depth + 0.15) / 0.8)
      if (ws > 1.6) continue
      if (boulder(px, pz, ws, bits, 0.2 + 0.8 * unit(bits, 7), crown)) made++
    }
    // The apron: cobbles spread along the waterline, thickest at the edge.
    const count = Math.round(lerp(10, 26, strength) * lerp(0.7, 1.2, unit(form, 28)))
    for (let i = 0; i < count; i++) {
      const bits = hash2(key, 300 + i, seed)
      const along = (unit(bits, 1) - 0.5) * lerp(9, 15, strength)
      const across = lerp(-2.2, 2.8, unit(bits, 11) * unit(bits, 21)) - 0.5
      const px = primary.x + tx * along + wx * across, pz = primary.z + tz * along + wz * across
      cobble(px, pz, lerp(0.09, 0.34, Math.pow(unit(bits, 6), 1.6)), bits, 0.1 + 0.9 * unit(bits, 16))
    }
    return true
  }

  /** A low rocky islet out in the shallows: one large stone shouldering out, others round it. */
  function skerry(x: number, z: number, key: number): boolean {
    const form = hash2(key, 41, seed)
    const crown = lerp(0.7, 1.2, unit(form, 14))
    // The lowest bed under where the stone will rest, so it reaches it on a shelving floor.
    let bed = sampler.heightAt(x, z)
    for (let i = 0; i < 6; i++) bed = Math.min(bed, sampler.heightAt(x + Math.cos(i * TAU / 6) * 2.6, z + Math.sin(i * TAU / 6) * 2.6))
    // Tall enough to stand on the bed: underside 0.6 and crown 0.86 of a vertical scale of at least 0.56 s.
    const s = Math.max(lerp(1.6, 2.3, unit(form, 4)), (crown - bed + 0.15) / 0.8)
    if (s > 4.4) return false
    const main = boulder(x, z, s, form, 0, crown)
    if (!main) return false
    for (let i = 0, made = 0; i < 16 && made < 5; i++) {
      const bits = hash2(key, 50 + i, seed)
      const a = unit(form, 0) * TAU + i * GOLDEN_ANGLE
      const cs = s * lerp(0.35, 0.7, unit(bits, 3))
      const gap = main.radius * 0.8 + cs * SHORE_STONE_REACH * 0.7
      const px = x + Math.cos(a) * gap, pz = z + Math.sin(a) * gap
      const top = lerp(0.08, 0.6, unit(bits, 23))
      const size = Math.max(cs, (top - sampler.heightAt(px, pz) + 0.15) / 0.8)
      if (size <= s) if (boulder(px, pz, size, bits, 0.1 + 0.7 * unit(bits, 13), top)) made++
    }
    for (let i = 0; i < 14; i++) {
      const bits = hash2(key, 80 + i, seed)
      const a = i * GOLDEN_ANGLE, r = main.radius * lerp(0.9, 2.1, unit(bits, 9))
      cobble(x + Math.cos(a) * r, z + Math.sin(a) * r, lerp(0.12, 0.36, unit(bits, 19)), bits, 0.15 + 0.85 * unit(bits, 29))
    }
    return true
  }

  // Scan the basin for the waterline: ground within a hand of the water, with water near.
  const shoreline: { x: number; z: number; strength: number; key: number }[] = []
  const offshore: { x: number; z: number; key: number }[] = []
  for (let gz = Math.ceil(scan.z0 / SCAN_STEP); gz <= Math.floor(scan.z1 / SCAN_STEP); gz++) {
    for (let gx = Math.ceil(scan.x0 / SCAN_STEP); gx <= Math.floor(scan.x1 / SCAN_STEP); gx++) {
      const h0 = hash2(gx, gz, seed)
      const x = gx * SCAN_STEP + (unit(h0, 0) - 0.5) * SCAN_STEP * 0.9
      const z = gz * SCAN_STEP + (unit(h0, 10) - 0.5) * SCAN_STEP * 0.9
      const y = sampler.heightAt(x, z)
      if (!Number.isFinite(y)) continue
      if (y > -0.35 && y < 0.3) {
        const wet = sampler.heightAt(x + 4, z) < 0 || sampler.heightAt(x - 4, z) < 0 ||
          sampler.heightAt(x, z + 4) < 0 || sampler.heightAt(x, z - 4) < 0
        const dry = sampler.heightAt(x + 4, z) > 0 || sampler.heightAt(x - 4, z) > 0 ||
          sampler.heightAt(x, z + 4) > 0 || sampler.heightAt(x, z - 4) > 0
        if (!wet || !dry) continue
        // Broad runs of crowded shore with quieter stretches between them.
        const run = perlin(x / 46, z / 46, seed + 3) * 0.75 + perlin(x / 17, z / 17, seed + 5) * 0.35
        const islet = isletNear(x, z)
        shoreline.push({ x, z, key: h0, strength: Math.max(islet, smoothstep(-0.32, 0.42, run)) })
      } else if (y < -0.55 && y > -2.1 && unit(h0, 20) < 0.12) {
        offshore.push({ x, z, key: h0 })
      }
    }
  }

  // Cluster centres: weighted by the run, spaced along the bank.
  const centres = new SceneryOccupancy(size)
  for (const site of shoreline) {
    const gate = unit(site.key, 20)
    if (gate > 0.5 * (0.35 + site.strength)) continue
    const spacing = lerp(12, 5.5, site.strength)
    if (centres.overlaps(site.x, site.z, spacing * 0.5, 0)) continue
    if (cluster(site.x, site.z, site.key, site.strength)) {
      centres.register({ x: site.x, z: site.z, radius: spacing * 0.5, clearance: 0, category: 'shore-cluster' })
    }
  }
  // Steep turf faces rising from the water (a headland's flank) carry a few smaller stones on
  // their lower metres, some with their feet in the water, so no face runs bare.
  for (const site of shoreline) {
    const bits = hash2(site.key, 13, seed)
    if (unit(bits, 0) > 0.4) continue
    const [wx, wz] = lakeward(site.x, site.z)
    if (sampler.heightAt(site.x - wx * 4, site.z - wz * 4) - sampler.heightAt(site.x, site.z) < 1.5) continue
    const up = lerp(0.4, 3.5, unit(bits, 10)), side = (unit(bits, 20) - 0.5) * 3
    boulder(site.x - wx * up - wz * side, site.z - wz * up + wx * side, lerp(0.6, 1.25, unit(bits, 5)), bits,
      0.06 + 0.5 * unit(bits, 15), undefined, 0.35)
  }
  // Loose cobble runs between the clusters.
  for (const site of shoreline) {
    const bits = hash2(site.key, 7, seed)
    if (unit(bits, 0) > 0.22 + 0.3 * site.strength) continue
    const [wx, wz] = lakeward(site.x, site.z)
    for (let i = 0; i < 3; i++) {
      const b = hash2(site.key, 9 + i, seed)
      const across = lerp(-1.2, 1.6, unit(b, 2)), along = (unit(b, 12) - 0.5) * 2.4
      cobble(site.x + wx * across - wz * along, site.z + wz * across + wx * along, lerp(0.08, 0.26, unit(b, 22)), b, 0.25 + 0.75 * unit(b, 5))
    }
  }
  // A few low rocky islets, well out from the bank and from each other.
  const islets = new SceneryOccupancy(size)
  let skerries = 0
  for (const site of offshore) {
    if (skerries >= 5) break
    if (isletDistance(site.x, site.z) < 45 || islets.overlaps(site.x, site.z, 40, 0)) continue
    // Clear of the bank: a skerry joined to the shore reads as another cluster.
    let nearBank = false
    for (let i = 0; i < 8 && !nearBank; i++) {
      const a = i * TAU / 8
      nearBank = sampler.heightAt(site.x + Math.cos(a) * 7, site.z + Math.sin(a) * 5) > -0.2
    }
    if (nearBank) continue
    if (skerry(site.x, site.z, site.key)) {
      islets.register({ x: site.x, z: site.z, radius: 40, clearance: 0, category: 'skerry' })
      skerries++
    }
  }
  return [...boulders, ...cobbles]
}
