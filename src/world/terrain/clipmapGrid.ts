import { TERRAIN_LOD_RADII } from '../../../shared/terrainLod'

/** Half width in vertices. Each shell is twice as wide as its central hole. */
export const RING_RADIUS = 32

export const MORPH_START = RING_RADIUS - 9
export const MORPH_END = RING_RADIUS - 3

/** Unbent world position of a morphed vertex into `out` (zero allocation). Keep in step with ClipmapField.nodes(). */
export function ringVertexInto(ix: number, iz: number, spacing: number, ox: number, oz: number,
  eyeX: number, eyeZ: number, halfTile: number, out: { x: number; z: number },
  start = MORPH_START, end = MORPH_END, canMorph = true): void {
  const wx = ox + ix * spacing, wz = oz + iz * spacing
  let px = wx, pz = wz
  if (canMorph) {
    const dx = Math.abs(wx - eyeX), dz = Math.abs(wz - eyeZ)
    const distance = (dx > dz ? dx : dz) / spacing
    if (distance > start) {
      const t = distance >= end ? 1 : (distance - start) / (end - start)
      const morph = t * t * (3 - 2 * t) * spacing
      px -= (ix & 1) * (1 - 2 * (iz & 1)) * morph
      pz -= (iz & 1) * morph
    }
  }
  const minX = eyeX - halfTile, maxX = eyeX + halfTile
  const minZ = eyeZ - halfTile, maxZ = eyeZ + halfTile
  out.x = px < minX ? minX : px > maxX ? maxX : px
  out.z = pz < minZ ? minZ : pz > maxZ ? maxZ : pz
}

/** Unbent world position of a morphed vertex. Keep in step with ClipmapField.nodes(). */
export function ringVertex(ix: number, iz: number, spacing: number, ox: number, oz: number,
  eyeX: number, eyeZ: number, halfTile: number) {
  const out = { x: 0, z: 0 }
  ringVertexInto(ix, iz, spacing, ox, oz, eyeX, eyeZ, halfTile, out)
  return out
}

export function snapRing(camera: number, spacing: number): number {
  if (!Number.isFinite(camera) || !Number.isFinite(spacing) || !(spacing > 0)) return 0
  const pair = 2 * spacing
  return Math.floor(camera / pair) * pair
}

/** The child centre is either aligned with the parent or one parent cell ahead. */
export function ringHole(camera: number, spacing: number): number {
  if (!Number.isFinite(camera) || !Number.isFinite(spacing) || !(spacing > 0)) return 0
  return Math.floor(camera / spacing) - 2 * Math.floor(camera / (2 * spacing))
}

function clampRadius(radius: number): typeof TERRAIN_LOD_RADII[number] {
  if (!Number.isFinite(radius)) return RING_RADIUS
  let best: typeof TERRAIN_LOD_RADII[number] = TERRAIN_LOD_RADII[0]
  let bestDist = Math.abs(radius - best)
  for (let i = 1; i < TERRAIN_LOD_RADII.length; i++) {
    const r = TERRAIN_LOD_RADII[i]
    const d = Math.abs(radius - r)
    if (d < bestDist) { best = r; bestDist = d }
  }
  return best
}

function morphStart(radius: number, bias: number) {
  const safeBias = Number.isFinite(bias) ? bias : 1
  return Math.max(radius / 2 + 1, radius - 3 - 6 * radius / RING_RADIUS * safeBias)
}

/** At handoff, the old and new topologies must draw the same triangles. Collapse
 * the finer fringe onto its parent before removing it, and keep the parent's
 * vertices fixed all the way to the larger hole. Then move the blend out again. */
export class ClipmapCutover {
  radius: typeof TERRAIN_LOD_RADII[number] = RING_RADIUS
  start = MORPH_START
  end = MORPH_END
  private previousTime = -1
  private settledBias = 1

  settle(radius: number, bias: number) {
    const safeRadius = clampRadius(radius)
    const safeBias = Number.isFinite(bias) ? bias : 1
    this.radius = safeRadius
    this.start = morphStart(safeRadius, safeBias)
    this.end = safeRadius - 3
    this.previousTime = -1
    this.settledBias = safeBias
  }

  approach(target: number, bias: number, clock: () => number) {
    const safeTarget = clampRadius(target)
    const safeBias = Number.isFinite(bias) ? bias : 1
    if (safeTarget === this.radius && safeBias === this.settledBias) return
    this.settledBias = NaN
    const direction = Math.sign(safeTarget - this.radius)
    const index = TERRAIN_LOD_RADII.indexOf(this.radius)
    const nextIndex = Math.max(0, Math.min(TERRAIN_LOD_RADII.length - 1, index + direction))
    const next = TERRAIN_LOD_RADII[nextIndex]
    const small = Math.min(this.radius, next), large = Math.max(this.radius, next)
    const start = Math.max(large / 2 + 1, morphStart(small, safeBias)), end = small - 3
    if (this.start === start && this.end === end) {
      this.radius = next
      if (direction === 0) {
        this.previousTime = -1
        this.settledBias = safeBias
      }
      return
    }
    const now = clock()
    // A suspended tab resumes from the shape the player last saw.
    const amount = this.previousTime < 0 || !Number.isFinite(now) ? 0 : Math.min(0.05, Math.max(0, (now - this.previousTime) / 1000)) * 64
    if (Number.isFinite(now)) this.previousTime = now
    this.start += Math.sign(start - this.start) * Math.min(amount, Math.abs(start - this.start))
    this.end += Math.sign(end - this.end) * Math.min(amount, Math.abs(end - this.end))
  }
}
