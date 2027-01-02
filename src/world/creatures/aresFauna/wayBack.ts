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

/** As many places as the exact search looks at. */
const LOOKS = 6000

/** What a search writes down: how far each place is from its start, where it was come from, and in which search that was. */
interface Notes { far: Float32Array; from: Int32Array; asked: Int32Array; asks: number }
const notes = (places: number): Notes => ({ far: new Float32Array(places), from: new Int32Array(places), asked: new Int32Array(places), asks: 0 })

export class WayBack {
  private readonly n: number
  private readonly half: number
  /** Which of the eight steps are good from each place, a bit for each, and whether it has a way home at all. */
  private readonly steps: Uint8Array
  private readonly reached: Uint8Array
  /** In which of the eight directions it can come to each place from home, a bit for each. Backwards it gets home that way. */
  private readonly comes: Uint8Array
  /** The share of the ground within reach that it can get to, 0 to 1. */
  share = 0
  private readonly quick: Notes
  private exact?: Notes
  /** Between which places there is no way, as it is asked for the same ones many times in a row. */
  private readonly none = new Set<number>()
  private readonly tries: number[] = []
  /** Whether it gets to the last place `near` has found. */
  private gets = false
  constructor(private readonly world: TrailWorld, private readonly home: Spot, reach: number) {
    this.half = ceil(reach / CELL)
    this.n = 2 * this.half + 1
    const all = this.n * this.n
    this.steps = new Uint8Array(all); this.reached = new Uint8Array(all); this.comes = new Uint8Array(all)
    this.quick = notes(all)
  }

  private x(i: number) { return this.home.x + (i % this.n - this.half) * CELL }
  private z(i: number) { return this.home.z + (floor(i / this.n) - this.half) * CELL }

  *fill(): Generator<SliceStep, void> {
    const { n, half, steps, reached, comes, world } = this, all = n * n, ground = new Float32Array(all).fill(NaN), tried = new Uint8Array(all)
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
    // A ball comes about in a bend. Out of some pockets only a hairpin leads, and there it must never stop: it would
    // stand there until its time is up. So each place is come to again, in every direction that a bend allows.
    const bends: number[] = []
    const into = (i: number, k: number) => {
      const j = i + DZ[k] * n + DX[k]
      if (!(comes[j] & 1 << k)) { comes[j] |= 1 << k; bends.push(8 * j + k) }
    }
    for (let k = 0; k < 8; k++) if (steps[root] & 1 << k) into(root, k)
    for (let at = 0; at < bends.length; at++) {
      if (at % 4000 === 3999) yield
      const i = bends[at] >> 3, k = bends[at] & 7
      for (let on = 0; on < 8; on++) if (steps[i] & 1 << on && DX[k] * DX[on] + DZ[k] * DZ[on] >= 0) into(i, on)
    }
    let places = 0
    comes[root] = 255
    for (const i of list) if (comes[i]) places++; else reached[i] = 0
    this.share = places / all
  }

  /** The nearest place with a way home that it gets to from there, or just the nearest one. */
  private near(p: Spot): number {
    const { n, half, reached, home, tries } = this, cx = round((p.x - home.x) / CELL) + half, cz = round((p.z - home.z) / CELL) + half
    let first = -1
    tries.length = 0
    for (let az = max(0, cz - 2); az <= min(n - 1, cz + 2); az++) for (let ax = max(0, cx - 2); ax <= min(n - 1, cx + 2); ax++) if (reached[az * n + ax]) tries.push(az * n + ax)
    while (tries.length) {
      let k = 0
      for (let j = 1; j < tries.length; j++) if (this.off(p, tries[j]) < this.off(p, tries[k])) k = j
      const i = tries[k]
      tries[k] = tries[tries.length - 1]; tries.pop()
      if (this.goesOn(p, i) && this.straight(p.x, p.z, this.x(i), this.z(i))) { this.gets = true; return i }
      if (first < 0) first = i
    }
    this.gets = false
    return first
  }
  /** Whether it gets home from there without a hairpin, if it comes to there from `p`. */
  private goesOn(p: Spot, i: number) {
    const x = this.x(i) - p.x, z = this.z(i) - p.z
    if (hypot(x, z) < CELL / 2) return true
    for (let k = 0; k < 8; k++) if (this.comes[i] & 1 << k && x * DX[k] + z * DZ[k] <= .01) return true
    return false
  }
  private off(p: Spot, i: number) { return hypot(this.x(i) - p.x, this.z(i) - p.z) }

  /** Whether it gets home from right there. */
  reaches(p: Spot): boolean {
    return this.near(p) >= 0 && this.gets
  }

  /** Places to pass on the shortest way from one place to another, as few as will do. Undefined where there is none. */
  between(from: Spot, to: Spot): Spot[] | undefined {
    const a = this.near(from), b = this.near(to)
    if (a < 0 || b < 0) return
    // The shortest way into a narrow place may face the wrong way to go on from there. Then the longer ones count too.
    const pair = a * this.n * this.n + b
    if (this.none.has(pair)) return
    const cells = this.search(a, b, false) ?? this.search(a, b, true)
    if (!cells) {
      if (this.none.size > 400) this.none.clear()
      this.none.add(pair)
      return
    }
    const places: Spot[] = []
    let at = from
    for (let k = 0; k < cells.length;) {
      // The furthest of the next ones it gets to in a straight line.
      let on = min(cells.length - 1, k + 11)
      while (on > k && !this.straight(at.x, at.z, this.x(cells[on]), this.z(cells[on]))) on -= on - k > 3 ? 2 : 1
      places.push(at = { x: this.x(cells[on]), z: this.z(cells[on]) })
      k = on + 1
    }
    // The last one is beside where it goes. A corner it can do without may be one that no ball can take.
    places.pop()
    for (let k = places.length - 1; k >= 0; k--) {
      const before = places[k - 1] ?? from, after = places[k + 1] ?? to
      if (this.straight(before.x, before.z, after.x, after.z)) places.splice(k, 1)
    }
    return places
  }

  /** The places from `a` to `b`. `exact`: each counts once for every direction it is come to from, not once in all. */
  private search(a: number, b: number, exact: boolean): number[] | undefined {
    const { n, steps } = this, all = n * n, note = exact ? this.exact ??= notes(8 * all + 1) : this.quick
    const { far, from: came, asked } = note, ask = ++note.asks, bx = b % n, bz = floor(b / n), start = exact ? 8 * all : a
    const cell = (v: number) => exact ? v === start ? a : v >> 3 : v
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
    asked[start] = ask; far[start] = 0; came[start] = start
    push(left(a), start)
    let v = start
    for (let looked = 0; ; looked++) {
      // All of it would be a pause one can see on a phone, and a way that is there is found long before.
      if (!heap.length || (exact && looked > LOOKS)) return
      const key = keys[0]
      v = pop()
      const i = cell(v)
      if (i === b) break
      if (key > far[v] + left(i) + .01) continue
      const before = cell(came[v]), inX = i % n - before % n, inZ = floor(i / n) - floor(before / n)
      for (let k = 0; k < 8; k++) {
        // No hairpins: a ball needs room to come about.
        if (!(steps[i] & 1 << k) || DX[k] * inX + DZ[k] * inZ < 0) continue
        const j = i + DZ[k] * n + DX[k], w = exact ? 8 * j + k : j, d = far[v] + LONG[k]
        if (asked[w] === ask && far[w] <= d + .001) continue
        asked[w] = ask; far[w] = d; came[w] = v
        push(d + left(j), w)
      }
    }
    const cells = [b]
    while (v !== start) cells.push(cell(v = came[v]))
    return cells.reverse()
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
