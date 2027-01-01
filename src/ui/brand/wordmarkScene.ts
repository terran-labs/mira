/**
 * The wordmark as an object in the lobby galaxy's space, for the owner to choose between
 * (`lobby.wordmark`; 0, the flat mark over the scene, stays the default):
 *
 *   1. Behind: a large, distant panel standing behind the sun and above the orbital plane.
 *      The sun is between it and the camera, so its face is lit by the sun, warmest at the
 *      middle, and planets that pass between them throw their shadows across the letters.
 *      The shafts stream in front of it; over the letters they are thinner, so they read as
 *      passing between them.
 *   2. Front: where the flat mark is, but standing in space between the camera and the sun.
 *      Backlit: a dark face with a rim of light on the edges that face the sun, and the
 *      letters cut the shafts rising past them, so rays break round the silhouette.
 *   3. Lit by the rays: placed as Behind, but the letters are a thin veil that catches the
 *      shafts, so the name is drawn in the god rays themselves: brightest where a shaft
 *      falls, moving as they move, and crossed by the shadows worlds cut through them.
 *      (An eclipse, the sun behind the ring of the 3/H, was tried first: the letters round
 *      the sun blacked out most of the shafts and hid the inner worlds.)
 *
 * Drawn inside the galaxy's one ray-traced pass: the ray meets the wordmark's plane, and the
 * plane's coordinates sample the same distance field the flat mark uses (wordmarkField.ts),
 * so edges are antialiased the same way and the silhouette is exact. No extra pass, no mesh.
 *
 * Placement: at rest the plane projects exactly onto the HTML logo box, so the page layout decides where it
 * sits on every screen. It is placed from a camera rig that trails the real camera
 * (WordmarkRig), so while the player drags, the panel stays put in space and parallaxes
 * against the sun and worlds by its real depth, then drifts back to its place.
 */
import { defineParam } from '../../../shared/params'
import { ORIGINAL_HOLOGRAM, hologramCoverage, hologramFront } from './hologramReveal'
import { HOLOGRAM_CLEAR as MARK_PLANE_DISSOLVE_CLEAR, HOLOGRAM_TOP as MARK_PLANE_DISSOLVE_TOP } from './hologramReveal'
import { FIELD_BOUNDS, FIELD_GLSL } from './wordmarkField'
import { wordmarkContours } from './wordmarkMesh'

export const wordmarkPlacement = defineParam({
  id: 'lobby.wordmark', lobbyGroup: 'Mira name', label: 'Lobby wordmark: 7 along an orbit (the lobby); 0 flat, 1 behind the sun, 2 in front, 3 lit by the rays, 4 rays far, 6 standing', group: 'Graphics', scope: 'client',
  default: 7, min: 0, max: 7, step: 1,
})
/** The in-space letters drawn at the screen's full resolution by their own pass (WordmarkCrisp). */
export const wordmarkCrispPass = defineParam({ id: 'lobby.wordmarkCrisp', lobbyGroup: 'Mira name', label: 'Lobby wordmark in space at full resolution', group: 'Graphics', scope: 'client', default: true })
/**
 * The in-space letters as a solid face lit by the sun, with the shafts as highlights (the owner's
 * direction of 23 November 2026). Off, they are the earlier veil that takes the shafts' colour,
 * which reads as an outline on a mark that is one large block.
 */
export const wordmarkSolid = defineParam({ id: 'lobby.wordmarkSolid', lobbyGroup: 'Mira name', label: 'Lobby wordmark as a solid lit face', group: 'Graphics', scope: 'client', default: true })
/**
 * Placements' names, for the preview chooser, by value. 5 (lying on the plane) and 8 (inscribed
 * round the rim) were tried and removed: at the lobby's tilt, text lying in the plane is too
 * foreshortened to read. 5 now means 7.
 */
export const PLACEMENTS: readonly (readonly [number, string])[] = [[7, 'Along an orbit'], [0, 'Flat'], [1, 'Behind'], [2, 'Front'], [3, 'Rays'], [4, 'Rays, far'], [6, 'Standing']]
/** A value the lobby can draw: anything else is the default, Along an orbit. */
export const placementOf = (value: number) => {
  const r = Math.round(value)
  return r === 0 || r === 1 || r === 2 || r === 3 || r === 4 || r === 6 || r === 7 ? r : 7
}
/**
 * The surface a placement draws on. 0: a flat panel (centre, right, up). +1: concave cylinder
 * curving with the galaxy's orbits; -1: convex cylinder curving away from the galaxy. Carries
 * its radius, the bearing from its axis to the letters' middle, world units per wordmark unit,
 * the middle's height, which way along the arc reads left to right, and the cylinder axis in XZ.
 */
export interface Shape { kind: -1 | 0 | 1; radius: number; bearing: number; size: number; offset: number; flip: number; axisX: number; axisZ: number }

export type Vec3 = [number, number, number]
export interface View { eye: Vec3; forward: Vec3; right: Vec3; up: Vec3; tan: number }
/** A box on screen in the galaxy shader's q units (-1 to 1 on the short side, y up). */
export interface ScreenBox { x: number; y: number; /** q units per wordmark unit (the box height). */ unit: number }
export interface Placement { centre: Vec3; right: Vec3; up: Vec3; /** Distance from the sun to the centre. */ sunDistance: number; shape: Shape; pitch?: number }

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const len3 = (a: Vec3) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])

/**
 * Between the letters' feet and the underline bar, in wordmark units. The shafts' mask leaves
 * the bar out: it spans the whole mark, so with the sun below it would stop every ray and
 * none could break between the letters.
 */
export const BAR_LINE: number = (() => {
  const contours = wordmarkContours()
  let barIdx = -1, barLow = Infinity, barHigh = -Infinity
  const lows: number[] = new Array(contours.length)
  for (let i = 0; i < contours.length; i++) {
    const pts = contours[i].points
    let lo = Infinity, hi = -Infinity
    for (let j = 0; j < pts.length; j++) {
      const y = pts[j][1]
      if (y < lo) lo = y
      if (y > hi) hi = y
    }
    lows[i] = lo
    if (lo < barLow) { barLow = lo; barHigh = hi; barIdx = i }
  }
  let feet = Infinity
  for (let i = 0; i < lows.length; i++) {
    if (i !== barIdx && lows[i] < feet) feet = lows[i]
  }
  return (barHigh + feet) * 0.5
})()

