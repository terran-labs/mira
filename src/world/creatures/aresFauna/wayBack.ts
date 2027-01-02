/**
 * The ground the scout can roll on with Rey (#2050): every place within reach of its dune from where it can get back
 * there, and which steps lead from one to the next. Worked out once, in slices, when the world is made. Mars is full of
 * scarps and stones, and a line with a few steps aside seldom gets through two hundred metres of it.
 *
 * It hangs on nothing but the world as it was made, so every client has the same and finds the same ways on it.
 */
import type { SliceStep } from '../../../core/sliced'
import type { Spot, TrailWorld } from './trail'

const CELL = 5
/** As steep as it rolls from one place to the next, and the free ground it wants there. A little stricter than the way itself. */
const STEEP = .4, ROOM = .9, DRY = .25
const { abs, ceil, floor, hypot, max, min, round } = Math
/** The eight steps from a place, and the one that leads back. */
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1], BACK = [1, 0, 3, 2, 7, 6, 5, 4]
const LONG = DX.map((dx, k) => CELL * hypot(dx, DZ[k]))

export class WayBack {
  private readonly n: number
  private readonly half: number
  /** Which of the eight steps are good from each place, a bit for each, and whether it has a way home at all. */
  private readonly steps: Uint8Array
  private readonly reached: Uint8Array
  /** The share of the ground within reach that it can get to, 0 to 1. */
  share = 0
  // One search at a time: how far each place is from its start, where it was come from, and in which search that was.
  private readonly far: Float32Array
  private readonly from: Int32Array
  private readonly asked: Int32Array
  private asks = 0
  constructor(private readonly world: TrailWorld, private readonly home: Spot, reach: number) {
    this.half = ceil(reach / CELL)
    this.n = 2 * this.half + 1
    const all = this.n * this.n
    this.steps = new Uint8Array(all); this.reached = new Uint8Array(all)
    this.far = new Float32Array(all); this.from = new Int32Array(all); this.asked = new Int32Array(all)
  }

  private x(i: number) { return this.home.x + (i % this.n - this.half) * CELL }
  private z(i: number) { return this.home.z + (floor(i / this.n) - this.half) * CELL }

  *fill(): Generator<SliceStep, void> {
    const { n, half, steps, reached, world } = this, all = n * n, ground = new Float32Array(all).fill(NaN), tried = new Uint8Array(all)
    /** The height of a place it can stand on, else -Infinity. */
    const height = (i: number) => {
      if (!Number.isNaN(ground[i])) return ground[i]
      const x = this.x(i), z = this.z(i), y = world.ground(x, z)
      return ground[i] = y > world.liquid(x, z) + DRY && world.clear(x, z, ROOM) ? y : -Infinity
    }
    // From the nearest free place to the middle.
    let root = -1
    for (let r = 0; r <= 3 && root < 0; r++) for (let b = -r; b <= r && root < 0; b++) for (let a = -r; a <= r; a++) {
      const i = (half + b) * n + half + a
      if (max(abs(a), abs(b)) === r && height(i) > -Infinity) { root = i; break }
    }
    if (root < 0) return
    const list = [root]
    reached[root] = 1
    for (let at = 0; at < list.length; at++) {
      if (at % 150 === 149) yield
      const i = list[at], cx = i % n, cz = floor(i / n)
      for (let k = 0; k < 8; k++) {
        const ax = cx + DX[k], az = cz + DZ[k], j = az * n + ax
        if (tried[i] & 1 << k || ax < 0 || az < 0 || ax >= n || az >= n) continue
        tried[i] |= 1 << k; tried[j] |= 1 << BACK[k]
        if (!(height(j) > -Infinity) || !this.straight(this.x(i), this.z(i), this.x(j), this.z(j))) continue
        steps[i] |= 1 << k; steps[j] |= 1 << BACK[k]
        if (!reached[j]) { reached[j] = 1; list.push(j) }
      }
    }
    this.share = list.length / all
  }

  /** The nearest place with a way home. */
  private near(p: Spot): number {
    const { n, half, reached, home } = this, cx = round((p.x - home.x) / CELL) + half, cz = round((p.z - home.z) / CELL) + half
    let best = -1, least = Infinity
    for (let az = max(0, cz - 2); az <= min(n - 1, cz + 2); az++) for (let ax = max(0, cx - 2); ax <= min(n - 1, cx + 2); ax++) {
      const i = az * n + ax
      if (!reached[i]) continue
      const d = hypot(this.x(i) - p.x, this.z(i) - p.z)
      if (d < least) { least = d; best = i }
    }
    return best
  }

  /** Whether it gets home from right there. */
  reaches(p: Spot): boolean {
    const i = this.near(p)
    return i >= 0 && this.straight(p.x, p.z, this.x(i), this.z(i))
  }

  /** Places to pass on the shortest way from one place to another, as few as will do. Undefined where there is none. */
  between(from: Spot, to: Spot): Spot[] | undefined {
    const a = this.near(from), b = this.near(to)
    if (a < 0 || b < 0) return
    const { n, steps, far, from: came, asked } = this, ask = ++this.asks, bx = b % n, bz = floor(b / n)
    // The places still to look at, the most promising first. A place that got a shorter way since is in here twice.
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
    const left = (i: number) => { const dx = abs(i % n - bx), dz = abs(floor(i / n) - bz); return CELL * (max(dx, dz) + (Math.SQRT2 - 1) * min(dx, dz)) }
    asked[a] = ask; far[a] = 0; came[a] = a
    push(left(a), a)
    for (;;) {
      if (!heap.length) return
      const key = keys[0], i = pop()
      if (i === b) break
      if (key > far[i] + left(i) + .01) continue
      const inX = i % n - came[i] % n, inZ = floor(i / n) - floor(came[i] / n)
      for (let k = 0; k < 8; k++) {
        // No hairpins: a ball needs room to come about.
        if (!(steps[i] & 1 << k) || DX[k] * inX + DZ[k] * inZ < 0) continue
        const j = i + DZ[k] * n + DX[k], d = far[i] + LONG[k]
        if (asked[j] === ask && far[j] <= d + .001) continue
        asked[j] = ask; far[j] = d; came[j] = i
        push(d + left(j), j)
      }
    }
    const cells = [b], places: Spot[] = []
    for (let i = b; i !== a;) cells.push(i = came[i])
    cells.reverse()
    let at = from
    for (let k = 0; k < cells.length;) {
      // The furthest of the next ones it gets to in a straight line.
      let on = min(cells.length - 1, k + 11)
      while (on > k && !this.straight(at.x, at.z, this.x(cells[on]), this.z(cells[on]))) on -= on - k > 3 ? 2 : 1
      places.push(at = { x: this.x(cells[on]), z: this.z(cells[on]) })
      k = on + 1
    }
    // The last one is beside where it goes.
    places.pop()
    return places
  }

  /** Whether a ball can roll straight from one place to another, looked at as closely as it rolls. */
  private straight(ax: number, az: number, bx: number, bz: number): boolean {
    const { world } = this, d = hypot(bx - ax, bz - az), steps = ceil(d / 1.25)
    let last = world.ground(ax, az)
    for (let k = 1; k <= steps; k++) {
      const x = ax + (bx - ax) * k / steps, z = az + (bz - az) * k / steps, y = world.ground(x, z)
      if (abs(y - last) > STEEP * d / steps || !(y > world.liquid(x, z) + DRY) || !world.clear(x, z, ROOM)) return false
      last = y
    }
    return true
  }
}
