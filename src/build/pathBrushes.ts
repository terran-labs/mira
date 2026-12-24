/**
 * The road and river brushes of build mode's Land tab (#542). The owner, 23 December 2026: build
 * mode should give players "paint brushes" to "have water flow around the terrain according to
 * gravity" and "set up paths for roads and rivers".
 *
 * A road is drawn: drag a line, or click point after point; each release lays what is drawn so far
 * and the next click carries the same road on, until the brush is chosen again. A river is only
 * started: the player clicks a source and gravity finds the course (playerPaths.ts traceCourse).
 * Both are kept per world (pathStore.ts) and are part of the world's generation, so the ground,
 * its colliders, roads, water and maps all follow them.
 */
import { hasMarsOceans, KIND_VOLCANIC, currentTerrainSettings } from '../world/terrain/settings'
import { freeSource } from '../world/terrain/heldGround'
import { HELD_WALL, MAX_RIVERS, MAX_ROAD_POINTS, MAX_ROADS, NO_PATHS, parsePaths, pathTuning, walkCourse, type PlayerPaths } from '../world/terrain/playerPaths'
import type { DeckSpec } from '../world/architecture/grammar'
import { pathsFor, savePaths } from './pathStore'

export type PathBrushKind = 'road' | 'river'

/** Spacing of the points a dragged road keeps, m. Bends closer than this are smoothed by the road itself. */
const DRAG_STEP = 14

export const PATH_BRUSHES: readonly { readonly path: PathBrushKind; readonly name: string; readonly blurb: string; readonly icon: string }[] = [
  { path: 'road', name: 'Lay a road', blurb: 'Drag a line, or click point after point. It is graded and paved like the roads already here, joins them, and stops at the shore.', icon: 'M7 21L10 3M17 21L14 3M12 5v2M12 11v2M12 17v2' },
  { path: 'river', name: 'Start a river', blurb: 'Click a source. The water runs downhill by itself to the sea, a lake, or a hollow where it pools.', icon: 'M12 2c2.5 3.5 4 5.6 4 7.5a4 4 0 0 1-8 0C8 7.6 9.5 5.5 12 2zM4 22c3 0 3-3 6-3s3 3 6 3 3-3 4-3' },
]

/** True when the world now generating has no rivers to give: a dry planet, or Mars with only seas. */
export function worldPoursNothing(): boolean {
  const s = currentTerrainSettings()
  return s.dry > 0 || hasMarsOceans(s)
}

/** The hint the dock shows under a path brush. */
export function pathHint(kind: PathBrushKind, paths: PlayerPaths, drawing: boolean, touch: boolean): { text: string; can: boolean } {
  if (kind === 'river') {
    if (worldPoursNothing()) return { text: 'This planet is dry. A river here would pour nothing.', can: false }
    if (paths.s.length >= MAX_RIVERS) return { text: 'This world has all the rivers it can hold. Undo or clear some.', can: false }
    const lava = currentTerrainSettings().kind === KIND_VOLCANIC ? ' On this world it runs as lava.' : ''
    return { text: `${touch ? 'Tap a source, then press Shape.' : 'Click a source on high ground.'} Gravity picks the course.${lava}`, can: true }
  }
  if (!drawing && paths.r.length >= MAX_ROADS) return { text: 'This world has all the roads it can hold. Undo or clear some.', can: false }
  if (drawing) return { text: `${touch ? 'Tap, then press Shape,' : 'Click'} to carry the road on. It stops at the water's edge. Choose the road brush again to start a new one.`, can: true }
  return { text: `${touch ? 'Tap where the road starts, then press Shape. Each tap after carries it on.' : 'Drag a line, or click point after point.'} A road stops at the water's edge.`, can: true }
}

/**
 * The paths of one world while it is being built on. BuildMode owns undo: it reads `paths` into its
 * history and hands a previous value back through `set`.
 */
export class PathEditor {
  paths: PlayerPaths = NO_PATHS
  /** Index of the road a click carries on, while one is being drawn. */
  private open = -1
  private last: { x: number; z: number } | null = null
  /** The first point of a road not yet laid: a road needs two. */
  private pending: number[] | null = null
  private key = ''
  /** False while the paths in hand are a room's and not the player's own save: changes are then not stored here. */
  store = true
  /** Told of every change made through `set`, so build mode can send it to the room. */
  onChange: ((paths: PlayerPaths) => void) | null = null

  load(key: string): void {
    this.key = key
    this.store = true
    this.paths = pathsFor(key)
    this.close()
  }

