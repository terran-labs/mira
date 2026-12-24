import { wrapCoord, wrapDelta } from '../../shared/wrap'
import { forEachWildlifeMark, type WildlifeMark, type WildlifeMarkKind, type WildlifeMarkSource } from '../world/wildlifeMarks'

/**
 * Nearby animals of the same species within this radius (metres) collapse into one herd mark
 * so a close-knit family (such as a doe, fawn, and buck) reads as one crisp icon rather than
 * overlapping blobs. Matches the whale shark pod separation radius (`LEAVE = 36`).
 */
export const WILDLIFE_CLUSTER_RADIUS = 36

export interface WildlifeMarkPoint {
  x: number
  z: number
  heading: number
  kind: WildlifeMarkKind
  /** Number of individual animals combined into this mark. */
  members: number
}

interface ClusterSlot extends WildlifeMarkPoint {
  anchorX: number
  anchorZ: number
  sumDx: number
  sumDz: number
}

/**
 * Zero-allocation minimap collector for world-agnostic large wildlife (#799).
 * Gathers live marks from all registered biome sources, groups nearby same-species herd members
 * safely across the wrapped planet seam, and keeps dispersed animals distinct.
 */
export class WildlifeMarks {
  readonly points: ClusterSlot[] = []
  count = 0

  private worldSize = 0
  private readonly clusterRadiusSq: number

  constructor(clusterRadius = WILDLIFE_CLUSTER_RADIUS) {
    this.clusterRadiusSq = clusterRadius * clusterRadius
  }

  private readonly collect = (mark: Readonly<WildlifeMark>): void => {
    const x = mark.x, z = mark.z
    if (!Number.isFinite(x) || !Number.isFinite(z)) return
    const size = this.worldSize
    const kind = mark.kind
    for (let i = 0; i < this.count; i++) {
      const c = this.points[i]!
      if (c.kind !== kind) continue
      const dx = wrapDelta(c.x, x, size)
      const dz = wrapDelta(c.z, z, size)
      if (dx * dx + dz * dz <= this.clusterRadiusSq) {
        c.sumDx += wrapDelta(c.anchorX, x, size)
        c.sumDz += wrapDelta(c.anchorZ, z, size)
        c.members++
        c.x = wrapCoord(c.anchorX + c.sumDx / c.members, size)
        c.z = wrapCoord(c.anchorZ + c.sumDz / c.members, size)
        return
      }
    }
    const slot = this.points[this.count] ?? (this.points[this.count] = {
      x: 0, z: 0, heading: NaN, kind, members: 0, anchorX: 0, anchorZ: 0, sumDx: 0, sumDz: 0,
    })
    const wx = wrapCoord(x, size)
    const wz = wrapCoord(z, size)
    slot.anchorX = wx
    slot.anchorZ = wz
    slot.sumDx = 0
    slot.sumDz = 0
    slot.x = wx
    slot.z = wz
    slot.heading = mark.heading !== undefined && Number.isFinite(mark.heading) ? mark.heading : NaN
    slot.kind = kind
    slot.members = 1
    this.count++
  }

  update(size: number, enabled: boolean, iterate: WildlifeMarkSource = forEachWildlifeMark): void {
    this.count = 0
    if (!enabled || !Number.isFinite(size) || size <= 0) return
    this.worldSize = size
    iterate(this.collect)
  }
}
