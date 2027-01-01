/**
 * What a cave's mouth tells the land's paint about itself, at each corner of its meshes (#1842): how far the foot of the wall is,
 * how near the middle of the way in, and how steep the rock really stands. The lip's own normals are smoothed for its light, and a
 * photograph laid by them was drawn out into folds over every outward bend.
 *
 * All three ride in the length of `insetFrame`'s normal, which was always 1: the land's material has no room for one more vertex
 * buffer. A frame of length 1 or 0 carries no mark.
 */
import { float, floor, select, vec3 } from 'three/tsl'
import { centreline, floorAt, toLocal, type CavernPlacement } from './cavernShape'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** A mark is a whole number below this, and a frame's length is 1 + mark / SPAN: 256 steps of a float lie between two of them. */
const SPAN = 32768
/** The wall's foot counts from FAR metres off down to two metres up the wall, in steps of 1/8 m. */
const FAR = 5.9
/** The foot of a wall lies where the rock turns through this slope (the normal's y), no more than this many metres from the floor's own height. */
const FOOT_UP = 0.62, FOOT_NEAR = 1.4
/** Level rock further than this over the floor is the top of the wall, metres. Called floor, it drew a second foot of rubble along the brow. */
const FLOOR_NEAR = 0.8
/** The bare ground of the way in runs out onto the hill over this many metres, where the cave's piece of it reaches that far. */
const RUN_OUT = 5

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const ease = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }

/** `foot`: metres from a wall's foot, below zero up the wall. `way`: 0 to 1. `up`: the true normal's y, its sign dropped. */
export const mouthMark = (foot: number, way: number, up: number): number =>
  clamp(Math.round((FAR - foot) * 8), 0, 63) + 64 * Math.round(clamp(way, 0, 1) * 15) + 1024 * Math.round(clamp(Math.abs(up), 0, 1) * 31)

/** Write a mark into a frame's unit normal. */
export function setMark(frame: Float32Array, i: number, mark: number): void {
  for (let k = 0; k < 3; k++) frame[i * 4 + k] *= 1 + mark / SPAN
}

/** The mark of a frame, in the vertex stage: (metres from the wall's foot, how near the middle of the way in, the true normal's y without its sign). */
export const readMark = (frame: N): N => {
  const long = frame.xyz.length().toVar(), mark = long.sub(1).mul(SPAN).add(0.5).floor().max(0).toVar()
  const way = floor(mark.mul(1 / 64)).toVar(), up = floor(mark.mul(1 / 1024)).toVar()
  return select(mark.greaterThan(0), vec3(float(FAR).sub(mark.sub(way.mul(64)).mul(1 / 8)), way.sub(up.mul(16)).mul(1 / 15), up.mul(1 / 31)),
    vec3(FAR, 0, frame.y.abs().div(long.max(1e-3))))
}

/** Where the way into a cave meets its hill: its two ends along the tunnel (`back` is Infinity where the cave has one mouth), and how far bare ground runs out from each. */
export interface MouthWay { readonly front: number; readonly back: number; readonly out: number; readonly outBack: number }

/** How near (s, t) lies to the middle of the way in, 0 to 1. */
export function wayAt(c: CavernPlacement, way: MouthWay, s: number, t: number): number {
  const half = c.tunnelHalf * 1.25
  return (1 - ease(0.28, 0.86, Math.abs(t - centreline(c, s)) / half))
    * ease(way.front - way.out, way.front - 0.4, s) * (way.back === Infinity ? 1 : 1 - ease(way.back + 0.4, way.back + way.outBack, s))
}

/** The corners of a mouth's rock, `positions` and `normals` metres from (wx, 0, wz), all of them in one list; the triangles of the lip and of the stone; and how far each corner still wears the hill's paint. */
export interface MouthRock { positions: Float32Array; normals: Float32Array; lip: readonly number[]; stone: readonly number[]; painted: Float32Array }

/**
 * A mark for every corner of the lip and of the stone beside it, and the way in. `hill` is the cave's own piece of its hill: the
 * bare ground ends inside that, because nothing beyond it knows of the mouth.
 */
