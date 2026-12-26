import { Matrix4, Vector3, type Scene } from 'three/webgpu'
import { clipmapSpacing } from '../../../shared/previewParams'
import { ScorchMarks } from '../../gear/impact/ScorchMarks'
import { skyAccessLight } from './caves/skyAccessNodes'
import type { SpaceCrabAgent, SpaceCrabsTerrain } from './SpaceCrabs'

interface Hole {
  owner: SpaceCrabAgent
  x: number
  z: number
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
  }

  dive(owner: SpaceCrabAgent, x: number, z: number, size: number, terrain: SpaceCrabsTerrain, sea: number): void {
    const now = this.clock.value
    for (const hole of this.holes) {
      if (hole.owner !== owner || Math.hypot(hole.x - x, hole.z - z) > .05) continue
      // A parked vehicle may keep the crab down indefinitely.
      owner.marked = true
      if (now - hole.birth > this.lifetime * .5) {
        hole.birth = now - .1
        this.dirty = true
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
    this.holes.push({ owner, x, z, radius, seed, birth: now })
    this.dirty = true
  }

  seat(terrain: SpaceCrabsTerrain, driver: { x: number; z: number } | undefined, strength: number): void {
    this.lamp.set(driver?.x ?? 0, driver?.z ?? 0, driver ? strength : 0)
    const pitch = clipmapSpacing.value < 1 ? .5 : 1
    for (let i = this.holes.length - 1; i >= 0; i--) {
      if (this.clock.value - this.holes[i].birth < this.lifetime) continue
      this.holes.splice(i, 1)
      this.dirty = true
    }
    if (!this.dirty && (this.pitch === pitch || !this.holes.length)) return
    terrain.setBurrows?.(this.holes)
    this.pitch = pitch
    this.dirty = false
    const height = (x: number, z: number) => terrain.renderHeightAt?.(x, z) ?? terrain.heightAt(x, z)
    let i = 0
    for (const h of this.holes) {
      const r = h.radius * 1.7
      for (let z = Math.floor((h.z - r) / pitch) * pitch; z < h.z + r; z += pitch) {
        for (let x = Math.floor((h.x - r) / pitch) * pitch; x < h.x + r; x += pitch) {
          const y = height(x, z)
          const dx = height(x + pitch, z) - y, dz = height(x, z + pitch) - y
          // PlaneGeometry cuts the same diagonal as the clipmap. Its three
          // affine corners fit the matrix, the opposite corner needs one delta.
          const fourth = height(x + pitch, z + pitch) - y - dx - dz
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
    }
    this.mesh.count = this.beyond.count = i
    this.mesh.visible = i > 0
    if (i) for (const attr of [this.mesh.instanceMatrix, this.state, this.glow]) {
      attr.clearUpdateRanges()
      attr.addUpdateRange(0, i * attr.itemSize)
      attr.needsUpdate = true
    }
  }
}
