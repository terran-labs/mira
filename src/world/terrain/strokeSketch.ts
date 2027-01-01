/**
 * Strokes drawn on the ground before the ground is made with them (#1822).
 *
 * Making the ground again takes the worker, the caves, the water and everything that stands on it: half a second
 * and more, and none of it starts until the hand rests. So a stroke first moves the drawn ground alone, in the frame
 * it is made, by the same arithmetic (`applyStamp`) and held back in the same places (`keepNatural`). The ground
 * that follows lies where the drawing was, and takes its place.
 */
import type { TerrainData } from './generate'
import { riverHold, structureHold } from './heldGround'
import { HeightSampler } from './sampler'
import { SCULPT, applyStamp, stampReach, type SculptStamp } from './sculpt'

/** Lattice samples, unwrapped: `x0` may lie before the tile's edge and `x0 + w` past it. */
export interface CellBox { x0: number; z0: number; w: number; h: number }

const same = (a: SculptStamp, b: SculptStamp): boolean => a === b || (a.t === b.t && a.x === b.x && a.z === b.z && a.r === b.r && a.a === b.a)
const begins = (long: readonly SculptStamp[], short: readonly SculptStamp[]): boolean => short.length <= long.length && short.every((s, i) => same(s, long[i]))

/**
 * What to draw on a ground made with the strokes `had`, so that it looks as it will with `now`: the strokes that came
 * since, or the hills and valleys taken back since, turned over. Nothing where the two cannot be told apart so simply:
 * a levelled or smoothed place taken back waits for the ground itself.
 */
export function strokesBetween(had: readonly SculptStamp[], now: readonly SculptStamp[]): SculptStamp[] {
  if (begins(now, had)) return now.slice(had.length)
  if (!begins(had, now)) return []
  const gone = had.slice(now.length)
  if (!gone.every(s => s.t === SCULPT.raise || s.t === SCULPT.carve)) return []
  return gone.map(s => ({ ...s, t: s.t === SCULPT.raise ? SCULPT.carve : SCULPT.raise }))
}

export class StrokeSketch {
  /** The heights as drawn. */
  readonly heights: Float32Array
  /** The ground as drawn, for whoever points at it. */
  readonly sampler: HeightSampler
  /** As the brushes alone would have it, before what stands here holds its ground. */
  private readonly free: TerrainData
  private stamps: readonly SculptStamp[] = []
  private noted: Float32Array | null = null

  constructor(private readonly ground: TerrainData) {
    this.heights = ground.heights.slice()
    this.free = { ...ground, heights: ground.heights.slice() }
    this.sampler = new HeightSampler({ ...ground, heights: this.heights })
  }

  /** Where the drawing differs from the ground. */
  get boxes(): CellBox[] { return this.stamps.map(s => this.boxOf(s)) }

  /** Have exactly these strokes drawn. Returns the samples that may have moved since the last time. */
  draw(stamps: readonly SculptStamp[]): CellBox[] {
    const last = stamps.length - 1, held = stamps[last], was = this.stamps[last]
    // A hill growing under a held brush is added to, every frame.
    const grows = !!was && stamps.length === this.stamps.length && (held.t === SCULPT.raise || held.t === SCULPT.carve)
      && same({ ...held, a: was.a }, was) && begins(stamps, this.stamps.slice(0, last))
    const more = grows || begins(stamps, this.stamps), touched = more ? [] : this.boxes
    for (const box of touched) this.each(box, i => { this.free.heights[i] = this.ground.heights[i] })
    const fresh = grows ? [{ ...held, a: held.a - was.a }] : more ? stamps.slice(this.stamps.length) : stamps
    for (const s of fresh) {
      applyStamp(this.free, s, this.ground.heights, () => this.noted ??= new Float32Array(this.heights.length))
      if (s.t !== SCULPT.pond) touched.push(this.boxOf(s))
    }
    this.stamps = stamps
    const standing = structureHold(this.ground), river = riverHold(this.ground)
    for (const box of touched) this.each(box, i => {
      const was = this.ground.heights[i], hold = Math.max(standing ? standing[i] : 0, river ? river[i] : 0)
      this.heights[i] = was + (this.free.heights[i] - was) * (1 - hold)
    })
    return touched
  }

  private boxOf(s: SculptStamp): CellBox {
    const { x0, x1, z0, z1 } = stampReach(this.ground, s)
    return { x0, z0, w: x1 - x0 + 1, h: z1 - z0 + 1 }
  }

  /** Every sample of a box, and the image of the first row and column at the tile's far edge. */
  private each({ x0, z0, w, h }: CellBox, visit: (i: number) => void): void {
    const n = this.ground.resolution, m = n - 1
    for (let z = z0; z < z0 + h; z++) {
      const iz = ((z % m) + m) % m
      for (let x = x0; x < x0 + w; x++) {
        const ix = ((x % m) + m) % m
        visit(iz * n + ix)
        // The image is worked out from its own ground, which is the first row's and column's.
        if (ix === 0) this.image(iz * n, iz * n + m, visit)
        if (iz === 0) this.image(ix, m * n + ix, visit)
        if (ix === 0 && iz === 0) this.image(0, m * n + m, visit)
      }
    }
  }

  private image(from: number, to: number, visit: (i: number) => void): void {
    this.free.heights[to] = this.free.heights[from]
    visit(to)
  }
}
