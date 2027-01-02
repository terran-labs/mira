/**
 * Hard roadway clearance & bridge headroom shield for the Mars Metropolis (#2086).
 *
 * Guarantees that ZERO architectural footprints, piers, towers, or plazas ever intrude on:
 *  1. Any planet roadway polyline in `ground.data.roads` (`volcano`, `rim`, `plain`, `hill`, `ramp`, open or closed).
 *  2. The terrain roadway distance field `ground.data.roadDist` (conservative 4-corner toroidal cell min).
 *  3. Any Rift traffic route segment in `ground.data.riftTraffic.points` (including seam crossings & loop closure).
 *  4. Arrival landing pads (`riftStart`, `riftStart.beside`, `townPad`, `port`, and caller-supplied `reservedPads`).
 *
 * Also enforces `>= 9 m` vertical bridge/arch headroom (`MIN_BRIDGE_HEADROOM_M = 9`) over every
 * roadway surface beneath an elevated skyway, gateway arch, or canyon vault.
 */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { ROAD_DIST_CAP } from '../../terrain/generate'
import { ROAD_FLAT_HALF, ROAD_WIDTH } from '../../terrain/roadConstants'
import type { RoadKind } from '../../terrain/roads'
import type {
  BridgeClearanceResult,
  MetropolisPoint2,
  MetropolisTerrainLike,
  RoadClearanceChecker,
  RoadClearanceSample,
  RoadCrossingCandidate,
} from './types'

/** Hard minimum vertical headroom (m) above any roadway beneath a bridge, arch, or vault. */
export const MIN_BRIDGE_HEADROOM_M = 9.0
/** Extra horizontal safety shoulder (m) kept outside flat road edges for stepped footings & vehicles. */
export const DEFAULT_ROAD_MARGIN_M = 3.0
/** Minimum `roadDist` grid reading (m) permitted anywhere inside a ground-level structure footprint. */
export const MIN_ROAD_DIST_CLEARANCE_M = ROAD_FLAT_HALF + 2.0 // 11.5 m from road centreline
/** Half-width reserved for Rift shuttle / convoy traffic lanes (`riftTraffic.points`). */
export const RIFT_TRAFFIC_HALF_WIDTH_M = 10.5

interface GuardedSegment {
  /** Canonical wrapped start point in [-size/2, size/2). */
  readonly ax: number
  readonly az: number
  readonly ay: number
  /** Shortest toroidal delta from A to B. */
  readonly dx: number
  readonly dz: number
  readonly dy: number
  readonly lengthSq: number
  readonly length: number
  readonly tx: number
  readonly tz: number
  readonly halfWidth: number
  readonly source: 'road' | 'traffic' | 'extra'
  readonly kind: RoadKind | 'riftTraffic' | 'extra'
}

interface ReservedCircle {
  readonly x: number
  readonly z: number
  readonly radius: number
}

export interface RoadClearanceOptions {
  /** Additional circular pads (spaceport, landing areas) that no structure may overlap. */
  readonly reservedPads?: readonly { readonly x: number; readonly z: number; readonly radius: number }[]
  /** Optional extra roadways (e.g. spiral ramps or connectors) to guard. */
  readonly extraRoads?: readonly {
    readonly points: readonly MetropolisPoint2[]
    readonly halfWidth: number
    readonly closed?: boolean
  }[]
  /** Exclude `riftTraffic.port` pad automatically (default true). */
  readonly guardPortPad?: boolean
  /** Exclude `riftStart` and `riftTraffic.townPad` automatically (default true). */
  readonly guardArrivalPads?: boolean
  /** Default extra horizontal clearance margin beyond road half-width (default 3.0 m). */
  readonly safetyMargin?: number
}

/**
 * Create a fast toroidal spatial-hashed `RoadClearanceChecker` covering ALL roads, `roadDist`,
 * `riftTraffic.points`, and arrival/port pads on `ground`.
 */
