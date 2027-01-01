import { Matrix4, Vector3, type Scene } from 'three/webgpu'
import { clipmapSpacing } from '../../../shared/previewParams'
import { nearestImage } from '../../../shared/wrap'
import { markRange } from '../../fx/updateRanges'
import type { GroundPatch } from './groundPatch'
import { ScorchMarks } from '../../gear/impact/ScorchMarks'
import { skyAccessLight } from './caves/skyAccessNodes'
import type { SpaceCrabAgent, SpaceCrabsTerrain } from './SpaceCrabs'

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
  private readonly heights = new Float64Array(7 * 7)
  private pitch = 0
  private dirty = false

  constructor(dark: { value: number }, private readonly lifetime: number, scene?: Scene) {
    const lamp = new Vector3()
    super({ scene, dark, name: 'crab burrow', burrows: { lamp, sun: skyAccessLight.keyDir, capacity } })
    this.lamp = lamp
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
