/**
 * The dry inside of the player's cockpit (issue 424).
 *
 * The water is one open surface with no idea of what is sealed. A vehicle sinking through it
 * had the sea drawn straight through its cockpit: a sheet of water across the driver's lap,
 * inside a canopy that is plainly keeping the sea out. The owner asked for "some kind of
 * negative boolean space that doesn't render water surfaces inside vehicles".
 *
 * This is that space, in closed form: one rounded box per vehicle, in the vehicle's own frame,
 * fitted inside its tub and canopy. A water fragment whose world position lies inside it is
 * discarded. No texture, no depth prepass, no stencil: one matrix and two vectors, refreshed
 * once a frame for the vehicle the player drives.
 *
 * It has to discard, not fade. With refraction on, the water draws itself whole over a copy of
 * the scene (refraction.ts ends with alpha 1), so an opacity of 0 would still paint the bent
 * copy over the cockpit.
 *
 * The box sits a little inside the glass, so the sea still meets the outside of the hull and
 * canopy. Only what is inside the box is cut: once the vehicle is under, the surface overhead
 * is not in the box and is drawn whole.
 *
 * Always compiled into the water's shader and gated by a uniform, so switching it (or changing
 * vehicle) builds nothing in play. Off, the shader skips the test and draws what it always drew.
 */
import { Matrix4, Vector4 } from 'three/webgpu'
import { movedInFrame } from '../../core/movedInFrame'
import { abs, Discard, float, Fn, If, length, max, renderGroup, uniform, vec3, vec4 } from 'three/tsl'
import { waterVehicleCutout } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** A rounded box in the vehicle's frame (+X right, +Y up, -Z forward), metres. */
export interface CockpitVolume {
  /** The box's middle. */
  centre: readonly [number, number, number]
  /** Half its width, height and length, out to the rounded faces. */
  half: readonly [number, number, number]
  /** The radius its edges and corners are rounded by. At most the least half extent. */
  radius: number
}

/**
 * Fitted on 8 December 2026 against the generated level 0 geometry: the canopy's vertices and
 * the tub's bounds. Each stays within about 2 cm of the inside of its canopy's glass; below the
 * canopy's rim it may reach into the hull, which is opaque and hides it.
 *
 *  - Buggy: tub x 0.43, y 0.42 to 0.84, z -0.67 to 0.71; canopy x 0.51, y 0.67 to 1.05,
 *    z -0.83 to 0.98, raked in to z -0.53 at the top of the screen. Eye at (0, 0.94, 0).
 *  - Jet: canopy x 0.27, y -0.03 to 0.61, z -2.50 to -0.60, tapering to the nose. Eye at
 *    (0, 0.36, -1.38).
 *  - Hovercraft: canopy x 0.64 at its rim (y 0.45 to 0.57), up to y 1.16, z -1.37 to 0.43.
 *    Eye at (0, 0.82, -0.63).
 *
 *  - Omega (issue 451, fitted to the body as built, not yet seen in a browser): the cabin
 *    between its side glass (x 0.95), from the floor pan (y -0.42) to the underside of the
 *    roof frame (y 0.95), from the screen (z -0.95) to the cabin's rear wall (z 1.92). Eye at
 *    (-0.45, 0.76, -0.62). The six-wheeler's cabin runs 1.3 m further back than this.
 *
 * The tank has no open cockpit to keep dry and is not listed.
 */
const BUGGY: CockpitVolume = { centre: [0, 0.71, 0.11], half: [0.39, 0.30, 0.68], radius: 0.30 }
export const COCKPIT_VOLUMES: Readonly<Record<string, CockpitVolume>> = {
  buggy: BUGGY,
  // The same generated body under its other name.
  'buggy-syn3h': BUGGY,
  jet: { centre: [0, 0.28, -1.40], half: [0.19, 0.24, 0.60], radius: 0.19 },
  hovercraft: { centre: [0, 0.74, -0.50], half: [0.42, 0.34, 0.58], radius: 0.32 },
  omega: { centre: [0, 0.22, 0.64], half: [0.78, 0.66, 1.56], radius: 0.24 },
}

/** The volume for a kind of vehicle, or null where it has none. */
export const cockpitVolumeOf = (kind: string): CockpitVolume | null => COCKPIT_VOLUMES[kind] ?? null

