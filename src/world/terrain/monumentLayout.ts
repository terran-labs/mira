/**
 * Seed-driven procedural monument placement and gentle resonance field.
 * Pure TypeScript with zero Three.js or DOM imports so generation works identically in
 * workers, headless tests, and the server.
 */
import { defineParam } from '../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { TerrainData, TerrainPass } from './generate'
import { hash2, rng, smoothstep, subSeed } from './noise'
import { normalize2, withinPolyline } from './raster'
import { applyRouteSurfaces, monumentRoadGround, planMonumentApproach } from './architectureLayout'
import { MONUMENT_ROAD_PROBE, monumentRoadPlanner, type MonumentRoadNote, type MonumentRoadPlanner } from './monumentRoad'
import { roadArrivalsOn } from './roadArrivals'
import type { Road } from './roads'
import { PLANET_ROAD_SURFACES } from './routeSurface'
import { HeightSampler } from './sampler'

export const worldMonumentEffect = defineParam({
  id: 'world.monumentEffect',
  label: 'Landmark resonance effect',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

/**
 * Which landmark design is drawn (src/world/terrain/monumentShapes.ts). -1 is the world's own:
 * the design that belongs to its look (`MonumentPlacement.kind`). 0..8 draws that design on
 * any world, for looking at them side by side: 0 Cleft, 1 Gnomon, 2 Oculus, 3 Tidal Arch,
 * 4 Spire, 5 Shard Crown, 6 Keystone Span, 7 Astrolabe, 8 Dolmen Sanctum, 9 Twin Pylons. Changing it rebuilds
 * the landmark's geometry and colliders in place; the placement, the material and its shaders
 * stay as they are. `?monumentVariant=-1..8` sets it for a visit (MonumentSystem.ts).
 */
export const worldMonumentVariant = defineParam({
  id: 'world.monumentVariant',
  label: "Landmark design (-1 world's own, 0..9 another world's)",
  group: 'World',
  scope: 'world',
  default: -1,
  min: -1,
  max: 9,
  step: 1,
})

export interface MonumentPlacement {
  x: number
  y: number
  z: number
  /** Unit facing vector in XZ (zero trig during deterministic placement). */
  dirX: number
  dirZ: number
  /** Biome archetype index (`terrain.look` 0..8). */
  kind: number
  /** Clearing radius around the structure (metres). */
  radius: number
  /** Visual scale multiplier (0.88..1.14). */
  scale: number
  /** Per-monument sub-seed: it shapes the design and sets the animation phase. */
  seed: number
}

/**
 * The clearing each world's design needs, metres before scale: its paving's radius and buried
 * rim (MONUMENT_PAVING_RADIUS in monumentShapes.ts, plus 0.7 m), rounded up. Trees keep 6 m
 * beyond this and ground cover 4 m, so neither reaches the paving.
 */
export const ARCHETYPE_RADIUS = [
  15, // 0 Volcanic: Cleft
  15, // 1 Desert: Gnomon
  15, // 2 Alpine: Oculus
  14, // 3 Archipelago: Tidal Arch
  15, // 4 Ice: Spire
  15, // 5 Obsidian: Shard Crown
  15, // 6 Badlands: Keystone Span
  14, // 7 Moon: Astrolabe
  14, // 8 Mire: Dolmen Sanctum
  14, // 9 Ares IV: Twin Pylons
] as const

/** Conservative unscaled maximum local height of each landmark design (metres, matches monumentShapes.ts). */
export const ARCHETYPE_MAX_HEIGHT = [
  48, // 0 Volcanic: Cleft
  34, // 1 Desert: Gnomon
  29, // 2 Alpine: Oculus
  26, // 3 Archipelago: Tidal Arch
  49, // 4 Ice: Spire
  42, // 5 Obsidian: Shard Crown
  27, // 6 Badlands: Keystone Span
  41, // 7 Moon: Astrolabe
  22, // 8 Mire: Dolmen Sanctum
  31, // 9 Ares IV: Twin Pylons
] as const

/**
 * Ground distance (metres) beyond which a landmark of `monumentHeight` sitting at
 * `monumentY` with clearing `monumentRadius` is hidden past the curved planet horizon from
 * a spawn camera at `spawnY + 6`. Matches `overHorizon()` in `src/world/curve.ts` (including
 * its `+ 0.02` angular pad, `+ 2` top pad, and `MonumentSystem`'s `m.radius + 6` margin).
 */
export function monumentHorizonDistance(
  size: number,
  spawnY: number,
  monumentY: number,
  monumentHeight: number,
  monumentRadius: number,
  curve = 0.75,
): number {
  if (!(curve > 0)) return 0
  const R = size / (2 * Math.sqrt(Math.PI) * curve)
  const eye = Math.max(1, spawnY + 6)
  const top = Math.max(2, monumentY + monumentHeight + 2)
  return R * (Math.acos(R / (R + eye)) + Math.acos(R / (R + top)) + 0.02) + monumentRadius + 8
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

function sampleRoadDist(data: TerrainData, x: number, z: number): number {
  const half = data.size / 2
  const wx = wrapCoord(x, data.size)
  const wz = wrapCoord(z, data.size)
  const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((wx + half) / data.cell)))
  const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((wz + half) / data.cell)))
  return data.roadDist[iz * data.resolution + ix]
}

