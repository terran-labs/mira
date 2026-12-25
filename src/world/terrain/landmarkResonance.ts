/**
 * The landmark answering whoever comes near it: one small state shared by its light
 * (MonumentSystem.ts, the inlay's accent colour) and its voice (src/audio/landmarkVoice.ts), so
 * the two can never drift apart.
 *
 * MonumentSystem steps it once a frame from the camera, which a chase camera keeps on the
 * vehicle, so its speed is the vehicle's speed. It works the same muted or before sound has
 * started; the voice only reads it.
 *
 * The chorus (#939, `world.landmarkChorus`): each extra person gathered at the landmark adds a
 * voice and a step of light. Every client counts the same people from positions it already
 * holds (src/world/people.ts), so the room agrees with no message. `gathered` and `chorus` live
 * here beside the swell so the light and the voice read one number.
 *
 * Pure: no Three.js, no DOM, nothing allocated per step.
 */
import { nearestImage } from '../../../shared/wrap'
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
  /** People gathered here right now; one near the ring's outer edge counts in part. 0 with `world.landmarkChorus` off. */
  gathered: number
  /** The chorus, 1..4, smoothed: 1 is today's solo chord, each whole step above it one more voice. */
  chorus: number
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
  distance: Infinity, speed: 0, swell: 0, clock: 0, effect: 1, gathered: 0, chorus: 1,
}

const finite = (v: number, fallback = 0) => (Number.isFinite(v) ? v : fallback)

const INV_SPEED_SMOOTH = 1 / SPEED_SMOOTH

/**
 * What the landmark wants to answer with at this instant, 0..1, before smoothing: near its
 * core and moving fast is everything; standing in its courtyard is a gentle quarter.
 */
export function resonanceDrive(distance: number, speed: number, radius: number): number {
  const rRaw = finite(radius, 15)
  const r = rRaw > 4 ? rRaw : 4
  const d = finite(distance, Infinity)
  const outer = r * 2.6
  if (d >= outer) return 0
  const near = smoothstep(outer, r * 0.45, d)
  const sp = finite(speed)
  const pace = smoothstep(SPEED_QUIET, SPEED_FULL, sp < 0 ? -sp : sp)
  return near * near * (0.25 + 0.75 * pace)
}

/** The gather ring, in clearing radii: the edge `resonanceDrive` already answers from. Inside it a person counts whole. */
export const GATHER_FULL = 2.6
/** Beyond the ring a person's share eases away, to nothing here, so somebody on the edge is never a step in the sound. */
export const GATHER_NONE = 3
/** Voices the chorus can reach. A fifth to twelfth person adds nothing louder. */
export const CHORUS_MAX = 4
/**
 * Seconds (time constants) the chorus takes to rise to a new arrival and to let one go. The second
 * and third person's voices are in within about 0.8 s: any slower and, over a world's score, they
 * pass for one of the score's own swells. The fourth person's overtone opens slowly.
 */
const CHORUS_RISE = 0.25
const CHORUS_RISE_TOP = 0.85
const CHORUS_FALL = 1.7
/** Inlay brightening per added voice, as a share of the accent colour. */
const CHORUS_LIGHT_STEP = 0.2

/** Somebody with a place in the world: `WorldPerson` without importing the game. */
export interface GatherPerson { id: number; x: number; y: number; z: number }

/**
 * How many of `people` are gathered at the landmark: each counts 1 inside the ring and less across
 * its edge. It depends on where they are now and on nothing before, so somebody who has just joined
 * the room hears what everybody else hears. `worldSize` wraps a landmark near the map seam (0 for a
 * world that does not wrap).
 */
