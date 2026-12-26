import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { TerrainOutcropping } from './TerrainOutcroppings'

interface Span {
  start: number
  end: number
  first: number
  count: number
  x: number
  z: number
}

/** One draw for a detail level of independently fitted sites. Build only
 * during terrain preparation. Camera movement selects index ranges, never
 * generates stone. Positions change only when wrapping to a new tile. */
export class OutcropBatch extends THREE.Mesh {
  private readonly spans = new Map<TerrainOutcropping, Span>()
  private readonly source: Uint16Array | Uint32Array
  private readonly previous: Span[] = []
  private cursor = 0
  private dirty = false
  readonly maxTriangles: number
  visibleSites = 0

  constructor(items: TerrainOutcropping[], shells: THREE.BufferGeometry[], material: THREE.Material) {
    const parts = shells.map((g, i) => {
      const it = items[i]
      const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(it.pitch, it.yaw, it.roll, 'YXZ'))
      m.scale(new THREE.Vector3(it.sx, it.sy, it.sz)).setPosition(it.x, it.y, it.z)
      return g.clone().applyMatrix4(m)
    })
    const geometry = mergeGeometries(parts)
    super(geometry, material)
    let first = 0, start = 0, largest = 0
    for (const [i, it] of items.entries()) {
      const count = parts[i].index!.count
      const end = start + parts[i].getAttribute('position').count
      this.spans.set(it, { first, count, start, end, x: it.x, z: it.z })
      largest = Math.max(largest, count)
      first += count
      start = end
    }
    this.maxTriangles = largest / 3
    this.source = geometry.index!.array.slice() as Uint16Array | Uint32Array
    geometry.index!.setUsage(THREE.DynamicDrawUsage)
    geometry.setDrawRange(0, 0)
  }

  begin() {
    this.visibleSites = this.cursor = 0
    this.dirty = false
  }

  select(site: TerrainOutcropping, wx: number, wz: number) {
    const span = this.spans.get(site)!
    if (wx !== span.x || wz !== span.z) {
      const pos = this.geometry.getAttribute('position')
      for (let i = span.start; i < span.end; i++) {
        pos.setXYZ(i, pos.getX(i) + (wx - span.x), pos.getY(i), pos.getZ(i) + (wz - span.z))
      }
      span.x = wx
      span.z = wz
      pos.needsUpdate = true
    }
    if (this.dirty || this.previous[this.visibleSites] !== span) {
      this.dirty = true
      this.previous[this.visibleSites] = span
      const dst = this.geometry.index!.array
      for (let j = 0; j < span.count; j++) dst[this.cursor + j] = this.source[span.first + j]
    }
    this.visibleSites++
    this.cursor += span.count
  }

  finish() {
    this.previous.length = this.visibleSites
    if (this.dirty) this.geometry.index!.needsUpdate = true
    this.geometry.setDrawRange(0, this.cursor)
    this.visible = this.visibleSites > 0
    return this.cursor / 3
  }
}
