import type { SurfaceMesh } from '../caveSurface'
import type { WonderBuilder } from './types'

/** Keep the feet and changes of slope. Skip fine flutes and the intervening shaft rings. */
export class HallSurface {
  readonly feet: { x: number; z: number; radius: number }[] = []
  private readonly positions: number[] = []
  private readonly triangles: number[] = []

  rings(bd: WonderBuilder, start: number, sides: number, rows: number, mound: boolean, x: number, z: number): void {
    const n = Math.min(sides, sides >= 30 ? 24 : 12)
    const stride = Math.max(1, Math.floor(rows / 8))
    let previous = -1
    let radius = 0
    for (let j = 0; j <= rows; j++) {
      if (j > 1 && j < rows - 1 && j % stride) continue
      const base = this.positions.length / 3
      for (let i = 0; i < n; i++) {
        const k = start + 3 * (j * sides + Math.floor(i * sides / n))
        if (bd.pos[k + 1] < bd.pos[start + 1] + 3) {
          radius = Math.max(radius, Math.hypot(bd.pos[k] - x, bd.pos[k + 2] - z))
        }
        this.positions.push(bd.pos[k], bd.pos[k + 1], bd.pos[k + 2])
        if (previous < 0) continue
        const next = (i + 1) % n
        this.triangles.push(previous + i, base + i, previous + next, previous + next, base + i, base + next)
      }
      previous = base
    }
    this.feet.push({ x, z, radius })
    if (mound) {
      const tip = this.positions.length / 3
      const k = start + 3 * (rows + 1) * sides
      this.positions.push(bd.pos[k], bd.pos[k + 1], bd.pos[k + 2])
      for (let i = 0; i < n; i++) this.triangles.push(previous + i, tip, previous + (i + 1) % n)
    }
  }

  /** The relief is already coarse. Share its shape exactly with the wheels. */
  floor(bd: WonderBuilder, start: number, index: number): void {
    const offset = (this.positions.length - start) / 3
    for (let i = start; i < bd.pos.length; i++) this.positions.push(bd.pos[i])
    for (let i = index; i < bd.idx.length; i++) this.triangles.push(bd.idx[i] + offset)
  }

  mesh(): SurfaceMesh {
    return { vertices: new Float32Array(this.positions), indices: new Uint32Array(this.triangles) }
  }
}
