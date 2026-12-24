/**
 * A base that does something (#542): race gates placed in build mode make a timed course.
 *
 * The owner chose this on 23 December 2026: "Bases that do something. Race gates, jump kickers
 * and landing ramps as build pieces. A base becomes a course."
 *
 * The gates are run in the order they were placed. Driving through the first starts the clock,
 * each next gate in order counts, the last one stops it. Driving through the first again starts
 * over. Nothing here moves or stops a vehicle: a missed gate is just a gate still to take.
 */
import type { BuildPiece } from './playerBase'
import { buildTileSize, tileDelta } from './tile'

/** The piece kind that is a gate, and the opening it times, m. */
export const GATE_KIND = 'gate'
export const GATE_HALF_SPAN = 7
const GATE_HEIGHT = 14

export interface Gate { readonly x: number; readonly y: number; readonly z: number; readonly r: number; readonly half: number }

/** The course of a world's pieces: its gates in the order they were placed, which is the order they are held in. */
export function gatesOf(pieces: readonly BuildPiece[]): Gate[] {
  return pieces.filter(p => p.k === GATE_KIND)
    .map(p => ({ x: p.x, y: p.y, z: p.z, r: p.r, half: GATE_HALF_SPAN * p.s }))
}

/**
 * True when the step from a to b passes through the gate's opening, in either direction.
 * A gate spans its local x and is driven through along its local z; with the base system's turn,
 * world = [x cos + z sin, -x sin + z cos], so the way through is (sin, cos).
 */
export function passes(gate: Gate, ax: number, ay: number, az: number, bx: number, by: number, bz: number, size = buildTileSize()): boolean {
  const c = Math.cos(gate.r), s = Math.sin(gate.r)
  // Across the world's edge by the shortest way round: a gate saved just past it is the same gate (#542).
  const axr = tileDelta(ax, gate.x, size), azr = tileDelta(az, gate.z, size)
  const bxr = axr + tileDelta(bx, ax, size), bzr = azr + tileDelta(bz, az, size)
  const da = axr * s + azr * c
  const db = bxr * s + bzr * c
  // A step along the gate's own plane crosses nothing; rounding must not make it a crossing.
  if (Math.abs(da - db) < 1e-6 || (da > 0) === (db > 0)) return false
  const t = da / (da - db)
  const x = axr + (bxr - axr) * t, y = ay + (by - ay) * t, z = azr + (bzr - azr) * t
  const side = x * c - z * s
  return Math.abs(side) <= gate.half && y >= gate.y - 2 && y <= gate.y + GATE_HEIGHT
}

export type CourseEvent =
  | { readonly kind: 'start'; readonly total: number }
  | { readonly kind: 'gate'; readonly taken: number; readonly total: number; readonly seconds: number }
  | { readonly kind: 'finish'; readonly seconds: number; readonly best: number; readonly record: boolean }

/** One player's run of a course. Feed it the vehicle's position every frame. */
export class CourseRun {
  private next = 0
  private started = 0
  private last: { x: number; y: number; z: number } | null = null
  best = Infinity

  get running(): boolean { return this.next > 0 }
  /** Gates taken so far in this run. */
  get taken(): number { return this.next }
  seconds(now: number): number { return this.running ? (now - this.started) / 1000 : 0 }

  reset(): void { this.next = 0; this.last = null }

  /** `now` is in milliseconds and must not run while the game is paused. */
  step(gates: readonly Gate[], x: number, y: number, z: number, now: number): CourseEvent | null {
    const last = this.last
    this.last = { x, y, z }
    if (gates.length < 2) { this.next = 0; return null }
    if (this.next > gates.length) this.next = 0
    // A jump (a new world, a teleport) is not a drive through anything; crossing the world's edge is.
    const size = buildTileSize()
    if (!last || Math.hypot(tileDelta(x, last.x, size), tileDelta(z, last.z, size)) > 60) return null
    const through = (i: number): boolean => passes(gates[i], last.x, last.y, last.z, x, y, z, size)
    if (this.next > 0 && this.next < gates.length && through(this.next)) {
      this.next++
      const seconds = (now - this.started) / 1000
      if (this.next < gates.length) return { kind: 'gate', taken: this.next, total: gates.length, seconds }
      this.next = 0
      const record = seconds < this.best
      if (record) this.best = seconds
      return { kind: 'finish', seconds, best: this.best, record }
    }
    if (through(0)) {
      this.next = 1
      this.started = now
      return { kind: 'start', total: gates.length }
    }
    return null
  }
}

/** 71.26 -> "1:11.3". */
export function courseTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return ''
  const tenths = Math.round(seconds * 10)
  const m = Math.floor(tenths / 600), s = (tenths % 600) / 10
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`
}
