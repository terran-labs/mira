import { Color, Matrix4, Vector3, type Scene } from 'three/webgpu'
import { clipmapSpacing } from '../../../shared/previewParams'
import { nearestImage } from '../../../shared/wrap'
import { markRange } from '../../fx/updateRanges'
import type { GroundPatch } from './groundPatch'
import { ScorchMarks } from '../../gear/impact/ScorchMarks'
import { skyAccessLight } from './caves/skyAccessNodes'
import { paletteFor } from './palettes'
import type { SpaceCrabAgent, SpaceCrabsTerrain } from './SpaceCrabs'

const _shore = new Color()
const _earth = new Color()

/**
 * Biome-matched damp soil / wet sand shade for crab burrow interiors (linear RGB, #2112).
 * Derives from the biome's shore and worn earth tones in `palettes.ts` so burrows blend into
 * sunlit Mire moss, Tropic coral sand, Alpine shingle, Desert dunes, and Badlands clay without
 * ever stamping void black `(0, 0, 0)`.
 */
export function burrowTintForLook(look: number, out = new Color()): Color {
  const pal = paletteFor(look)
  _shore.setHex(pal.shore)
  _earth.setHex(pal.roadDark)
  out.copy(_shore).lerp(_earth, 0.55)
  const lum = out.r * 0.2126 + out.g * 0.7152 + out.b * 0.0722
  out.r = Math.max(0.008, (lum + (out.r - lum) * 1.25) * 0.14)
  out.g = Math.max(0.008, (lum + (out.g - lum) * 1.25) * 0.14)
  out.b = Math.max(0.004, (lum + (out.b - lum) * 1.25) * 0.14)
  return out
}

interface Hole {
  owner: SpaceCrabAgent
  // Match dives in world coordinates. Grass and the mesh use the nearest image (x,z).
  siteX: number
  siteZ: number
  x: number
  z: number
  patch: GroundPatch
  cells: number
  refresh: boolean
  radius: number
  birth: number
  seed: number
}

const MAX_HOLES = 16
// At most six half-metre squares across, including the two partial cells.
const capacity = MAX_HOLES * 36

/** Same material and water halves as other ground marks. Each instance is a
 * square of the drawn beach, so neither edge bridges a crease in the sand. */
export class CrabBurrows extends ScorchMarks {
  private readonly holes: Hole[] = []
  private readonly matrix = new Matrix4()
  private readonly lamp: Vector3
  private readonly tint: Vector3
  private readonly baseTint = burrowTintForLook(3)
  private readonly heights = new Float64Array(7 * 7)
  private pitch = 0
  private dirty = false

  constructor(dark: { value: number }, private readonly lifetime: number, scene?: Scene) {
    const lamp = new Vector3()
    const tint = new Vector3()
    super({ scene, dark, name: 'crab burrow', burrows: { lamp, sun: skyAccessLight.keyDir, tint, capacity } })
    this.lamp = lamp
    this.tint = tint
    this.syncTint()
  }

  /** Update the damp-soil / wet-sand interior tint for the active biome (`terrain.look`). */
  setBiome(look: number): void {
    burrowTintForLook(look, this.baseTint)
    this.syncTint()
  }

  private syncTint(): void {
    // Fade interior soil fill smoothly to zero through dusk/night so burrows never glow in the dark.
    const sunY = skyAccessLight.keyIsSky > 0.5 ? 0 : Math.max(0, skyAccessLight.keyDir.y)
    const night = Number.isFinite(skyAccessLight.night) ? Math.max(0, Math.min(1, skyAccessLight.night)) : 0
    const dayFactor = Math.max(0, Math.min(1, (sunY - 0.02) / 0.45)) * (1 - night)
    this.tint.set(this.baseTint.r * dayFactor, this.baseTint.g * dayFactor, this.baseTint.b * dayFactor)
  }

  override clear(): void {
    super.clear()
    this.holes.length = 0
    this.dirty = false
  }