/**
 * Signed distance from a point in the vehicle's frame to the volume's surface, metres: negative
 * inside. The shader below is this, term for term.
 */
export function cockpitDistance(x: number, y: number, z: number, v: CockpitVolume): number {
  const r = v.radius
  const qx = Math.abs(x - v.centre[0]) - (v.half[0] - r)
  const qy = Math.abs(y - v.centre[1]) - (v.half[1] - r)
  const qz = Math.abs(z - v.centre[2]) - (v.half[2] - r)
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0))
  return outside + Math.min(Math.max(qx, qy, qz), 0) - r
}

/**
 * Whether a world point is inside the cockpit of a vehicle whose inverse world matrix is
 * `inverse` (column-major, as Matrix4.elements). False with the cutout off, with no volume, and
 * for anything not finite.
 */
export function insideCockpit(
  wx: number, wy: number, wz: number, inverse: ArrayLike<number>, volume: CockpitVolume | null, on = true,
): boolean {
  if (!on || !volume) return false
  const e = inverse
  const x = e[0] * wx + e[4] * wy + e[8] * wz + e[12]
  const y = e[1] * wx + e[5] * wy + e[9] * wz + e[13]
  const z = e[2] * wx + e[6] * wy + e[10] * wz + e[14]
  const d = cockpitDistance(x, y, z, volume)
  return Number.isFinite(d) && d < 0
}

/** What the cutout needs of the vehicle the player drives. */
export interface CutoutSubject {
  readonly kind: string
  readonly object: { readonly matrixWorld: Matrix4 }
  /**
   * Optional per-vehicle dynamic cockpit volume hook (issue 424). Checked before falling back to
   * `cockpitVolumeOf(vehicle.kind)`: returning a `CockpitVolume` cuts that live volume (e.g.
   * Cyber Standard/Leviathan sealed cabin), while returning `null` explicitly disables the cutout
   * (e.g. Omega with its convertible roof panels removed so water fills the open interior).
   */
  readonly cockpitCutout?: () => CockpitVolume | null
}

let subject: (() => CutoutSubject | null | undefined) | null = null
let liquidCheck: ((x: number, y: number, z: number) => boolean) | null = null

/** Name the vehicle whose cockpit stays dry: read each frame, so a vehicle swap needs no call. Null clears it. */
export function setCutoutSubject(
  read: (() => CutoutSubject | null | undefined) | null,
  nearLiquid?: ((x: number, y: number, z: number) => boolean) | null,
): void {
  subject = read
  liquidCheck = nearLiquid ?? null
}

const inverse = new Matrix4()
const box = new Vector4(0, 0, 0, 0)
const offset = new Vector4(0, 0, 0, 0)
let cockpitTopY = -Infinity
let refreshed = -1

/**
 * Immediately refresh the cutout state for CPU-side particle/bubble exclusion (#534) using the
 * current subject's live world matrix. Returns true while a cockpit cutout is active.
 */
export function syncCutout(): boolean {
  const vehicle = waterVehicleCutout.value > 0 ? subject?.() : null
  const volume = vehicle
    ? (typeof vehicle.cockpitCutout === 'function' ? vehicle.cockpitCutout() : cockpitVolumeOf(vehicle.kind))
    : null
  if (!vehicle || !volume) {
    box.w = 0
    cockpitTopY = -Infinity
    return false
  }
  const m = vehicle.object.matrixWorld.elements
  if (liquidCheck) {
    if (!liquidCheck(m[12], m[13], m[14])) {
      box.w = 0
      cockpitTopY = -Infinity
      return false
    }
  }
  inverse.copy(vehicle.object.matrixWorld).invert()
  const e = inverse.elements
  let sum = 0
  for (let i = 0; i < 16; i++) sum += Math.abs(e[i])
  if (!Number.isFinite(sum) || sum === 0) {
    box.w = 0
    cockpitTopY = -Infinity
    return false
  }
  const centreWorldY = m[1] * volume.centre[0] + m[5] * volume.centre[1] + m[9] * volume.centre[2] + m[13]
  const topExtentY = Math.abs(m[1]) * volume.half[0] + Math.abs(m[5]) * volume.half[1] + Math.abs(m[9]) * volume.half[2]
  cockpitTopY = centreWorldY + topExtentY
  box.set(volume.half[0], volume.half[1], volume.half[2], 1)
  offset.set(volume.centre[0], volume.centre[1], volume.centre[2], volume.radius)
  return true
}