const FOOTPRINT_COS = new Float64Array(12)
const FOOTPRINT_SIN = new Float64Array(12)
const FOOTPRINT_SCALE = new Float64Array(12)
for (let k = 0; k < 12; k++) {
  const a = (k / (k < 8 ? 8 : 4)) * Math.PI * 2
  FOOTPRINT_COS[k] = Math.cos(a)
  FOOTPRINT_SIN[k] = Math.sin(a)
  FOOTPRINT_SCALE[k] = k < 8 ? 1 : 0.5
}

const MACRO_COS = new Float64Array(8)
const MACRO_SIN = new Float64Array(8)
for (let k = 0; k < 8; k++) {
  const a = (k / 8) * Math.PI * 2
  MACRO_COS[k] = Math.cos(a)
  MACRO_SIN[k] = Math.sin(a)
}

function liquidClear(data: TerrainData, x: number, z: number, pad: number): boolean {
  const size = data.size
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake) {
    const dx = wrapDelta(x, lake.x, size)
    const dz = wrapDelta(z, lake.z, size)
    const r = lake.radius + 35
    if (dx * dx + dz * dz < r * r) return false
  }
  {
    const dx = wrapDelta(x, v.x, size)
    const dz = wrapDelta(z, v.z, size)
    const r = v.radius * 1.04
    if (dx * dx + dz * dz < r * r) return false
  }
  const pools = data.lava.pools
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]
    const dx = wrapDelta(x, p.x, size)
    const dz = wrapDelta(z, p.z, size)
    const r = p.radius + pad
    if (dx * dx + dz * dz < r * r) return false
  }
  const rivers = data.lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const b = r.bounds
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    if (withinPolyline(r.points, false, x, z, pad + r.width * 0.5)) return false
  }
  return true
}

/**
 * How far the ground under a footprint of radius `r` departs from the height `y` at its
 * centre, metres; Infinity if any of it is under the sea on a wet world. The landmark's paving
 * is draped over this ground, so a site beside a cliff would send the paving up the wall.
 */
function footprintRelief(s: HeightSampler, x: number, z: number, y: number, r: number, wet: boolean): number {
  let worst = 0
  for (let k = 0; k < 12; k++) {
    // Eight points round the rim and four half way in.
    const rr = r * FOOTPRINT_SCALE[k]
    const h = s.heightAt(x + FOOTPRINT_COS[k] * rr, z + FOOTPRINT_SIN[k] * rr)
    if (wet && h < 0.3) return Infinity
    const diff = Math.abs(h - y)
    if (diff > worst) worst = diff
  }
  return worst
}

