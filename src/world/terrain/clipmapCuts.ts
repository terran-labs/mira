import { BufferAttribute, type BufferGeometry } from 'three/webgpu'
import { APRON_ANCHOR, type createClipmapLattice } from './clipmapLattice'
import type { TerrainData } from './generate'

/**
 * Omit the grid under cave ground before rasterization. A fragment discard on the shared
 * material would disable early depth rejection even on terrain with no opening in view.
 * Each lattice cell is six consecutive indices starting at its minimum x,z corner.
 */
export class ClipmapCuts {
  private cells: Uint8Array | null = null
  private x = 0
  private z = 0
  private step = 0
  private span = 0
  private first = 0
  private length = 0
  private count = 0
  private cut?: BufferAttribute

  place(geometry: BufferGeometry, lattice: ReturnType<typeof createClipmapLattice>, data: TerrainData,
    cells: Uint8Array | null, x: number, z: number, step: number, span: number, first: number, length: number) {
    // Match clipmapField's sink reach. Larger (4+ cell) spans exceed every sink level.
    if (!cells || span > 2 * data.cell) {
      this.cells = null
      geometry.setIndex(lattice.index)
      geometry.setDrawRange(first, length)
      return
    }
    if (this.cells !== cells || this.x !== x || this.z !== z || this.step !== step ||
        this.span !== span || this.first !== first || this.length !== length) {
      this.cells = cells
      this.x = x; this.z = z; this.step = step; this.span = span
      this.first = first; this.length = length
      const n = data.resolution - 1, half = data.size / 2, cell = data.cell
      const src = lattice.index.array, grid = lattice.grid
      const end = first + length
      let start = first, written = 0
      for (let i = first; i < end; i += 6) {
        const a = src[i]
        const ix = ((Math.floor((x + half + grid.getX(a) * step) / cell) % n) + n) % n
        const iz = ((Math.floor((z + half + grid.getZ(a) * step) / cell) % n) + n) % n
        if (!cells[iz * n + ix]) continue
        // Odd vertices move only within their aligned two-step parent. Up to native
        // spacing it fits one cell. Above that, keep the whole parent unless all four
        // cells belong to insets. The two-cell collar encloses every actual opening.
        if (span > cell) {
          const p = (iz & ~1) * n + (ix & ~1)
          if (!(cells[p] && cells[p + 1] && cells[p + n] && cells[p + n + 1])) continue
        }
        // Allocate once on the first cut. Copy uninterrupted runs in original draw order.
        this.cut ??= new BufferAttribute(new Uint16Array(24 * APRON_ANCHOR ** 2), 1)
        if (start < i) this.cut.array.set(src.subarray(start, i), written)
        written += i - start
        start = i + 6
      }
      this.count = written + end - start
      if (this.cut && this.count < length && this.count) {
        if (start < end) this.cut.array.set(src.subarray(start, end), written)
        this.cut.clearUpdateRanges()
        this.cut.addUpdateRange(0, this.count)
        this.cut.needsUpdate = true
      }
    }
    const shared = this.count === length
    geometry.setIndex(shared ? lattice.index : this.cut!)
    geometry.setDrawRange(shared ? first : 0, this.count)
  }

  /** Three releases the currently attached index when its geometry is disposed. */
  attachForDisposal(geometry: BufferGeometry) {
    if (this.cut) geometry.setIndex(this.cut)
  }
}
