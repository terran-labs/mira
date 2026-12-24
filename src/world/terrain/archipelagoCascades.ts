import type { TerrainData, TerrainPass } from './generate'
import { findDrops, RIVER_LAVA_DEPTH, type LavaPool, type LavaRiver } from './lava'
import { perlin, rng, smoothstep, subSeed } from './noise'
import { distanceToPolyline, sq, visitNearPolyline } from './raster'
import { FORD_DEPTH, ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { KIND_VOLCANIC } from './settings'

export const ARCHIPELAGO_LOOK = 3
const SHELF_CLEARANCE = 6
const FORD_HALF = ROAD_FLAT_HALF + 2

interface Shelf {
  point: number
  pool: LavaPool
}

function pickShelves(data: TerrainData, river: LavaRiver): Shelf[] {
  const points = river.points
  const next = rng(subSeed(data.seed, 571))
  const shelves: Shelf[] = []
  for (let i = 7; i < points.length - 6 && shelves.length < 3; i++) {
    const a = points[i], b = points[i + 1]
    // A ledge needs enough fall on its upstream side and a wetted outlet below it.
    if (points[i - 2].y - b.y < 4 || b.y - points[i + 3].y < 2 || b.y < 6) continue
    const x = (a.x + b.x) * 0.5, z = (a.z + b.z) * 0.5
    const radius = 10 + next() * 3
    if (shelves.some(s => Math.hypot(x - s.pool.x, z - s.pool.z) < radius + s.pool.radius + SHELF_CLEARANCE)) continue
    if (data.roads.some(r => distanceToPolyline(r.points, r.closed, x, z) < radius + ROAD_FLAT_HALF + ROAD_SHOULDER + data.cell)) continue
    if (data.lava.lake && Math.hypot(x - data.lava.lake.x, z - data.lava.lake.z) < radius + data.lava.lake.radius + data.cell) continue
    if (data.lava.pools.some(p => Math.hypot(x - p.x, z - p.z) < radius + p.radius + data.cell)) continue
    shelves.push({ point: i, pool: { x, z, radius, surface: b.y, cascadeShelf: true } })
  }
  return shelves
}

/**
 * Shape Archipelago's flagship river into broad stepped waterfall cascades with recessed
 * receiving shelf pools (#571). Uses the existing spring or lake headwater and preserves the
 * river's original downstream sink, grading organic stone basin rims and bank-contained widened
 * chutes compatible with waterwaysV2 so neither shelves nor falls pinch or overhang open air.
 */
export const archipelagoCascadesPass: TerrainPass = {
  name: 'archipelagoCascades',
  run(data) {
    if (data.settings.look !== ARCHIPELAGO_LOOK || !data.settings.archipelagoCascades) return
    const courses = data.lava.rivers.map(river => ({ river, shelves: pickShelves(data, river) }))
    const best = courses.reduce<typeof courses[number] | undefined>((chosen, course) =>
      !chosen || course.shelves.length > chosen.shelves.length ? course : chosen, undefined)
    if (!best || best.shelves.length < 2) return
    cutCascade(data, best.river, best.shelves)
  },
}

/** Cut a river's stepped falls and shelf pools into the ground, and widen it to suit. */
export function cutCascade(data: TerrainData, river: LavaRiver, shelves: readonly { point: number; pool: LavaPool }[]): void {
    river.cascade = true
    river.width *= 1.65

    const points = river.points
    const heights = data.heights
    const cell = data.cell
    const n = data.resolution
    const worldHalf = data.size * 0.5
    const half = river.width * 0.5
    const fording = data.settings.fords > 0 && data.settings.kind !== KIND_VOLCANIC
    const roadProtectAt = (i: number) => smoothstep(ROAD_FLAT_HALF + 1.0, ROAD_FLAT_HALF + 5.5, data.roadDist[i])

    // 1. Sculpt each receiving shelf basin with a solid recessed rock rim (tucking buildStillSurface
    //    cleanly inside real stone banks on all non-channel sides) and a broad downhill apron that
    //    stays strictly clear of the full river course so no earthen dam blocks downstream chutes.
    for (const { point, pool } of shelves) {
      points[point].y = pool.surface
      data.lava.pools.push(pool)
      const crestInner = Math.max(pool.radius * 0.74, pool.radius - 2.6)
      const crestOuter = pool.radius + Math.max(5.0, cell * 1.3)
      const outerFade = crestOuter + Math.max(15, pool.radius * 1.25)

      visitNearPolyline(data, [pool, pool], false, outerFade, (i, d) => {
        const roadW = roadProtectAt(i)
        if (roadW <= 0) return
        const ix = i % n
        const iz = (i - ix) / n
        const x = -worldHalf + ix * cell
        const z = -worldHalf + iz * cell
        // Measure against the full river polyline so downhill aprons never dam the chute below.
        const channel = distanceToPolyline(points, false, x, z)
        const onBank = smoothstep(half - 0.2, half + 1.0, channel)
        const ang = Math.atan2(z - pool.z, x - pool.x)
        const rimVar = 0.28 * Math.sin(3 * ang + pool.x * 0.08) * Math.cos(5 * ang - pool.z * 0.08)
        const rimTop = pool.surface + 1.35 + rimVar
        const old = heights[i]

        if (d <= crestInner) {
          const radial = d / Math.max(1, crestInner)
          const bowl = pool.surface - 2.25 + 1.85 * radial * radial
          const notchCap = pool.surface - 0.65 + 1.1 * onBank
          const target = Math.min(bowl, notchCap)
          heights[i] += (target - old) * roadW
          return
        }

        if (d <= pool.radius) {
          // Rise smoothly from recessed basin floor into the solid containing rock lip at pool.radius.
          const tRim = smoothstep(crestInner, pool.radius, d)
          const wall = pool.surface - 0.45 + (rimTop - (pool.surface - 0.45)) * tRim
          const notchFloor = pool.surface - RIVER_LAVA_DEPTH * 0.85
          const target = notchFloor + (wall - notchFloor) * onBank
          if (onBank > 0.05 || target < old) {
            heights[i] += (target - old) * roadW
          }
          return
        }

        const apronW = (1 - smoothstep(crestOuter, outerFade, d)) * roadW
        if (apronW <= 0) return

        // Downhill rim & talus apron: holds the shelf pool flush in solid rock and feathers cleanly
        // into the hillside without ever raising terrain inside the river channel.
        if (old < rimTop && onBank > 0.01) {
          heights[i] += (rimTop - old) * apronW * onBank
        } else if (old > rimTop + 0.5) {
          // Uphill rock face: carve a natural ~34 deg recessed amphitheater around the shelf pool.
          const wallTarget = pool.surface + 0.5 + (d - pool.radius) * 0.66
          if (wallTarget < old) {
            heights[i] += (wallTarget - old) * apronW
          }
        }
      })
    }

    // 2. Widen the entire cascade river bed and build continuous rock gorge containment banks
    //    (including across steep stepped chutes up to slope ~1.4) so computeContainedHalfWidths
    //    keeps a smooth, broad water sheet with zero H-shaped pinches or floating corners.
    const bankCrestOuter = half + Math.max(5.5, cell * 1.45)
    const maxReach = bankCrestOuter + 18
    const bankSeed = subSeed(data.seed, 573)
    const estuaryStart = river.seaMouth ? Math.max(0, points.length - 10) : points.length
    const nearest = new Map<number, { d: number; seg: number; surface: number; slope: number; estuary: number }>()

    visitNearPolyline(data, points, false, maxReach, (i, d, seg, t) => {
      const prev = nearest.get(i)
      if (prev && prev.d <= d) return
      const a = points[seg], b = points[seg + 1]
      const run = Math.hypot(b.x - a.x, b.z - a.z)
      const slope = run > 1e-4 ? Math.max(0, a.y - b.y) / run : 0
      const surface = a.y + (b.y - a.y) * t
      const segPos = seg + t
      const estuary = river.seaMouth && segPos >= estuaryStart ? smoothstep(estuaryStart, points.length - 1, segPos) : 0
      nearest.set(i, { d, seg, surface, slope, estuary })
    })

    for (const [i, info] of nearest) {
      const { d, seg, surface, slope, estuary } = info
      const ix = i % n
      const iz = (i - ix) / n
      const vx = -worldHalf + ix * cell
      const vz = -worldHalf + iz * cell
      const onRoad = fording ? smoothstep(FORD_HALF + 6, FORD_HALF, data.roadDist[i]) : 0
      const roadW = roadProtectAt(i)
      const localHalf = half * (1 + 0.22 * estuary)
      const localCrest = localHalf + Math.max(5.5, cell * 1.45)

      // Carve widened recessed bedrock trough inside wet half-width. On steep waterfall drops
      // (> 0.35), clear the outer rim slightly wider so cliff shoulders never catch clearCascadeBed
      // and lift a triangular water fin along the sheer face.
      const floorDepth = RIVER_LAVA_DEPTH + (FORD_DEPTH - RIVER_LAVA_DEPTH) * onRoad
      const steepDrop = smoothstep(0.35, 0.75, slope) * (1 - onRoad)
      const steepExtra = Math.min(0.65, slope * 0.5) * (1 - onRoad)
      const flatShoulder = Math.max(2.4, localHalf * (0.55 + 0.18 * steepDrop))
      const carveOuter = localHalf + 1.4 * steepDrop
      const out = d > flatShoulder ? (d - flatShoulder) / Math.max(1, carveOuter - flatShoulder + 0.4) : 0
      const bedTarget = surface - floorDepth - steepExtra + (2.4 - 0.8 * steepDrop) * out * out
      if (d <= carveOuter) {
        let cutTarget = surface <= 0 ? Math.min(bedTarget, heights[i]) : bedTarget
        if (onRoad > 0.2) cutTarget = Math.max(cutTarget, heights[i] - FORD_DEPTH * onRoad)
        if (cutTarget < heights[i]) {
          const wBed = fording ? 1 : roadW
          heights[i] += (cutTarget - heights[i]) * wBed
        }
      }

      if (d <= localHalf - 0.5 || roadW <= 0) continue

      // Open ~32 deg rock gorge walls where the widened river cuts through hillside shoulders,
      // while leaving sculpted shelf pool rims intact.
      const nearShelfRim = shelves.some(({ pool }) => Math.hypot(vx - pool.x, vz - pool.z) < pool.radius + cell * 1.5)
      if (!nearShelfRim && d > localHalf && heights[i] > surface + 1.8) {
        const canyonTarget = surface + 0.4 + (d - localHalf) * 0.62
        if (canyonTarget < heights[i]) {
          const wCut = roadW * (1 - smoothstep(localCrest, maxReach, d))
          heights[i] += (canyonTarget - heights[i]) * wCut
        }
      }

      // Continuous rocky gorge banks along both flanks of the widened cascade, masked cleanly at
      // waterfall cliff plunges (> 0.68), ocean mouths, headwater lake, and inside shelf basins.
      const fallMask = 1 - smoothstep(0.68, 0.92, slope)
      const seaMask = smoothstep(0.35, 1.45, surface)
      const headMask = smoothstep(0.5, 2.5, seg)
      if (fallMask <= 0 || seaMask <= 0 || headMask <= 0) continue

      let basinMask = 1
      const lake = data.lava.lake
      if (lake && sq(vx - lake.x) + sq(vz - lake.z) < sq(lake.radius + 7)) {
        basinMask = Math.min(basinMask, smoothstep(lake.radius + 1, lake.radius + 7, Math.hypot(vx - lake.x, vz - lake.z)))
      }
      for (const p of data.lava.pools) {
        const dp = Math.hypot(vx - p.x, vz - p.z)
        if (p.cascadeShelf) {
          // Inside a cascade shelf pool keep the basin open; right at and outside pool.radius let
          // the channel's rocky flanks join seamlessly with the shelf rim (no unbanked 7 m gap!).
          if (dp < p.radius + 0.5) basinMask = Math.min(basinMask, smoothstep(p.radius - 1.5, p.radius + 0.5, dp))
        } else if (dp < p.radius + 7) {
          basinMask = Math.min(basinMask, smoothstep(p.radius + 1, p.radius + 7, dp))
        }
      }
      for (const other of data.lava.rivers) {
        if (other === river || other.points.length < 2) continue
        const ob = other.bounds
        const pad = other.width * 0.5 + 8
        if (vx + pad < ob.minX || vx - pad > ob.maxX || vz + pad < ob.minZ || vz - pad > ob.maxZ) continue
        const dOther = distanceToPolyline(other.points, false, vx, vz)
        const otherHalf = other.width * 0.5 + 1.0
        if (dOther < otherHalf + 6) basinMask = Math.min(basinMask, smoothstep(otherHalf, otherHalf + 6, dOther))
      }
      if (basinMask <= 0) continue

      const bankRise = smoothstep(localHalf - 0.5, localHalf + 0.45, d)
      const bankFade = 1 - smoothstep(localCrest, maxReach, d)
      const bankW = bankRise * bankFade * fallMask * seaMask * headMask * basinMask * roadW
      if (bankW <= 0) continue
      const jitter = 0.28 * perlin(vx * 0.06, vz * 0.06, bankSeed)
      const bankTop = surface + 1.45 + jitter
      if (bankTop > heights[i]) {
        heights[i] += (bankTop - heights[i]) * bankW
      }
    }

    // 3. Guarantee every shelf inlet and outlet notch stays cleanly submerged below the river surface
    //    strictly inside the channel bed so raised shelf rims never dam a fall's lip or erode side banks.
    const cascadeRun = points.slice(Math.max(1, shelves[0].point - 4), Math.min(points.length, shelves[shelves.length - 1].point + 5))
    visitNearPolyline(data, cascadeRun, false, half + 0.5, (i, d, seg, t) => {
      const ix = i % n
      const iz = (i - ix) / n
      const x = -worldHalf + ix * cell
      const z = -worldHalf + iz * cell
      const shelf = shelves.find(({ pool }) => Math.hypot(x - pool.x, z - pool.z) < pool.radius + cell * 1.8)
      if (!shelf) return
      const notch = Math.min(half - 0.3, shelf.pool.radius * 0.78)
      const a = cascadeRun[seg], b = cascadeRun[seg + 1]
      const surface = a.y + (b.y - a.y) * t
      const floor = surface - RIVER_LAVA_DEPTH - 0.25
      const w = (1 - smoothstep(notch * 0.75, notch + 0.55, d)) * roadProtectAt(i)
      if (floor < heights[i] && w > 0) {
        heights[i] += (floor - heights[i]) * w
      }
    })

    // 4. Enforce #521 basin rim containment around every new cascadeShelf pool (matching
    //    lava.ts containBasins) so all 4 m grid corners around pool.radius outside the open
    //    river channel sit cleanly above pool.surface with zero open-air water walls.
    const channelHalf = Math.max(2.9, half - 0.1)
    for (const { pool } of shelves) {
      if (pool.surface <= 0.05) continue
      const crestInner = Math.max(pool.radius * 0.5, pool.radius - Math.max(5.5, cell * 1.4))
      const innerFade = Math.max(pool.radius * 0.32, crestInner - Math.max(6, cell * 1.6))
      const crestOuter = pool.radius + Math.max(5.5, cell * 1.4)
      const outerFade = crestOuter + Math.max(14, pool.radius * 1.2)
      visitNearPolyline(data, [pool, pool], false, outerFade, (i, d) => {
        if (d <= innerFade || d >= outerFade) return
        const roadW = roadProtectAt(i)
        if (roadW <= 0) return
        const ix = i % n
        const iz = (i - ix) / n
        const x = -worldHalf + ix * cell
        const z = -worldHalf + iz * cell
        const dr = distanceToPolyline(points, false, x, z)
        if (dr <= channelHalf) return
        const riverW = smoothstep(channelHalf, channelHalf + 1.0, dr)
        if (riverW <= 0) return
        const rw = d < crestInner
          ? smoothstep(innerFade, crestInner, d)
          : d <= crestOuter
            ? 1
            : smoothstep(outerFade, crestOuter, d)
        const w = rw * roadW * riverW
        if (w <= 0) return
        const ang = Math.atan2(z - pool.z, x - pool.x)
        const rimTop = pool.surface + 1.2 + 0.3 * (0.5 + 0.5 * Math.sin(3 * ang + pool.x * 0.07) * Math.cos(5 * ang - pool.z * 0.07))
        if (rimTop > heights[i]) {
          heights[i] += (rimTop - heights[i]) * w
        }
      })
    }

    river.drops = findDrops(points)
}
