import type { TerrainData } from './generate'
import { isSierra } from './sierraBasin'
import { hash2, perlin, pperlin, smoothstep } from './noise'
import { treeElevation, zoneOf, zoneTreeDensity, ZONE_BANDS, ZONE_SHELTER, type Zone, type ZonePoint } from './elevationZones'

export const SIERRA_PAD = { x: 0, z: 24, radius: 26 }
export const SIERRA_TREE_LINE = 510
/** Crown height in metres at unit scale, shared with the lake's reflection trace. */
export const SIERRA_CROWN_HEIGHT = { fir: 19.4, hemlock: 16.8, krum: 9.3, willow: 1.55 } as const
/** The rendered lake crests 0.075 m above its zero datum. */
export const SIERRA_PLANT_HEIGHT = 0.42
export const SIERRA_ROOT_DRY_HEIGHT = 0.21
export const SIERRA_WILLOW_RADIUS = 2.2
/** Upper bound for the stand field, also used to skip impossible rolls before sampling ground. */
export const SIERRA_STAND_MAX = 0.94
export const SIERRA_BANK_WILLOW_CHANCE = 0.38

export function sierraForestActive(data: Pick<TerrainData, 'settings'>): boolean {
  return isSierra(data)
}

// Separate patches on the inlet points, then dry pockets across the lake and behind launch.
// Terrain and the existing scenery clearances decide which parts of each patch can grow.
const POCKETS = [
  [-21, -22, 15, 13], [23, -20, 16, 14], [-52, -58, 24, 32], [65, -65, 25, 34],
  [-107, -130, 28, 44], [128, -151, 37, 51], [-151, -249, 42, 50], [144, -267, 40, 49],
  [-41, -305, 12, 13], [-60, -379, 51, 29], [65, -420, 50, 34], [201, -427, 45, 49],
  [-49, 54, 22, 26], [53, 56, 28, 25], [-113, 141, 48, 37], [158, 149, 44, 35],
  [-245, -364, 45, 54], [218, 83, 51, 40], [-196, 250, 51, 50], [141, 295, 51, 48],
] as const

export function sierraStandField(size: number, seed: number, glacial = false) {
  const pockets = POCKETS.map(([x, z, rx, rz], i) => {
    const hash = hash2(i, 31, seed)
    const drift = i < 9 ? 1.4 : 5.5
    return { x: x + ((hash & 255) / 255 - 0.5) * drift, z: z + (((hash >>> 8) & 255) / 255 - 0.5) * drift, rx, rz }
  })
  const period = Math.max(1, Math.round(size / 138))
  const frequency = period / size
  const edgePeriod = period * 4
  const edgeFrequency = edgePeriod / size
  return (x: number, y: number, z: number): number => {
    // Keep the lake's open sightlines. Outside the surveyed groves, let a
    // broad shelter field collect trees on broken, seed-specific shoulders.
    // Both frequencies repeat across the edges of the world.
    let wood = 0
    if (glacial && (y > 235 || Math.abs(x) > 150 || z > 80 || z < -380)) {
      const shelter = pperlin(x * frequency, z * frequency, seed + 48, period, period)
      const ragged = pperlin(x * edgeFrequency, z * edgeFrequency, seed + 52, edgePeriod, edgePeriod)
      const pocket = smoothstep(0.23, 0.43, shelter + 0.23 * ragged)
      const outer = smoothstep(0, 94, Math.max(Math.abs(x) - 150, z - 80, -z - 380))
      const line = 362 + 110 * shelter + 42 * ragged
      const altitude = smoothstep(165, 295, y)
      // Fewer, smaller stands on ledges above the main belt. Steep faces
      // and wet ground are rejected separately by the forest pass.
      wood = pocket * Math.max(outer, altitude) * (0.66 - 0.40 * altitude) * (1 - smoothstep(line - 65, line, y))
    }
    if (y > 265) {
      if (glacial) return wood
      const shelter = 0.5 + 0.5 * pperlin(x * frequency, z * frequency, seed + 48, period, period)
      const line = 345 + 165 * shelter
      return 0.061 * smoothstep(0.40, 0.77, shelter) * smoothstep(265, 323, y) * (1 - smoothstep(line - 74, line, y))
    }
    let footprint = 0
    for (const pocket of pockets) {
      const dx = (x - pocket.x) / pocket.rx, dz = (z - pocket.z) / pocket.rz
      const r2 = dx * dx + dz * dz
      if (r2 < 1.34) footprint = Math.max(footprint, 1.34 - r2)
    }
    if (!footprint) return wood
    const ragged = perlin(x / 28, z / 24, seed + 16) * 0.32
    const shore = SIERRA_STAND_MAX * smoothstep(0.18, 0.58, footprint + ragged) * (1 - 0.82 * smoothstep(170, 265, y))
    return Math.max(wood, shore)
  }
}