export function* mouthMarks(c: CavernPlacement, rock: MouthRock, hill: Float32Array, wx: number, wz: number): Generator<void, { marks: Float32Array; way: MouthWay }> {
  const { positions: p, normals: n, lip, stone, painted } = rock, count = p.length / 3
  const near = new Uint8Array(count), true_ = new Float32Array(count * 3), marks = new Float32Array(count)
  for (const v of lip) near[v] = 1
  for (let v = 0; v < count; v++) if (painted[v] > 0) near[v] = 1
  yield
  const local = { s: 0, t: 0 }, feet: number[] = []
  const overFloor = (v: number): number => p[v * 3 + 1] - floorAt(c, toLocal(c, p[v * 3] + wx, p[v * 3 + 2] + wz, local).s)
  for (const list of [lip, stone]) {
    for (let k = 0; k < list.length; k += 3) {
      if (k % 24_000 === 0) yield
      const a = list[k] * 3, b = list[k + 1] * 3, d = list[k + 2] * 3
      if (!near[list[k]] && !near[list[k + 1]] && !near[list[k + 2]]) continue
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2]
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      for (const i of [a, b, d]) { true_[i] += nx; true_[i + 1] += ny; true_[i + 2] += nz }
      for (const [i, j] of [[a, b], [b, d], [d, a]]) {
        const hi = n[i + 1], lo = n[j + 1]
        if (hi > FOOT_UP === lo > FOOT_UP) continue
        const t = (FOOT_UP - hi) / (lo - hi)
        if (Math.abs(overFloor(i / 3)) > FOOT_NEAR || Math.abs(overFloor(j / 3)) > FOOT_NEAR) continue
        feet.push(p[i] + (p[j] - p[i]) * t, p[i + 1] + (p[j + 1] - p[i + 1]) * t, p[i + 2] + (p[j + 2] - p[i + 2]) * t)
      }
    }
  }
  yield
  const half = c.tunnelHalf * 1.25
  let front = Infinity, back = -Infinity, hillFront = Infinity, hillBack = -Infinity
  for (const v of lip) {
    if (n[v * 3 + 1] < 0.6 || Math.abs(overFloor(v)) > 1.5 || Math.abs(local.t - centreline(c, local.s)) > 0.4 * half) continue
    front = Math.min(front, local.s); back = Math.max(back, local.s)
  }
  if (front === Infinity) { front = c.portal; back = Infinity } else if (!c.through) back = Infinity
  for (let i = 0; i < hill.length; i += 3) {
    toLocal(c, hill[i] + wx, hill[i + 2] + wz, local)
    if (Math.abs(local.t - centreline(c, local.s)) > half) continue
    hillFront = Math.min(hillFront, local.s); hillBack = Math.max(hillBack, local.s)
  }
  const out = (reach: number) => clamp(reach - 1, 0.5, RUN_OUT)
  const way: MouthWay = { front, back, out: out(front - hillFront), outBack: back === Infinity ? RUN_OUT : out(hillBack - back) }
  yield
  for (let v = 0, done = 0; v < count; v++) {
    if (!near[v]) continue
    if (++done % 400 === 0) yield
    const i = v * 3, high = overFloor(v), floorUp = n[i + 1] > FOOT_UP && high < FLOOR_NEAR
    let d2 = Infinity
    if (Math.abs(high) < 3) for (let k = 0; k < feet.length; k += 3) d2 = Math.min(d2, (p[i] - feet[k]) ** 2 + (p[i + 1] - feet[k + 1]) ** 2 + (p[i + 2] - feet[k + 2]) ** 2)
    const l = Math.hypot(true_[i], true_[i + 1], true_[i + 2])
    toLocal(c, p[i] + wx, p[i + 2] + wz, local)
    marks[v] = mouthMark(floorUp ? Math.sqrt(d2) : -Math.sqrt(d2), wayAt(c, way, local.s, local.t), l > 1e-9 ? true_[i + 1] / l : n[i + 1])
  }
  return { marks, way }
}

/** The way in goes on over the cave's piece of its hill. */
export function* markHill(c: CavernPlacement, way: MouthWay, positions: Float32Array, frame: Float32Array, wx: number, wz: number): Generator<void> {
  const local = { s: 0, t: 0 }
  for (let i = 0; i * 3 < positions.length; i++) {
    if (i % 4000 === 0) yield
    toLocal(c, positions[i * 3] + wx, positions[i * 3 + 2] + wz, local)
    setMark(frame, i, mouthMark(FAR, wayAt(c, way, local.s, local.t), frame[i * 4 + 1]))
  }
}
