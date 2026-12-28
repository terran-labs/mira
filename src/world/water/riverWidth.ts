/**
 * Where a river's water lies: its line over the bed, and how wide between its banks. Plain numbers and no three.js, so the
 * ground's own generator can ask where the drawn water will end (terrain/streamBanks.ts).
 */
import { RIVER_DRAPE_DEPTH } from '../terrain/lava'

type Point = { x: number; y: number; z: number }
type Ground = { heightAt(x: number, z: number): number }

export interface ContainedHalfWidth {
  /** Contained wet half-width along `-side` (left of downstream flow), metres. */
  left: number
  /** Contained wet half-width along `+side` (right of downstream flow), metres. */
  right: number
}

/** Metres a drawn river may run past its own half width to meet the bank of a wider channel. */
export const RIVER_WIDEN = 3

/**
 * Compute per-point contained wet half-widths for a bank-seated river (#569):
 * scans left and right along each cross-section normal against `ground.heightAt`. Where terrain
 * forms a containing bank above `p.y - 0.15` (or receiving still water lies at `p.y`), keeps the
 * full nominal `halfWidth`; where an extreme cliff edge or notch drops away with no bank, pinches
 * that side inward to actual ground support instead of projecting water over open air.
 */
export function computeContainedHalfWidths(
  ground: Ground,
  points: readonly Point[],
  halfWidth: number,
  stillAt?: (x: number, z: number) => number,
  /** Allow broad bedrock-supported waterfall chutes on Archipelago stepped cascades (#571). */
  cascadeBedSupport = false,
  /** Viscous lava flow margins (#1319): smooth width filtering and tighter taper with zero sawtooth jumps. */
  lavaMargins = false,
): ContainedHalfWidth[] {
  const n = points.length
  if (n === 0) return []
  const minHalf = Math.min(halfWidth, lavaMargins ? Math.max(1.5, halfWidth * 0.55) : 1.0)
  const rawLeft = new Float64Array(n)
  const rawRight = new Float64Array(n)
  /** Whether each side, left then right, found a real bank. */
  const onBank = [new Uint8Array(n), new Uint8Array(n)]
  const steep = new Uint8Array(n)

  const unitSeg = (i: number): [number, number] | null => {
    const a = points[i], b = points[i + 1]
    const ux = b.x - a.x, uz = b.z - a.z
    const l = Math.sqrt(ux * ux + uz * uz)
    return l > 1e-9 ? [ux / l, uz / l] : null
  }

  const sideXs = new Float64Array(n)
  const sideZs = new Float64Array(n)

  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? unitSeg(i - 1) : null
    const next = i + 1 < n ? unitSeg(i) : null
    let dx = next ? next[0] : (prev ? prev[0] : 1)
    let dz = next ? next[1] : (prev ? prev[1] : 0)
    if (prev && next) {
      const bx = prev[0] + next[0], bz = prev[1] + next[1]
      const bl = Math.sqrt(bx * bx + bz * bz)
      if (bl > 1e-6) { dx = bx / bl; dz = bz / bl }
    }
    const sideX = -dz, sideZ = dx
    sideXs[i] = sideX
    sideZs[i] = sideZ
    const p = points[i]
    let localSlope = 0
    if (cascadeBedSupport) {
      const pa = points[i > 0 ? i - 1 : i]
      const pb = points[i + 1 < n ? i + 1 : i]
      const run = Math.hypot(pb.x - pa.x, pb.z - pa.z)
      if (run > 1e-4) localSlope = Math.max(0, pa.y - pb.y) / run
    }
    steep[i] = localSlope > 0.5 ? 1 : 0
    const widenLimit = lavaMargins ? (localSlope < 0.35 ? 1.25 : 0) : RIVER_WIDEN
    const measureSide = (dir: -1 | 1): number => {
      const outerX = p.x + sideX * dir * halfWidth
      const outerZ = p.z + sideZ * dir * halfWidth
      if (stillAt && stillAt(outerX, outerZ) >= p.y - 0.15) return halfWidth
      const groundAt = (d: number): number => ground.heightAt(p.x + sideX * dir * d, p.z + sideZ * dir * d)
      const meetsBank = (d: number): boolean => groundAt(d + 1.25) >= p.y + 0.08 && groundAt(d + 1.85) >= p.y + 0.1
      const hasBank = (d: number): boolean => {
        const gInner = cascadeBedSupport && localSlope > (lavaMargins ? 0.18 : 0.25) ? groundAt(d) : -Infinity
        // On a steep cascade canyon drop, never extend the wet ribbon interior deep inside a
        // sheer cliff wall (which would otherwise lift a vertical fin).
        if (cascadeBedSupport && localSlope > (lavaMargins ? 0.18 : 0.25) && gInner > p.y + (lavaMargins ? 1.5 : 2.5)) return false
        if (meetsBank(d)) return true
        // On a steep cascade chute, bedrock directly under the waterfall lip supports the sheet
        // without requiring side levees taller than the plunge.
        if (cascadeBedSupport && localSlope > 0.18) {
          const bedInner = gInner > -Infinity ? gInner : groundAt(d)
          return bedInner >= p.y - RIVER_DRAPE_DEPTH - 0.35 && groundAt(d + 1.25) >= p.y - RIVER_DRAPE_DEPTH - 0.55
        }
        return false
      }
      if (!cascadeBedSupport) {
        for (let d = halfWidth; d >= minHalf; d -= 0.5) if (hasBank(d)) return d
        return minHalf
      }
      const banked = (d: number): boolean => meetsBank(d) && hasBank(d)
      const found = (d: number): number => { onBank[dir < 0 ? 0 : 1][i] = 1; return d }
      for (let d = halfWidth; d >= minHalf; d -= 0.5) if (banked(d)) return found(d)
      // A channel may simply be a little wider than its river. Carry the liquid on to its bank.
      for (let d = halfWidth + 0.25; d <= halfWidth + widenLimit; d += 0.25) if (banked(d)) return found(d)
      for (let d = halfWidth; d >= minHalf; d -= 0.5) if (hasBank(d)) return d
      // No bank at all: the sheet rolls down to the highest ground beside it, where it is thinnest,
      // or keeps its own width over flat ground. Where the ground falls away it stays pinched.
      let best = minHalf, top = -Infinity
      for (let d = minHalf; d <= halfWidth + (localSlope < 0.5 ? widenLimit : 0); d += 0.25) {
        const g = groundAt(d + 1.25), score = g - 0.15 * Math.abs(d - halfWidth)
        if (score > top && g >= p.y - RIVER_DRAPE_DEPTH - 0.55) { top = score; best = d }
      }
      return best
    }
    rawLeft[i] = measureSide(-1)
    rawRight[i] = measureSide(1)
  }

  // A nook a few metres long is no bank to follow: the liquid ran out into it and back as a spike.
  if (cascadeBedSupport) for (const raw of [rawLeft, rawRight]) {
    const least = raw.map((_, i) => Math.min(...raw.subarray(Math.max(0, i - 2), i + 3)))
    for (let i = 0; i < n; i++) raw[i] = Math.min(raw[i], Math.max(halfWidth, ...least.subarray(Math.max(0, i - 2), i + 3)))
  }

  // Smooth half-widths only when the smoothed skirt still lands inside solid bank (never pulling
  // a bank-seated edge back into the carved channel bed, and never widening an uncontained edge).
  const out: ContainedHalfWidth[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const i0 = i > 0 ? i - 1 : 0
    const i1 = i + 1 < n ? i + 1 : n - 1
    const p = points[i]
    const sx = sideXs[i], sz = sideZs[i]
    const validSkirt = (dir: -1 | 1, d: number): boolean => {
      const ox = p.x + sx * dir * (d + 1.25)
      const oz = p.z + sz * dir * (d + 1.25)
      return ground.heightAt(ox, oz) >= p.y + 0.08
    }
    if (cascadeBedSupport) {
      const i00 = i > 1 ? i - 2 : i0
      const i11 = i + 2 < n ? i + 2 : i1
      const sL = (rawLeft[i00] + rawLeft[i0] * 2 + rawLeft[i] * 4 + rawLeft[i1] * 2 + rawLeft[i11]) * 0.1
      const sR = (rawRight[i00] + rawRight[i0] * 2 + rawRight[i] * 4 + rawRight[i1] * 2 + rawRight[i11]) * 0.1
      // Held to every ledge it passes, a fall's outline comes out in notches, so its sides run smooth.
      const side = (k: 0 | 1, raw: number, smooth: number): number =>
        lavaMargins ? smooth : (onBank[k][i] ? (steep[i] ? smooth : raw) : Math.min(raw, smooth))
      out[i] = { left: side(0, rawLeft[i], sL), right: side(1, rawRight[i], sR) }
      continue
    }
    const sL = (rawLeft[i0] + rawLeft[i] * 2 + rawLeft[i1]) * 0.25
    const sR = (rawRight[i0] + rawRight[i] * 2 + rawRight[i1]) * 0.25
    out[i] = {
      left: sL < rawLeft[i] && validSkirt(-1, sL) ? sL : rawLeft[i],
      right: sR < rawRight[i] && validSkirt(1, sR) ? sR : rawRight[i],
    }
  }
  if (cascadeBedSupport) {
    if (lavaMargins && n >= 3) {
      // Second smoothing pass for viscous lava so lateral silhouettes stay organic and spike-free (#1319).
      const prevL = Float64Array.from(out, o => o.left)
      const prevR = Float64Array.from(out, o => o.right)
      for (let i = 0; i < n; i++) {
        const i00 = i > 1 ? i - 2 : 0, i0 = i > 0 ? i - 1 : 0
        const i1 = i + 1 < n ? i + 1 : n - 1, i11 = i + 2 < n ? i + 2 : n - 1
        out[i].left = (prevL[i00] + prevL[i0] * 2 + prevL[i] * 4 + prevL[i1] * 2 + prevL[i11]) * 0.1
        out[i].right = (prevR[i00] + prevR[i0] * 2 + prevR[i] * 4 + prevR[i1] * 2 + prevR[i11]) * 0.1
      }
    }
    // A pinch can take a bank from full width to one metre in one row.
    // Limit lateral travel in both directions. Only ever narrow a row,
    // so the fade cannot flare over an unsupported edge on either side.
    const taper = (i: number, j: number) => {
      const a = points[i], b = points[j]
      const run = Math.hypot(a.x - b.x, a.z - b.z)
      // Back to a bank as directly as it can: every metre short of one is an edge in open water.
      const rateL = lavaMargins ? 0.32 : (onBank[0][i] ? 0.9 : 0.36)
      const rateR = lavaMargins ? 0.32 : (onBank[1][i] ? 0.9 : 0.36)
      out[i].left = Math.min(out[i].left, out[j].left + run * rateL)
      out[i].right = Math.min(out[i].right, out[j].right + run * rateR)
    }
    for (let i = 1; i < n; i++) taper(i, i - 1)
    for (let i = n - 2; i >= 0; i--) taper(i, i + 1)
  }
  return out
}