/**
 * Height of the name Along an orbit, in system radii. It was 0.72 for the Syn3h mark, which was
 * 4.3 times as wide as tall. The Mira mark is about twice as wide as tall (its star adds height),
 * so at 0.72 it drew at under half the width.
 */
export const wordmarkSize = defineParam({ id: 'lobby.logo.size', lobbyGroup: 'Mira name', label: 'Size of the name', group: 'Lobby logo', scope: 'client', default: 0.55, min: 0.3, max: 1.8, step: 0.01 })
/** Curvature of the name Along an orbit: +1 curves with the galaxy's orbits, 0 is flat, negative curves away from the galaxy. */
export const wordmarkCurvature = defineParam({ id: 'lobby.logo.curvature', lobbyGroup: 'Mira name', label: 'Curvature of the name (+ with galaxy, - away)', group: 'Lobby logo', scope: 'client', default: 0, min: -2, max: 2, step: 0.02 })
/**
 * How the name follows the view as it is turned: a graceful bounded-pull damped spring with
 * progressive outward cushioning, so fast rotational flicks glide smoothly without hitting a
 * hard edge or snapping rapidly back to center.
 */
export const logoSpring = defineParam({ id: 'lobby.logo.spring', lobbyGroup: 'Mira name', label: 'Name follow: spring stiffness (radians per second)', group: 'Lobby logo', scope: 'client', default: 6, min: 1.5, max: 25, step: 0.5 })
export const logoDamping = defineParam({ id: 'lobby.logo.damping', lobbyGroup: 'Mira name', label: 'Name follow: damping ratio (1 settles without bouncing past)', group: 'Lobby logo', scope: 'client', default: 1, min: 0.5, max: 1.5, step: 0.01 })
export const logoLag = defineParam({ id: 'lobby.logo.lag', lobbyGroup: 'Mira name', label: 'Name follow: most it trails a turn (radians, soft)', group: 'Lobby logo', scope: 'client', default: 0.66, min: 0.05, max: 1, step: 0.01 })
/**
 * How far below the galactic plane the name is gone, as the sine of the camera's tilt (#747, #780:
 * the raised lobby name dissolves gradually through the galactic plane on the wide original
 * hologram). 0.12 is about 6.9 degrees under it, symmetric with logoPlaneFadeTop (7 degrees) so
 * the dissolve centres right on the galactic plane (0 degrees).
 */
export const logoPlaneFade = defineParam({ id: 'lobby.logo.planeFade', lobbyGroup: 'Mira name', label: 'Name holographic dissolve: gone below the plane (sine of tilt)', group: 'Lobby logo', scope: 'client', default: 0.12, min: 0.01, max: 0.25, step: 0.005 })
/**
 * The camera elevation, in degrees above the galactic plane, at which the name is fully solid
 * again (#747, the owner, 16 December 2026: it should dissolve only "when I rotate down towards and
 * below the galactic plane", and stay visible in a flat framed view). Below it the hologram sweeps
 * out gradually, through the plane, to the planeFade edge under it. 7 keeps the selected world's
 * view (lobby.select.pitch, 9.2 degrees) and the study panel's Owner target (8.0) whole; it was
 * 4 on 16 December, which crossed in a quarter of the original's range, and 19 before that.
 */
export const logoPlaneFadeTop = defineParam({ id: 'lobby.logo.planeFadeTop', lobbyGroup: 'Mira name', label: 'Name holographic dissolve: fully solid above (degrees)', group: 'Lobby logo', scope: 'client', default: 7, min: 1, max: 30, step: 0.5 })

/**
 * Holographic vertical dissolve progress (1 fully solid -> 0 dissolved invisible) as a direct
 * function of the camera's normalized height around the galactic plane (eyeY / distance). Stays
 * 1.0 above the plane (h >= +halfBand), passes cleanly through 0.5 right as the letters cross
 * the galactic plane (h = 0), and finishes at 0.0 once the camera dips below (-halfBand).
 */
/**
 * The galactic plane cuts the name (issue 420). The owner, 7 December 2026: the dissolve was
 * about right as the name fell, but rising he could see pixels below the galactic plane. The
 * dissolve above is a sweep timed by the camera's height, and the name's own height follows a
 * camera that trails the real one (WordmarkRig): rising, the sweep called the name solid while
 * its lower half was still under the plane. Nothing tested a pixel against the plane itself.
 *
 * This does: how much of a point of the name is drawn for its height over the plane, `worldY`,
 * given the name's height `size`. Nothing at the plane and below it, all of it from
 * MARK_PLANE_FEATHER of the name's height above. The whole feather is above the plane, so the
 * rule holds rising and falling alike, whatever the sweep or the trailing camera says. The
 * shader (Galaxy.ts) multiplies the letters and their halo by the same expression.
 */
export const MARK_PLANE_FEATHER = 0.015
/**
 * Exact galactic-plane crossing dissolve bounds in wordmark units (issue #548):
 *   - Pixels strictly above MARK_PLANE_DISSOLVE_TOP stay 100% solid (zero premature holo-fade).
 *   - Pixels crossing 0.0 (the exact projected horizontal galactic plane line through the sun)
 *     transition through the glowing holographic frontier and dissolve cleanly to 0 by
 *     MARK_PLANE_DISSOLVE_CLEAR, staying locked 1:1 to the plane as the camera pitches vertically.
 */
export { HOLOGRAM_TOP as MARK_PLANE_DISSOLVE_TOP, HOLOGRAM_BOTTOM as MARK_PLANE_DISSOLVE_BOT,
  HOLOGRAM_CLEAR as MARK_PLANE_DISSOLVE_CLEAR, HOLOGRAM_GRAIN_DEPTH as MARK_PLANE_DISSOLVE_NOISE } from './hologramReveal'
/** The raised lobby mark begins dissolving before it reaches the projected orbit plane. */
export const LOBBY_MARK_PLANE_APPROACH = 0.35
export const LOBBY_MARK_LIMB_FEATHER = 1.6
export function lobbyMarkPlaneHeight(height: number): number {
  return MARK_PLANE_DISSOLVE_CLEAR + height / LOBBY_MARK_PLANE_APPROACH *
    (MARK_PLANE_DISSOLVE_TOP - MARK_PLANE_DISSOLVE_CLEAR)
}


/**
 * Signed vertical height of 3D world point `at` above the projected horizontal galactic plane
 * line (screen y = sunScreenY), expressed in wordmark units (1.0 = full logo height along markUp).
 * Returns > 0 above the plane, 0 dead-on the projected galactic plane line, and < 0 below it.
 */
