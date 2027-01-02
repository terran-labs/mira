/**
 * One transition mechanism for everything that has discrete levels of detail (issue 1015).
 *
 * The owner, 24 December 2026: vegetation "snaps at a level that is very visually unfortunate
 * and distracting as I drive towards it". The survey on that issue found three causes that
 * repeat across the game, and this module is the one place that rules each of them out:
 *
 *  1. A level was swapped in one frame. Here a switch always starts a fade that runs on a
 *     clock (`lod.fadeSeconds`), so both levels are drawn for a moment and neither hangs half
 *     shown when the camera stops.
 *  2. A level flickered at its boundary, or was dealt out from a count of what else was in
 *     view. Here an object's level is a function of that object alone: its distance, its own
 *     size and the view. Switch points are offset by the direction of travel
 *     (`lod.hysteresis`). Nothing here can see another object.
 *  3. Size on screen was ignored. Here the distance is scaled by the object's size and by the
 *     camera's zoom, so a tree twice as tall holds each level twice as far, and a zoomed view
 *     keeps its detail. Render scale is deliberately not an input: the governor changing
 *     resolution must never change a level.
 *
 * A kind (a plant family, a vehicle, a station) registers its levels once with
 * `registerLodKind`. Its system then keeps one `LodField` for its objects and asks it each
 * frame. `tests/world/lod-transitions.test.ts` runs every registered kind through the same
 * invariants, so a new asset gets correct transitions by registering.
 *
 * No three.js here: the shader side of a fade is `lodDitherKeep` in `lodFadeNode.ts`.
 */
import { defineParam } from '../../../shared/params'

export const lodFadeSeconds = defineParam({
  id: 'lod.fadeSeconds', label: 'Level of detail cross-fade, seconds', group: 'Graphics', scope: 'client',
  default: 0.4, min: 0, max: 1.5, step: 0.05,
})
export const lodHysteresis = defineParam({
  id: 'lod.hysteresis', label: 'Level of detail switch margin (share of distance)', group: 'Graphics', scope: 'client',
  default: 0.08, min: 0, max: 0.3, step: 0.01,
})

/**
 * Texels across the baked picture of each tall plant. Phones hand off to the impostor around 13 to 27 m,
 * where a tall crown stands roughly 180 to 240 pixels tall, so 128 texels (2.56x texel area over 80 and
 * an exact power-of-two cell size for clean mip boundaries) keeps midground fronds sharp. Read when the
 * plants are baked: when the world is entered, and when its land is rebuilt. Here and not with the plants,
 * whose code loads after the saved settings have been read.
 */
export const fireFarDots = defineParam({
  id: 'fire.farDots', label: 'Detail of volcanic distant plants, dots across', group: 'Graphics', scope: 'client',
  default: 128, min: 48, max: 128, step: 16, choices: [48, 80, 128], deferred: true,
})

/**
 * Whether kinds that are solid today hand over through a screen mask. The mask discards pixels, and
 * on a phone that gives up some of the hidden surface removal its GPU does for free, so phones
 * leave it off. Lava stones were timed there and stay off too: their change cannot be seen
 * (docs/PERFORMANCE-STANDARDS.md, section 4). Kinds with leaf cutouts discard already and always
 * hand over.
 */
export const lodSolidMask = defineParam({
  id: 'lod.solidMask', label: 'Solid shapes fade between levels (0 automatic, 1 always, 2 never)', group: 'Graphics', scope: 'client',
  default: 0, min: 0, max: 2, step: 1,
})
export function solidMask(mobile: boolean): boolean {
  return lodSolidMask.value === 1 || (lodSolidMask.value === 0 && !mobile)
}

/** Plants with a separate masked edge can use it for changing shapes on
 * phones too. Steady plants keep their solid material and early depth test. */
export function plantHandover(): boolean {
  return lodSolidMask.value !== 2
}

/** How a kind shows a switch. Every one of them spreads the change over the fade. */
export type LodTransition =
  /** Both levels drawn, each pixel kept by one of them through complementary screen masks. */
  | 'dither'
  /** One mesh whose vertices slide to the coarser level's positions. */
  | 'morph'

/** Where a kind's shadow comes from. A drawn-level switch must not move a shadow. */
export type LodShadow =
  /** A caster chosen on its own, never the drawn level. */
  | 'separate'
  /** The kind casts no shadow at any level. */
  | 'none'
  /** The drawn level casts. A known departure: name the issue that removes it where you register. */
  | 'level'

export interface LodKindSpec {
  /** Unique, as `tropic.canopy`. */
  id: string
  /** Level names, finest first. */
  levels: readonly string[]
  /**
   * The outer reach of every level but the last, in metres for an object of size 1 seen at the
   * reference zoom: `levels.length - 1` rising numbers. Read each frame, so derive them from
   * the parameter registry and the graphics level; never a constant a test could pin.
   */
  reaches: () => readonly number[]
  transition: LodTransition
  shadow: LodShadow
}

const kinds = new Map<string, LodKindSpec>()

/** Register a kind's levels. Registering the same id again replaces it (hot reload, tests). */
export function registerLodKind(spec: LodKindSpec): LodKindSpec {
  if (spec.levels.length < 2) throw new Error(`lod kind ${spec.id} needs at least two levels`)
  kinds.set(spec.id, spec)
  return spec
}