/**
 * Where a water river is, drawn and floated on alike (drapedRivers; physics reads it through
 * ProceduralTerrain.waterRivers). The planned surface (`points[].y`) never rises, but the ground under it can fall away faster: a mouth pool carved into a
 * bowl, or a cliff the channel carve could not follow on the 4 m grid. Drawn at the planned
 * height there, the ribbon is a level slab hanging in the air. Unsupported water falls, so
 * each point is lowered to sit no more than RIVER_DRAPE_DEPTH above the ground under it, or
 * on the receiving water (`waterAt`: lake, pool or sea surface, -Infinity where there is
 * none), whichever is higher. The tail that lies on the receiving water is cut one point in,
 * so the ribbon meets that surface instead of lying flat on it.
 *
 * `floor` is the surface of the pool the river feeds, for a seated river (previewParams.ts
 * riverSeating): it never runs lower than that. The bed at a mouth is carved well below the pool
 * and beyond its disc (lava.ts mouthDepth), and a river laid on that bed dived under the pool's
 * own level and stepped back up onto it: the pool backs up into its mouth instead.
 *
 * `standAt`, also for a seated river, is still liquid the river lies on without ending in it:
 * the summit lake a river runs out of. Its head was laid on the lake's bed plus a river's depth,
 * under the lake's surface; it lies at the lake's level until it leaves the lake.
 */