export function planeHeightAbove(at: Vec3, view: View, markUp: Vec3, sunScreenY = 0): number {
  const k = sunScreenY * view.tan
  const nx = view.up[0] - view.forward[0] * k
  const ny = view.up[1] - view.forward[1] * k
  const nz = view.up[2] - view.forward[2] * k
  const den = markUp[0] * nx + markUp[1] * ny + markUp[2] * nz
  if (!(den > 1e-6)) return 0
  return ((at[0] - view.eye[0]) * nx + (at[1] - view.eye[1]) * ny + (at[2] - view.eye[2]) * nz) / den
}

/** Smooth hermite matching Galaxy.ts GLSL `hermite(x, e0, invSpan)`. */
function hermiteJs(x: number, e0: number, invSpan: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) * invSpan))
  return t * t * (3 - 2 * t)
}

/**
 * Per-pixel holographic dissolve opacity (1 solid -> 0 dissolved) for a pixel at signed height
 * `abovePlane` (wordmark units) above the projected galactic plane line, matching Galaxy.ts GLSL.
 */
export function planeDissolveAtHeight(abovePlane: number, noise01 = 0.5): number {
  return hologramCoverage(abovePlane, noise01)
}

/**
 * Wordmark-local y coordinate (-0.5 underline bottom to +0.5 star top) where the projected
 * horizontal galactic plane line intersects the wordmark's centre column (x = 0).
 */
export function wordmarkPlaneCrossingY(p: Placement, view: View, sunScreenY = 0): number {
  const centre = surfacePoint(p, 0, 0)
  return -planeHeightAbove(centre, view, p.up, sunScreenY)
}

/** True while any part of the wordmark (up to its top edge +0.5) still stands above the dissolve cutoff. */
export function wordmarkVisibleAbovePlane(p: Placement, view: View, sunScreenY = 0): boolean {
  const top = surfacePoint(p, 0, 0.5)
  return planeHeightAbove(top, view, p.up, sunScreenY) > MARK_PLANE_DISSOLVE_CLEAR
}

/** Feed the hologram sweep from camera elevation even when the mark stays raised on screen. */
export function lobbyWordmarkWipe(p: Placement, view: View, sunScreenY: number): number {
  if (!wordmarkVisibleAbovePlane(p, view, sunScreenY)) return 0
  const elevation = view.eye[1] / Math.max(1e-6, len3(view.eye))
  // Solid above logoPlaneFadeTop; sweeps gradually through the plane and clears planeFade under it.
  // Uses the original blended ease (planeWipeAtHeight) so mid-dissolve does not rush through the letters.
  const full = Math.sin(logoPlaneFadeTop.value * Math.PI / 180)
  const clear = -logoPlaneFade.value
  const raw = (elevation - clear) / (full - clear)
  if (raw <= 1e-12) return 0
  if (raw >= 1 - 1e-12) return 1
  return 0.5 * raw + 0.5 * (raw * raw * (3 - 2 * raw))
}

export interface WordmarkDisc { x: number; y: number; radius: number }
export interface WordmarkBox { x: number; y: number; width: number; height: number }

export function wordmarkOverviewAnchor(top: number, sunY: number, discs: readonly WordmarkDisc[], height: number): number {
  const edge = discs.reduce((highest, disc) => Math.min(highest, disc.y - disc.radius), Infinity)
  const midpoint = (top + (Number.isFinite(edge) ? edge : sunY)) / 2
  return Math.max(top + height / 2, midpoint)
}

export function followWordmarkAnchor(current: number, target: number, elapsed: number, dragging: boolean, reduced: boolean): number {
  if (dragging) return current
  if (reduced || Math.abs(target - current) < 0.05) return target
  return current + (target - current) * (1 - Math.exp(-elapsed / 0.32))
}

/** The same sweep clears the whole mark as a globe approaches, independent of draw depth. */
/**
 * The share of the projected box, from its top, that the plane dissolve can still draw at plane wipe
 * `planeWipe` (#747, #780). The box spans local y -0.5 to 0.5; at mean grain the wide holographic
 * dissolve (`uMarkWipe` / ORIGINAL_HOLOGRAM) draws no letterform below `wipeFront + floor` in field
 * UV, so globes passing under already-dissolved lower letters do not clear the remaining upper mark.
 */
export function wordmarkDrawnShare(planeWipe: number): number {
  const w = Number.isFinite(planeWipe) ? Math.max(0, Math.min(1, planeWipe)) : 1
  if (w <= 0) return 0
  if (w >= 1) return 1
  const { front, floor } = ORIGINAL_HOLOGRAM
  const wipeFront = front.to + (front.from - front.to) * (1 - w)
  const lowest = Math.max(-0.5, FIELD_BOUNDS[1] + (wipeFront + floor) * FIELD_BOUNDS[3])
  return Math.max(0, Math.min(1, 0.5 - lowest))
}

/**
 * 1 while every globe keeps clear of the name, easing to 0 as one reaches it. `drawn` is the share
 * of the box still drawn from its top (wordmarkDrawnShare): a globe under letters the plane has
 * already dissolved does not take the rest (#747). The falloff stays the full name's, so little
 * left does not make the cut sharper.
 */
export function wordmarkGlobeWipe(mark: WordmarkBox, discs: readonly WordmarkDisc[], drawn = 1): number {
  if (!(drawn > 0)) return 1
  const height = mark.height * Math.min(1, drawn)
  let clearance = Infinity
  for (const disc of discs) {
    const dx = Math.max(mark.x - disc.x, 0, disc.x - mark.x - mark.width)
    const dy = Math.max(mark.y - disc.y, 0, disc.y - mark.y - height)
    clearance = Math.min(clearance, Math.hypot(dx, dy) - disc.radius)
  }
  return hermiteJs(clearance, 0, 1 / Math.max(1, mark.height * 0.45))
}

/**
 * Unified lobby wordmark wipe state (#1320): combines camera-tilt dissolve (`tiltWipe`) and
 * planet-approach clearance (`globeWipe`) into one eased sweep (`uMarkWipe`) that stays strictly
 * monotonic during a downward pan toward or through the galactic plane.
 */
export interface WordmarkWipeState {
  shown: number
  prevElevation: number
  lowElevation: number
  downCeiling: number
  downLocked: boolean
  stallSeconds: number
}