/** Surrounding terrain relief across 65 m and 135 m rings: rewards canyon walls, ridges, and coasts. */
function macroRelief(s: HeightSampler, x: number, z: number, y: number): number {
  let minH = y
  let maxH = y
  for (let k = 0; k < 8; k++) {
    const c = MACRO_COS[k], sn = MACRO_SIN[k]
    const h1 = s.heightAt(x + c * 65, z + sn * 65)
    if (h1 < minH) minH = h1
    if (h1 > maxH) maxH = h1
    const h2 = s.heightAt(x + c * 135, z + sn * 135)
    if (h2 < minH) minH = h2
    if (h2 > maxH) maxH = h2
  }
  return Math.max(maxH - y, y - minH)
}

export const monumentPass: TerrainPass = {
  name: 'monument',
  run(data) {
    const s = new HeightSampler(data)
    const L = data.layout
    const mSeed = subSeed(data.seed, 80)
    const next = rng(mSeed)
    const kind = Math.max(0, Math.min(ARCHETYPE_RADIUS.length - 1, Math.round(data.settings.look)))
    let scale = 0.88 + next() * 0.26
    let radius = Math.round((ARCHETYPE_RADIUS[kind] ?? 11) * scale)
    let monHeight = (ARCHETYPE_MAX_HEIGHT[kind] ?? 48) * scale
    const size = data.size
    const half = size / 2
    const dry = data.settings.dry > 0
    const spawnMinDist = Math.max(260, 320 * Math.min(1, size / 2048))
    const n = { x: 0, y: 0, z: 0 }

    const candidates: [number, number][] = []
    for (const isle of L.isles) {
      for (let k = 0; k < 18; k++) {
        const [dx, dz] = normalize2(next() * 2 - 1, next() * 2 - 1)
        const rr = isle.radius * (0.08 + next() * 0.68)
        candidates.push([wrapCoord(isle.x + dx * rr, size), wrapCoord(isle.z + dz * rr, size)])
      }
    }
    const grid = 40
    for (let gx = 0; gx < grid; gx++) {
      for (let gz = 0; gz < grid; gz++) {
        const cx = -half + ((gx + next()) / grid) * size
        const cz = -half + ((gz + next()) / grid) * size
        candidates.push([wrapCoord(cx, size), wrapCoord(cz, size)])
      }
    }

    const padYs = L.spawns.map((p) => s.heightAt(p.x, p.z))
    const tier4PadMin = Math.max(360, L.spawnRadius * 0.65)
    const tiers = [
      { minY: 4, minNy: 0.93, relief: 0.16, roadMin: 55, liqPad: 30, allPads: true, pad0Horizon: true, pad0Extra: 80, otherExtra: 35, padMin: 0 },
      { minY: 2.5, minNy: 0.86, relief: 0.24, roadMin: 40, liqPad: 24, allPads: true, pad0Horizon: true, pad0Extra: 45, otherExtra: 20, padMin: 0 },
      { minY: 1, minNy: 0.72, relief: 0.50, roadMin: 22, liqPad: 18, allPads: true, pad0Horizon: true, pad0Extra: 0, otherExtra: 0, padMin: 0 },
      { minY: 1.5, minNy: 0.76, relief: 0.42, roadMin: 24, liqPad: 18, allPads: false, pad0Horizon: true, pad0Extra: 0, otherExtra: 0, padMin: tier4PadMin },
      // Last resort for extreme custom worlds: keeps a landmark if no dry ground sits over the horizon.
      { minY: 1, minNy: 0.72, relief: 0.55, roadMin: 22, liqPad: 18, allPads: false, pad0Horizon: false, pad0Extra: 0, otherExtra: 0, padMin: spawnMinDist },
    ]

    interface ScoredCandidate {
      ci: number
      x: number
      y: number
      z: number
      baseScore: number
      tieBreak: number
      /** The relief round it, as the score's drama term reads it, metres. */
      relief: number
    }

    const needsApproach = data.settings.planetRouteStyles && PLANET_ROAD_SURFACES[kind]?.monument
    const outerR2 = (L.islandRadius * 0.92) * (L.islandRadius * 0.92)
    let approach: ReturnType<typeof planMonumentApproach>
    // With roads that arrive the monument's road is routed over the ground under the outer
    // approaches' limits, and a site is a site only if such a road reaches it (#1009). The straight
    // approach cut its own slot 29 to 191 m deep on eight of twelve shipped Alpine worlds.
    //
    // Which site: the one the straight approach would have been cut to, where a routed road
    // reaches it, so a monument stays where it stood wherever the ground allows. Where none does
    // (seven of twelve shipped Alpine worlds: no road within the grade and side slope limits climbs
    // to it at any length), the candidates are tried best first: the placer's preferred band in its
    // seeded order, then the rest by score. The placer's own order outside the band is its seeded
    // tie break, which is no order of merit, and taking the first site with a road in that order
    // put monuments on dull ground near the pad (seed 123456: relief 44 m at 553 m, against 147 m
    // at 913 m best first; the lead's run of 24 December 2026).
    const routed = !!needsApproach && roadArrivalsOn(data)
    // (Cast, not annotated: both are set inside pickFrom, which the checker does not follow.)
    let planner = null as MonumentRoadPlanner | null
    let road = null as Road | null
    /** Set when no candidate on the world has a road: the monument then stands without one. */
    let roadless = false
    /** Set while a routed world looks for the site a straight approach would be cut to. */
    let straight = false
    /** Where that site stood in the placer's order, and the site itself once it is refused a road. */
    let straightTier = -1, straightRank = 0
    let refused = null as { x: number; z: number } | null
    const probe = MONUMENT_ROAD_PROBE.rule
    const note: MonumentRoadNote = { road: -1, passed: 0, why: {}, mouth: 0, tier: -1, rank: 0, first: false, tries: [] }
    type Tier = (typeof tiers)[number]
    const pickFrom = (list: readonly [number, number][], tier: Tier): MonumentPlacement | null => {
      const passing: ScoredCandidate[] = []
      let maxBase = -Infinity
      for (let ci = 0; ci < list.length; ci++) {
        const [cx, cz] = list[ci]
        const y = s.heightAt(cx, cz)
        if (!dry && y < tier.minY) continue
        if (s.normalAt(cx, cz, n).y < tier.minNy) continue
        if (sampleRoadDist(data, cx, cz) < tier.roadMin) continue
        if (!liquidClear(data, cx, cz, tier.liqPad)) continue

        let padMin = Infinity
        let d0 = Infinity
        let horizonBlocked = false
        for (let pi = 0; pi < L.spawns.length; pi++) {
          const p = L.spawns[pi]
          const dpx = wrapDelta(cx, p.x, size)
          const dpz = wrapDelta(cz, p.z, size)
          const dp = Math.sqrt(dpx * dpx + dpz * dpz)
          if (pi === 0) d0 = dp
          if (dp < padMin) padMin = dp
          if (tier.allPads || (pi === 0 && tier.pad0Horizon)) {
            const extra = pi === 0 ? tier.pad0Extra : tier.otherExtra
            if (dp <= monumentHorizonDistance(size, padYs[pi], y, monHeight, radius) + extra) {
              horizonBlocked = true
              break
            }
          }
        }
        if (horizonBlocked) continue
        if (!tier.allPads && padMin < tier.padMin) continue

        let hitRoad = false
        for (const road of data.roads) {
          if (withinPolyline(road.points, road.closed, cx, cz, tier.roadMin)) { hitRoad = true; break }
        }
        if (hitRoad) continue
        if (tier.relief < Infinity && footprintRelief(s, cx, cz, y, radius, !dry) > tier.relief * radius) continue

        const remote = smoothstep(520, 950, padMin) * 1.8 + smoothstep(700, 1350, d0) * 1.2
        const elev = smoothstep(8, 36, y) * (1 - 0.35 * smoothstep(140, 260, y))
        const relief = macroRelief(s, cx, cz, y)
        const drama = smoothstep(8, 55, relief)
        const outer = cx * cx + cz * cz > outerR2 ? 0.55 : 0
        const flat = (n.y - tier.minNy) / Math.max(0.05, 1 - tier.minNy)
        const baseScore = remote + drama * 1.1 + elev * 0.75 + outer + flat * 0.9
        if (baseScore > maxBase) maxBase = baseScore
        passing.push({ ci, x: cx, y, z: cz, baseScore, tieBreak: unit(hash2(ci, data.seed, 809)), relief })
      }
      if (passing.length === 0) return null
      let picked: ScoredCandidate | null = null
      for (const cand of passing) {
        if (cand.baseScore < maxBase - 0.75) continue
        if (!picked || cand.tieBreak > picked.tieBreak) picked = cand
      }
      if (needsApproach && !roadless) {
        // Honour the usual seeded ordering within the preferred band. If the
        // first site is offshore, try the next dry, reachable clearing.
        // A routed road's sites are tried best first outside the band (see `routed` above).
        // (The probe is a tool's, '' in every build: monumentRoad.ts.)
        const byRoad = routed && !straight
        const bestFirst = byRoad && probe !== 'placer'
        const byRelief = byRoad && (probe === 'band by relief' || probe === 'relief first')
        const ranked = passing.sort((a, b) =>
          Number(b.baseScore >= maxBase - 0.75) - Number(a.baseScore >= maxBase - 0.75) ||
          (byRelief && a.baseScore >= maxBase - 0.75 ? b.relief - a.relief : 0) ||
          (bestFirst && a.baseScore < maxBase - 0.75 ? b.baseScore - a.baseScore : 0) ||
          b.tieBreak - a.tieBreak)
        picked = null
        for (let rank = 1; rank <= ranked.length; rank++) {
          const site = ranked[rank - 1]
          if (byRoad) {
            // (Already tried, as the straight approach's site, and it has no road.)
            if (refused && site.x === refused.x && site.z === refused.z) continue
            planner ??= monumentRoadPlanner(data, s, monumentRoadGround(data))
            road = planner.to({ x: site.x, y: site.y, z: site.z, radius })
            if (road) { note.mouth = planner.mouth; note.tier = tiers.indexOf(tier); note.rank = rank; picked = site; break }
            note.passed++
            note.why[planner.why] = (note.why[planner.why] ?? 0) + 1
            note.tries.push({ x: site.x, z: site.z, tier: tiers.indexOf(tier), rank, why: planner.why })
            continue
          }
          approach = planMonumentApproach(data, s, { ...site, radius })
          if (approach) { picked = site; straightTier = tiers.indexOf(tier); straightRank = rank; break }
        }
      }
      if (!picked) return null
      const fHash = hash2(picked.ci, data.seed, 811)
      const [fx, fz] = normalize2(unit(fHash) * 2 - 1, unit(fHash >>> 16) * 2 - 1)
      return { x: picked.x, y: picked.y, z: picked.z, dirX: fx, dirZ: fz, kind, radius, scale, seed: fHash >>> 0 }
    }

    // (The body keeps its old indentation: it is the placement as it always ran, now run twice at most.)
    const place = (): MonumentPlacement | null => {
    let best: MonumentPlacement | null = null
    for (let ti = 0; ti < 3; ti++) {
      best = pickFrom(candidates, tiers[ti])
      if (best) break
    }
    if (!best) {
      // Check remote clearings missed by the first pass.
      const dense: [number, number][] = []
      const denseGrid = 80
      for (let gx = 0; gx < denseGrid; gx++) {
        for (let gz = 0; gz < denseGrid; gz++) {
          const cx = wrapCoord(-half + ((gx + 0.5) / denseGrid) * size, size)
          const cz = wrapCoord(-half + ((gz + 0.5) / denseGrid) * size, size)
          if (dry || s.heightAt(cx, cz) >= 1) dense.push([cx, cz])
        }
      }
      best = pickFrom(dense, tiers[2])
      // A low coastal shelf can hide a smaller landmark from every landing pad.
      // Try that before allowing a full height landmark visible at spawn.
      if (!best) {
        const original = { scale, radius, monHeight }
        for (const fraction of [0.85, 0.7, 0.55]) {
          scale = original.scale * fraction
          radius = Math.round((ARCHETYPE_RADIUS[kind] ?? 11) * scale)
          monHeight = (ARCHETYPE_MAX_HEIGHT[kind] ?? 48) * scale
          best = pickFrom(dense, tiers[2])
          if (best) break
        }
        if (!best) ({ scale, radius, monHeight } = original)
      }
    }
    if (!best) {
      for (let ti = 3; ti < tiers.length; ti++) {
        best = pickFrom(candidates, tiers[ti])
        if (best) break
      }
    }
    return best
    }
    let best: MonumentPlacement | null = null
    if (!routed) best = place()
    else {
      if (probe !== 'placer' && probe !== 'relief first') {
        // The site a straight approach would be cut to, tried before every other.
        const original = { scale, radius, monHeight }
        straight = true
        const site = place()
        straight = false
        approach = undefined
        if (site) {
          planner ??= monumentRoadPlanner(data, s, monumentRoadGround(data))
          road = planner.to({ x: site.x, y: site.y, z: site.z, radius })
          if (road) {
            best = site
            note.mouth = planner.mouth; note.tier = straightTier; note.rank = straightRank; note.first = true
          } else {
            refused = { x: site.x, z: site.z }
            note.passed++
            note.why[planner.why] = (note.why[planner.why] ?? 0) + 1
            note.tries.push({ x: site.x, z: site.z, tier: straightTier, rank: straightRank, why: planner.why })
            // (The placer may have shrunk the monument to seat it there: not for another site.)
            ;({ scale, radius, monHeight } = original)
          }
        }
      }
      if (!best) best = place()
      // No candidate has a road within the limits: the monument still stands, where it would on a
      // kind with no approach, and nothing is cut to reach it.
      if (!best) {
        roadless = true
        best = place()
      }
    }
    data.monument = best
    applyRouteSurfaces(data, s, approach, road)
    if (routed) {
      if (road) note.road = data.roads.length - 1
      data.monumentRoad = note
    }
  },
}