export function drapeRiver(
  ground: Ground, points: readonly Point[], waterAt: (x: number, z: number) => number, floor = -Infinity,
  standAt: (x: number, z: number) => number = waterAt,
): Point[] {
  // On the ribbon's own 3 m spacing, so no vertex the ribbon adds lies between drape samples.
  const dense: Point[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1]
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
    const n = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dz * dz) / DRAPE_STEP))
    const invN = 1 / n
    for (let k = 0; k < n; k++) {
      const t = k * invN
      dense.push({ x: a.x + dx * t, y: a.y + dy * t, z: a.z + dz * t })
    }
  }
  dense.push(points[points.length - 1])
  const out: Point[] = []
  const heldAt = (x: number, z: number, y: number) => {
    const bed = ground.heightAt(x, z)
    return Math.max(bed + 0.15, Math.min(y, Math.max(bed + RIVER_DRAPE_DEPTH, standAt(x, z), floor)))
  }
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i]
    const y = heldAt(p.x, p.z, p.y)
    const prev = out[out.length - 1]
    const upstream = out[out.length - 2]
    const enteredFromLevelWater = !upstream || !prev || prev.y >= upstream.y - 0.25
    if (prev && enteredFromLevelWater && prev.y - y > RIVER_DRAPE_DEPTH) {
      // Support ends somewhere in this step: carry the water level to that edge, the lip.
      // Test at Float32-rounded coordinates so the stored ribbon vertex stays strictly inside support.
      const stepDx = p.x - prev.x, stepDz = p.z - prev.z
      let lo = 0, hi = 1
      for (let k = 0; k < 8; k++) {
        const t = (lo + hi) * 0.5
        if (heldAt(Math.fround(prev.x + stepDx * t), Math.fround(prev.z + stepDz * t), prev.y) >= prev.y - .05) lo = t; else hi = t
      }
      if (lo > .02) {
        const lx = Math.fround(prev.x + stepDx * lo), lz = Math.fround(prev.z + stepDz * lo)
        if (heldAt(lx, lz, prev.y) >= prev.y - .05) out.push({ x: lx, y: prev.y, z: lz })
      }
    }
    out.push({ x: p.x, y, z: p.z })
    // Once the river reaches still water it has arrived: stop right at the waterline
    // so no ribbon extends underwater below ocean sea level (#518).
    const receiving = waterAt(p.x, p.z)
    if (out.length > 1 && y <= receiving + .05) {
      if (prev && prev.y > receiving + .05 && y < receiving - .05) {
        const t = (prev.y - receiving) / (prev.y - y)
        out[out.length - 1] = {
          x: prev.x + (p.x - prev.x) * t,
          y: receiving,
          z: prev.z + (p.z - prev.z) * t,
        }
      } else {
        out[out.length - 1].y = receiving
      }
      break
    }
  }
  return out
}

const DRAPE_STEP = 1.25