export interface WordmarkWipeInput {
  tiltWipe: number
  globeWipe: number
  elevation: number
  elapsed: number
  dragging: boolean
  snap: boolean
  resetLock?: boolean
}

export interface WordmarkWipeResult {
  wipe: number
  target: number
  pending: boolean
  state: WordmarkWipeState
}

const WIPE_RISE_RELEASE = 0.008
const WIPE_STOP_RELEASE_S = 0.22

export function createWordmarkWipeState(shown = NaN, elevation = NaN): WordmarkWipeState {
  const s = Number.isFinite(shown) ? Math.max(0, Math.min(1, shown)) : NaN
  const e = Number.isFinite(elevation) ? elevation : NaN
  return {
    shown: s,
    prevElevation: e,
    lowElevation: e,
    downCeiling: 1,
    downLocked: false,
    stallSeconds: 0,
  }
}

/**
 * Advance the unified lobby wordmark wipe by one frame (#1320).
 *
 * Tilt (`tiltWipe`) and full-box globe clearance (`globeWipe`, with no `wordmarkDrawnShare`
 * feedback loop) feed one combined target `Math.min(tiltWipe, globeWipe)` into a single eased
 * `chase` sweep. Once a downward pan lowers the wipe below 1 while camera elevation is falling
 * (or below the plane approach band), `downCeiling` latches so the wipe cannot rebound upward
 * mid-pan if a planet clears underneath while descending. It releases cleanly only when the
 * camera pans back up past `lowElevation + WIPE_RISE_RELEASE`, or stops descending above the
 * plane approach band with no active drag.
 */
export function stepWordmarkWipe(
  prev: WordmarkWipeState | undefined,
  input: WordmarkWipeInput,
  chase: (shown: number, target: number, elapsed: number, snap?: boolean) => number,
): WordmarkWipeResult {
  const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1))
  const tiltWipe = clamp01(input.tiltWipe)
  const globeWipe = clamp01(input.globeWipe)
  const rawTarget = Math.min(tiltWipe, globeWipe)
  const elev = Number.isFinite(input.elevation) ? input.elevation : 1
  const dt = Number.isFinite(input.elapsed) && input.elapsed > 0 ? input.elapsed : 0

  if (!prev || !Number.isFinite(prev.shown)) {
    const shown = chase(NaN, rawTarget, dt, input.snap)
    return {
      wipe: shown,
      target: rawTarget,
      pending: false,
      state: createWordmarkWipeState(shown, elev),
    }
  }

  const prevElev = Number.isFinite(prev.prevElevation) ? prev.prevElevation : elev
  const dElev = elev - prevElev
  const dropEps = dt > 0 ? Math.min(1e-4, 0.002 * dt) : 1e-5
  const falling = dElev < -dropEps
  const inPlaneBand = tiltWipe < 1 - 1e-6

  let downLocked = input.resetLock ? false : prev.downLocked
  let lowElevation = Number.isFinite(prev.lowElevation) ? prev.lowElevation : elev
  let downCeiling = input.resetLock ? 1 : prev.downCeiling
  let stallSeconds = input.resetLock ? 0 : prev.stallSeconds

  if (downLocked) {
    if (falling) {
      lowElevation = Math.min(lowElevation, elev)
      stallSeconds = 0
    } else if (elev > lowElevation + WIPE_RISE_RELEASE) {
      downLocked = false
      downCeiling = 1
      stallSeconds = 0
    } else if (!inPlaneBand && !input.dragging) {
      stallSeconds += dt
      if (stallSeconds >= WIPE_STOP_RELEASE_S) {
        downLocked = false
        downCeiling = 1
        stallSeconds = 0
      }
    } else {
      stallSeconds = 0
    }
  } else if (!input.resetLock && falling && (rawTarget < 1 - 1e-6 || prev.shown < 1 - 1e-6 || inPlaneBand)) {
    downLocked = true
    lowElevation = elev
    downCeiling = Math.min(prev.shown, rawTarget)
    stallSeconds = 0
  }

  if (downLocked) {
    downCeiling = Math.min(downCeiling, prev.shown, rawTarget)
  }

  const target = downLocked ? Math.min(rawTarget, downCeiling) : rawTarget
  const shown = chase(prev.shown, target, dt, input.snap)
  const pending = shown !== target || (downLocked && !inPlaneBand && !input.dragging && rawTarget > shown)

  return {
    wipe: shown,
    target,
    pending,
    state: {
      shown,
      prevElevation: elev,
      lowElevation: downLocked ? lowElevation : elev,
      downCeiling: downLocked ? downCeiling : 1,
      downLocked,
      stallSeconds,
    },
  }
}

/** Local Y of the original plane dissolve's frontier, including the field's outer glow. */
export function wordmarkDissolveFront(wipe: number): number {
  return hologramFront(wipe, FIELD_BOUNDS[1], FIELD_BOUNDS[1] + FIELD_BOUNDS[3])
}

export function planeCutAtHeight(worldY: number, size: number): number {
  if (!Number.isFinite(worldY) || !Number.isFinite(size)) return 0
  const t = Math.max(0, Math.min(1, worldY / Math.max(1e-6, MARK_PLANE_FEATHER * Math.abs(size))))
  return t * t * (3 - 2 * t)
}
/** Whether a placement crosses the plane and so takes the cut: the modes that hang the name over it (placeWordmark). */
export const planeCutApplies = (mode: number): boolean => mode >= 4

export function planeWipeAtHeight(eyeY: number, distance: number, halfBand: number): number {
  if (!Number.isFinite(eyeY) || !Number.isFinite(distance) || !Number.isFinite(halfBand)) return 1
  const h = eyeY / Math.max(1e-6, distance)
  const span = Math.max(1e-4, halfBand)
  const t = Math.max(0, Math.min(1, (h + span) / (2 * span)))
  return 0.5 * t + 0.5 * (t * t * (3 - 2 * t))
}
export const wordmarkRise = defineParam({ id: 'lobby.logo.rise', lobbyGroup: 'Mira name', label: 'Height of the name above the plane', group: 'Lobby logo', scope: 'client', default: 0.68, min: 0.2, max: 0.9, step: 0.01 })
/** Where the wordmark stands for a placement, seen from `view` (the rig, not the live camera). */
export function placeWordmark(mode: number, view: View, box: ScreenBox, system = 10, below = false, rise = wordmarkRise.value): Placement {
  if (mode >= 4) return placeInSystem(mode, view, system, below, rise)
  const sunZ = Math.max(0.5, -dot(view.eye, view.forward))
  let z = sunZ, unit = box.unit
  const x = box.x, y = box.y
  if (mode === 2) z = sunZ * 0.6
  else { z = sunZ * 1.9; unit *= 1.1 }
  const ray = add(view.forward, add(scale(view.right, x), view.up, y), view.tan)
  const centre = add(view.eye, ray, z), size = unit * view.tan * z
  return { centre, right: scale(view.right, size), up: scale(view.up, size), sunDistance: len3(centre), shape: FLAT }
}
const FLAT: Shape = { kind: 0, radius: 0, bearing: 0, size: 1, offset: 0, flip: 1, axisX: 0, axisZ: 0 }