/**
 * Restrained upward resonance float inside the landmark aperture (0 when outside or disabled).
 * Uses pure continuous acceleration; never teleports vehicles.
 */
export function monumentForceAt(
  data: TerrainData,
  clockSec: number,
  x: number,
  y: number,
  z: number,
  out: { x: number; y: number; z: number },
  strength: number = worldMonumentEffect.value,
): boolean {
  const m = data.monument
  if (
    !m || !Number.isFinite(strength) || !(strength > 0) || !Number.isFinite(clockSec)
    || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
  ) return false
  if (y < m.y - 1.5 || y > m.y + 16 * m.scale) return false
  const size = data.size, half = size * 0.5
  const activeR = Math.max(4, m.radius * 0.65)
  let dx = x - m.x
  if (dx > half || dx < -half) dx = nearestImage(x, m.x, size) - m.x
  if (dx >= activeR || dx <= -activeR) return false
  let dz = z - m.z
  if (dz > half || dz < -half) dz = nearestImage(z, m.z, size) - m.z
  if (dz >= activeR || dz <= -activeR) return false
  const distSq = dx * dx + dz * dz
  if (distSq >= activeR * activeR) return false
  const dist = Math.sqrt(distSq)

  const falloff = smoothstep(activeR, activeR * 0.25, dist)
  const vFalloff = smoothstep(m.y + 16 * m.scale, m.y + 2, y)
  const phase = (m.seed & 1023) * 0.006 + clockSec * 1.8
  const pulse = 0.65 + 0.35 * Math.sin(phase)
  const lift = Math.min(9.5, (4.2 * pulse) * strength * falloff * vFalloff)
  const swirl = 1.6 * strength * falloff * vFalloff * Math.cos(phase * 0.5)
  const invDist = 0.4 * swirl / Math.max(1, dist)

  out.y += lift
  out.x += -dz * invDist
  out.z += dx * invDist
  return true
}
