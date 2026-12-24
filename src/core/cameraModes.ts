/**
 * Canonical camera modes and legacy-index compatibility helpers (#777).
 *
 * Kept free of Three.js, Rapier, and DOM imports so UI, settings, toasts, and
 * resume logic can share one source of truth without pulling in runtime engines.
 *
 * Legacy mode 2 (the former separate Orbit mode) maps cleanly into unified
 * Orbit (0), preserving saved sessions, URL overrides, and older helpers while
 * keeping Stationary (3) and Roam (4) unambiguous.
 */

export const CAMERA_MODE = {
  orbit: 0,
  ride: 1,
  stationary: 3,
  roam: 4,
} as const

export type CameraMode = (typeof CAMERA_MODE)[keyof typeof CAMERA_MODE]

/** Active camera mode cycle order for the C key and Settings UI. */
export const CAMERA_MODE_CYCLE: readonly [CameraMode, ...CameraMode[]] = [
  CAMERA_MODE.orbit,
  CAMERA_MODE.ride,
  CAMERA_MODE.stationary,
  CAMERA_MODE.roam,
]

/** Legacy numeric values mapped to their unified canonical camera mode. */
export const CAMERA_MODE_ALIASES: Readonly<Record<number, CameraMode>> = {
  2: CAMERA_MODE.orbit,
}

export const CAMERA_MODE_CHOICES: readonly { value: CameraMode; label: 'Orbit' | 'Ride' | 'Stationary' | 'Roam' }[] = [
  { value: CAMERA_MODE.orbit, label: 'Orbit' },
  { value: CAMERA_MODE.ride, label: 'Ride' },
  { value: CAMERA_MODE.stationary, label: 'Stationary' },
  { value: CAMERA_MODE.roam, label: 'Roam' },
]

/** Normalize any raw or legacy camera.mode value into one of the four active modes. */
export function normalizeCameraMode(mode: number): CameraMode {
  if (!Number.isFinite(mode)) return CAMERA_MODE.orbit
  const rounded = Math.round(mode)
  if (rounded === CAMERA_MODE.ride) return CAMERA_MODE.ride
  if (rounded === CAMERA_MODE.stationary) return CAMERA_MODE.stationary
  if (rounded === CAMERA_MODE.roam) return CAMERA_MODE.roam
  return CAMERA_MODE.orbit
}

/** Advance through the four active camera modes: Orbit -> Ride -> Stationary -> Roam -> Orbit. */
export function nextCameraMode(mode: number): CameraMode {
  const current = normalizeCameraMode(mode)
  const index = CAMERA_MODE_CYCLE.indexOf(current)
  return CAMERA_MODE_CYCLE[(index + 1) % CAMERA_MODE_CYCLE.length]
}

/** Human-readable display name for any canonical or legacy camera mode. */
export function cameraModeName(mode: number): 'Orbit' | 'Ride' | 'Stationary' | 'Roam' {
  const current = normalizeCameraMode(mode)
  if (current === CAMERA_MODE.ride) return 'Ride'
  if (current === CAMERA_MODE.stationary) return 'Stationary'
  if (current === CAMERA_MODE.roam) return 'Roam'
  return 'Orbit'
}
