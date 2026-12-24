import { wrapDelta } from '../../../../shared/wrap'
import { SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { findDrops, RIVER_LAVA_DEPTH, type LavaRiver } from '../lava'
import { hash2, subSeed } from '../noise'
import { distanceToPolyline } from '../raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../roadConstants'
import { HeightSampler } from '../sampler'
import { KIND_ALPINE, LOOK_ALPINE } from '../settings'
import type { SpringCavePlacement } from '../springCaveLayout'
import { fitSpringEnvelope, measureSpring } from './springSection'
import { CAVERN_LOOKS } from './cavernLayout'
import { centreline, deriveOpeningParams, floorAt, rockField, toWorld, type CavernPlacement } from './cavernShape'

const REPORTED = { x: 205.5, z: -203.6 }
const PILOT_SEED = 373048
const EMPTY_F32 = new Float32Array(0)

function isClearForOutlet(
  data: TerrainData,
  existing: readonly CavernPlacement[],
  existingCaves: readonly SpringCavePlacement[],
  x: number,
  z: number,
  clearRadius: number,
): boolean {
  const half = data.size * 0.5
  if (half - Math.max(Math.abs(x), Math.abs(z)) < 72) return false
  const lake = data.lava.lake
  if (lake) {
    const dx = wrapDelta(x, lake.x, data.size), dz = wrapDelta(z, lake.z, data.size)
    const minR = lake.radius + clearRadius + 24
    if (dx * dx + dz * dz < minR * minR) return false
  }
  const spawnClear = SPAWN_BLEND_RADIUS + clearRadius + 24
  for (let i = 0; i < data.layout.spawns.length; i++) {
    const sp = data.layout.spawns[i]
    const dx = wrapDelta(x, sp.x, data.size), dz = wrapDelta(z, sp.z, data.size)
    if (dx * dx + dz * dz < spawnClear * spawnClear) return false
  }
  for (let i = 0; i < existing.length; i++) {
    const ex = existing[i]
    const minD = ex.clearRadius + clearRadius + 30
    const dx = wrapDelta(x, ex.centreX, data.size), dz = wrapDelta(z, ex.centreZ, data.size)
    if (dx * dx + dz * dz < minD * minD) return false
  }
  for (let i = 0; i < existingCaves.length; i++) {
    const ec = existingCaves[i]
    const minD = ec.clearRadius + clearRadius + 24
    const dx = wrapDelta(x, ec.x, data.size), dz = wrapDelta(z, ec.z, data.size)
    if (dx * dx + dz * dz < minD * minD) return false
  }
  return true
}

/** Optional approach mask supplied by the Alpine shelf pass. */
export function shelfNear(data: TerrainData, x: number, z: number, radius: number): boolean {
  const mask = (data as TerrainData & { graniteShelfClear?: Uint8Array }).graniteShelfClear
  if (!mask) return false
  const n = data.resolution, half = data.size / 2
  const cx = Math.round((x + half) / data.cell), cz = Math.round((z + half) / data.cell)
  const reach = Math.ceil(radius / data.cell)
  for (let iz = Math.max(0, cz - reach); iz <= Math.min(n - 1, cz + reach); iz++) {
    for (let ix = Math.max(0, cx - reach); ix <= Math.min(n - 1, cx + reach); ix++) {
      if (mask[iz * n + ix]) return true
    }
  }
  return false
}

function pointClearOfRoads(data: TerrainData, x: number, z: number, pad: number): boolean {
  for (let i = 0; i < data.roads.length; i++) {
    const r = data.roads[i]
    if (distanceToPolyline(r.points, r.closed, x, z) < pad) return false
  }
  return true
}

/**
 * Follow the headwater uphill. Fit the cross section to the two banks and
 * the rise behind the source. A failed survey leaves the river open to sky.
 * There is no prescribed number of caves or reserved open springs.
 */
export function surveySpringOutlet(
  data: TerrainData, river: LavaRiver, existing: readonly CavernPlacement[], seed: number,
): CavernPlacement | { channel: CavernPlacement; reach: number } | undefined {
  if (!data.settings.caves || !CAVERN_LOOKS.includes(data.settings.look)) return
  let open: { channel: CavernPlacement; reach: number } | undefined
  const terrain = new HeightSampler(data)
  const head = river.points[0], downstream = river.points[2]
  const dx = head.x - downstream.x, dz = head.z - downstream.z
  const span = Math.hypot(dx, dz)
  if (span < 0.01) return
  const floor = head.y - RIVER_LAVA_DEPTH + 0.16
  const pad = ROAD_FLAT_HALF + ROAD_SHOULDER + 12
  const w = { x: 0, z: 0 }
  // Step each further spring of this world by the golden ratio along the range from bedded to jointed
  // rock, from a start the world's seed picks. However many springs a world has, no two share a rock.
  const earlier = existing.reduce((n, o) => n + (o.springSurvey ? 1 : 0), 0)
  const character = (hash2(17, 43, data.seed) / 4294967296 + earlier * 0.6180339887) % 1
  // Turn towards higher ground, allowing a cross-slope river to reach a
  // buried source without reversing its direction at the mouth.
  const bank = (terrain.heightAt(head.x - dz / span * 8, head.z + dx / span * 8)
    - terrain.heightAt(head.x + dz / span * 8, head.z - dx / span * 8)) / 16
  const turn = Math.atan(bank) * 0.55
  for (let offset = 0; offset <= 18; offset += 1) {
    const x = head.x + dx / span * offset, z = head.z + dz / span * offset
    const face = terrain.heightAt(x, z)
    if (face < floor - 2 || face > floor + 3 || !pointClearOfRoads(data, x, z, pad)) continue
    for (let i = 0; i <= 4; i++) {
      const angle = turn * (1 - i / 4)
      const dirX = (dx * Math.cos(angle) - dz * Math.sin(angle)) / span
      const dirZ = (dz * Math.cos(angle) + dx * Math.sin(angle)) / span
      const hill = (s: number, t: number) => terrain.heightAt(x + dirX * s - dirZ * t, z + dirZ * s + dirX * t)
      const rise = hill(14, 0) - face
      if (hill(-7, 0) > floor - 0.5 || rise < 8) continue
      const slope = Math.atan2(hill(9, 6) - hill(9, -6), 12)
      const lean = Math.sin(slope)
      // Follow the water further in under a hill that stands higher over it.
      const length = 20 + Math.min(12, rise * 0.55)
      const tunnelHalf = 5.4 + Math.min(1.5, river.width * 0.09)
      const tunnelHeight = 6 + Math.min(1.4, rise * 0.034)
      const c: CavernPlacement = {
        x, y: floor, z, seed, dirX, dirZ, length, bend: lean * 2.8,
        tunnelHalf, tunnelHeight, apron: 5, portal: 0, kind: 'spring-outlet',
        chamberLong: Math.min(9, length * 0.38), chamberWide: tunnelHalf + 2.6, chamberHeight: tunnelHeight + 1.8,
        asymmetry: lean, strataAngle: slope * 0.35, fractureRibs: 0.4 + Math.abs(lean) * 0.6,
        centreX: 0, centreZ: 0, clearRadius: length * 0.5 + 20,
        ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
      }
      c.springSurvey = measureSpring(c, hill, river.width, data.settings.look === LOOK_ALPINE, character)
      fitSpringEnvelope(c)
      toWorld(c, length / 2, centreline(c, length / 2), w)
      c.centreX = w.x
      c.centreZ = w.z
      if (!isClearForOutlet(data, existing, [], w.x, w.z, c.clearRadius) || shelfNear(data, w.x, w.z, c.clearRadius)) continue
      // Sample each metre of roof and both shoulders. Require continuous
      // cover from the last exposed section through the entire chamber.
      // Probe the actual passage and chamber four metres below the
      // hillside. The cut can lean outside the nominal channel width.
      // Check above the bed even where the hillside falls below it.
      // The roof that must hold is the bed over the slot. A joint may still part it and reach the sky.
      const survey: CavernPlacement = { ...c, realHole: true, springSurvey: { ...c.springSurvey, jointTop: 0, twinTop: 0 } }
      const sample = { value: 0, skin: 0 }
      let lastOpen = 0
      for (let s = 0; s <= Math.ceil(length + c.chamberLong); s++) {
        const centre = centreline(c, Math.min(length, s))
        toWorld(c, s, centre, w)
        if (!pointClearOfRoads(data, w.x, w.z, pad + c.chamberWide)) { lastOpen = Infinity; break }
        const floorY = floorAt(c, s)
        for (let t = -10.5; t <= 10.5; t += 0.75) {
          const h = hill(s, centre + t)
          if (h > floorY + 20) continue
          const probe = Math.max(floorY + 3.65, h - 4)
          // Give the field a solid backing so air outside the hill
          // cannot be mistaken for the void inside the cut.
          if (rockField(survey, s, centre + t, probe, probe + 8, sample).value < 0) {
            lastOpen = s
            break
          }
        }
        if (lastOpen >= length - c.chamberLong) break
      }
      if (lastOpen < length - c.chamberLong) {
        c.portal = lastOpen + 1
        // A high joint may already open to the sky all the way to the portal.
        // Test the full section only after the covered source has been chosen.
        const t = centreline(c, c.portal)
        const h = hill(c.portal, t)
        c.springSurvey.openApproach = rockField({ ...c, realHole: true }, c.portal, t, h, h, sample).value >= -0.045
        return c
      }
      // A thin roof can still leave an open cleft. Keep looking for
      // a covered route first. Never build a bank up to contain water.
      if (open || !Number.isFinite(lastOpen)) continue
      const limit = Math.min(16, Math.floor(length - c.chamberLong))
      for (let s = 0; s <= limit; s++) {
        const mid = centreline(c, s)
        toWorld(c, s, mid, w)
        if (!pointClearOfRoads(data, w.x, w.z, pad + c.chamberWide)) break
        const bed = floorAt(c, s)
        const top = hill(s, mid)
        if (top < bed - 0.05) break
        if (s >= 3 && Math.min(hill(s, mid - 5), hill(s, mid + 5)) < bed + 1.5) break
        if (s >= 6 && top >= bed + 4) open = { channel: c, reach: s }
      }
    }
  }
  return open
}

/** One surveyed Alpine spring (#572). The selected rock face is upstream of its old freestanding arch. */
export function planAlpineOutlet(data: TerrainData, spring: SpringCavePlacement): CavernPlacement | undefined {
  if (data.seed !== PILOT_SEED || data.settings.kind !== KIND_ALPINE || data.settings.look !== LOOK_ALPINE || !data.settings.caves) return undefined
  if (Math.hypot(spring.x - REPORTED.x, spring.z - REPORTED.z) > 45) return undefined
  const terrain = new HeightSampler(data)
  const seed = subSeed(spring.seed, 291)
  const sign = seed & 1 ? 1 : -1
  const w = { x: 0, z: 0 }
  const ground = { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 }
  const opening = deriveOpeningParams(seed, 'spring-outlet', data.settings.look)
  let best: CavernPlacement | undefined
  let bestScore = Infinity
  // Cap carved outlet aperture to the surveyed Alpine cliff dimensions so waterwaysV2 vaulted sizing
  // does not push the roof above the cliff overburden on seed 373048.
  const tunnelHalf = Math.min(spring.halfWidth, 6.2)
  const tunnelHeight = Math.min(spring.archHeight, 6.6)
  const chamberHeight = Math.min(spring.chamberHeight, 9.6)
  for (let offset = 4; offset <= 22; offset += 0.5) {
    const x = spring.x - spring.dirX * offset, z = spring.z - spring.dirZ * offset
    for (const turn of [0, sign * 0.24, -sign * 0.24, sign * 0.45, -sign * 0.45]) {
      const cos = Math.cos(turn), sin = Math.sin(turn)
      const dirX = -spring.dirX * cos + spring.dirZ * sin
      const dirZ = -spring.dirX * sin - spring.dirZ * cos
      const floor = spring.y + 0.16
      const face = terrain.heightAt(x, z)
      if (face < floor - 3 || face > floor + 3) continue
      if (terrain.heightAt(x - dirX * 7, z - dirZ * 7) > floor - 4) continue
      for (const length of [24, 21, 18]) {
        const bend = sign * (1.9 + ((seed >>> 9) & 31) * 0.025)
        const c: CavernPlacement = {
          x, z, y: floor, dirX, dirZ, length, bend, portal: 3, apron: 5,
          tunnelHalf, tunnelHeight,
          chamberLong: 8.5, chamberWide: 9.5, chamberHeight,
          centreX: 0, centreZ: 0, clearRadius: length / 2 + 19, seed, ground,
          outletPilot: true, kind: 'spring-outlet', ...opening,
        }
        let covered = true
        for (const s of [9, 14, length, length + 5]) {
          const crown = s >= length ? c.chamberHeight : c.tunnelHeight
          const margin = s === 9 ? 1.5 : 2.5
          for (const side of [-4.5, 0, 4.5]) {
            toWorld(c, s, centreline(c, s) + side, w)
            if (terrain.heightAt(w.x, w.z) - floorAt(c, s) < crown + margin) covered = false
          }
        }
        if (!covered) continue
        // Prefer the original fall's direction, then the shorter covered route.
        const score = Math.abs(face - floor) * 2 + Math.abs(turn) * 8 + length * 0.1
        if (score >= bestScore) continue
        toWorld(c, length / 2, bend * 0.5, w)
        c.centreX = w.x
        c.centreZ = w.z
        best = c
        bestScore = score
      }
    }
  }
  return best
}

/**
 * Generalized planet-wide carved cliff spring outlet planner (#705).
 * Returns the surveyed #572 pilot on Alpine 373048, and for steep-cliff springs on any cavern-enabled
 * biome finds a fully covered host rock face to carve directly via `carveCavern()` with zero dome hood.
 * Leaves `outletPilot` unset on generalized outlets so #572-specific turnout/shader hooks stay scoped.
 */
export function planCarvedSpringOutlet(
  data: TerrainData,
  spring: SpringCavePlacement,
  existing: readonly CavernPlacement[] = [],
  existingCaves: readonly SpringCavePlacement[] = [],
): CavernPlacement | undefined {
  const pilot = planAlpineOutlet(data, spring)
  if (pilot) return pilot
  if (spring.hot || !data.settings.caves || !CAVERN_LOOKS.includes(data.settings.look)) return undefined
  const terrain = new HeightSampler(data)
  const seed = subSeed(spring.seed, 705)
  const sign = seed & 1 ? 1 : -1
  const w = { x: 0, z: 0 }
  const ground = { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 }
  const opening = deriveOpeningParams(seed, 'spring-outlet', data.settings.look)
  const roadPad = ROAD_FLAT_HALF + ROAD_SHOULDER + 16
  const tunnelHalf = Math.min(spring.halfWidth, 6.2)
  const tunnelHeight = Math.min(spring.archHeight, 6.6)
  const chamberHeight = Math.min(spring.chamberHeight, 9.6)
  let best: CavernPlacement | undefined
  let bestScore = Infinity

  for (let offset = 2; offset <= 18; offset += 1) {
    const x = spring.x - spring.dirX * offset
    const z = spring.z - spring.dirZ * offset
    const floor = spring.y + 0.16
    const face = terrain.heightAt(x, z)
    if (face < floor - 2.5 || face > floor + 3.0) continue
    for (const turn of [0, sign * 0.22, -sign * 0.22, sign * 0.42, -sign * 0.42]) {
      const cos = Math.cos(turn), sin = Math.sin(turn)
      const dirX = -spring.dirX * cos + spring.dirZ * sin
      const dirZ = -spring.dirX * sin - spring.dirZ * cos
      // Require an open downhill apron and a genuine steep cliff rising immediately behind the mouth.
      if (terrain.heightAt(x - dirX * 7, z - dirZ * 7) > floor - 1.5) continue
      if (terrain.heightAt(x + dirX * 14, z + dirZ * 14) - face < 7.5) continue
      for (const length of [24, 21, 18]) {
        const bend = sign * (1.8 + ((seed >>> 9) & 31) * 0.03)
        const clearRadius = length * 0.5 + 19
        const c: CavernPlacement = {
          x, z, y: floor, dirX, dirZ, length, bend, portal: 3, apron: 5,
          tunnelHalf, tunnelHeight,
          chamberLong: 8.5, chamberWide: 9.5, chamberHeight,
          centreX: 0, centreZ: 0, clearRadius, seed, ground,
          kind: 'spring-outlet', ...opening,
        }
        toWorld(c, length * 0.5, bend * 0.5, w)
        c.centreX = w.x
        c.centreZ = w.z
        if (!isClearForOutlet(data, existing, existingCaves, c.centreX, c.centreZ, clearRadius)) continue

        let covered = true
        for (const s of [8, 13, length, length + 5]) {
          const crown = s >= length ? c.chamberHeight : c.tunnelHeight
          const margin = s <= 10 ? 2.2 : 3.2
          for (const side of [-4.5, 0, 4.5]) {
            toWorld(c, s, centreline(c, s) + side, w)
            if (terrain.heightAt(w.x, w.z) - floorAt(c, s) < crown + margin) { covered = false; break }
            if (!pointClearOfRoads(data, w.x, w.z, roadPad)) { covered = false; break }
          }
          if (!covered) break
        }
        if (!covered) continue
        if (!pointClearOfRoads(data, x, z, roadPad)) continue

        const score = Math.abs(face - floor) * 2 + Math.abs(turn) * 8 + offset * 0.2 + length * 0.1
        if (score >= bestScore) continue
        best = c
        bestScore = score
      }
    }
  }
  return best
}

/** Give the same curved tunnel and source to the liquid mesh and the gameplay query. */
export function routeAlpineOutlet(river: LavaRiver, cave: CavernPlacement, radius: number): void {
  const tunnel = []
  const sections = Math.ceil(cave.length / (cave.springSurvey ? 1 : 2))
  for (let i = 0; i <= sections; i++) {
    const s = cave.length * (1 - i / sections)
    tunnel.push({ ...toWorld(cave, s, centreline(cave, s), { x: 0, z: 0 }), y: floorAt(cave, s) + RIVER_LAVA_DEPTH })
  }
  const head = tunnel[0]
  river.source = { x: head.x, z: head.z, radius, surface: head.y }
  river.points.unshift(...tunnel)
  for (const p of tunnel) {
    river.bounds.minX = Math.min(river.bounds.minX, p.x)
    river.bounds.maxX = Math.max(river.bounds.maxX, p.x)
    river.bounds.minZ = Math.min(river.bounds.minZ, p.z)
    river.bounds.maxZ = Math.max(river.bounds.maxZ, p.z)
  }
  river.drops = findDrops(river.points)
}

export const routeCarvedSpringOutlet = routeAlpineOutlet