export function createRoadClearanceChecker(
  ground: MetropolisTerrainLike,
  options: RoadClearanceOptions = {},
): RoadClearanceChecker {
  const data = ground.data
  const size = data.size > 0 && Number.isFinite(data.size) ? data.size : 2048
  const half = size * 0.5
  const safetyMargin = options.safetyMargin ?? DEFAULT_ROAD_MARGIN_M

  const segments: GuardedSegment[] = []
  let guardedRoadCount = 0
  let guardedTrafficSegments = 0
  let maxHalfWidth = RIFT_TRAFFIC_HALF_WIDTH_M

  const pushSegment = (
    axRaw: number,
    azRaw: number,
    ayRaw: number | undefined,
    bxRaw: number,
    bzRaw: number,
    byRaw: number | undefined,
    halfWidth: number,
    source: GuardedSegment['source'],
    kind: GuardedSegment['kind'],
  ): void => {
    const ax = wrapCoord(axRaw, size)
    const az = wrapCoord(azRaw, size)
    const dx = wrapDelta(axRaw, bxRaw, size)
    const dz = wrapDelta(azRaw, bzRaw, size)
    const lengthSq = dx * dx + dz * dz
    if (!(lengthSq > 1e-6)) return
    const length = Math.sqrt(lengthSq)
    // Ignore pathological teleport jumps exceeding a quarter of the tile.
    if (length > size * 0.25) return
    const ay = ayRaw !== undefined && Number.isFinite(ayRaw) ? ayRaw : ground.heightAt(ax, az)
    const by = byRaw !== undefined && Number.isFinite(byRaw) ? byRaw : ground.heightAt(ax + dx, az + dz)
    if (halfWidth > maxHalfWidth) maxHalfWidth = halfWidth
    segments.push({
      ax,
      az,
      ay,
      dx,
      dz,
      dy: by - ay,
      lengthSq,
      length,
      tx: dx / length,
      tz: dz / length,
      halfWidth,
      source,
      kind,
    })
  }

  // 1. Guard ALL planet roads in `ground.data.roads` (open and closed).
  if (data.roads) {
    for (const road of data.roads) {
      const pts = road.points
      if (!pts || pts.length < 2) continue
      guardedRoadCount++
      const hw = Math.max((road.width || ROAD_WIDTH) * 0.5, ROAD_FLAT_HALF)
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i]
        pushSegment(a.x, a.z, a.y, b.x, b.z, b.y, hw, 'road', road.kind)
      }
      if (road.closed && pts.length >= 3) {
        const a = pts[pts.length - 1], b = pts[0]
        pushSegment(a.x, a.z, a.y, b.x, b.z, b.y, hw, 'road', road.kind)
      }
    }
  }

  // 2. Guard ALL Rift traffic route segments in `ground.data.riftTraffic.points`.
  const trafficPts = data.riftTraffic?.points
  if (trafficPts && trafficPts.length >= 2) {
    const startCount = segments.length
    for (let i = 1; i < trafficPts.length; i++) {
      const a = trafficPts[i - 1], b = trafficPts[i]
      pushSegment(a.x, a.z, undefined, b.x, b.z, undefined, RIFT_TRAFFIC_HALF_WIDTH_M, 'traffic', 'riftTraffic')
    }
    if (trafficPts.length >= 3) {
      const first = trafficPts[0], last = trafficPts[trafficPts.length - 1]
      if (wrapDistance(first.x, first.z, last.x, last.z, size) <= 140) {
        pushSegment(last.x, last.z, undefined, first.x, first.z, undefined, RIFT_TRAFFIC_HALF_WIDTH_M, 'traffic', 'riftTraffic')
      }
    }
    guardedTrafficSegments = segments.length - startCount
  }

  // 3. Guard caller-supplied extra roadways.
  if (options.extraRoads) {
    for (const extra of options.extraRoads) {
      const pts = extra.points
      if (pts.length < 2) continue
      const hw = Math.max(4, extra.halfWidth)
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i]
        pushSegment(a.x, a.z, undefined, b.x, b.z, undefined, hw, 'extra', 'extra')
      }
      if (extra.closed && pts.length >= 3) {
        const a = pts[pts.length - 1], b = pts[0]
        pushSegment(a.x, a.z, undefined, b.x, b.z, undefined, hw, 'extra', 'extra')
      }
    }
  }

  // 4. Guard arrival pads, town shuttle pad, and Spaceport pad.
  const reserved: ReservedCircle[] = []
  if (options.guardArrivalPads !== false) {
    if (data.riftStart) {
      reserved.push({ x: wrapCoord(data.riftStart.x, size), z: wrapCoord(data.riftStart.z, size), radius: 24 })
      for (const seat of data.riftStart.beside ?? []) {
        reserved.push({ x: wrapCoord(seat.x, size), z: wrapCoord(seat.z, size), radius: 14 })
      }
    }
    if (data.riftTraffic?.townPad) {
      reserved.push({
        x: wrapCoord(data.riftTraffic.townPad.x, size),
        z: wrapCoord(data.riftTraffic.townPad.z, size),
        radius: 22,
      })
    }
  }
  if (options.guardPortPad !== false && data.riftTraffic?.port) {
    reserved.push({
      x: wrapCoord(data.riftTraffic.port.x, size),
      z: wrapCoord(data.riftTraffic.port.z, size),
      radius: 84,
    })
  }
  if (options.reservedPads) {
    for (const pad of options.reservedPads) {
      if (pad.radius > 0) {
        reserved.push({ x: wrapCoord(pad.x, size), z: wrapCoord(pad.z, size), radius: pad.radius })
      }
    }
  }

  // Build toroidal 2D spatial grid for O(1) roadway segment queries.
  const gridCols = Math.max(16, Math.min(128, Math.round(size / 32)))
  const binSize = size / gridCols
  const invBin = 1 / binSize
  const buckets: number[][] = Array.from({ length: gridCols * gridCols }, () => [])

  const wrapBin = (i: number): number => {
    const m = i % gridCols
    return m < 0 ? m + gridCols : m
  }

  for (let idx = 0; idx < segments.length; idx++) {
    const s = segments[idx]
    const minX = Math.min(s.ax, s.ax + s.dx)
    const maxX = Math.max(s.ax, s.ax + s.dx)
    const minZ = Math.min(s.az, s.az + s.dz)
    const maxZ = Math.max(s.az, s.az + s.dz)
    const ix0 = Math.floor((minX + half) * invBin)
    const ix1 = Math.floor((maxX + half) * invBin)
    const iz0 = Math.floor((minZ + half) * invBin)
    const iz1 = Math.floor((maxZ + half) * invBin)
    for (let iz = iz0; iz <= iz1; iz++) {
      const bz = wrapBin(iz) * gridCols
      for (let ix = ix0; ix <= ix1; ix++) {
        buckets[bz + wrapBin(ix)].push(idx)
      }
    }
  }

  const visited = new Int32Array(segments.length)
  let stamp = 0
  const nextStamp = (): number => {
    stamp++
    if (stamp >= 0x7fffffff) {
      visited.fill(0)
      stamp = 1
    }
    return stamp
  }

  // Road distance grid access (`ground.data.roadDist`).
  const roadDist = data.roadDist
  const res = data.resolution ?? 0
  const cell = data.cell ?? (res > 1 ? size / (res - 1) : 4)
  const invCell = cell > 0 ? 1 / cell : 0
  const hasRoadDist = Boolean(roadDist && res >= 2 && roadDist.length >= res * res && invCell > 0)

  const sampleRoadDistGrid = (x: number, z: number): number => {
    if (!hasRoadDist || !roadDist) return ROAD_DIST_CAP
    const wx = wrapCoord(x, size)
    const wz = wrapCoord(z, size)
    const gx = (wx + half) * invCell
    const gz = (wz + half) * invCell
    const maxIdx = res - 2
    const ix = gx <= 0 ? 0 : gx > maxIdx ? maxIdx : gx | 0
    const iz = gz <= 0 ? 0 : gz > maxIdx ? maxIdx : gz | 0
    const base = iz * res + ix
    // Conservative min of the 4 enclosing grid corners so bilinear smoothing never hides a road edge.
    const d00 = roadDist[base]
    const d10 = roadDist[base + 1]
    const d01 = roadDist[base + res]
    const d11 = roadDist[base + res + 1]
    return Math.min(d00, d10, d01, d11)
  }

  const distanceToSegment = (
    qx: number,
    qz: number,
    s: GuardedSegment,
  ): { distSq: number; t: number; px: number; pz: number; py: number } => {
    const ux = wrapDelta(s.ax, qx, size)
    const uz = wrapDelta(s.az, qz, size)
    const t = Math.max(0, Math.min(1, (ux * s.dx + uz * s.dz) / s.lengthSq))
    const rx = ux - t * s.dx
    const rz = uz - t * s.dz
    return {
      distSq: rx * rx + rz * rz,
      t,
      px: wrapCoord(s.ax + t * s.dx, size),
      pz: wrapCoord(s.az + t * s.dz, size),
      py: s.ay + t * s.dy,
    }
  }

  const queryNearbySegments = (
    qx: number,
    qz: number,
    searchRadius: number,
    visitor: (seg: GuardedSegment) => boolean | void,
  ): void => {
    if (segments.length === 0) return
    const wx = wrapCoord(qx, size)
    const wz = wrapCoord(qz, size)
    const r = Math.min(half, Math.max(0, searchRadius) + maxHalfWidth + binSize * 0.5)
    const ix0 = Math.floor((wx - r + half) * invBin)
    const ix1 = Math.floor((wx + r + half) * invBin)
    const iz0 = Math.floor((wz - r + half) * invBin)
    const iz1 = Math.floor((wz + r + half) * invBin)
    const curStamp = nextStamp()
    for (let iz = iz0; iz <= iz1; iz++) {
      const row = wrapBin(iz) * gridCols
      for (let ix = ix0; ix <= ix1; ix++) {
        const list = buckets[row + wrapBin(ix)]
        for (let k = 0; k < list.length; k++) {
          const idx = list[k]
          if (visited[idx] === curStamp) continue
          visited[idx] = curStamp
          if (visitor(segments[idx]) === true) return
        }
      }
    }
  }

  const isRoadDistClearInDisk = (x: number, z: number, radius: number, threshold: number): boolean => {
    if (!hasRoadDist) return true
    if (sampleRoadDistGrid(x, z) < threshold) return false
    if (!(radius > 0)) return true
    const rings = Math.max(1, Math.ceil(radius / 7))
    for (let rIdx = 1; rIdx <= rings; rIdx++) {
      const r = (radius * rIdx) / rings
      const count = Math.max(8, Math.ceil((2 * Math.PI * r) / 5.5))
      for (let aIdx = 0; aIdx < count; aIdx++) {
        const angle = (aIdx * 2 * Math.PI) / count
        if (sampleRoadDistGrid(x + Math.cos(angle) * r, z + Math.sin(angle) * r) < threshold) {
          return false
        }
      }
    }
    return true
  }

  const isFootprintClear = (x: number, z: number, radius: number, extraMargin = 0): boolean => {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || radius < 0) return false
    const effMargin = Math.max(0, extraMargin) + safetyMargin
    const effRadius = radius + Math.max(0, extraMargin)

    // Check reserved landing/port pads.
    for (let i = 0; i < reserved.length; i++) {
      const pad = reserved[i]
      const limit = pad.radius + effRadius
      if (wrapDistance(x, z, pad.x, pad.z, size) < limit) return false
    }

    // Guard 1 & 3: Check ALL `data.roads`, `data.riftTraffic.points`, and `extraRoads` segments.
    let blocked = false
    queryNearbySegments(x, z, radius + effMargin + 2, seg => {
      const limit = seg.halfWidth + radius + effMargin
      const hit = distanceToSegment(x, z, seg)
      if (hit.distSq < limit * limit) {
        blocked = true
        return true
      }
      return false
    })
    if (blocked) return false

    // Guard 2: Check `data.roadDist` grid over the entire disk (center + concentric rings).
    const gridThreshold = MIN_ROAD_DIST_CLEARANCE_M + Math.max(0, extraMargin)
    if (!isRoadDistClearInDisk(x, z, radius, gridThreshold)) return false

    return true
  }

  const isSegmentClear = (ax: number, az: number, bx: number, bz: number, halfWidth: number): boolean => {
    const dx = wrapDelta(ax, bx, size)
    const dz = wrapDelta(az, bz, size)
    const len = Math.sqrt(dx * dx + dz * dz)
    const steps = Math.max(1, Math.ceil(len / Math.max(3, halfWidth * 0.75)))
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      if (!isFootprintClear(ax + dx * t, az + dz * t, halfWidth, 0)) return false
    }
    return true
  }

  const distanceToRoad = (x: number, z: number): RoadClearanceSample => {
    let polylineDist = Infinity
    let trafficDist = Infinity
    let bestDistSq = Infinity
    let bestSeg: GuardedSegment | null = null
    let bestPt = { x: wrapCoord(x, size), z: wrapCoord(z, size), y: ground.heightAt(x, z) }

    const searchRadii = [64, 180, half]
    for (let rStep = 0; rStep < searchRadii.length; rStep++) {
      queryNearbySegments(x, z, searchRadii[rStep], seg => {
        const hit = distanceToSegment(x, z, seg)
        const d = Math.sqrt(hit.distSq)
        if (seg.source === 'road' && d < polylineDist) polylineDist = d
        if (seg.source === 'traffic' && d < trafficDist) trafficDist = d
        if (hit.distSq < bestDistSq) {
          bestDistSq = hit.distSq
          bestSeg = seg
          bestPt = { x: hit.px, z: hit.pz, y: hit.py }
        }
      })
      if (bestSeg !== null && Math.sqrt(bestDistSq) <= searchRadii[rStep]) break
    }

    const roadDistGrid = sampleRoadDistGrid(x, z)
    const bestPoly = bestSeg ? Math.sqrt(bestDistSq) : Infinity
    const minDist = Math.min(bestPoly, roadDistGrid)
    return {
      minDist,
      polylineDist,
      roadDistGrid,
      trafficDist,
      nearestRoadY: bestSeg ? Math.max(bestPt.y, ground.heightAt(bestPt.x, bestPt.z)) : ground.heightAt(x, z),
      nearestRoadTangent: bestSeg ? { x: (bestSeg as GuardedSegment).tx, z: (bestSeg as GuardedSegment).tz } : { x: 1, z: 0 },
      nearestRoadKind: bestSeg ? (bestSeg as GuardedSegment).kind : 'none',
      nearestPoint: { x: bestPt.x, z: bestPt.z },
    }
  }

  const checkBridgeHeadroom = (
    x: number,
    z: number,
    radius: number,
    soffitY: number,
    minHeadroom = MIN_BRIDGE_HEADROOM_M,
  ): BridgeClearanceResult => {
    const requiredHeadroom = Math.max(MIN_BRIDGE_HEADROOM_M, minHeadroom)
    let worstHeadroom = Infinity
    let worstRoadY = ground.heightAt(x, z)
    let worstPoint: MetropolisPoint2 = { x: wrapCoord(x, size), z: wrapCoord(z, size) }

    const testPoint = (px: number, pz: number, roadSurfaceY?: number): void => {
      const groundY = ground.heightAt(px, pz)
      const surfaceY = roadSurfaceY !== undefined ? Math.max(groundY, roadSurfaceY) : groundY
      const headroom = soffitY - surfaceY
      if (headroom < worstHeadroom) {
        worstHeadroom = headroom
        worstRoadY = surfaceY
        worstPoint = { x: wrapCoord(px, size), z: wrapCoord(pz, size) }
      }
    }

    // Sample terrain + roadway elevation at center and perimeter/interior points.
    testPoint(x, z)
    if (radius > 0) {
      const rings = Math.max(1, Math.ceil(radius / 8))
      for (let rIdx = 1; rIdx <= rings; rIdx++) {
        const r = (radius * rIdx) / rings
        const count = Math.max(8, Math.ceil((2 * Math.PI * r) / 6))
        for (let aIdx = 0; aIdx < count; aIdx++) {
          const angle = (aIdx * 2 * Math.PI) / count
          testPoint(x + Math.cos(angle) * r, z + Math.sin(angle) * r)
        }
      }
    }

    // Also test exact road segment points passing inside the disk.
    queryNearbySegments(x, z, radius + 12, seg => {
      const hit = distanceToSegment(x, z, seg)
      const limit = radius + seg.halfWidth
      if (hit.distSq <= limit * limit) {
        testPoint(hit.px, hit.pz, hit.py)
      }
    })

    return {
      ok: worstHeadroom >= requiredHeadroom,
      minHeadroom: worstHeadroom,
      requiredHeadroom,
      roadY: worstRoadY,
      worstPoint,
    }
  }

  const checkSpanHeadroom = (
    a: MetropolisPoint2,
    b: MetropolisPoint2,
    halfWidth: number,
    soffitY: number,
    minHeadroom = MIN_BRIDGE_HEADROOM_M,
  ): BridgeClearanceResult => {
    const requiredHeadroom = Math.max(MIN_BRIDGE_HEADROOM_M, minHeadroom)
    const dx = wrapDelta(a.x, b.x, size)
    const dz = wrapDelta(a.z, b.z, size)
    const len = Math.sqrt(dx * dx + dz * dz)
    const steps = Math.max(2, Math.ceil(len / 4))
    let worst: BridgeClearanceResult = {
      ok: true,
      minHeadroom: Infinity,
      requiredHeadroom,
      roadY: -Infinity,
      worstPoint: { x: wrapCoord(a.x, size), z: wrapCoord(a.z, size) },
    }
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const resAt = checkBridgeHeadroom(a.x + dx * t, a.z + dz * t, halfWidth, soffitY, requiredHeadroom)
      if (resAt.minHeadroom < worst.minHeadroom) worst = resAt
    }
    return worst
  }

  const findRoadCrossings = (
    centerX: number,
    centerZ: number,
    minRadius: number,
    maxRadius: number,
  ): RoadCrossingCandidate[] => {
    const candidates: RoadCrossingCandidate[] = []
    const minSpacing = 44

    queryNearbySegments(centerX, centerZ, maxRadius + 20, seg => {
      // Sample midpoint of segment.
      const mx = wrapCoord(seg.ax + seg.dx * 0.5, size)
      const mz = wrapCoord(seg.az + seg.dz * 0.5, size)
      const dist = wrapDistance(centerX, centerZ, mx, mz, size)
      if (dist < minRadius || dist > maxRadius) return

      // Skip near already selected candidates so arches stay spaciously framed.
      for (let i = 0; i < candidates.length; i++) {
        if (wrapDistance(mx, mz, candidates[i].center.x, candidates[i].center.z, size) < minSpacing) return
      }

      const tx = seg.tx
      const tz = seg.tz
      const rx = -tz
      const rz = tx
      const my = Math.max(seg.ay + seg.dy * 0.5, ground.heightAt(mx, mz))

      // Measure canyon flank slopes on left & right of the road to identify natural canyon tunnel vault cuts.
      const probeOffset = Math.max(seg.halfWidth + 10, 20)
      const flankLeft = ground.heightAt(mx - rx * probeOffset, mz - rz * probeOffset) - my
      const flankRight = ground.heightAt(mx + rx * probeOffset, mz + rz * probeOffset) - my
      const isCanyonCut = flankLeft >= 2.2 && flankRight >= 2.2

      candidates.push({
        center: { x: mx, y: my, z: mz },
        tangent: { x: tx, z: tz },
        right: { x: rx, z: rz },
        roadHalfWidth: seg.halfWidth,
        roadKind: seg.kind,
        distanceFromHub: dist,
        flankRiseLeft: flankLeft,
        flankRiseRight: flankRight,
        isCanyonCut,
      })
    })

    // Deterministic sort: closest scenic gateway approaches first, tie-broken by angle around hub.
    candidates.sort((a, b) => {
      const dr = a.distanceFromHub - b.distanceFromHub
      if (Math.abs(dr) > 0.5) return dr
      const aa = Math.atan2(wrapDelta(centerZ, a.center.z, size), wrapDelta(centerX, a.center.x, size))
      const ab = Math.atan2(wrapDelta(centerZ, b.center.z, size), wrapDelta(centerX, b.center.x, size))
      return aa - ab
    })

    return candidates
  }

  return {
    worldSize: size,
    minBridgeHeadroom: MIN_BRIDGE_HEADROOM_M,
    isFootprintClear,
    isSegmentClear,
    sampleRoadDistGrid,
    distanceToRoad,
    checkBridgeHeadroom,
    checkSpanHeadroom,
    findRoadCrossings,
    guardedRoadCount,
    guardedTrafficSegments,
  }
}