export function sierraLaunchClear(x: number, z: number, crown: number): boolean {
  if (Math.hypot(x - SIERRA_PAD.x, z - SIERRA_PAD.z) < SIERRA_PAD.radius + 2 + crown) return false
  return z < -42 - crown || z > 12 || Math.abs(x) > 3.8 + crown * 0.65
}

/** The low bank is sampled on the real visible land, above the layer's existing wet mask. */
export function sierraBankCover(x: number, y: number, z: number): number {
  if (y > 20 || Math.abs(x) > 167 || z > 13 || z < -397) return 0
  return smoothstep(0.37, 2.6, y) * (1 - smoothstep(9, 20, y))
}

const ANIMAL_PADS = [[9, 3, 4.8], [-3, 6, 2], [5, -8, 2.8], [-13, 0, 2]] as const
const D = Math.SQRT1_2
const BANK_DIRECTIONS = [[1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D]] as const
const ISLET_TREES = [[-45, -306], [-38, -301]] as const
const WILLOW_BANKS = [[-20, -22], [20, -16], [-68, -121], [79, -248], [-49, -308], [-32, -302]] as const
const HEADLAND_FIRS = [[-27, -21], [-26, -27], [27, -14], [28, -22]] as const

export function sierraIsletFootprint(x: number, z: number): boolean {
  return Math.hypot((x + 41) / 19, (z + 305 + (x + 41) * 0.36) / 24) < 1
}

export function sierraShorePlantClear(x: number, z: number, crown: number): boolean {
  if (!sierraLaunchClear(x, z, crown)) return false
  const approachEnd = Math.max(-65 - z, z - SIERRA_PAD.z, 0)
  if (Math.hypot(x, approachEnd) < 3.8 + crown) return false
  return sierraWildlifeClear(x, z, crown)
}

/** Stems and boulders must leave the same room for wildlife. */
export function sierraWildlifeClear(x: number, z: number, crown: number): boolean {
  if (Math.abs(x) > 17 + crown || z < -66 - crown || z > 9 + crown) return true
  if (ANIMAL_PADS.some(([ax, az, r]) => Math.hypot(x - ax, z - az) < r + crown + 1)) return false
  // Includes fallback swim lanes, travel during each stroke and the wake.
  const dx = Math.max(-15.6 - x, x - 14.6, 0)
  const dz = Math.max(-65 - z, z + 12, 0)
  return Math.hypot(dx, dz) >= crown + 1
}

interface ShorePlantSite {
  slot: number
  x: number
  z: number
  scale: number
  tree: boolean
}

/** The tall willow crowns sit behind the low lip, with their existing girth and rooted spring. */
export function sierraHeadlandWillowHeight(x: number, z: number, scale: number): number {
  const bank = x < 0 ? x >= -39 && x <= -23.5 : x >= 25 && x <= 39
  return bank && z >= -22 && z <= -7 ? scale * (1 + 0.46 * smoothstep(1, 1.21, scale)) : scale
}

/** Survey two pairs behind the inlet points. Forest placement can reject every trial for a slot. */
export function sierraHeadlandFirSites(heightAt: (x: number, z: number) => number, seed: number, cover: number): ShorePlantSite[] {
  const sites: ShorePlantSite[] = []
  if (!(cover > 0)) return sites
  HEADLAND_FIRS.forEach(([x, z], slot) => {
    const companion = slot % 2 === 1
    if (companion && cover < 0.55) return
    const scale = (companion ? 0.31 : 0.36) + 0.04 * ((hash2(slot, 51, seed) & 255) / 255)
    const trials: { site: ShorePlantSite; score: number }[] = []
    const phase = 2 * Math.PI * ((hash2(slot, 53, seed) & 1023) / 1024)
    for (let i = 0; i < 20; i++) {
      const radius = Math.sqrt(i / 19) * 3.5
      const azimuth = phase + 2.39996323 * i
      const sx = x + radius * Math.cos(azimuth), sz = z + radius * Math.sin(azimuth)
      // The rock and water lanes occupy the inner tips, with the trees on the landward edges.
      if (x < 0 ? sx > -24.5 : sx < 25 && sz > -27) continue
      const y = heightAt(sx, sz)
      if (!(y >= SIERRA_PLANT_HEIGHT && y <= 5.6)) continue
      const outward = Math.sign(x)
      const shelter = Math.max(heightAt(sx + outward * 4, sz), heightAt(sx + outward * 8, sz + 2)) - y
      const score = 0.34 * Math.min(3, shelter) + 0.24 * Math.min(y, 2) - 0.21 * radius
      trials.push({ site: { slot, x: sx, z: sz, scale, tree: true }, score })
    }
    trials.sort((a, b) => b.score - a.score)
    for (const { site } of trials) sites.push(site)
  })
  return sites
}

