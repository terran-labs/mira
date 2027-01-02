/**
 * The ways home of the scout (#2050): every place within reach of its dune it can roll to, and from each the next one on
 * the shortest way back. Worked out once, in slices, when the world is made. Mars is full of scarps and stones, and a
 * line with a few steps aside seldom gets through two hundred metres of it.
 *
 * It hangs on nothing but the world as it was made, so every client has the same.
 */
import type { SliceStep } from '../../../core/sliced'
import type { Spot, TrailWorld } from './trail'

const CELL = 5
/** As steep as it rolls from one place to the next, and the free ground it wants there. A little stricter than the way itself. */
const STEEP = .4, ROOM = .9, DRY = .25
const { abs, ceil, hypot, max, min, round } = Math
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1]

export class WayBack {
  private readonly n: number
  private readonly half: number
  /** The next place on the way home, as an index. -1 where there is no way. */
  private readonly next: Int32Array
  private readonly far: Float32Array
  /** The share of the ground within reach that it can get to, 0 to 1. */
  share = 0
  constructor(private readonly world: TrailWorld, private readonly home: Spot, reach: number) {
    this.half = ceil(reach / CELL)
    this.n = 2 * this.half + 1
    this.next = new Int32Array(this.n * this.n).fill(-1)
    this.far = new Float32Array(this.n * this.n).fill(Infinity)
  }

  private x(i: number) { return this.home.x + (i % this.n - this.half) * CELL }
  private z(i: number) { return this.home.z + (Math.floor(i / this.n) - this.half) * CELL }

  /** Shortest ways first, out from home. */
  *fill(): Generator<SliceStep, void> {
    const { n, half, next, far, world } = this, all = n * n, ground = new Float32Array(all).fill(NaN), done = new Uint8Array(all)
    /** The height of a place it can stand on, else -Infinity. */
    const height = (i: number) => {
      if (!Number.isNaN(ground[i])) return ground[i]
      const x = this.x(i), z = this.z(i), y = world.ground(x, z)
      return ground[i] = y > world.liquid(x, z) + DRY && world.clear(x, z, ROOM) ? y : -Infinity
    }
    // A heap of places by how far they are. An older entry of a place that has a shorter way since is passed over.
    const heap: number[] = [], keys: number[] = []
    const push = (key: number, i: number) => {
      let k = heap.length
      heap.push(i); keys.push(key)
      while (k > 0) { const up = (k - 1) >> 1; if (keys[up] <= key) break; heap[k] = heap[up]; keys[k] = keys[up]; k = up }
      heap[k] = i; keys[k] = key
    }
    const pop = () => {
      const top = heap[0], i = heap.pop()!, key = keys.pop()!, size = heap.length
      if (size) {
        let k = 0
        for (;;) {
          let c = 2 * k + 1
          if (c >= size) break
          if (c + 1 < size && keys[c + 1] < keys[c]) c++
          if (keys[c] >= key) break
          heap[k] = heap[c]; keys[k] = keys[c]; k = c
        }
        heap[k] = i; keys[k] = key
      }
      return top
    }
    // From the nearest free place to the middle.
    let root = -1
    for (let r = 0; r <= 3 && root < 0; r++) for (let b = -r; b <= r && root < 0; b++) for (let a = -r; a <= r; a++) {
      const i = (half + b) * n + half + a
      if (max(abs(a), abs(b)) === r && height(i) > -Infinity) { root = i; break }
    }
    if (root < 0) return
    far[root] = 0; next[root] = root
    push(0, root)
    let got = 0
    for (let pops = 1; heap.length; pops++) {
      if (pops % 150 === 0) yield
      const i = pop()
      if (done[i]) continue
      done[i] = 1; got++
      const cx = i % n, cz = Math.floor(i / n), y = height(i)
      for (let k = 0; k < 8; k++) {
        const ax = cx + DX[k], az = cz + DZ[k]
        if (ax < 0 || az < 0 || ax >= n || az >= n) continue
        const j = az * n + ax
        if (done[j]) continue
        const d = CELL * (k < 4 ? 1 : Math.SQRT2), to = far[i] + d
        if (to >= far[j] || !this.step(this.x(i), this.z(i), y, this.x(j), this.z(j), height(j), d)) continue
        far[j] = to; next[j] = i
        push(to, j)
      }
    }
    this.share = got / all
  }

  /** From one place to the next one: neither end and nothing between them is too steep or in the way. */
  private step(ax: number, az: number, ay: number, bx: number, bz: number, by: number, d: number) {
    if (!(by > -Infinity) || abs(by - ay) > STEEP * d) return false
    const { world } = this, x = (ax + bx) / 2, z = (az + bz) / 2, y = world.ground(x, z)
    return max(abs(y - ay), abs(by - y)) <= STEEP * d / 2 && world.clear(x, z, ROOM)
  }

  /** The nearest place with a way home. */
  private near(p: Spot): number {
    const { n, half, next, home } = this, cx = round((p.x - home.x) / CELL) + half, cz = round((p.z - home.z) / CELL) + half
    let best = -1, least = Infinity
    for (let az = max(0, cz - 2); az <= min(n - 1, cz + 2); az++) for (let ax = max(0, cx - 2); ax <= min(n - 1, cx + 2); ax++) {
      const i = az * n + ax
      if (next[i] < 0) continue
      const d = hypot(this.x(i) - p.x, this.z(i) - p.z)
      if (d < least) { least = d; best = i }
    }
    return best
  }

  /** Places to pass on the way from one place to another, as few as will do. Undefined where there is none. */
  between(from: Spot, to: Spot): Spot[] | undefined {
    const a = this.near(from), b = this.near(to)
    if (a < 0 || b < 0) return
    // Both ways home, as far as where they meet.
    const { next, far } = this, out = [a], back = [b]
    let i = a, j = b
    while (i !== j) {
      if (far[i] >= far[j] && next[i] !== i) out.push(i = next[i])
      else if (next[j] !== j) back.push(j = next[j])
      else return
    }
    back.pop()
    const cells = [...out, ...back.reverse()], places: Spot[] = []
    let at = from
    for (let k = 0; k < cells.length;) {
      // The furthest of the next ones it gets to in a straight line.
      let on = min(cells.length - 1, k + 11)
      while (on > k && !this.straight(at, { x: this.x(cells[on]), z: this.z(cells[on]) })) on -= on - k > 3 ? 2 : 1
      places.push(at = { x: this.x(cells[on]), z: this.z(cells[on]) })
      k = on + 1
    }
    // The last one is beside where it goes.
    places.pop()
    return places
  }

  private straight(a: Spot, b: Spot): boolean {
    const { world } = this, d = hypot(b.x - a.x, b.z - a.z), steps = ceil(d / 1.5)
    let last = world.ground(a.x, a.z)
    for (let k = 1; k <= steps; k++) {
      const x = a.x + (b.x - a.x) * k / steps, z = a.z + (b.z - a.z) * k / steps, y = world.ground(x, z)
      if (abs(y - last) > STEEP * d / steps || !(y > world.liquid(x, z) + DRY) || !world.clear(x, z, ROOM)) return false
      last = y
    }
    return true
  }
}
