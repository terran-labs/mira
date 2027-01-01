/**
 * The shapes a Land brush can have (#1822). The owner, 31 December 2026: "different customizable
 * stencil shapes ... similar to how Unity and other modern [game] engines do their terrain tools".
 *
 * Each is worked out from the place inside the brush alone: how strongly the brush works there (0 to 1)
 * and how far the place is from the shape's outline. The ground (sculpt.ts), the light on it
 * (brushGlow.ts) and the pictures in the card all ask here, so they always show the same shape.
 *
 * A stroke keeps its shape by its place in this list: add new ones at the end, and count them in
 * BRUSH_SHAPES (shared/buildState.ts), which is what the room lets through.
 */

/** Full in the middle, level and smooth at the rim. */
export const bell = (d: number): number => { const u = 1 - d * d; return u > 0 ? u * u : 0 }
/** From 0 at `a` to 1 at `b`, level at both ends. */
const ease = (a: number, b: number, v: number): number => { const k = Math.max(0, Math.min(1, (v - a) / (b - a))); return k * k * (3 - 2 * k) }

/** How much of the brush's width a ridge is broad. */
const RIDGE = 0.4
/** The line along the top of a ring, and how far its foot is from there. */
const CREST = 0.64, FOOT = 1 - CREST
/** A ramp: from its foot to its lip, the drop behind it, and its half width. */
const TOE = -0.84, LIP = 0.58, DROP = 0.8, WING = 0.52
/** Peaks: where each is, how far its slopes reach and how high it is. */
const PEAKS = [[0.06, -0.04, 0.72, 1], [-0.46, 0.2, 0.46, 0.74], [0.42, 0.42, 0.44, 0.66], [0.3, -0.52, 0.4, 0.6], [-0.3, -0.5, 0.36, 0.5], [-0.06, 0.6, 0.34, 0.46]] as const

export interface Stencil {
  readonly name: string
  /** It looks the same whichever way it is turned. */
  readonly round?: boolean
  /** One for each press, as it makes no sense smeared along a drag. */
  readonly once?: boolean
  /** How strongly the brush works at (u, v), both in brush widths from the middle; `u` is the way it is turned. Nothing from 1 on. */
  readonly weight: (u: number, v: number) => number
  /** How far (u, v) is outside the outline; below nought inside. */
  readonly edge: (u: number, v: number) => number
}

const circle = (u: number, v: number): number => Math.hypot(u, v) - 1

/** The first is the brush every stroke had before there were shapes. */
export const STENCILS: readonly Stencil[] = [
  { name: 'Round', round: true, weight: (u, v) => bell(Math.hypot(u, v)), edge: circle },
  { name: 'Flat top', round: true, weight: (u, v) => 1 - ease(0.5, 1, Math.hypot(u, v)), edge: circle },
  {
    name: 'Ridge', weight: (u, v) => bell(Math.hypot(u, v / RIDGE)),
    edge: (u, v) => {
      const k = Math.hypot(u, v / RIDGE), slope = Math.hypot(u, v / RIDGE ** 2)
      return slope < 1e-6 ? -RIDGE : k * (k - 1) / slope
    },
  },
  { name: 'Ring', round: true, weight: (u, v) => bell((Math.hypot(u, v) - CREST) / FOOT), edge: (u, v) => Math.abs(Math.hypot(u, v) - CREST) - FOOT },
  {
    name: 'Peaks', edge: circle,
    weight: (u, v) => {
      let most = 0
      for (const [x, y, reach, height] of PEAKS) {
        const c = 1 - Math.hypot(u - x, v - y) / reach
        if (c > 0) most = Math.max(most, height * c * (0.55 + 0.45 * c))
      }
      return most * (1 - ease(0.8, 1, Math.hypot(u, v)))
    },
  },
  {
    name: 'Ramp', once: true,
    weight: (u, v) => Math.max(0, Math.min(1, (u - TOE) / (LIP - TOE))) * (1 - ease(LIP, DROP, u)) * (1 - ease(WING - 0.16, WING, Math.abs(v))),
    edge: (u, v) => {
      const a = Math.abs(u - (TOE + DROP) / 2) - (DROP - TOE) / 2, b = Math.abs(v) - WING
      return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0)
    },
  },
]

/** The shape of that number, and the round one for a number this version does not know. */
export const stencilOf = (shape: number | undefined): Stencil => STENCILS[shape ?? 0] ?? STENCILS[0]

/** A place `dx`, `dz` from the middle as the shape sees it once it is turned by `yaw`, as a piece is turned (rotation.y). */
export const turned = (dx: number, dz: number, cos: number, sin: number): [u: number, v: number] => [dx * cos - dz * sin, dx * sin + dz * cos]
