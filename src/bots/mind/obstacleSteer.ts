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

  // Only standing timber needs a passage. The original swerve still handles
  // rocks, buildings and the other obstacles on its own.
  trees = 0
  private gateX = NaN
  private gateZ = NaN
  private failedX = NaN
  private failedZ = NaN
  private avoidUntil = 0
  private nextScan = 0
  private readonly opening = { x: 0, z: 0, speed: 0 }

  resetPassage(): void {
    this.gateX = this.failedX = NaN
    this.nextScan = this.avoidUntil = 0
  }

  abandonPassage(now: number): void {
    this.failedX = this.gateX
    this.failedZ = this.gateZ
    this.gateX = NaN
    this.avoidUntil = now + 5
    this.nextScan = 0
  }

  /** Signed clearance of an oriented vehicle rectangle at a point on a turn.
   * Rotating the full footprint matters when the tail cuts across the gap. */
  private clearance(x: number, z: number, fx: number, fz: number, w: number, l: number): number {
    let room = 1
    for (let i = 0; i < this.count; i++) {
      const t = this.pool[i]
      const dx = t.px - x, dz = t.pz - z
      const radius = t.bark || t.r - this.margin
      const reach = l + w + radius + room
      if (dx * dx + dz * dz > reach * reach) continue
      const side = Math.max(0, Math.abs(dx * fz - dz * fx) - w)
      const end = Math.max(0, Math.abs(dx * fx + dz * fz) - l)
      room = Math.min(room, Math.sqrt(side * side + end * end) - radius)
    }
    return room
  }

  /** Try a turn and its exit, at most 13 approaches and 7 continuations.
   * Score the space beyond the first pair too, so a wide entrance to a pocket
   * loses to a continuous path. The first arc fixes a point in the chosen
   * opening. Keep crossing that point unless the passage becomes unsafe. */
  passage(now: number, fx: number, fz: number, ux: number, uz: number, w: number, l: number) {
    // Keep cruising past roadside trees. Ask for a passage only when the
    // nose or the turn towards the destination would actually meet wood.
    if (this.firstHit(fx, fz, 16, true) === Infinity && this.arcHit(fx, fz, ux, uz, 16, true) === Infinity) {
      this.gateX = NaN
      this.nextScan = 0
      return null
    }
    if (now < this.nextScan) return this.opening
    this.nextScan = now + 0.08
    const gx = this.gateX - this.refX, gz = this.gateZ - this.refZ
    const keep = gx * fx + gz * fz > 0 && gx * gx + gz * gz < 144
    const failed = now < this.avoidUntil && Number.isFinite(this.failedX)
    let best = -Infinity, turn = 0, distance = 0, nextX = 0, nextZ = 0, miss = 0
    for (let a = -6; a <= 6; a++) {
      const angle = a * 0.03
      const ca = Math.cos(angle), sa = Math.sin(angle)
      let x = 0, z = 0, hx = fx, hz = fz
      let cost = 0, length = 0, nearest = Infinity, rejected = false
      // Integrate one metre at a time along the chord between successive headings.
      for (let j = 1; j <= 6; j++) {
        const nx = hx * ca - hz * sa, nz = hz * ca + hx * sa
        x += (hx + nx) * 0.5; z += (hz + nz) * 0.5
        hx = nx; hz = nz
        const free = this.clearance(x, z, hx, hz, w, l)
        if (free < 0.06) break
        if (failed && (this.refX + x - this.failedX) ** 2 + (this.refZ + z - this.failedZ) ** 2 < 2.25) rejected = true
        if (keep) nearest = Math.min(nearest, (gx - x) ** 2 + (gz - z) ** 2)
        cost += (1 - free) ** 2
        length = j
      }
      if (rejected) continue
      // Never let an unreachable lock point bias all the shorter escapes.
      if (length === 0) nearest = 0
      const deviation = keep ? Math.min(6, nearest) : 0
      const penalty = cost + deviation + 0.18 * Math.abs(a)
      for (let b = -3; b <= 3; b++) {
        let ex = x, ez = z, tx = hx, tz = hz, run = length, pinch = 0
        if (length === 6) {
          const cb = Math.cos(b * 0.055), sb = Math.sin(b * 0.055)
          for (let j = 1; j <= 8; j++) {
            const nx = tx * cb - tz * sb, nz = tz * cb + tx * sb
            const qx = ex + (tx + nx) * 0.5, qz = ez + (tz + nz) * 0.5
            const free = this.clearance(qx, qz, nx, nz, w, l)
            if (free < 0.06) break
            pinch += (1 - free) ** 2
            ex = qx; ez = qz; tx = nx; tz = nz
            run++
          }
        }
        const score = 1.5 * run + ex * ux + ez * uz + 2 * (tx * ux + tz * uz)
          - penalty - 0.65 * pinch - 0.15 * Math.abs(b)
        if (score > best) {
          best = score; turn = angle; distance = run; nextX = x; nextZ = z; miss = deviation
        }
        if (length < 6) break
      }
    }
    if (best === -Infinity) {
      // The failed opening is the only one in sight. Wait for recovery
      // instead of aiming back into the same gap.
      this.opening.x = fx; this.opening.z = fz; this.opening.speed = 0
      return this.opening
    }
    if (!keep || miss > 2.25) {
      this.gateX = this.refX + nextX; this.gateZ = this.refZ + nextZ
    }
    // The ground pilot follows a chord of at least six metres. Give it
    // the bearing of that chord and let it ease the wheel into the turn.
    const sn = 3 * turn, cs = Math.sqrt(1 - sn * sn)
    this.opening.x = fx * cs - fz * sn
    this.opening.z = fz * cs + fx * sn
    this.opening.speed = distance < 1 ? 0 : Math.max(1.5, Math.min(7.5 - 18 * Math.abs(turn), Math.sqrt(6 * (distance - 1))))
    return this.opening
  }

  private readonly visit = (ox: number, oz: number, radius: number, core?: number): void => {
    const px = ox - this.refX
    const pz = oz - this.refZ
    // A flare can use the outer 40 cm of steering room. Keep at least the full
    // chassis width plus clearance around the measured bark, even for giant feet.
    const r = core === undefined ? radius + this.margin
      : Math.max(core + this.margin, radius + (this.margin - 0.4))
    if (core !== undefined) this.trees++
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
    this.count = this.trees = 0
    this.refX = hereX
    this.refZ = hereZ
    this.margin = margin
    terrain.forEachSolidObstacleNear?.(hereX, hereZ, queryRadius, this.visit)
    forEachAstraSolidTrunkNear(hereX, hereZ, queryRadius, this.visit, true)
    return this.count
  }

  /**
   * Distance along unit ray `(ux, uz)` to the first obstacle intersecting the swept corridor
   * out to `length`, or `Infinity` when the corridor is completely clear.
   */
  firstHit(ux: number, uz: number, length: number, treesOnly = false): number {
    const n = this.count
    if (n === 0) return Infinity
    let best = Infinity
    for (let i = 0; i < n; i++) {
      if (treesOnly && !this.pool[i].bark) continue
      const { px, pz, r } = this.pool[i]
      const along = px * ux + pz * uz
      if (along < -1.25 || along > length + r) continue
      const perp = px * uz - pz * ux
      const absPerp = perp < 0 ? -perp : perp
      if (absPerp >= r) continue
      // Keep steering clear until the rear bumper passes a small trunk, without rejecting
      // headings that move away from an obstacle whose inflated margin we already graze (#1200).
      if (along <= 0) {
        const d2 = px * px + pz * pz
        if (d2 >= r * r) continue
        // Moving outward from a large structure's margin (e.g. a space base deck or plinth)
        // opens clearance rather than closing into the wall.
        if (r > 4.5) continue
      }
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
  arcHit(fx: number, fz: number, ux: number, uz: number, length: number, treesOnly = false): number {
    let best = this.firstHit(ux, uz, length, treesOnly)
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
        const midHit = this.firstHit(mx * inv, mz * inv, turnCheck, treesOnly)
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
      if (this.pool[i].bark) continue // Already tested against the driving line.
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