export function countGathered(s: LandmarkResonance, people: readonly GatherPerson[], worldSize: number): number {
  if (!s.active || !Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z)) return 0
  const rRaw = finite(s.radius, 15)
  const r = rRaw > 4 ? rRaw : 4
  const full = r * GATHER_FULL, none = r * GATHER_NONE
  let count = 0
  for (let i = 0; i < people.length; i++) {
    const p = people[i]
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue
    const dx = (worldSize > 0 ? nearestImage(p.x, s.x, worldSize) : p.x) - s.x
    const dz = (worldSize > 0 ? nearestImage(p.z, s.z, worldSize) : p.z) - s.z
    const dy = p.y - s.y
    // Written from the far edge in, so a distance that is not a number is nobody.
    count += smoothstep(none, full, Math.sqrt(dx * dx + dy * dy + dz * dz))
  }
  return count
}

/**
 * Ease the chorus towards `gathered` people: quick to welcome, slow to let go. With nobody or one
 * person, a silenced landmark or a bad number, it settles on 1, which is today's chord.
 */
export function stepChorus(s: LandmarkResonance, dt: number, gathered: number): void {
  const rawStep = finite(dt)
  const step = rawStep < 0 ? 0 : rawStep > 0.25 ? 0.25 : rawStep
  const n = finite(gathered)
  s.gathered = n > 0 ? n : 0
  const want = s.active && s.effect > 0 ? Math.max(1, Math.min(CHORUS_MAX, s.gathered)) : 1
  const now = finite(s.chorus, 1)
  const tau = want <= now ? CHORUS_FALL : now < CHORUS_MAX - 1 ? CHORUS_RISE : CHORUS_RISE_TOP
  let next = now + (want - now) * (1 - Math.exp(-step / tau))
  if (Math.abs(want - next) < 1e-3) next = want
  s.chorus = next < 1 ? 1 : next > CHORUS_MAX ? CHORUS_MAX : finite(next, 1)
}

/** How present voice `k` (2, 3 or 4) is, 0..1, so voices cross in and out without a step. */
export function chorusVoice(chorus: number, k: number): number {
  return smoothstep(0, 1, finite(chorus, 1) - (k - 1))
}

/** What the chorus adds to the inlay's brightness, as a share of its accent: 0 for one person. */
export function chorusLight(chorus: number): number {
  const c = finite(chorus, 1)
  return (c < 1 ? 0 : c > CHORUS_MAX ? CHORUS_MAX - 1 : c - 1) * CHORUS_LIGHT_STEP
}

/** Advance the shared state by `dt` seconds with the camera at (cx, cy, cz). */
export function stepResonance(
  s: LandmarkResonance,
  dt: number,
  cx: number, cy: number, cz: number,
  last: { x: number; y: number; z: number; set: boolean },
): void {
  const rawStep = finite(dt)
  const step = rawStep < 0 ? 0 : rawStep > 0.25 ? 0.25 : rawStep
  const camFinite = Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)
  if (camFinite) {
    if (step > 0 && last.set && Number.isFinite(last.x) && Number.isFinite(last.y) && Number.isFinite(last.z)) {
      const mdx = cx - last.x, mdy = cy - last.y, mdz = cz - last.z
      const moved = Math.sqrt(mdx * mdx + mdy * mdy + mdz * mdz) / step
      if (moved < MAX_SPEED) {
        const k = step * INV_SPEED_SMOOTH
        s.speed += (moved - s.speed) * (k < 1 ? k : 1)
      }
    }
    last.x = cx; last.y = cy; last.z = cz; last.set = true
  }
  s.speed = finite(s.speed)
  if (camFinite && Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.z)) {
    const dx = cx - s.x, dy = cy - s.y, dz = cz - s.z
    s.distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
  } else {
    s.distance = Infinity
  }
  s.clock = finite(s.clock + step)
  const want = s.active && s.effect > 0 ? resonanceDrive(s.distance, s.speed, s.radius) : 0
  if (want !== s.swell) {
    const tau = want > s.swell ? SWELL_ATTACK : SWELL_RELEASE
    const next = finite(s.swell + (want - s.swell) * (1 - Math.exp(-step / tau)))
    s.swell = next < 0 ? 0 : next > 1 ? 1 : next
  }
}