export function lodKinds(): readonly LodKindSpec[] {
  return [...kinds.values()]
}

/** The field of view every reach is stated at: the orbit camera's default (ChaseCamera `fov`). */
export const LOD_REFERENCE_FOV = 80

/**
 * How much nearer an object must be treated for this view: 1 at the reference field of view,
 * above 1 when the view is wider (things are smaller on screen), below 1 when zoomed in.
 * Clamped so a scope or a fisheye cannot ask for every level at once.
 */
export function lodViewFactor(fovDegrees: number): number {
  if (!Number.isFinite(fovDegrees) || fovDegrees <= 0) return 1
  const k = Math.tan((fovDegrees * Math.PI) / 360) / Math.tan((LOD_REFERENCE_FOV * Math.PI) / 360)
  return Math.min(2, Math.max(0.35, k))
}

/**
 * The level an object wants, from its own numbers only.
 *
 * `metric` is distance x view factor / size. `current` is the level it has now (-1 for none),
 * which holds it through the margin either side of a switch point.
 */
export function wantedLevel(metric: number, reaches: readonly number[], current: number, margin: number): number {
  let level = reaches.length
  for (let k = 0; k < reaches.length; k++) if (metric < reaches[k]) { level = k; break }
  if (current < 0 || current === level) return level
  if (level < current) {
    // Coming closer: step finer only once well inside the finer level's reach.
    let held = current
    for (let k = current - 1; k >= level; k--) { if (metric < reaches[k] * (1 - margin)) held = k; else break }
    return held
  }
  // Going away: step coarser only once well outside the current level's reach.
  let held = current
  for (let k = current; k < level; k++) { if (metric > reaches[k] * (1 + margin)) held = k + 1; else break }
  return held
}

/** The last share of a kind's reach over which it thins out. */
const EDGE = 0.15

/**
 * How much of an object is left at `distance` from the end of its kind's `reach`: whole until the
 * last stretch, nothing at the end, so a kind thins out object by object and no stand appears at a line.
 */
export function lodEdge(distance: number, reach: number, index = 0): number {
  if (distance <= reach * (1 - EDGE)) return 1
  // Nearby slots start at different radii, all between 85% and 91% of reach.
  const offset = (Math.imul(index, 0x9e3779b1) >>> 0) / 0x100000000
  return Math.min(1, Math.max(0, (reach - distance) / (reach * EDGE * (1 - 0.4 * offset))))
}

/**
 * The levels of a set of objects of one kind, with the fade each is in.
 *
 * An object is in level `level[i]`. While `mix[i]` is under 1 it is still arriving from
 * `from[i]`: draw both, the new one with weight `mix` and the old one with what is left.
 */
export class LodField {
  readonly level: Int8Array
  readonly from: Int8Array
  readonly mix: Float32Array
  /** Objects part way through a fade after the last `step`: the caller must draw again next frame. */
  fading = 0
  /** The frame each object was last stepped in, so one that was out of view starts afresh. */
  private readonly seen: Uint32Array
  private frame = 1

  constructor(readonly kind: LodKindSpec, count: number) {
    this.level = new Int8Array(count).fill(-1)
    this.from = new Int8Array(count).fill(-1)
    this.mix = new Float32Array(count).fill(1)
    this.seen = new Uint32Array(count)
  }

  /** Call once a frame before stepping the objects that are drawn in it. */
  begin(): void {
    this.fading = 0
    this.frame++
  }

  /**
   * Advance one drawn object. `metric` is its distance x view factor / its size; `dt` seconds.
   * Returns its level.
   */
  step(i: number, metric: number, dt: number, reaches = this.kind.reaches()): number {
    const { level, from, mix } = this
    const fade = lodFadeSeconds.value
    // Not drawn in the frame before (out of view, out of range): nothing on screen to fade from.
    if (this.seen[i] !== this.frame - 1) level[i] = -1
    this.seen[i] = this.frame
    if (level[i] < 0 || !(fade > 0)) {
      // First seen, or fades switched off: take the level outright. An object that was not
      // drawn last frame has nothing on screen to fade from.
      level[i] = wantedLevel(metric, reaches, level[i], lodHysteresis.value)
      from[i] = level[i]
      mix[i] = 1
      return level[i]
    }
    if (mix[i] < 1) {
      mix[i] = Math.min(1, mix[i] + Math.max(0, dt) / fade)
      // Turned back mid-fade: run the same fade the other way from where it stands.
      if (wantedLevel(metric, reaches, level[i], lodHysteresis.value) === from[i] && mix[i] < 1) {
        const back = from[i]
        from[i] = level[i]
        level[i] = back
        mix[i] = 1 - mix[i]
      }
    }
    // Also in the step that ends a fade: a caller may skip frames while the camera is still and
    // nothing fades, and an object two levels off would then stop half way.
    if (mix[i] >= 1) {
      const want = wantedLevel(metric, reaches, level[i], lodHysteresis.value)
      if (want !== level[i]) {
        // One level at a time, so a fade is always between neighbours that were built to match.
        from[i] = level[i]
        level[i] += want > level[i] ? 1 : -1
        mix[i] = 0
      }
    }
    if (mix[i] >= 1) from[i] = level[i]
    else this.fading++
    return level[i]
  }
}
