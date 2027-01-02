/**
 * The bay where one of the Tropic's spinner dolphins rests by day (#2050), and the water it can travel from there.
 *
 * Spinners rest in shallow, sandy bays near the shore. So one of the seven lives by the beach where people arrive, on a
 * slow ring over the sand, and comes up to breathe there. It is the one that goes along with Rey (`dolphinCompany.ts`).
 *
 * Everything here comes from the world as it was made, the same for everybody.
 */
import { wrapCoord } from '../../../../shared/wrap'
import type { SliceStep } from '../../../core/sliced'
import type { PodMember, PodPlan, SwimPath, SwimSea } from '../swim/plan'
import { emptyPod, type PodOptions } from '../swim/plan'

/** The bays looked for, the best first: a ring of `ring` metres of clear water, its depth, and how far from the arrival. */
export const BAYS = [
  { ring: 14, least: 4, most: 9, far: 160 },
  { ring: 10, least: 3.5, most: 9, far: 160 },
  { ring: 14, least: 4, most: 16, far: 200 },
  { ring: 8, least: 3, most: 16, far: 240 },
  { ring: 10, least: 3.5, most: 30, far: 480 },
  { ring: 7, least: 2.6, most: 60, far: 900 },
] as const

export interface DolphinBay {
  x: number
  z: number
  /** Clear water round the middle, metres, and the least depth of it. */
  ring: number
  depth: number
  /** Which of `BAYS` it was, and how far from the arrival. */
  choice: number
  from: number
  /** Its own slow round, a pod of one. */
  round: PodPlan
}

/** Slow and near the surface. It breathes often and stays up for it, so its back and fin show from the beach. */
export const DOLPHIN_REST: PodOptions = {
  stream: 2, members: 1, minDepth: 2.6, cruise: 1.5, mill: 1.5, stops: 1,
  breathEvery: 13, breathFor: 4.5, cruiseDepth: 1.3, leaps: 0, spyHops: 0,
}

const RIM = 16
/** Whether the friend can be there at all: enough water, and nothing built or grown in the way. */
export type Open = (x: number, z: number) => boolean

function ringRound(sea: SwimSea, x: number, z: number, radius: number, member?: PodMember): PodPlan {
  const n = 24, xz = new Float64Array(n * 2), at = new Float64Array(n + 1)
  const side = 2 * radius * Math.sin(Math.PI / n) / DOLPHIN_REST.cruise
  for (let i = 0; i < n; i++) {
    const a = i * 2 * Math.PI / n
    xz[i * 2] = x + radius * Math.cos(a); xz[i * 2 + 1] = z + radius * Math.sin(a)
    at[i + 1] = (i + 1) * side
  }
  const path: SwimPath = { xz, at, period: at[n], shiftX: 0, shiftZ: 0 }
  const one: PodMember = { scale: 1, group: 0, sway: .3, swayRate: .05, beat: 1.1, seed: sea.seed, ...member, right: 0, back: 0, down: 0, breathLag: 0 }
  return { ...emptyPod(sea, DOLPHIN_REST), path, milling: new Uint8Array(n + 1), resting: new Uint8Array(n + 1), members: [one], stops: [{ x, z }] }
}

/** The bay nearest to where people arrive. None only where the sea has no such water within `BAYS`' last reach. */
export function* dolphinBaySteps(sea: SwimSea, from: { x: number; z: number }, open: Open, member?: PodMember,
  free: (x: number, z: number, radius: number) => boolean = () => true): Generator<SliceStep, DolphinBay | undefined> {
  const step = 4
  for (let choice = 0; choice < BAYS.length; choice++) {
    const { ring, least, most, far } = BAYS[choice]
    // Ring by ring outwards: the first place that fits is the nearest, to a step.
    for (let r = ring; r <= far; r += step) {
      const n = Math.ceil(2 * Math.PI * r / step)
      let best: { x: number; z: number; depth: number } | undefined
      for (let k = 0; k < n; k++) {
        const a = k * 2 * Math.PI / n, x = from.x + r * Math.cos(a), z = from.z + r * Math.sin(a), here = sea.oceanDepthAt(x, z)
        if (!(here >= least && here <= most)) continue
        let depth = here
        for (let q = ring; q > 0 && depth >= least; q -= 3.5) for (let i = 0; i < RIM; i++) {
          const b = i * 2 * Math.PI / RIM, px = x + q * Math.cos(b), pz = z + q * Math.sin(b), d = sea.oceanDepthAt(px, pz)
          if (!(d >= least) || !open(px, pz)) { depth = 0; break }
          depth = Math.min(depth, d)
        }
        if (depth >= least && (!best || depth > best.depth)) best = { x, z, depth }
      }
      if (best && free(best.x, best.z, ring)) {
        return { ...best, x: wrapCoord(best.x, sea.size), z: wrapCoord(best.z, sea.size), ring, choice, from: r,
          round: ringRound(sea, wrapCoord(best.x, sea.size), wrapCoord(best.z, sea.size), Math.min(9, ring * .6), member) }
      }
      if (r % 16 < step) yield
    }
    yield
  }
}

/** Metres across one square of the chart, and squares from the bay to its edge. */
const CELL = 5, HALF = 66
const N = HALF * 2 + 1, FAR = 1e6
const AROUND = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]] as const

/**
 * The water round the bay as the friend needs to know it: how much room there is to the nearest shore or wall, the way
 * home from every place with its length, and the nearest swimmable place from the beach. A third of a kilometre each way.
 */
export class BayChart {
  /** Metres from the bay by water, `FAR` where it cannot swim. Detours through narrow water count for more. */
  private readonly home = new Float32Array(N * N).fill(FAR)
  private readonly room = new Float32Array(N * N)
  /** The square next on the way home. Ashore: the nearest square with water. */
  private readonly next = new Int32Array(N * N).fill(-1)