/** World-space roof height (metres) of the currently active cockpit cutout, or -Infinity when inactive (#424). */
export function activeCockpitTopY(): number {
  return box.w > 0.5 ? cockpitTopY : -Infinity
}

/**
 * Whether a world point (expanded by `margin`, e.g. a bubble or mote radius) lies inside the
 * currently active cockpit cutout (#534). Uses the latest state from `refreshCutout`/`syncCutout`.
 */
export function isInsideActiveCockpit(wx: number, wy: number, wz: number, margin = 0): boolean {
  if (box.w <= 0.5) return false
  const e = inverse.elements
  const x = e[0] * wx + e[4] * wy + e[8] * wz + e[12]
  const y = e[1] * wx + e[5] * wy + e[9] * wz + e[13]
  const z = e[2] * wx + e[6] * wy + e[10] * wz + e[14]
  const r = offset.w
  const qx = Math.abs(x - offset.x) - (box.x - r)
  const qy = Math.abs(y - offset.y) - (box.y - r)
  const qz = Math.abs(z - offset.z) - (box.z - r)
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0))
  const d = outside + Math.min(Math.max(qx, qy, qz), 0) - r
  return Number.isFinite(d) && d < margin
}

/** Once a frame, whichever uniform is asked first. Exported for tests. */
export function refreshCutout(frameId: number): { inverse: Matrix4; box: Vector4; offset: Vector4 } {
  if (frameId === refreshed && refreshedPlaces === movedInFrame.places) return state
  refreshed = frameId; refreshedPlaces = movedInFrame.places
  syncCutout()
  return state
}
const state = { inverse, box, offset }
let refreshedPlaces = -1

type Frame = { frameId: number }
/** The vehicle's inverse world matrix. */
const cutoutInvMatrix = uniform(inverse).setGroup(renderGroup).onRenderUpdate((frame: Frame) => { refreshCutout(frame.frameId) })
/** Half extents, and 1 in w while a cockpit is being kept dry. */
const cutoutBox = uniform(box).setGroup(renderGroup).onRenderUpdate((frame: Frame) => { refreshCutout(frame.frameId) })
/** The box's middle in the vehicle's frame, and its corner radius in w. */
const cutoutOffset = uniform(offset).setGroup(renderGroup).onRenderUpdate((frame: Frame) => { refreshCutout(frame.frameId) })

/**
 * Returns 0 when `worldPosition` lies inside (or within `margin` metres of) the active
 * vehicle cockpit volume, and 1 otherwise. Safe in both vertex and fragment stages (#534).
 */
export const outsideCockpit = Fn(([worldPosition, margin]: [N, N]) => {
  const keep = float(1).toVar()
  If((cutoutBox as N).w.greaterThan(0.5), () => {
    const local = (cutoutInvMatrix as N).mul(vec4(worldPosition, 1)).xyz
    const radius = (cutoutOffset as N).w
    const q: N = abs(local.sub((cutoutOffset as N).xyz)).sub((cutoutBox as N).xyz.sub(radius)).toVar()
    const distance = length(max(q, vec3(0))).add(max(q.x, max(q.y, q.z)).min(float(0))).sub(radius)
    If(distance.lessThan(margin), () => { keep.assign(0) })
  })
  return keep
})

/**
 * Passes `colour` through, discarding the fragment where `worldPosition` (the flat world, as the
 * vehicle's matrix is) lies inside the player's cockpit. For the fragment stage.
 */
export const cutCockpit = Fn(([colour, worldPosition]: [N, N]) => {
  If((cutoutBox as N).w.greaterThan(0.5), () => {
    const local = (cutoutInvMatrix as N).mul(vec4(worldPosition, 1)).xyz
    const radius = (cutoutOffset as N).w
    const q: N = abs(local.sub((cutoutOffset as N).xyz)).sub((cutoutBox as N).xyz.sub(radius)).toVar()
    const distance = length(max(q, vec3(0))).add(max(q.x, max(q.y, q.z)).min(float(0))).sub(radius)
    Discard(distance.lessThan(0))
  })
  return colour
})