/**
 * The placements that belong to the solar system (4 and up), sized by its outer orbit
 * (`system`, world units) and set on its far side as seen from the rig, so the planets and
 * their orbit lines pass in front.
 */
function placeInSystem(mode: number, view: View, system: number, below: boolean, rise: number): Placement {
  // Far is away from the camera, along the plane; side is the camera's right, on the plane.
  const ex = view.eye[0], ez = view.eye[2]
  const flat = Math.sqrt(ex * ex + ez * ez) || 1
  const invFlat = 1 / flat
  const far: Vec3 = [-ex * invFlat, 0, -ez * invFlat], side: Vec3 = [-far[2], 0, far[0]]
  const sideways = dot(side, view.right) >= 0 ? side : scale(side, -1)
  const up: Vec3 = [0, 1, 0]
  // Which side of the plane the name stands on: the camera's. Seen from below, it floats down
  // below the planets. It glides through the plane over a band of the camera's elevation, so
  // there is no pop, and hovering near edge-on moves it only a little, never flips it.
  // Seen from below the plane the name no longer hangs below it: it stays at the plane and fades
  // out there (Galaxy, the plane test; the owner, 25 November 2026). `below` gives where it would
  // have gone, for that test.
  // (Issue 446: it no longer slides down to the plane as the camera nears it either. It stands at its
  // resting height and its dissolve alone takes it away and brings it back, the same both ways.)
  const level = below ? planeSide(view) : 1
  const panel = (centre: Vec3, size: number): Placement => ({ centre, right: scale(sideways, size), up: scale(up, size), sunDistance: len3(centre), shape: FLAT })
  if (mode === 4) {
    // Rays, far: a distant structure well behind the sun, its foot a little off the plane.
    const size = system * 0.62
    return panel(add(scale(far, system * 2.6), up, size * 0.68 * level), size)
  }
  if (mode === 6) {
    // Standing: upright at the far edge of the system, its foot on the plane.
    const size = system * 0.72
    return panel(add(scale(far, system * 2.6), up, size * 0.5 * level), size)
  }
  // Along an orbit: upright at system * 2.6, curving with (+), flat (0), or away from (-) the galaxy.
  const size = system * wordmarkSize.value
  const dist = system * 2.6
  // Below the plane it hangs a little lower than it stands above, clear of the labels, which
  // sit under their worlds there. Both are zero at edge-on, so the glide is continuous.
  const offset = size * (level >= 0 ? rise : rise + 0.28) * level
  const centre = add(scale(far, dist), up, offset)
  const curve = wordmarkCurvature.value
  if (Math.abs(curve) < 1e-4) return panel(centre, size)
  const kind: -1 | 1 = curve > 0 ? 1 : -1
  const radius = dist / Math.abs(curve)
  const axisScale = dist - kind * radius
  const axisX = far[0] * axisScale, axisZ = far[2] * axisScale
  const curveBearing = Math.atan2(far[2] * kind, far[0] * kind)
  const curveFlip = dot([-Math.sin(curveBearing), 0, Math.cos(curveBearing)], view.right) >= 0 ? 1 : -1
  const shape: Shape = { kind, radius, bearing: curveBearing, size, offset, flip: curveFlip, axisX, axisZ }
  return { centre, right: scale(sideways, size), up: scale(up, size), sunDistance: len3(centre), shape }
}

/**
 * While a lobby panel is open the name moves up a little and grows a little smaller, so the
 * panel can stand beneath it on the same curved wall (LobbySheet.ts). `lift` runs 0 (at rest)
 * to 1 (a panel open); the rise is in the name's own heights.
 */
// Rise 0.45: the smaller name's top then sits below where the larger one's did, so a phone
// held upright keeps all of it on screen (0.66 cut its top off). For the Mira mark, drawn larger
// along its orbit (lobby.logo.size 1, was 0.72) and taller for its star, scale 0.45 and rise 0.3 put
// the lifted top back about where the Syn3h mark's was: at 0.55 and 0.45 the star left the top of
// a 1280 by 800 or 1440 by 900 screen with Welcome or Updates open.
export const LIFT_SCALE = 0.45, LIFT_RISE = 0.3
export function liftPlacement(p: Placement, lift: number): Placement {
  if (!(lift > 0)) return p
  const k = 1 - (1 - LIFT_SCALE) * lift, height = len3(p.up), rise = height * LIFT_RISE * lift
  if (p.shape.kind !== 0) {
    const shape: Shape = { ...p.shape, size: p.shape.size * k, offset: p.shape.offset + rise }
    const centre: Vec3 = [p.centre[0], shape.offset, p.centre[2]]
    return { centre, right: scale(p.right, k), up: scale(p.up, k), sunDistance: len3(centre), shape }
  }
  const centre = add(p.centre, scale(p.up, 1 / height), rise)
  return { centre, right: scale(p.right, k), up: scale(p.up, k), sunDistance: len3(centre), shape: p.shape }
}

/** The placement moved `d` world units straight up (along the placement's own up), size unchanged. */
export function raisePlacement(p: Placement, d: number): Placement {
  if (!d) return p
  if (p.shape.kind !== 0) {
    const shape: Shape = { ...p.shape, offset: p.shape.offset + d }
    const centre: Vec3 = [p.centre[0], shape.offset, p.centre[2]]
    return { ...p, centre, sunDistance: len3(centre), shape }
  }
  const centre = add(p.centre, scale(p.up, 1 / len3(p.up)), d)
  return { ...p, centre, sunDistance: len3(centre) }
}