  private constructor(readonly bay: { x: number; z: number }, readonly size: number) {}

  /** `open` is asked at a square's middle and some way to its corners. */
  static *steps(bay: { x: number; z: number }, size: number, open: Open): Generator<SliceStep, BayChart> {
    const chart = new BayChart(bay, size), { home, room, next } = chart
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const x = bay.x + (i - HALF) * CELL, z = bay.z + (j - HALF) * CELL, edge = !i || !j || i === N - 1 || j === N - 1, h = CELL / 3
        room[j * N + i] = !edge && open(x, z) && open(x + h, z + h) && open(x - h, z - h) && open(x + h, z - h) && open(x - h, z + h) ? FAR : 0
      }
      if (j % 4 === 3) yield
    }
    // How far to the nearest square that is closed: once down and once up.
    const sweep = (from: number, to: number, by: number) => {
      for (let c = from; c !== to; c += by) if (room[c]) for (const [di, dj, d] of AROUND) {
        const o = c + dj * N + di
        if (room[o] + d * CELL < room[c]) room[c] = room[o] + d * CELL
      }
    }
    sweep(0, N * N, 1); sweep(N * N - 1, -1, -1)
    yield
    // Out from the bay, the nearest square first. Water close to a shore counts for more, so the way home keeps off it.
    const middle = HALF * N + HALF, queue: number[][] = [[middle]]
    if (!room[middle]) return chart
    home[middle] = 0
    for (let ring = 0; ring < queue.length; ring++) {
      for (const c of queue[ring] ?? []) {
        if (Math.floor(home[c] / CELL) !== ring) continue
        for (const [di, dj, d] of AROUND) {
          const o = c + dj * N + di
          if (!room[o] || di && dj && !(room[c + di] && room[c + dj * N])) continue
          const way = home[c] + d * CELL * (room[o] < 12 ? 1.5 : 1)
          if (way >= home[o] - 1e-4) continue
          home[o] = way; next[o] = c
          ;(queue[Math.floor(way / CELL)] ??= []).push(o)
        }
      }
      if (ring % 12 === 11) yield
    }
    // From the shore, and from water it cannot reach: the nearest square it can.
    let edge: number[] = []
    for (let c = 0; c < N * N; c++) if (home[c] < FAR) edge.push(c)
    const given = new Int32Array(N * N).fill(-1)
    for (const c of edge) given[c] = c
    for (let out = 0; out < 24 && edge.length; out++) {
      const more: number[] = []
      for (const c of edge) for (const [di, dj] of AROUND) {
        const i = c % N + di, j = Math.floor(c / N) + dj, o = j * N + i
        if (i < 0 || j < 0 || i >= N || j >= N || given[o] >= 0) continue
        given[o] = given[c]; next[o] = given[c]; more.push(o)
      }
      edge = more
    }
    return chart
  }

  private square(x: number, z: number): number {
    const i = Math.round(wrapCoord(x - this.bay.x, this.size) / CELL) + HALF, j = Math.round(wrapCoord(z - this.bay.z, this.size) / CELL) + HALF
    return i < 0 || j < 0 || i >= N || j >= N ? -1 : j * N + i
  }

  open(x: number, z: number): boolean { const c = this.square(x, z); return c >= 0 && this.home[c] < FAR }

  /** Metres home by water, a little more than the straight swim; Infinity where there is no way. */
  way(x: number, z: number): number { const c = this.square(x, z), d = c < 0 ? FAR : this.home[c]; return d < FAR ? d : Infinity }

  /** A place some squares on along the way home, in the copy of the world nearest to (x, z). */
  homeward(x: number, z: number, out: { x: number; z: number }): void {
    let c = this.square(x, z)
    for (let k = 0; k < 3 && c >= 0 && this.next[c] >= 0; k++) c = this.next[c]
    this.place(c, x, z, out)
  }

  /** The swimmable place nearest to a place ashore, or false where there is none near. */
  nearest(x: number, z: number, out: { x: number; z: number }): boolean {
    const c = this.square(x, z), to = c < 0 ? -1 : this.home[c] < FAR ? c : this.next[c]
    if (to < 0) return false
    if (to === c) { out.x = x; out.z = z } else this.place(to, x, z, out)
    return true
  }

  private place(c: number, x: number, z: number, out: { x: number; z: number }): void {
    const px = this.bay.x + (c % N - HALF) * CELL, pz = this.bay.z + (Math.floor(c / N) - HALF) * CELL
    out.x = x + wrapCoord(px - x, this.size); out.z = z + wrapCoord(pz - z, this.size)
  }

  /** Room to the nearest shore or wall, metres, smooth from square to square, and the way it grows. */
  clearance(x: number, z: number, out: { room: number; gx: number; gz: number }): void {
    const u = wrapCoord(x - this.bay.x, this.size) / CELL + HALF, v = wrapCoord(z - this.bay.z, this.size) / CELL + HALF
    const i = Math.floor(u), j = Math.floor(v)
    out.room = out.gx = out.gz = 0
    if (i < 0 || j < 0 || i >= N - 1 || j >= N - 1) return
    const c = j * N + i, fu = u - i, fv = v - j, a = this.room[c], b = this.room[c + 1], d = this.room[c + N], e = this.room[c + N + 1]
    out.room = (a + (b - a) * fu) * (1 - fv) + (d + (e - d) * fu) * fv
    out.gx = ((b - a) * (1 - fv) + (e - d) * fv) / CELL
    out.gz = ((d - a) * (1 - fu) + (e - b) * fu) / CELL
  }
}
