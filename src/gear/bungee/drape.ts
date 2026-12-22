/** Visual ground contact only. The spring still connects its two original endpoints. */
import { curveFactor } from '../../world/curve'

export interface CordSurface {
  heightAt(x: number, z: number): number
  /** Base terrain grid, including its origin. Coarser LOD edges lie on the same lattice. */
  cellSize(): number
  origin(): number
}
export interface GrappleSurfaceTerrain {
  heightAt(x: number, z: number): number
  renderHeightAt?(x: number, z: number): number
  liquidHeightAt?(x: number, z: number): number
  liquidKindAt?(x: number, z: number): string | null
  surfaceAt?(x: number, z: number): string
}
/**
 * Visual drape floor for energy grapples: solid terrain, frozen sea ice, or opaque lava, never
 * transparent water so submerged cords enter water cleanly to their underwater anchors.
 */
export function grappleGroundHeight(terrain: GrappleSurfaceTerrain, x: number, z: number): number {
  const ground = terrain.renderHeightAt?.(x, z) ?? terrain.heightAt(x, z)
  const liquid = terrain.liquidHeightAt?.(x, z) ?? -Infinity
  if (liquid > ground && terrain.liquidKindAt?.(x, z) === 'lava') return liquid
  const ice = liquid === -Infinity && terrain.surfaceAt?.(x, z) === 'ice' ? terrain.heightAt(x, z) : -Infinity
  return Math.max(ground, ice)
}
interface Point { x: number; y: number; z: number }
export const CORD_CLEARANCE = 0.16

/**
 * Lift existing vertices, never add any. Checking grid/diagonal crossings catches crests
 * between ribbon vertices, including coarse terrain triangles and the wrapped tile edge.
 * Extra metre samples cover liquid waves. Lift interior vertices enough for the whole
 * intervening segment to clear. Valid endpoints stay at their original positions;
 * clearance ramps from their available clearance to the interior clearance.
 * Returns false for buried endpoints or two-point spans: these use the prior
 * visual-clearance fallback, which may lift DRAWN endpoints. Physical attachments
 * are not inputs here and never move; exact attachment is not certified in fallback.
 * The GPU bends vertices into planet chords, so include their sagitta in the clearance.
 */
const segState = {
  ax: 0, ay: 0, az: 0,
  dx: 0, dy: 0, dz: 0,
  ca: 0, dca: 0, bend4: 0,
  pinA: false, pinB: false,
  lift: 0, supported: true,
}

function checkPoint(surface: CordSurface, t: number): void {
  const s = segState
  const h = surface.heightAt(s.ax + s.dx * t, s.az + s.dz * t)
  if (!Number.isFinite(h)) return
  const floor = h + s.ca + s.dca * t
  const deficit = floor + t * (1 - t) * s.bend4 - (s.ay + s.dy * t)
  // Keep a clear hitch/anchor connected. Lift its neighboring interior vertex instead.
  const share = s.pinA && s.pinB ? 0 : s.pinA ? t : s.pinB ? 1 - t : 1
  if (share > 1e-8) {
    const need = deficit / share
    if (need > s.lift) s.lift = need
  } else if (deficit > 1e-8) {
    s.supported = false
  }
}

function scanCrossings(surface: CordSurface, start: number, end: number, offset: number, cell: number, invCell: number): void {
  const span = end - start
  if (!Number.isFinite(span) || (span > -1e-8 && span < 1e-8)) return
  const lo = start < end ? start : end
  const hi = start > end ? start : end
  const first = Math.ceil((lo - offset) * invCell)
  const last = Math.floor((hi - offset) * invCell)
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) return
  const invSpan = 1 / span
  for (let k = first; k <= last; k++) {
    const t = (offset + k * cell - start) * invSpan
    checkPoint(surface, t)
    // Two adjacent chunks can choose different LODs and meet with a height step.
    const tPrev = t - 1e-7
    const tNext = t + 1e-7
    checkPoint(surface, tPrev > 0 ? tPrev : 0)
    checkPoint(surface, tNext < 1 ? tNext : 1)
  }
}

export function drapeCord(points: readonly Point[], count: number, surface: CordSurface): boolean {
  if (count < 2) return false
  const first = points[0], last = points[count - 1]
  const firstGap = first.y - surface.heightAt(first.x, first.z)
  const lastGap = last.y - surface.heightAt(last.x, last.z)
  // Callers draw the returned points even if they ignore the boolean. Never leave
  // raw sag below terrain on incompatibility: retain the earlier visual fallback.
  // Only supported spans promise both clearance and unchanged drawn attachments.
  const preserveContacts = count > 2 && firstGap >= 0 && lastGap >= 0
  const firstClearance = preserveContacts ? (firstGap < CORD_CLEARANCE ? firstGap : CORD_CLEARANCE) : CORD_CLEARANCE
  const lastClearance = preserveContacts ? (lastGap < CORD_CLEARANCE ? lastGap : CORD_CLEARANCE) : CORD_CLEARANCE
  segState.supported = preserveContacts
  const rawCell = surface.cellSize()
  const cell = Number.isFinite(rawCell) && rawCell > 0.01 ? rawCell : 0.01
  const invCell = 1 / cell
  const rawOrigin = surface.origin()
  const origin = Number.isFinite(rawOrigin) ? rawOrigin : 0
  const origin2 = 2 * origin
  const lastIdx = count - 1
  const startV = preserveContacts ? 1 : 0
  const endV = preserveContacts ? lastIdx : count
  for (let i = startV; i < endV; i++) {
    const p = points[i]
    const clear = i === 0 ? firstClearance : i === lastIdx ? lastClearance : CORD_CLEARANCE
    const h = surface.heightAt(p.x, p.z)
    if (Number.isFinite(h)) {
      const minY = h + clear
      if (p.y < minY) p.y = minY
    }
  }
  const invR = curveFactor()
  const multiSpan = count > 2
  const s = segState
  for (let i = 1; i < count; i++) {
    const a = points[i - 1], b = points[i]
    const dx = b.x - a.x, dz = b.z - a.z, dy = b.y - a.y
    const maxY = a.y > b.y ? (a.y > 0 ? a.y : 0) : (b.y > 0 ? b.y : 0)
    const ca = i - 1 === 0 ? firstClearance : CORD_CLEARANCE
    const cb = i === lastIdx ? lastClearance : CORD_CLEARANCE
    s.ax = a.x; s.ay = a.y; s.az = a.z
    s.dx = dx; s.dy = dy; s.dz = dz
    s.ca = ca; s.dca = cb - ca
    s.bend4 = (dx * dx + dz * dz) * invR * (1 + maxY * invR) * 0.5
    s.pinA = i === 1 && multiSpan
    s.pinB = i === lastIdx && multiSpan
    s.lift = 0
    checkPoint(surface, 0); checkPoint(surface, 1)
    scanCrossings(surface, a.x, b.x, origin, cell, invCell)
    scanCrossings(surface, a.z, b.z, origin, cell, invCell)
    scanCrossings(surface, a.x + a.z, b.x + b.z, origin2, cell, invCell)
    const dist = Math.sqrt(dx * dx + dz * dz)
    const samples = dist > 1 ? Math.ceil(dist) : 1
    if (samples > 1) {
      const invSamples = 1 / samples
      for (let k = 1; k < samples; k++) checkPoint(surface, k * invSamples)
    }
    if (!s.pinA) a.y += s.lift
    if (!s.pinB) b.y += s.lift
  }
  return s.supported
}
