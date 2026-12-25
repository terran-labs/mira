import type { Vehicle } from '../../vehicles/Vehicle'
import type { BotTerrain } from '../BotBrain'
import { forEachAstraSolidTrunkNear } from '../../world/terrain/astraFloraPhysics'

/**
 * Extra lateral clearance added to each solid obstacle's physical radius for local steering:
 * vehicle half-width plus steering margin so bots thread cleanly between trunks without grazing.
 */
export function solidAvoidMargin(kind: Vehicle['kind']): number {
  if (kind === 'buggy' || kind === 'buggy-syn3h' || kind === 'hovercraft') return 2.05
  return 2.45
}

interface SolidSlot {
  px: number
  pz: number
  r: number
  bark: number
}

export interface AheadObstacle {
  dist: number
  /** Signed lateral offset: positive when the obstacle lies to the vehicle's right (+X in local frame). */
  side: number
}

/**
 * Zero-allocation reusable buffer for local solid-obstacle (tree trunk & boulder) steering.
 * Populated once per steering step via `terrain.forEachSolidObstacleNear` with a pre-bound
 * callback, then queried across all candidate swerve headings in O(local obstacles).
 */
export class SolidAvoidBuffer {
  count = 0
  private readonly pool: SolidSlot[] = []
  private refX = 0
  private refZ = 0
  private margin = 1.95
  private readonly aheadOut: AheadObstacle = { dist: 0, side: 0 }

  private readonly visit = (ox: number, oz: number, radius: number, core?: number): void => {
    const px = ox - this.refX
    const pz = oz - this.refZ
    // A flare can use the outer 40 cm of steering room. Keep at least the full
    // chassis width plus clearance around the measured bark, even for giant feet.
    const r = core === undefined ? radius + this.margin
      : Math.max(core + this.margin, radius + (this.margin - 0.4))
    const idx = this.count++
    let slot = this.pool[idx]
    if (!slot) {
      slot = { px, pz, r, bark: core === undefined ? 0 : radius }
      this.pool[idx] = slot
    } else {
      slot.px = px
      slot.pz = pz
      slot.r = r
      slot.bark = core === undefined ? 0 : radius
    }
  }

  /** Populate relative obstacle offsets within `queryRadius` of `(hereX, hereZ)`. Zero allocations. */
  collect(terrain: BotTerrain, hereX: number, hereZ: number, queryRadius: number, margin: number): number {
    this.count = 0
    this.refX = hereX
    this.refZ = hereZ
    this.margin = margin
    terrain.forEachSolidObstacleNear?.(hereX, hereZ, queryRadius, this.visit)
    forEachAstraSolidTrunkNear(hereX, hereZ, queryRadius, this.visit)
    return this.count
  }

  /**
   * Distance along unit ray `(ux, uz)` to the first obstacle intersecting the swept corridor
   * out to `length`, or `Infinity` when the corridor is completely clear.
   */
  firstHit(ux: number, uz: number, length: number): number {
    const n = this.count
    if (n === 0) return Infinity
    let best = Infinity
    for (let i = 0; i < n; i++) {
      const { px, pz, r } = this.pool[i]
      const along = px * ux + pz * uz
      if (along < -1.25 || along > length + r) continue
      const perp = px * uz - pz * ux
      const absPerp = perp < 0 ? -perp : perp
      if (absPerp >= r) continue
      // Keep steering clear until the rear bumper passes the trunk, without rejecting headings
      // that angle cleanly away from a trunk already beside/behind center.
      if (along < 0 && px * px + pz * pz >= r * r) continue
      // Exact entry distance along the ray into the inflated obstacle disc.
      const chord = Math.sqrt(r * r - perp * perp)
      const hit = along - chord
      if (hit > length) continue
      const clamped = hit > 0 ? hit : 0
      if (clamped < best) best = clamped
    }
    return best
  }

  /**
   * Distance along a turn-in arc from current nose `(fx, fz)` onto candidate heading `(ux, uz)`:
   * checks both the straight candidate corridor out to `length` AND the turn-in midpoint chord
   * (45% forward + 55% candidate) over the first ~7.5 m so a vehicle with a finite turning radius
   * never cuts a corner into a trunk sitting between its current nose and the desired bearing.
   */
  arcHit(fx: number, fz: number, ux: number, uz: number, length: number): number {
    let best = this.firstHit(ux, uz, length)
    const dot = fx * ux + fz * uz
    // Only check the turn-in chord when the vehicle is actually turning significantly (> ~14 deg)
    // and not asking to reverse behind itself.
    if (dot < 0.97 && dot > -0.25) {
      const mx = fx * 0.45 + ux * 0.55
      const mz = fz * 0.45 + uz * 0.55
      const mLen = Math.sqrt(mx * mx + mz * mz)
      if (mLen > 0.1) {
        const inv = 1 / mLen
        const turnCheck = length < 7.5 ? length : 7.5
        const midHit = this.firstHit(mx * inv, mz * inv, turnCheck)
        if (midHit < best) best = midHit
      }
    }
    return best
  }

  /** Room from the bumper to the first trunk across the swept width of the hull.
   * Steering can spend its safety margin. Stopping distance uses the actual bark. */
  trunkGap(fx: number, fz: number, width: number, nose: number): number {
    let gap = Infinity
    for (let i = 0; i < this.count; i++) {
      const { px, pz, bark } = this.pool[i]
      if (!bark) continue
      const along = px * fx + pz * fz
      if (along <= 0) continue
      const off = Math.max(0, Math.abs(px * fz - pz * fx) - width)
      if (off >= bark) continue
      gap = Math.min(gap, along - nose - Math.sqrt(bark * bark - off * off))
    }
    return gap
  }

  /** True if any solid obstacle sits within `dist` metres of the vehicle (for close-forest speed moderation). */
  hasClose(dist: number): boolean {
    const n = this.count
    for (let i = 0; i < n; i++) {
      const { px, pz, r } = this.pool[i]
      const reach = dist + r
      if (px * px + pz * pz < reach * reach) return true
    }
    return false
  }

  /**
   * Nearest solid obstacle directly in front of the nose along unit forward `(fx, fz)` within
   * `maxDist` metres, or null when clear. Returns a reused scratch object (zero allocations).
   */
  nearestAhead(fx: number, fz: number, maxDist: number): AheadObstacle | null {
    const n = this.count
    if (n === 0) return null
    let bestDist = maxDist
    let bestSide = 0
    let found = false
    for (let i = 0; i < n; i++) {
      const { px, pz, r } = this.pool[i]
      const along = px * fx + pz * fz
      if (along < -0.15 || along >= bestDist) continue
      // Right-hand side vector for forward (fx, fz) is (-fz, fx).
      const side = -fz * px + fx * pz
      const absSide = side < 0 ? -side : side
      if (absSide >= r) continue
      bestDist = along
      bestSide = side
      found = true
    }
    if (!found) return null
    this.aheadOut.dist = bestDist
    this.aheadOut.side = bestSide
    return this.aheadOut
  }
}
