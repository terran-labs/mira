/**
 * The planet's outline from above (#607): ease the terrain's drawn relief toward the drawn sphere
 * near the limb, so the land meets the sky's smooth ground there instead of standing proud of it.
 *
 * curve.ts draws the flat, wrapping world on a sphere of radius R; the clipmap draws the land within
 * half a tile of the camera's ground point, and the sky (AlienSkyMesh) draws the sphere's smooth
 * ground beyond it. A point at ground distance d is at the angle t = d / R round the planet. From a
 * height h over the sphere the limb is at the angle
 *
 *   L(h) = acos(R / (R + h))
 *
 * and relief of height H standing at the angle t can show over the limb up to t = L(h) + B, where
 * B = acos(R / (R + H)). On Desert 2 (R 770 m) the ring of mesas within 752 m of the camera stood on
 * the outline from 700 m up and was the planet's outline from 2 km, while the sky's ground beyond the
 * tile is smooth: a cylinder of crags round a ball.
 *
 * What this changes and what it never does:
 *  - Drawn heights only, as curve.ts does. The physics, the ground under a wheel and every CPU height
 *    are the flat world's, untouched.
 *  - Nothing for a camera low enough that it cannot see where the land ends. The land's edge nearest
 *    the camera is half a tile away, at the angle E = halfTile / R, and the farthest relief the camera
 *    can see stands at L(h) + B. While L(h) + B < E the land runs past everything the camera can see,
 *    so no seam can show and the ease is exactly 0. That gives the altitude below which nothing changes,
 *
 *     h0 = R / cos(E - B) - R        (0 when E <= B: then the gate is closed only at h = 0),
 *
 *    derived from the tile, the radius and the world's highest relief, not tuned. It opens
 *    continuously from h0 and is fully open once the bare limb itself reaches the land's edge,
 *    L(h) = E. For example, a 2,048 m tile at roundness 0.75 (R 770 m) with 230 m of relief gives h0 of
 *    about 190 m, and the gate is full at about 2,450 m.
 *  - Nothing near the camera: each vertex is eased by its own angle t, from `startAngle` before the
 *    limb (0 there) to the limb (full), so a mesa a player drives or flies among is far inside the band.
 *  - No pop. The gate is a smoothstep in L(h), the band follows L(h), and the vertex weight is a
 *    smoothstep in t: all continuous in the camera's height and independent of where it looks.
 *
 * Pure maths, no renderer imports; clipmapField.ts applies it per vertex and clipmap.ts sets it once a
 * frame. tests/world/limb-ease.test.ts holds the rules above.
 *
 * Two ways to set the band, under comparison on #607: a fixed angle before the limb
 * (terrain.limbEaseStart), or the grazing angle at the vertex (terrain.limbEaseMode 1,
 * terrain.limbEaseReach). One of them will be deleted once the frames decide.
 */

