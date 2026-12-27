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
 *    limb (0 there) to the limb (full), and never within LIMB_EASE_CLEAR of the camera's ground point,
 *    so the vehicle and the land a player drives or flies among are drawn where physics has them.
 *  - No pop. The gate is a smoothstep in L(h), the band follows L(h), and the vertex weight is a
 *    smoothstep in t: all continuous in the camera's height and independent of where it looks.
 *
 * Pure maths, no renderer imports. clipmap.ts works it out once a frame and hands it to curve.ts,
 * whose shared bend draws every world object with it (setLimbEase); clipmapField.ts eases the land's
 * normal to match. Drawn positions only. tests/world/limb-ease.test.ts holds the rules above.
 */

/**
 * Metres round the camera's ground point that are never eased, at any height, start or strength. The
 * player's vehicle, the chase camera's subject and the land under them are drawn where physics has them
 * (the verifier on #607: with the band starting 60 degrees before a limb under 60 degrees, `from` went
 * negative and the land and vehicle were drawn up to 4 m low at 400 m).
 */
export const LIMB_EASE_CLEAR = 150

/** Preserve the chase view even on high passes. Once clear, climb on a fixed
 * height ramp so the planet doesn't pulsate with the valleys underneath. */
export function flightBlend(height: number, ground: number): number {
  return smoothstep(100, 900, height) * smoothstep(100, LIMB_EASE_AGL_FULL, height - Math.max(0, ground))
}

/** The projected height contributes less sideways beyond the chase ring.
 * Use squared distance in both the CPU and vertex paths. */
export const FAN_START_SQ = LIMB_EASE_CLEAR ** 2
export const FAN_END_SQ = (3 * LIMB_EASE_CLEAR) ** 2
export function fanWeight(distanceSq: number): number {
  return smoothstep(FAN_START_SQ, FAN_END_SQ, distanceSq)
}

/**
 * Altitude above local ground (m) below which limb ease stays strictly 0 (#762).
 * Tall mountain biomes (500-700 m peaks) lower the bare-sphere derived floor to ~40-65 m,
 * which would otherwise squash distant peaks downward while driving up mountain roads or elevated
 * lakes. Gating on altitude above local ground keeps limb ease strictly for high-altitude flight.
 */
export const LIMB_EASE_AGL_START = 140
/** Altitude above local ground (m) at which the flight-altitude gate reaches full strength. */
export const LIMB_EASE_AGL_FULL = 320
/** Horizontal footprint radius (m) sampled around the camera for cliff-edge ground clearance. */
export const LIMB_EASE_GROUND_RING = 140
/** Horizontal camera jump (m) treated as a teleport (snaps ground clearance immediately). */
export const LIMB_EASE_TELEPORT_M = 200

const GROUND_RING_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [LIMB_EASE_GROUND_RING, 0],
  [-LIMB_EASE_GROUND_RING, 0],
  [0, LIMB_EASE_GROUND_RING],
  [0, -LIMB_EASE_GROUND_RING],
  [LIMB_EASE_GROUND_RING * Math.SQRT1_2, LIMB_EASE_GROUND_RING * Math.SQRT1_2],
  [-LIMB_EASE_GROUND_RING * Math.SQRT1_2, LIMB_EASE_GROUND_RING * Math.SQRT1_2],
  [LIMB_EASE_GROUND_RING * Math.SQRT1_2, -LIMB_EASE_GROUND_RING * Math.SQRT1_2],
  [-LIMB_EASE_GROUND_RING * Math.SQRT1_2, -LIMB_EASE_GROUND_RING * Math.SQRT1_2],
]

/** Hermite smoothstep, 0 at or below `lo`, 1 at or above `hi`. */
function smoothstep(lo: number, hi: number, x: number): number {
  if (!Number.isFinite(x)) return 0
  if (!(hi > lo)) return x >= hi ? 1 : 0
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

/**
 * Broad local terrain height (m) around `(x, z)` so driving near or crossing a sheer cliff edge
 * does not instantaneously plunge ground clearance from cliff top to valley floor.
 */
export function localTerrainCeiling(heightAt: (x: number, z: number) => number, x: number, z: number): number {
  let top = 0
  for (let i = 0; i < GROUND_RING_OFFSETS.length; i++) {
    const h = heightAt(x + GROUND_RING_OFFSETS[i][0], z + GROUND_RING_OFFSETS[i][1])
    if (Number.isFinite(h) && h > top) top = h
  }
  return top
}

export interface GroundClearanceState {
  initialized: boolean
  groundY: number
  lastX: number
  lastZ: number
  lastMs: number
}

/**
 * Filter local ground ceiling across frames so flying off a sheer 300 m cliff edge over a valley
 * smoothly transitions ground clearance without popping distant mountains in a single frame.
 * Snaps immediately on the first frame or any horizontal camera jump > LIMB_EASE_TELEPORT_M.
 */
export function updateGroundClearance(
  state: GroundClearanceState,
  x: number,
  z: number,
  rawGroundY: number,
  nowMs: number,
): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return state.groundY
  const safeNow = Number.isFinite(nowMs) ? nowMs : state.lastMs
  const target = Math.max(0, Number.isFinite(rawGroundY) ? rawGroundY : 0)
  const teleported = !state.initialized
    || !Number.isFinite(state.lastX) || !Number.isFinite(state.lastZ)
    || Math.hypot(x - state.lastX, z - state.lastZ) > LIMB_EASE_TELEPORT_M
  if (teleported) {
    state.initialized = true
    state.groundY = target
  } else {
    const dt = Number.isFinite(safeNow - state.lastMs) ? Math.min(0.25, Math.max(0, (safeNow - state.lastMs) / 1000)) : 0
    if (dt > 0) {
      // Respond quickly when terrain rises underneath (approaching a mountain), gently when leaving a cliff lip.
      const tau = target >= state.groundY ? 0.25 : 1.5
      const alpha = 1 - Math.exp(-dt / tau)
      state.groundY += (target - state.groundY) * alpha
    }
  }
  state.lastX = x
  state.lastZ = z
  state.lastMs = safeNow
  return state.groundY
}

