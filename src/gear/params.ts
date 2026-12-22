/**
 * Tag beam parameters. Players see "tag beams": a harmless beam that tags whoever it touches.
 * The ids, file names and protocol keep the older word "laser"; only labels changed.
 * Kept free of Three.js so the room server can import and validate them.
 * Defaults and ranges are the original's (Settings.js 71-73, sliders 804-822).
 */
import { defineParam } from '../../shared/params'

export const laserSpeed = defineParam({
  id: 'laser.speed', label: 'Plasma Tag speed', group: 'Tag beams', scope: 'world',
  default: 180, min: 20, max: 340, step: 1,
})

/** Original applied `laserGrav * 20` m/s^2 of drop, so 1 is a steep lob. */
export const laserGravity = defineParam({
  id: 'laser.gravity', label: 'Plasma Tag arc', group: 'Tag beams', scope: 'world',
  default: 0, min: 0, max: 1, step: 0.01,
})

/** 0 dies on impact, 1 bounces off the ground at full speed. */
export const laserRicochet = defineParam({
  id: 'laser.ricochet', label: 'Plasma Tag bounce', group: 'Tag beams', scope: 'world',
  default: 0, min: 0, max: 1, step: 0.01,
})

/** Seconds between shots. The original laser fired every 0.25 s (VehicleMe.js 66). */
export const laserInterval = defineParam({
  id: 'laser.interval', label: 'Plasma Tag interval', group: 'Tag beams', scope: 'world',
  default: 0.25, min: 0.1, max: 2, step: 0.05,
})

export const lasersAllowed = defineParam({
  id: 'laser.allowed', label: 'Plasma Tag allowed', group: 'Tag beams', scope: 'world',
  default: true,
})

/** Lifetime in seconds, from the original Rocket.js 65: faster lasers live shorter. */
export function laserLifetime(speed: number): number {
  const t = Math.min(1, Math.max(0, speed * 0.003))
  return 13 + (5 - 13) * t
}

/**
 * Under water (#733, the owner, 15 December 2026: "Lasers should be much, much more gentler
 * underwater. More like little glowing clouds... Slower."). A shot that goes into water slows to
 * this speed, metres a second, and drifts on as a soft glowing puff until it has run
 * `laser.waterRange` metres under the surface. World scope: every client flies every shot from the
 * same origin, direction and fire time, so the speed under water must be the same for all of them.
 */
export const laserWaterSpeed = defineParam({
  id: 'laser.waterSpeed', label: 'Plasma Tag speed under water', group: 'Tag beams', scope: 'world',
  default: 10, min: 1, max: 60, step: 0.5,
})

/** Metres a shot (tag or Thunder) runs under water before it fades away. */
export const laserWaterRange = defineParam({
  id: 'laser.waterRange', label: 'Beam reach under water', group: 'Tag beams', scope: 'world',
  default: 30, min: 2, max: 120, step: 1,
})

/**
 * The longest a shot can spend under water, seconds: its whole underwater reach at the slower of
 * the two underwater speeds. The room adds it to a shot's lifetime when it judges whether a hit
 * came in time, so a slow hit under water still counts.
 */
export function underwaterSeconds(range: number, tagSpeed: number, thunderSpeed: number): number {
  const slowest = Math.max(0.5, Math.min(tagSpeed, thunderSpeed))
  return Math.max(0, range) / slowest
}
