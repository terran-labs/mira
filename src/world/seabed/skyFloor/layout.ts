/**
 * The whales' sky floor (issue #1089): how the sky is laid on the seabed. Pure numbers, no renderer.
 *
 * A ground plan with the zenith at the centre. A light at compass bearing A and angle z from
 * straight up lies `radius * z / 90 degrees` from the centre stone, in direction A. So every
 * marker lies in its light's direction: the floor is a map read below and checked from the
 * surface, since the sky cannot be seen from 60 m down. The horizon is the ring at `radius`. A world below
 * the horizon goes round a little outside the ring, from the bearing where it set to the one where
 * it will rise, as it passes under the planet.
 *
 * Directions are the sky's own (src/world/sky/skyMath.ts): unit vectors, Y up, +X east, -Z north.
 */

/** How far outside the horizon ring the nadir lies, as a fraction of the ring's radius. */
export const BELOW_HORIZON_SHELF = 0.22

const HALF_PI = Math.PI / 2

/** Where on the floor the light in `direction` lies, metres from the centre stone, in world X and Z. */
export function skyToFloor(direction: readonly [number, number, number], radius: number, out: { x: number; z: number }): { x: number; z: number } {
  const dx = direction[0], dy = direction[1], dz = direction[2]
  const flat = Math.hypot(dx, dz)
  const zenith = Math.atan2(flat, dy) // 0 overhead, 90 degrees on the horizon, 180 underfoot
  const t = zenith / HALF_PI
  // Above the horizon: equal steps of angle are equal steps of floor. Below: the same, squeezed onto the shelf.
  const reach = radius * (t <= 1 ? t : 1 + (t - 1) * BELOW_HORIZON_SHELF)
  if (flat < 1e-9) { out.x = 0; out.z = 0; return out }
  out.x = dx / flat * reach
  out.z = dz / flat * reach
  return out
}

/** 0 for a world under the horizon, 1 once it is clear of it, eased over the few degrees a disc takes to rise. */
export function risen(direction: readonly [number, number, number]): number {
  const t = Math.min(1, Math.max(0, (direction[1] + 0.03) / 0.15))
  return t * t * (3 - 2 * t)
}

/** A fixed coral knob of the chart: its place from the centre, its size, and which part of the chart it is. */
export interface ChartKnob { x: number; z: number; size: number; part: 'horizon' | 'ring' | 'spoke' | 'north' }

/**
 * The fixed chart the stones travel over: the horizon ring, rings at 30 and 60 degrees of
 * altitude, and four spokes to the compass points. North carries one larger head, so the floor
 * has a way up. Grown coral, so no two knobs are quite alike or quite on the line.
 */
export function chartKnobs(radius: number, seed: number, detail: number): ChartKnob[] {
  const knobs: ChartKnob[] = []
  const rand = mulberry(seed ^ 0x5f1a)
  const ring = (r: number, spacing: number, part: ChartKnob['part'], size: number) => {
    const n = Math.max(8, Math.round(2 * Math.PI * r / spacing))
    for (let i = 0; i < n; i++) {
      const a = (i + (rand() - 0.5) * 0.3) / n * 2 * Math.PI
      const rr = r + (rand() - 0.5) * 0.35
      knobs.push({ x: Math.sin(a) * rr, z: -Math.cos(a) * rr, size: size * (0.8 + rand() * 0.45), part })
    }
  }
  ring(radius, 2.1, 'horizon', 0.34)
  // North on the horizon: -Z.
  knobs.push({ x: 0, z: -radius - 1.1, size: 0.85, part: 'north' })
  if (detail >= 1) {
    ring(radius * 2 / 3, 2.6, 'ring', 0.22)
    ring(radius / 3, 2.6, 'ring', 0.22)
    for (let s = 0; s < 4; s++) {
      const a = s * HALF_PI
      for (let r = 3.2; r < radius - 1.2; r += 2.7) {
        // Leave the two inner rings' own knobs to mark the crossings.
        if (Math.abs(r - radius / 3) < 1.2 || Math.abs(r - radius * 2 / 3) < 1.2) continue
        const j = (rand() - 0.5) * 0.3
        knobs.push({ x: Math.sin(a) * r + Math.cos(a) * j, z: -Math.cos(a) * r + Math.sin(a) * j, size: 0.17 * (0.8 + rand() * 0.4), part: 'spoke' })
      }
    }
  }
  return knobs
}

/** Small seeded generator, the same on every client. */
export function mulberry(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
