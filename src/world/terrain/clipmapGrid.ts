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
  const pair = 2 * spacing
  return Math.floor(camera / pair) * pair
}

/** The child centre is either aligned with the parent or one parent cell ahead. */
export function ringHole(camera: number, spacing: number): number {
  return Math.floor(camera / spacing) - 2 * Math.floor(camera / (2 * spacing))
}

function morphStart(radius: number, bias: number) {
  return Math.max(radius / 2 + 1, radius - 3 - 6 * radius / RING_RADIUS * bias)
}

/** At handoff, the old and new topologies must draw the same triangles. Collapse
 * the finer fringe onto its parent before removing it, and keep the parent's
 * vertices fixed all the way to the larger hole. Then move the blend out again. */
export class ClipmapCutover {
  radius = RING_RADIUS
  start = MORPH_START
  end = MORPH_END
  private previousTime = -1
  private settledBias = 1

  settle(radius: number, bias: number) {
    this.radius = radius
    this.start = morphStart(radius, bias)
    this.end = radius - 3
    this.previousTime = -1
    this.settledBias = bias
  }

  approach(target: number, bias: number, clock: () => number) {
    if (target === this.radius && bias === this.settledBias) return
    this.settledBias = NaN
    const direction = Math.sign(target - this.radius)
    const index = TERRAIN_LOD_RADII.indexOf(this.radius as typeof TERRAIN_LOD_RADII[number])
    const next = TERRAIN_LOD_RADII[index + direction]
    const small = Math.min(this.radius, next), large = Math.max(this.radius, next)
    const start = Math.max(large / 2 + 1, morphStart(small, bias)), end = small - 3
    if (this.start === start && this.end === end) {
      this.radius = next
      if (direction === 0) {
        this.previousTime = -1
        this.settledBias = bias
      }
      return
    }
    const now = clock()
    // A suspended tab resumes from the shape the player last saw.
    const amount = this.previousTime < 0 ? 0 : Math.min(0.05, Math.max(0, (now - this.previousTime) / 1000)) * 64
    this.previousTime = now
    this.start += Math.sign(start - this.start) * Math.min(amount, Math.abs(start - this.start))
    this.end += Math.sign(end - this.end) * Math.min(amount, Math.abs(end - this.end))
  }
}