/** Candidates in preference order within each slot. Forest placement still checks the rooted footprint. */
export function sierraShorePlantSites(heightAt: (x: number, z: number) => number, seed: number, cover: number): ShorePlantSite[] {
  const sites: ShorePlantSite[] = []
  if (!(cover > 0)) return sites
  ISLET_TREES.forEach(([x, z], slot) => {
    if (slot > 0 && cover < 0.5) return
    const scale = (slot === 0 ? 0.77 : 0.61) + 0.09 * ((hash2(slot, 41, seed) & 255) / 255)
    for (const [dx, dz] of [[0, 0], ...BANK_DIRECTIONS]) {
      const sx = x + dx * 2.5, sz = z + dz * 2.5
      if (sierraIsletFootprint(sx, sz)) sites.push({ slot, x: sx, z: sz, scale, tree: true })
    }
  })
  WILLOW_BANKS.forEach(([x, z], bank) => {
    const candidates: { x: number; z: number; shelter: number; y: number }[] = []
    const phase = 2 * Math.PI * ((hash2(bank, 43, seed) & 1023) / 1024)
    for (let i = 0; i < 44; i++) {
      const angle = phase + i * 2.39996323, reach = 2.2 * Math.sqrt(i)
      const sx = x + reach * Math.cos(angle), sz = z + reach * Math.sin(angle)
      if (bank >= 4 && !sierraIsletFootprint(sx, sz)) continue
      const y = heightAt(sx, sz)
      if (!(y >= SIERRA_PLANT_HEIGHT && y <= 5.6)) continue
      let wet = false, open = 0, shelter = 0
      for (const [dx, dz] of BANK_DIRECTIONS) {
        const edge = heightAt(sx + 8 * dx, sz + 8 * dz)
        const horizon = heightAt(sx + 24 * dx, sz + 24 * dz)
        wet ||= edge < -0.1 || heightAt(sx + 12 * dx, sz + 12 * dz) < -0.1
        if (edge <= y + 3 && horizon <= y + 11) open++
        shelter = Math.max(shelter, edge - y)
      }
      if (wet && open >= 4) candidates.push({ x: sx, z: sz, y, shelter: smoothstep(0.3, 4, shelter) })
    }
    const layers = Math.min(3, Math.ceil(cover * 4))
    for (let layer = layers - 1; layer >= 0; layer--) {
      // Favor low exposed cushions at the lip and taller stems against a bank.
      const score = (c: typeof candidates[number]) => layer === 0 ? -c.y : c.shelter + 0.11 * c.y
      candidates.sort((a, b) => score(b) - score(a))
      for (const c of candidates) {
        const scale = 0.62 + 0.27 * layer + 0.19 * c.shelter
        sites.push({ slot: 2 + bank * 3 + layer, x: c.x, z: c.z, scale, tree: false })
      }
    }
  })
  return sites
}

// ---------------------------------------------------------------------------------------
// Elevation zones (#762, elevationZones.ts), Alpine revision 1 and above
// ---------------------------------------------------------------------------------------

/** The ground round a candidate tree: its zone, how sheltered it is (0 exposed .. 1 hollow) and its slope. */
export interface SierraZoneSite { point: ZonePoint; shelter: number; slope: number }

const RING = [[1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D]] as const

/**
 * Survey the ground round a candidate: slope and how much it faces north (shade) from heights 6 m out, shelter from
 * a ring 14 m out, and broad seeded noise, giving the effective elevation and its zone.
 */
export function sierraZoneSite(heightAt: (x: number, z: number) => number, x: number, y: number, z: number,
  summit: number, seed: number): SierraZoneSite {
  const d = 6
  const gx = (heightAt(x + d, z) - heightAt(x - d, z)) / (2 * d)
  const gz = (heightAt(x, z + d) - heightAt(x, z - d)) / (2 * d)
  const len = Math.sqrt(gx * gx + gz * gz + 1)
  // The normal is (-gx, 1, -gz) / len; north is -z, so its share toward north is gz / len.
  const north = Math.max(0, gz / len)
  let ring = 0
  for (const [dx, dz] of RING) ring += heightAt(x + dx * 14, z + dz * 14)
  const shelter = smoothstep(0.5, 6, ring / RING.length - y)
  const noise = perlin(x / 90, z / 90, seed + 61)
  return { point: zoneOf(treeElevation(y, summit, north, shelter, noise)), shelter, slope: 1 - 1 / len }
}

/**
 * Stand density by zone. The valley and montane bands keep the surveyed groves and their wide open corridors (the
 * owner's pattern), thinning upward. Higher, trees gather in clumps where the ground is sheltered, and none grow
 * above the tree limit.
 */