  /** Take up paths that are not this player's save (a room's build): shown and edited, never stored. */
  show(key: string, paths: PlayerPaths, store: boolean): void {
    this.key = key
    this.store = store
    this.paths = paths
    this.close()
  }

  /** Stop carrying the current road on; the next press starts a new one. */
  close(): void { this.open = -1; this.last = null; this.pending = null }

  get drawing(): boolean { return this.open >= 0 }
  get any(): boolean { return this.paths.r.length > 0 || this.paths.s.length > 0 }

  /** Replace the paths (undo, redo, clear). Returns true when they changed. */
  set(paths: PlayerPaths): boolean {
    if (paths === this.paths) return false
    if (this.store) { savePaths(this.key, paths); this.paths = pathsFor(this.key) }
    else this.paths = parsePaths(paths)
    this.onChange?.(this.paths)
    if (this.open >= this.paths.r.length) this.close()
    return true
  }

  /** A press of the brush at (x, z). Returns true when the paths changed and the ground should follow. */
  press(kind: PathBrushKind, x: number, z: number): boolean {
    if (kind === 'river') {
      if (worldPoursNothing() || this.paths.s.length >= MAX_RIVERS) return false
      return this.set({ v: 1, r: this.paths.r, s: [...this.paths.s, [x, z]] })
    }
    if (this.open < 0) {
      if (this.paths.r.length >= MAX_ROADS) return false
      // A road of one point is kept only in the editor until it has a second.
      this.open = this.paths.r.length
      this.last = { x, z }
      this.pending = [x, z]
      return false
    }
    return this.extend(x, z, 0)
  }

  /** The brush dragged to (x, z) while pressed. */
  drag(kind: PathBrushKind, x: number, z: number): boolean {
    if (kind !== 'road' || this.open < 0) return false
    return this.extend(x, z, DRAG_STEP)
  }


  private extend(x: number, z: number, step: number): boolean {
    if (this.last && Math.hypot(x - this.last.x, z - this.last.z) < Math.max(step, 4)) return false
    this.last = { x, z }
    if (this.pending) {
      const line = [...this.pending, x, z]
      this.pending = null
      return this.set({ v: 1, r: [...this.paths.r, line], s: this.paths.s })
    }
    const line = this.paths.r[this.open]
    if (!line || line.length >= MAX_ROAD_POINTS * 2) return false
    const roads = this.paths.r.slice()
    roads[this.open] = [...line, x, z]
    return this.set({ v: 1, r: roads, s: this.paths.s })
  }
}

/** Spacing of the ghost rings along a previewed course, m, and how far apart the cursor must move to trace again. */
const GHOST_SPACING = 16
const RETRACE = 4

/**
 * The course a river started at (x, z) would take, as small lit rings the build preview draws
 * (the same deck parts as the brush ring: no new material). Traced over the ground as it stands,
 * by the same walk the generation uses, so it is the course the click will give, give or take the
 * bed the river then cuts. Positions are relative to the source. `key` changes only when the
 * source moves a few metres (courseKey), so the course is traced and the preview rebuilt only then.
 */
export function courseKey(x: number, z: number): string {
  return `course|${Math.round(x / RETRACE)}|${Math.round(z / RETRACE)}`
}

export function coursePreview(
  x: number, z: number, ground: (x: number, z: number) => number, liquid: (x: number, z: number) => number,
  held: (x: number, z: number) => boolean = () => false,
): DeckSpec[] {
  const y0 = ground(x, z)
  const from = freeSource(held, x, z)
  if (!from) return []
  const course = walkCourse({
    ground: (cx, cz) => ground(cx, cz) + (held(cx, cz) ? HELD_WALL : 0),
    stop: (cx, cz, here) => liquid(cx, cz) > here + 0.2 ? { end: 'water' } : null,
  }, from.x, from.z, pathTuning().length)
  const primitives: DeckSpec[] = []
  let since = Infinity
  for (let i = 0; i < course.points.length; i++) {
    const p = course.points[i]
    const prev = course.points[i - 1]
    since += prev ? Math.hypot(p.x - prev.x, p.z - prev.z) : 0
    const last = i === course.points.length - 1
    if (since < GHOST_SPACING && !last) continue
    since = 0
    // The end is a wider ring: a pond where it pools, the water where it joins.
    const r = last ? 4 : 1.6
    primitives.push({ kind: 'deck', x: p.x - x, y: p.g - y0 + 0.4, z: p.z - z, radius: r, innerRadius: r - 0.5, sides: last ? 24 : 12, thickness: 0.15, glowRim: true })
  }
  return primitives
}
