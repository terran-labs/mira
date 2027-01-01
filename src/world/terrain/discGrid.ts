import { wrapCoord } from '../../../shared/wrap'

/** Side of one square in metres: about the size of the smallest clearance discs. */
const SQUARE = 32
/** Rounding slack, so a point on a square's edge never misses a disc that only touches it. */
const SLACK = 0.5
const NONE: readonly never[] = []

/**
 * Which discs can reach a point of the wrapping world. Every square of a coarse grid lists the
 * discs whose full reach touches it, across the seam too, so a caller runs its exact test on a
 * short list instead of on every disc of the map. The list may name a disc that does not reach
 * the point; it never leaves one out.
 */
export class DiscGrid<T> {
  private readonly count: number
  private readonly cell: number
  private readonly squares: (T[] | undefined)[]

  constructor(private readonly size: number) {
    this.count = Math.max(1, Math.floor(size / SQUARE))
    this.cell = size / this.count
    this.squares = new Array(this.count * this.count)
  }

  add(x: number, z: number, radius: number, item: T): void {
    const { count, squares } = this
    const r = radius + SLACK
    const x0 = this.square(wrapCoord(x, this.size) - r), nx = Math.min(count, this.square(wrapCoord(x, this.size) + r) - x0 + 1)
    const z0 = this.square(wrapCoord(z, this.size) - r), nz = Math.min(count, this.square(wrapCoord(z, this.size) + r) - z0 + 1)
    for (let iz = 0; iz < nz; iz++) {
      const row = (((z0 + iz) % count) + count) % count * count
      for (let ix = 0; ix < nx; ix++) {
        const i = row + (((x0 + ix) % count) + count) % count
        const list = squares[i]
        if (list) list.push(item)
        else squares[i] = [item]
      }
    }
  }

  /** Every item whose disc may contain (x, z). */
  near(x: number, z: number): readonly T[] {
    const last = this.count - 1
    const ix = Math.min(last, this.square(wrapCoord(x, this.size)))
    const iz = Math.min(last, this.square(wrapCoord(z, this.size)))
    return this.squares[iz * this.count + ix] ?? NONE
  }

  private square(v: number): number {
    return Math.floor((v + this.size * 0.5) / this.cell)
  }
}