export function sierraZoneStand(base: number, site: SierraZoneSite, x: number, z: number, seed: number): number {
  const zone = site.point.zone
  const density = zoneTreeDensity(site.point, site.shelter)
  if (zone === 'valley' || zone === 'montane') return base * density
  if (density <= 0) return 0
  // Past the tree limit the krummholz gathers in tighter, smaller clumps with bare rock between.
  const mat = zone === 'rock' || zone === 'snow'
  const clump = mat
    ? smoothstep(0.1, 0.42, perlin(x / 26, z / 26, seed + 71))
    : smoothstep(0.12, 0.52, perlin(x / 46, z / 46, seed + 67))
  if (zone === 'subalpine') return Math.max(base, SIERRA_STAND_MAX * 0.8 * clump) * density
  // At and past the limit trees stand close inside a clump and leave bare ground between: the band's density
  // sets how full a clump is, not how sparse every tree is, so the limit reads as islands of trees.
  return Math.max(mat ? 0 : base * density, SIERRA_STAND_MAX * clump * Math.min(1, density * (mat ? 5 : 2)))
}

/** The kinds of tree a zone grows. Adding a species is one entry; the forest pass maps names to SPECIES. */
export type SierraTreeKind = 'fir' | 'hemlock' | 'krum'

type ZoneKinds = readonly (readonly [SierraTreeKind, number])[]

/**
 * Per zone: the share of each kind (in order, summing to 1), the scale range from the band's foot to its top, and
 * the least upward normal a root may stand on (steeper ground is refused). High trees cling to steeper ledges.
 * A row with `top` blends its shares smoothly toward those across the top third of its band (same kinds, same order),
 * so the mix changes with height rather than in a step at a band's edge.
 */
export const SIERRA_ZONE_TREES: Readonly<Partial<Record<Zone, { kinds: ZoneKinds; top?: ZoneKinds; scale: readonly [number, number]; minUp: number }>>> = {
  // Tall old growth on the valley floor.
  valley: { kinds: [['fir', 0.55], ['hemlock', 0.45]], scale: [1.26, 1.1], minUp: 0.8 },
  montane: { kinds: [['fir', 0.6], ['hemlock', 0.4]], scale: [1.08, 0.94], minUp: 0.8 },
  // Parkland: smaller trees, hemlock and the first krummholz, on ground a little steeper; krummholz takes over
  // through the band's top third, so upright trees thin out before the limit (owner direction via #762, 19 December).
  subalpine: { kinds: [['hemlock', 0.45], ['fir', 0.25], ['krum', 0.3]], top: [['hemlock', 0.25], ['fir', 0.1], ['krum', 0.65]], scale: [0.86, 0.7], minUp: 0.72 },
  // At the limit: stunted krummholz in shelter, on ledges between steep rock.
  treeLimit: { kinds: [['krum', 1]], scale: [0.74, 0.58], minUp: 0.62 },
  // Past the limit: low krummholz mats on gentle sheltered ground, between the rock and into the lowest snow.
  rock: { kinds: [['krum', 1]], scale: [0.6, 0.48], minUp: 0.74 },
  snow: { kinds: [['krum', 1]], scale: [0.48, 0.4], minUp: 0.8 },
}

/** Which tree and how big for a zoned site; null where nothing grows. `pick` and `growth` are the pass's own rolls. */
export function sierraZoneTree(site: SierraZoneSite, pick: number, growth: number): { kind: SierraTreeKind; scale: number; minUp: number } | null {
  const row = SIERRA_ZONE_TREES[site.point.zone]
  if (!row || (site.point.zone === 'snow' && site.point.elevation >= ZONE_BANDS.krummholz)) return null
  // Across the top third of the band, blend toward the row's top shares (smoothstep, no step at any height).
  const u = row.top ? Math.min(1, Math.max(0, (site.point.within - 2 / 3) * 3)) : 0
  const t = u * u * (3 - 2 * u)
  let acc = 0, kind = row.kinds[row.kinds.length - 1][0]
  for (let i = 0; i < row.kinds.length; i++) {
    const [k, share] = row.kinds[i]
    acc += row.top ? share + (row.top[i][1] - share) * t : share
    if (pick < acc) { kind = k; break }
  }
  const scale = growth * (row.scale[0] + (row.scale[1] - row.scale[0]) * site.point.within)
  return { kind, scale, minUp: row.minUp }
}

/** The highest ground any zoned tree can stand on, for early rejection: the last krummholz with every lowering at its least. */
export function sierraZoneTreeCeiling(summit: number): number {
  return Math.max(1, summit) * (ZONE_BANDS.krummholz + ZONE_SHELTER + 0.04)
}
