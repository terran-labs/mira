/**
 * The landmark answering whoever comes near it: one small state shared by its light
 * (MonumentSystem.ts, the inlay's accent colour) and its voice (src/audio/landmarkVoice.ts), so
 * the two can never drift apart.
 *
 * MonumentSystem steps it once a frame from the camera, which a chase camera keeps on the
 * vehicle, so its speed is the vehicle's speed. It works the same muted or before sound has
 * started; the voice only reads it.
 *
 * Pure: no Three.js, no DOM, nothing allocated per step.
 */
import { smoothstep } from './noise'

export interface LandmarkResonance {
  /** A landmark is placed in this world and its system is running. */
  active: boolean
  /** The landmark's resonant core (the image nearest the camera), world metres. */
  x: number
  y: number
  z: number
  /** Biome archetype (`MonumentPlacement.kind`) and per-landmark seed: they pick its chord. */
  kind: number
  seed: number
  /** Clearing radius, metres. */
  radius: number
  /** Metres from the camera to the core. */
  distance: number
  /** Camera speed, m/s, smoothed. */
  speed: number
  /** 0..1, how strongly the landmark is answering right now (attack fast, release slow). */
  swell: number
  /** The landmark's clock, seconds: its light breathes on sin(clock * BREATH_RATE). */
  clock: number
  /** `world.monumentEffect`, 0..2. 0 silences the voice and stills the answer. */
  effect: number
}

/** Radians per second of the inlay's slow breath (MonumentSystem's emissive `breath`). */
export const BREATH_RATE = 0.7
/** Seconds the swell takes to rise towards a stronger answer, and to fall back. */
const SWELL_ATTACK = 0.35
const SWELL_RELEASE = 3.2
/** Seconds the camera speed is smoothed over, and the speed past which it is a teleport or a seam. */
const SPEED_SMOOTH = 0.25
const MAX_SPEED = 400
/** Speeds (m/s) where the answer starts to grow and where it is full. */
const SPEED_QUIET = 3
const SPEED_FULL = 28

export const landmarkResonance: LandmarkResonance = {
  active: false, x: 0, y: 0, z: 0, kind: 0, seed: 0, radius: 15,
  distance: Infinity, speed: 0, swell: 0, clock: 0, effect: 1,
}

const finite = (v: number, fallback = 0) => (Number.isFinite(v) ? v : fallback)

/**
 * What the landmark wants to answer with at this instant, 0..1, before smoothing: near its
 * core and moving fast is everything; standing in its courtyard is a gentle quarter.
 */
export function resonanceDrive(distance: number, speed: number, radius: number): number {
  const r = Math.max(4, finite(radius, 15))
  const near = smoothstep(r * 2.6, r * 0.45, finite(distance, Infinity))
  const pace = smoothstep(SPEED_QUIET, SPEED_FULL, Math.abs(finite(speed)))
  return near * near * (0.25 + 0.75 * pace)
}

/** Advance the shared state by `dt` seconds with the camera at (cx, cy, cz). */
export function stepResonance(
  s: LandmarkResonance,
  dt: number,
  cx: number, cy: number, cz: number,
  last: { x: number; y: number; z: number; set: boolean },
): void {
  const step = Math.max(0, Math.min(0.25, finite(dt)))
  if (step > 0 && last.set) {
    const mdx = cx - last.x, mdy = cy - last.y, mdz = cz - last.z
    const moved = Math.sqrt(mdx * mdx + mdy * mdy + mdz * mdz) / step
    if (moved < MAX_SPEED) s.speed += (moved - s.speed) * Math.min(1, step / SPEED_SMOOTH)
  }
  last.x = cx; last.y = cy; last.z = cz; last.set = true
  s.speed = finite(s.speed)
  const dx = cx - s.x, dy = cy - s.y, dz = cz - s.z
  s.distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
  s.clock = finite(s.clock + step)
  const want = s.active && s.effect > 0 ? resonanceDrive(s.distance, s.speed, s.radius) : 0
  if (want !== s.swell) {
    const tau = want > s.swell ? SWELL_ATTACK : SWELL_RELEASE
    s.swell = Math.max(0, Math.min(1, finite(s.swell + (want - s.swell) * (1 - Math.exp(-step / tau)))))
  }
}