/** The band of the camera's elevation, in radians either side of edge-on, the name glides through the plane over. */
export const PLANE_BAND = 0.12
const INV_2_PLANE_BAND = 1 / (2 * PLANE_BAND)
/** +1 with the camera above the plane, -1 below, eased through edge-on. */
export function planeSide(view: View): number {
  const elevation = Math.asin(Math.max(-1, Math.min(1, view.eye[1] / (len3(view.eye) || 1))))
  const x = Math.max(0, Math.min(1, (elevation + PLANE_BAND) * INV_2_PLANE_BAND))
  return x * x * (3 - 2 * x) * 2 - 1
}

/**
 * Distance (#747): the mark moves away along the ray from a reference eye through its centre, in
 * world space, and keeps its physical size, so it really is farther: smaller on screen by about the
 * depth, behind what now stands in front of it, and still on its anchor as seen from that eye. Its
 * cylinder grows about the same eye so the letters keep their shape. Depth 1 is the mark unchanged.
 */
export function deepenWordmark(p: Placement, eye: Vec3, depth: number): Placement {
  if (depth === 1) return p
  const translate = scale(eye, 1 - depth)
  const centre = add(translate, p.centre, depth)
  const s = p.shape
  const shape = s.kind === 0 ? s : {
    ...s,
    radius: s.radius * depth,
    offset: translate[1] + s.offset * depth,
    axisX: translate[0] + s.axisX * depth,
    axisZ: translate[2] + s.axisZ * depth,
  }
  return { ...p, centre, shape, sunDistance: len3(centre) }
}

/** Elevation of the camera relative to the mark's horizontal forward normal. */
export function wordmarkCameraElevation(p: Placement, eye: Vec3): number {
  const toEye = add(eye, p.centre, -1)
  const n: Vec3 = [-p.right[2], 0, p.right[0]]
  return Math.atan2(toEye[1], Math.max(1e-4, dot(toEye, n) / (len3(n) || 1)))
}

function wordmarkPitchVector(v: Vec3, right: Vec3, pitch: number): Vec3 {
  const r = scale(right, 1 / len3(right))
  const c = Math.cos(pitch), s = Math.sin(pitch)
  const cross: Vec3 = [r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]]
  return add(add(scale(v, c), cross, s), r, dot(r, v) * (1 - c))
}

/** Pivot around the horizontal baseline, keeping the mark's world-space center fixed. */
export function pitchWordmark(p: Placement, pitch: number): Placement {
  if (Math.abs(pitch) < 1e-6) return p
  return { ...p, up: wordmarkPitchVector(p.up, p.right, pitch), pitch }
}

/** The point in space of a wordmark point (wordmark units) on a placement's surface. */
export function surfacePoint(p: Placement, x: number, y: number): Vec3 {
  const s = p.shape
  if (s.kind === 0) return add(add(p.centre, p.right, x), p.up, y)
  const bearing = s.bearing + x * s.size / s.radius * s.flip
  const point: Vec3 = [s.axisX + Math.cos(bearing) * s.radius, s.offset + y * s.size, s.axisZ + Math.sin(bearing) * s.radius]
  return p.pitch ? add(p.centre, wordmarkPitchVector(add(point, p.centre, -1), p.right, p.pitch)) : point
}

/** Align the projected top/bottom bounds with a vertical screen slope, without resizing the mark. */
export function wordmarkRiseToViewY(p: Placement, view: View, target: number, aspect: number, samples: Float64Array): number {
  const flat = p.shape.kind === 0
  const upLength = len3(p.up)
  const riseY = flat ? dot(p.up, view.up) / upLength : view.up[1]
  const riseZ = flat ? dot(p.up, view.forward) / upLength : view.forward[1]
  if (flat && Math.abs(riseZ) < 1e-6 && Math.abs(dot(p.right, view.forward)) < 1e-6 && Math.abs(riseY) > 1e-6) {
    const centre = add(p.centre, view.eye, -1)
    return (target * dot(centre, view.forward) - dot(centre, view.up)) / riseY
  }
  const steps = flat ? 1 : 8
  const shape = p.shape
  let count = 0
  for (let i = 0; i <= steps; i++) {
    const x = (i / steps - 0.5) * aspect
    const bearing = flat ? 0 : shape.bearing + x * shape.size / shape.radius * shape.flip
    const px = (flat ? p.centre[0] + x * p.right[0] : shape.axisX + Math.cos(bearing) * shape.radius) - view.eye[0]
    const py = (flat ? p.centre[1] + x * p.right[1] : shape.offset) - view.eye[1]
    const pz = (flat ? p.centre[2] + x * p.right[2] : shape.axisZ + Math.sin(bearing) * shape.radius) - view.eye[2]
    const y = px * view.up[0] + py * view.up[1] + pz * view.up[2]
    const z = px * view.forward[0] + py * view.forward[1] + pz * view.forward[2]
    const edgeY = riseY * (flat ? upLength : shape.size) / 2
    const edgeZ = riseZ * (flat ? upLength : shape.size) / 2
    samples[count++] = y + edgeY
    samples[count++] = z + edgeZ
    samples[count++] = y - edgeY
    samples[count++] = z - edgeZ
  }
  let rise = 0
  const limit = len3(view.eye) + p.sunDistance
  for (let step = 0; step < 5; step++) {
    let top = -Infinity, bottom = Infinity, topSlope = 0, bottomSlope = 0
    for (let i = 0; i < count; i += 2) {
      const y = samples[i], z = samples[i + 1]
      const depth = z + rise * riseZ
      if (depth <= 1e-3) return 0
      const screen = (y + rise * riseY) / depth
      const slope = (riseY * z - riseZ * y) / (depth * depth)
      if (screen > top) { top = screen; topSlope = slope }
      if (screen < bottom) { bottom = screen; bottomSlope = slope }
    }
    const error = target - (top + bottom) / 2
    if (Math.abs(error) < 1e-5) break
    const slope = (topSlope + bottomSlope) / 2
    if (Math.abs(slope) < 1e-6) return 0
    rise += error / slope
    if (!(Math.abs(rise) <= limit)) return 0
  }
  return rise
}

/** The camera's pose, as the galaxy keeps it. */
export interface Pose { yaw: number; pitch: number; reach: number; target: Vec3 }
/** Pose to view, the galaxy's own formula (Galaxy.camera). */
export function poseView(pose: Pose, tan: number): View {
  const cp = Math.cos(pose.pitch), eye: Vec3 = [pose.target[0] + Math.sin(pose.yaw) * cp * pose.reach, pose.target[1] + Math.sin(pose.pitch) * pose.reach, pose.target[2] + Math.cos(pose.yaw) * cp * pose.reach]
  const f = add(pose.target, eye, -1), fl = len3(f), forward = scale(f, 1 / fl)
  const r: Vec3 = [-forward[2], 0, forward[0]], rl = Math.sqrt(r[0] * r[0] + r[2] * r[2]) || 1, right = scale(r, 1 / rl)
  const up: Vec3 = [right[1] * forward[2] - right[2] * forward[1], right[2] * forward[0] - right[0] * forward[2], right[0] * forward[1] - right[1] * forward[0]]
  return { eye, forward, right, up, tan }
}