/** The angle round the planet to the limb seen from `height` metres over a sphere of radius `radius`. */
export function limbAngle(radius: number, height: number): number {
  if (!Number.isFinite(radius) || !Number.isFinite(height) || !(radius > 0) || !(height > 0)) return 0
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
  /** terrain.limbEaseStart, degrees before the limb at which the ease begins. */
  startDegrees: number
  /** Smoothed local ground elevation (m) under/around the camera (default 0 for open-sphere queries). */
  groundHeight?: number
}

export interface LimbEase {
  /** Overall weight, 0 to strength: 0 means the shader skips the ease entirely. */
  gain: number
  /** Angle round the planet (radians) at which a vertex's ease begins, and where it is full. */
  from: number
  to: number
}

/** The altitude (metres over the sphere) below which the ease is exactly 0. */
export function limbEaseFloor(radius: number, halfTile: number, relief: number): number {
  if (!(radius > 0) || !Number.isFinite(radius) || !Number.isFinite(halfTile) || !(halfTile > 0)) return Infinity
  const edge = halfTile / radius
  const over = limbAngle(radius, Number.isFinite(relief) ? Math.max(0, relief) : 0)
  const open = edge - over
  if (!(open > 0)) return 0
  if (open >= Math.PI / 2) return Infinity
  return radius / Math.cos(open) - radius
}

/** This frame's ease, from the camera's height. Allocation free when `out` is passed. */
export function limbEase(input: LimbEaseInput, out: LimbEase = { gain: 0, from: 0, to: 0 }): LimbEase {
  const { radius, height, halfTile, relief, strength, startDegrees, groundHeight } = input
  out.gain = 0
  out.from = 0
  out.to = 0
  if (!Number.isFinite(strength) || !(strength > 0) || !(radius > 0) || !Number.isFinite(radius) || !(halfTile > 0) || !Number.isFinite(halfTile) || !Number.isFinite(height)) return out
  const ground = Math.max(0, Number.isFinite(groundHeight) ? groundHeight! : 0)
  const agl = Math.max(0, height - ground)
  const flightGate = smoothstep(LIMB_EASE_AGL_START, LIMB_EASE_AGL_FULL, agl)
  if (!(flightGate > 0)) return out
  const edge = halfTile / radius
  const over = limbAngle(radius, Number.isFinite(relief) ? Math.max(0, relief) : 0)
  const limb = limbAngle(radius, height)
  // Closed while the visible cap (limb plus the highest relief over it) ends before the land does,
  // and closed while driving or skimming within LIMB_EASE_AGL_START metres of local terrain.
  const gate = smoothstep(Math.max(0, edge - over), edge, limb) * flightGate
  if (!(gate > 0)) return out
  const start = Number.isFinite(startDegrees) ? Math.max(1e-3, (startDegrees * Math.PI) / 180) : 1e-3
  out.gain = Math.min(1, strength) * gate
  // Never before the clear ring round the camera's ground point, however low the limb or wide the band.
  out.from = Math.max(limb - start, LIMB_EASE_CLEAR / radius)
  out.to = Math.max(limb, out.from + 1e-3)
  return out
}

/** A vertex's ease at the angle `t` round the planet: what curve.ts computes. */
export function limbWeight(ease: LimbEase, t: number): number {
  if (!(ease.gain > 0)) return 0
  return ease.gain * smoothstep(ease.from, ease.to, t)
}

/** The drawn height of a point `y` metres over the sphere, with its ease `w`. Below the sphere it is untouched. */
export function easedHeight(y: number, w: number): number {
  if (!Number.isFinite(y)) return 0
  const safeW = Number.isFinite(w) ? Math.max(0, Math.min(1, w)) : 0
  return y > 0 ? y * (1 - safeW) : y
}