  dive(owner: SpaceCrabAgent, x: number, z: number, size: number, terrain: SpaceCrabsTerrain, sea: number): void {
    const now = this.clock.value
    for (const hole of this.holes) {
      if (hole.owner !== owner || Math.hypot(hole.siteX - x, hole.siteZ - z) > .05) continue
      // A parked vehicle may keep the crab down indefinitely.
      owner.marked = true
      if (now - hole.birth > this.lifetime * .5) {
        hole.birth = now - .1
        hole.refresh = true
      }
      return
    }
    if (owner.marked || this.limit <= 0 || owner.y <= (terrain.liquidHeightAt?.(x, z) ?? sea)) return
    owner.marked = true
    const seed = (owner.seed >>> 7) % 997 / 997
    const radius = size * (.165 + seed * .012)
    const reach = radius * 1.7
    if (terrain.meetClear?.(x, z, reach) === false) return
    for (let i = 0; i < 8; i++) {
      const px = x + Math.cos(i * Math.PI / 4) * reach, pz = z + Math.sin(i * Math.PI / 4) * reach
      const height = terrain.heightAt(px, pz)
      if (height <= (terrain.liquidHeightAt?.(px, pz) ?? sea) || Math.abs(height - owner.y) > reach * .6) return
    }
    if (this.holes.length >= Math.min(this.limit, MAX_HOLES)) {
      const free = this.holes.findIndex(h => h.owner.burrowProgress === 0 || !h.owner.live)
      if (free < 0) return
      this.holes.splice(free, 1)
    }
    this.holes.push({ owner, siteX: x, siteZ: z, x, z, radius, seed, birth: now,
      patch: { spacing: 0, relief: 0, morph: 0 }, cells: 0, refresh: false })
    this.dirty = true
  }

  seat(terrain: SpaceCrabsTerrain, driver: { x: number; z: number } | undefined, strength: number,
    camera?: { x: number; z: number }): void {
    this.lamp.set(driver?.x ?? 0, driver?.z ?? 0, driver ? strength : 0)
    this.syncTint()
    if (!this.holes.length) return
    const pitch = clipmapSpacing.value < 1 ? .5 : 1
    const size = terrain.data?.size ?? terrain.size ?? 0
    for (let i = this.holes.length - 1; i >= 0; i--) {
      const h = this.holes[i]
      if (this.clock.value - h.birth >= this.lifetime) {
        this.holes.splice(i, 1)
        this.dirty = true
      } else if (camera && size > 0) {
        const x = nearestImage(h.siteX, camera.x, size), z = nearestImage(h.siteZ, camera.z, size)
        if (x !== h.x || z !== h.z) {
          h.x = x; h.z = z
          this.dirty = true
        }
      }
    }
    if (this.dirty) terrain.setBurrows?.(this.holes)
    const repack = this.dirty || this.pitch !== pitch
    this.pitch = pitch
    this.dirty = false
    let i = 0, first = Infinity, end = 0
    for (const h of this.holes) {
      const r = h.radius * 1.7
      const changed = terrain.updateGroundPatch?.(h.x, h.z, r + pitch, h.patch)
      if (!repack && !changed) {
        if (h.refresh) {
          for (let k = i; k < i + h.cells; k++) this.state.setX(k, h.birth)
          markRange(this.state, i * 4, h.cells * 4)
          this.state.needsUpdate = true
          h.refresh = false
        }
        i += h.cells
        continue
      }
      first = Math.min(first, i)
      const start = i
      const x0 = Math.floor((h.x - r) / pitch) * pitch, z0 = Math.floor((h.z - r) / pitch) * pitch
      const cols = Math.ceil((h.x + r - x0) / pitch), rows = Math.ceil((h.z + r - z0) / pitch)
      const stride = cols + 1, heights = this.heights
      // Four adjacent cells share each interior vertex. Sample it only once.
      for (let j = 0; j <= rows; j++) for (let k = 0; k <= cols; k++) {
        const x = x0 + k * pitch, z = z0 + j * pitch
        heights[j * stride + k] = terrain.renderHeightAt?.(x, z) ?? terrain.heightAt(x, z)
      }
      for (let j = 0; j < rows; j++) {
        for (let k = 0; k < cols; k++) {
          const x = x0 + k * pitch, z = z0 + j * pitch
          const corner = j * stride + k, y = heights[corner]
          const dx = heights[corner + 1] - y, dz = heights[corner + stride] - y
          // PlaneGeometry cuts the same diagonal as the clipmap. Its three
          // affine corners fit the matrix, the opposite corner needs one delta.
          const fourth = heights[corner + stride + 1] - y - dx - dz
          this.matrix.set(
            pitch, 0, 0, x + pitch / 2,
            dx, -dz, 1, y + (dx + dz) / 2 + .003,
            0, -pitch, 0, z + pitch / 2,
            0, 0, 0, 1,
          )
          this.mesh.setMatrixAt(i, this.matrix)
          this.state.setXYZW(i, h.birth, this.lifetime, h.seed, h.radius)
          this.glow.setXYZ(i, h.x, h.z, fourth)
          i++
        }
      }
      h.cells = i - start
      h.refresh = false
      end = i
    }
    this.mesh.count = this.beyond.count = i
    this.mesh.visible = i > 0
    if (end) for (const attr of [this.mesh.instanceMatrix, this.state, this.glow]) {
      markRange(attr, first * attr.itemSize, (end - first) * attr.itemSize)
      attr.needsUpdate = true
    }
  }
}