/**
 * A copy of the camera's pose that eases after it: the wordmark is placed from this, so it
 * holds still in space while the view swings, then glides back to its place. It never falls
 * more than LAG radians behind on the turn, or TILT_LAG on the tilt, so it stays on screen.
 */
export class WordmarkRig {
  pose: Pose | null = null
  private static readonly SECONDS = 0.9
  /** The trailing angles' speeds, radians per second (yaw, pitch). */
  private speed = [0, 0]
  /** The trailing angles before the soft limit (yaw, pitch): the spring's own state. */
  private trail = [0, 0]
  /**
   * Steps toward `goal`; returns true while it is still moving. `instant` (reduced motion, a first
   * frame) jumps there. Uses a progressive outward cushion (1 - (x/lag)^2) so fast rotational
   * flicks blend seamlessly into gliding with the camera without hitting a brick wall, paired with
   * a soft-saturated restoring pull so the return toward center feels smooth and unhurried instead
   * of snapping rapidly back. Comes to an exact rest so an idle lobby stops drawing.
   */
  step(goal: Pose, dt: number, instant: boolean): boolean {
    if (!this.pose || instant) {
      this.pose = { yaw: goal.yaw, pitch: goal.pitch, reach: goal.reach, target: [goal.target[0], goal.target[1], goal.target[2]] }
      this.speed[0] = 0; this.speed[1] = 0
      this.trail[0] = 0; this.trail[1] = 0
      return false
    }
    const p = this.pose
    if (
      this.trail[0] === 0 && this.trail[1] === 0 && this.speed[0] === 0 && this.speed[1] === 0
      && goal.yaw === p.yaw && goal.pitch === p.pitch && goal.reach === p.reach
      && goal.target[0] === p.target[0] && goal.target[1] === p.target[1] && goal.target[2] === p.target[2]
    ) return false
    const clampedDt = dt > 0 ? dt : 0
    const k = 1 - Math.exp(-clampedDt / WordmarkRig.SECONDS)
    const omega = logoSpring.value, zeta = logoDamping.value, lag0 = logoLag.value, lag1 = lag0 * 0.55
    // How far the goal moved since the last step, distributed evenly across 240 Hz sub-steps.
    let turn = goal.yaw - (p.yaw + this.trail[0]!)
    turn = Math.atan2(Math.sin(turn), Math.cos(turn))
    const move1 = goal.pitch - (p.pitch + this.trail[1]!)
    const steps = Math.max(1, Math.ceil(clampedDt * 240)), invSteps = 1 / steps, h = clampedDt * invSteps
    const omegaSq = omega * omega, twoZetaOmega = 2 * zeta * omega, threeOmega = 3 * omega
    for (let a = 0; a < 2; a++) {
      const lag = a === 0 ? lag0 : lag1, invLag = 1 / lag, stepMove = (a === 0 ? turn : move1) * invSteps
      const soft = lag * 0.9, invSoft = 1 / soft, maxX = lag * 0.998
      let x = this.trail[a]!, v = this.speed[a]!
      for (let i = 0; i < steps; i++) {
        // Outward motion cushions smoothly to 0 as |x| -> lag; inward motion responds immediately.
        const absX = Math.abs(x)
        const u = absX < lag ? absX * invLag : 1
        const u2 = u * u
        const cushion = x * stepMove > 0 ? 1 - u2 : 1
        x += stepMove * cushion
        // Bounded restoring pull keeps large deflections returning gracefully instead of whipping back.
        const pull = soft * Math.tanh(x * invSoft)
        const edgeBrake = x * v > 0 ? threeOmega * u2 : 0
        v += (-omegaSq * pull - (twoZetaOmega + edgeBrake) * v) * h
        x += v * h
        if (Math.abs(x) >= maxX) {
          x = Math.sign(x) * maxX
          if (x * v > 0) v = 0
        }
      }
      this.trail[a] = x
      this.speed[a] = v
    }
    p.yaw = goal.yaw; p.pitch = goal.pitch
    p.reach += (goal.reach - p.reach) * k
    p.target[0] += (goal.target[0] - p.target[0]) * k
    p.target[1] += (goal.target[1] - p.target[1]) * k
    p.target[2] += (goal.target[2] - p.target[2]) * k
    const still = Math.abs(this.trail[0]!) < 2e-4 && Math.abs(this.speed[0]!) < 2e-3
      && Math.abs(this.trail[1]!) < 2e-4 && Math.abs(this.speed[1]!) < 2e-3
    const tol = 1e-4 * goal.reach
    const tdx = goal.target[0] - p.target[0], tdy = goal.target[1] - p.target[1], tdz = goal.target[2] - p.target[2]
    const settled = still && Math.abs(goal.reach - p.reach) < tol && tdx * tdx + tdy * tdy + tdz * tdz < tol * tol
    if (still) { this.trail[0] = 0; this.trail[1] = 0; this.speed[0] = 0; this.speed[1] = 0 }
    if (settled) {
      p.yaw = goal.yaw; p.pitch = goal.pitch; p.reach = goal.reach
      p.target[0] = goal.target[0]; p.target[1] = goal.target[1]; p.target[2] = goal.target[2]
    } else { p.yaw = goal.yaw - this.trail[0]!; p.pitch = goal.pitch - this.trail[1]! }
    return !settled
  }
}
/** The trail as shown: soft-limited to ±lag (kept exported for external helpers). */
export const softTrail = (trail: number, lag: number) => lag * Math.tanh(trail / lag)

/**
 * Screen-distance attenuation for sun shafts lighting the wordmark, compensating tall portrait
 * viewports (and raised overlay headers such as Keep Mira, Welcome, and Updates) so the vertical
 * shaft gradient remains as vivid and animated as desktop landscape.
 */
export const MARK_VERTICAL_LIGHT_RELIEF = 0.35

export function markShaftEffectiveDistance(toSunX: number, toSunY: number, width: number, height: number): number {
  const aspectCompress = height > width && height > 0 ? Math.min(1, width / height) : 1
  const sy = toSunY * aspectCompress
  return Math.sqrt(toSunX * toSunX + sy * sy)
}