/** Hermite smoothstep, 0 at or below `lo`, 1 at or above `hi`. */
function smoothstep(lo: number, hi: number, x: number): number {
  if (!(hi > lo)) return x >= hi ? 1 : 0
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

/** The angle round the planet to the limb seen from `height` metres over a sphere of radius `radius`. */
export function limbAngle(radius: number, height: number): number {
  if (!(radius > 0) || !(height > 0)) return 0
  return Math.acos(radius / (radius + height))
}

export interface LimbEaseInput {
  /** The drawn sphere's radius, metres (1 / curveFactor()); Infinity or 0 when the world is flat. */
  radius: number
  /** The camera's height over the drawn sphere, metres (its y: the sphere's surface is y 0). */
  height: number
  /** Half the clipmap's tile, metres: how far from the camera's ground point the land is drawn. */
  halfTile: number
  /** The world's highest relief over the sphere, metres. */
  relief: number
  /** terrain.limbEase: 0 off, 1 the land lies on the sphere at the limb. */
  strength: number
  /** terrain.limbEaseStart, degrees before the limb at which the ease begins (mode 0). */
  startDegrees: number
  /** terrain.limbEaseMode: 0 a fixed angle before the limb, 1 by grazing angle (see limbWeight). */
  mode?: number
  /** terrain.limbEaseReach, the grazing angle (degrees) at and above which nothing is eased (mode 1). */
  reachDegrees?: number
}

export interface LimbEase {
  /** Overall weight, 0 to strength: 0 means the shader skips the ease entirely. */
  gain: number
  /** Angle round the planet (radians) at which a vertex's ease begins, and where it is full. */
  from: number
  to: number
  /** 1 when the band is by grazing angle. */
  mode: number
  /** The camera's height over the sphere and the drawn radius, for the grazing angle (mode 1). */
  height: number
  radius: number
  /** Sine of the reach: a vertex seen at this grazing angle or more is not eased (mode 1). */
  sinReach: number
}

/** The altitude (metres over the sphere) below which the ease is exactly 0. */
export function limbEaseFloor(radius: number, halfTile: number, relief: number): number {
  if (!(radius > 0) || !Number.isFinite(radius)) return Infinity
  const edge = halfTile / radius
  const over = limbAngle(radius, Math.max(0, relief))
  const open = edge - over
  if (!(open > 0)) return 0
  if (open >= Math.PI / 2) return Infinity
  return radius / Math.cos(open) - radius
}

/** This frame's ease, from the camera's height. Allocation free when `out` is passed. */
export function limbEase(input: LimbEaseInput, out: LimbEase = { gain: 0, from: 0, to: 0, mode: 0, height: 0, radius: 0, sinReach: 1 }): LimbEase {
  const { radius, height, halfTile, relief, strength, startDegrees } = input
  out.gain = 0
  out.from = 0
  out.to = 0
  out.mode = input.mode === 1 ? 1 : 0
  out.height = Math.max(0, height)
  out.radius = radius
  out.sinReach = Math.sin((Math.min(89, Math.max(1, input.reachDegrees ?? 45)) * Math.PI) / 180)
  if (!(strength > 0) || !(radius > 0) || !Number.isFinite(radius) || !(halfTile > 0)) return out
  const edge = halfTile / radius
  const over = limbAngle(radius, Math.max(0, relief))
  const limb = limbAngle(radius, height)
  // Closed while the visible cap (limb plus the highest relief over it) ends before the land does.
  const gate = smoothstep(Math.max(0, edge - over), edge, limb)
  if (!(gate > 0)) return out
  const start = Math.max(1e-3, (startDegrees * Math.PI) / 180)
  out.gain = Math.min(1, strength) * gate
  out.from = limb - start
  out.to = limb
  return out
}

/**
 * The sine of the grazing angle at a point on the sphere `t` radians round from the camera's ground
 * point, seen from `height` over the sphere: the camera's elevation over that point's own horizon.
 * 1 straight below the camera, 0 at the limb, negative beyond it.
 */
export function grazingSine(radius: number, height: number, t: number): number {
  const c = radius + height, cos = Math.cos(t)
  const dist = Math.sqrt(Math.max(1e-6, radius * radius + c * c - 2 * radius * c * cos))
  return (c * cos - radius) / dist
}

/**
 * A vertex's ease at the angle `t` round the planet: what the shader computes.
 * Mode 0: 0 at `from`, full at the limb. Mode 1: full where the camera grazes the point's horizon
 * (or the point is past the limb), 0 where it is seen at `reach` or steeper. A crag reads as part
 * of the outline because it is seen in profile, and that is the grazing angle at any height (#607).
 */
export function limbWeight(ease: LimbEase, t: number): number {
  if (!(ease.gain > 0)) return 0
  if (ease.mode === 1) return ease.gain * (1 - smoothstep(0, ease.sinReach, grazingSine(ease.radius, ease.height, t)))
  return ease.gain * smoothstep(ease.from, ease.to, t)
}

/** The drawn height of a point `y` metres over the sphere, with its ease `w`. Below the sphere it is untouched. */
export function easedHeight(y: number, w: number): number {
  return y > 0 ? y * (1 - w) : y
}