export function markLightVector(at: Vec3): Vec3 {
  const x = -at[0], y = -at[1] * MARK_VERTICAL_LIGHT_RELIEF, z = -at[2]
  const len = Math.sqrt(x * x + y * y + z * z) || 1
  const invLen = 1 / len
  return [x * invLen, y * invLen, z * invLen]
}

/**
 * GLSL for the galaxy's fragment shader, before main: the field, the wordmark's uniforms, and
 * markHit (where a ray meets the plane, in wordmark units, and how far along the ray),
 * markLightDir / markShaftDistance (consistent illumination when elevated on portrait screens),
 * and markShadow (the share of the light from the sun's point on the plane to this one that the
 * letters stop).
 */
const STUDY_PITCH_GLSL = import.meta.env.DEV ? `
uniform vec2 uMarkStudyPitch; // sin, cos
uniform float uMarkStudyPlane;
vec3 markPitchVec(vec3 v, float s) {
  if (s == 0.0) return v;
  vec3 a = normalize(uMarkRight);
  return v * uMarkStudyPitch.y + cross(a, v) * s + a * dot(a, v) * (1.0 - uMarkStudyPitch.y);
}
vec3 markUnpitchPoint(vec3 p) {
  if (uMarkStudyPitch.x == 0.0) return p;
  return uMarkCentre + markPitchVec(p - uMarkCentre, -uMarkStudyPitch.x);
}
` : ''

export const WORDMARK_SCENE_GLSL = `
${FIELD_GLSL}
uniform int uMarkMode; // 1 behind the sun, 2 in front of it, 3 and up lit by the shafts (see placeWordmark)
uniform vec4 uMarkShape; uniform vec4 uMarkShape2;  // Shape: kind, radius, bearing, size; offset, flip, axisX, axisZ
uniform int uMarkModePad; uniform vec3 uMarkCentre, uMarkRight, uMarkUp; uniform float uMarkOpacity, uMarkSun, uMarkWipe;
${STUDY_PITCH_GLSL}
vec3 markHit(vec3 eye, vec3 dir) {
  vec3 n = cross(uMarkRight, uMarkUp); float den = dot(dir, n);
  float t = abs(den) > 1e-9 ? dot(uMarkCentre - eye, n) / den : -1.0;
  if (t <= 0.0) return vec3(0.0, 0.0, t);
  vec3 p = eye + dir * t - uMarkCentre;
  return vec3(dot(p, uMarkRight) / dot(uMarkRight, uMarkRight), dot(p, uMarkUp) / dot(uMarkUp, uMarkUp), t);
}
// Where a ray meets the wordmark's surface, whichever shape it is: model x, y and the distance.
vec3 markSurface(vec3 eye, vec3 dir) {
  if (abs(uMarkShape.x) < 0.5) return markHit(eye, dir);
  ${import.meta.env.DEV ? 'eye = markUnpitchPoint(eye); dir = markPitchVec(dir, -uMarkStudyPitch.x);' : ''}
  float signK = sign(uMarkShape.x), radius = uMarkShape.y, invSize = 1.0 / uMarkShape.w;
  vec2 e = eye.xz - uMarkShape2.zw;
  // Upright cylinder: far wall when curving with the galaxy (+1), near wall when curving away (-1).
  float a = dot(dir.xz, dir.xz), b = dot(e, dir.xz), c = dot(e, e) - radius * radius, disc = b * b - a * c;
  if (disc < 0.0 || a < 1e-9) return vec3(0.0, 0.0, -1.0);
  float sd = sqrt(disc);
  float t = signK > 0.0
    ? (b >= 0.0 ? -c / max(b + sd, 1e-9) : (-b + sd) / a)
    : (b <= 0.0 ? c / max(-b + sd, 1e-9) : (-b - sd) / a);
  if (t <= 0.0) return vec3(0.0, 0.0, -1.0);
  vec3 p = eye + dir * t;
  vec2 rel = p.xz - uMarkShape2.zw;
  float turn = atan(rel.y, rel.x) - uMarkShape.z; turn = mod(turn + 3.14159265, 6.2831853) - 3.14159265;
  float along = turn * radius * invSize * uMarkShape2.y;
  float across = (p.y - uMarkShape2.x) * invSize;
  return vec3(along, across, t);
}
float markShadow(vec2 from, vec2 to) {
  // Only the stretch of the line inside the field can be blocked: clip it to the field's
  // rectangle first, so every sample falls where letters can be.
  vec2 dir = to - from, lo = uFieldBounds.xy, hi = uFieldBounds.xy + uFieldBounds.zw;
  vec2 inv = 1.0 / (abs(dir) + 1e-7) * sign(dir + 1e-9);
  vec2 t0 = (lo - from) * inv, t1 = (hi - from) * inv;
  float enter = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), 0.0), leave = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), 1.0);
  if (leave <= enter) return 0.0;
  // A shaft is stopped by the first letter it crosses: the deepest cover along the line.
  // The shadow is sharp just past a letter and widens with distance beyond it, and the
  // samples are jittered per pixel so their spacing never shows as bands.
  float blocked = 0.0, span = length(dir), jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float tStep = (leave - enter) * 0.05;
  float t = enter + jitter * tStep;
  vec2 p = from + dir * t, dp = dir * tStep;
  float soft = 0.008 + 0.05 * (1.0 - t) * span, dSoft = -0.05 * tStep * span;
  for (int i = 0; i < 20; i++, p += dp, soft += dSoft) {
    if (p.y > ${BAR_LINE.toFixed(4)}) {
      float wd = wordmarkDistance(p);
      if (wd < soft) {
        if (wd <= -soft) { blocked = 1.0; break; }
        float st = (soft - wd) / (2.0 * soft);
        blocked = max(blocked, st * st * (3.0 - 2.0 * st));
        if (blocked >= 0.999) break;
      }
    }
  }
  return blocked;
}
vec3 markLightDir(vec3 at) {
  return normalize(vec3(-at.x, -at.y * ${MARK_VERTICAL_LIGHT_RELIEF.toFixed(2)}, -at.z));
}
float markShaftDistance(vec2 toSun, vec2 size) {
  float portraitScale = size.y > size.x && size.y > 0.0 ? min(1.0, size.x / size.y) : 1.0;
  return length(vec2(toSun.x, toSun.y * portraitScale));
}`
