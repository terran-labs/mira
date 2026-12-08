/**
 * The Cyber truck's drawing (issue 450): authentic folded-stainless proportions shared by the
 * physics hull (Cyber.ts) and the photorealistic sculpted body (CyberSkin.ts).
 *
 * Heights stand on the ground at y = 0; the physics origin rides `ground` above it, so both
 * subtract `ground`. Standard 4x4 (config 0) uses realistic 35" tyres (0.46 m radius, 0.155 m
 * half-width) tucked cleanly inside the sculpted stainless body's carved trapezoidal wheel
 * wells (hub.x + tyreHalfWidth = 1.10 m inside the 1.13 m body shoulder).
 */
import { CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT } from './params'

/** A longitudinal station along the body: z (nose at -Z), belt [x, y], top [x, y], optional raised sill y. */
export interface Station {
  readonly z: number
  readonly belt: readonly [x: number, y: number]
  readonly top: readonly [x: number, y: number]
  readonly sill?: number
}

export interface CyberShape {
  readonly sill: readonly [x: number, y: number]
  readonly stations: readonly Station[]
  /** Indices of the stations the canopy spans (windshield base, roof apex, cab back). */
  readonly cab: readonly [number, number, number]
  /** Standard wheel radius and tyre half-width, plus hub half-track and reference half-wheelbase. */
  readonly wheelRadius: number
  readonly tyreHalfWidth: number
  readonly hub: { readonly x: number; readonly z: number }
  /** How far the drawing's ground lies below the physics body origin at rest. */
  readonly ground: number
}

/**
 * Standard 4x4 Cyberbeast proportions: 5.64 m long, 2.26 m wide across the lower fender shoulders
 * (2.22 m at the belt crease), 1.79 m at the sharp roof apex. Front overhang 0.90 m, rear 0.98 m,
 * steeply raked steel skid nose and rear diffuser so tyres reach steep pool lips before the chin.
 * 35" tyres (0.46 m radius, 0.155 m half-width) at hub.x = 0.945 tuck flush inside the 1.13 m body.
 */
export const CYBER_SHAPE: CyberShape = {
  sill: [1.04, 0.36],
  stations: [
    { z: -2.66, belt: [1.04, 0.88], top: [0.95, 0.97], sill: 0.84 }, // nose fascia + steep Cyberbeast approach
    { z: -2.32, belt: [1.10, 0.92], top: [0.98, 1.01], sill: 0.72 }, // raked steel front skid / bumper corner
    { z: -1.78, belt: [1.12, 0.98], top: [0.98, 1.07] },             // base of raked windshield
    { z: -0.52, belt: [1.12, 1.02], top: [0.80, 1.79] },             // razor-sharp triangular roof apex
    { z: 1.02, belt: [1.12, 1.04], top: [0.92, 1.48] },              // back of cab / vault start
    { z: 2.38, belt: [1.10, 1.05], top: [1.00, 1.24] },              // rear quarter shoulder
    { z: 2.86, belt: [1.08, 1.05], top: [1.02, 1.16], sill: 0.74 },  // vertical tailgate & diffuser
  ],
  cab: [2, 3, 4],
  wheelRadius: 0.46,
  tyreHalfWidth: 0.155,
  hub: { x: 0.945, z: 2.04 },
  ground: CYBER_REST_HEIGHT,
}

/**
 * Leviathan 6x6 mega-chassis (config 3): 6.96 m long, 2.64 m wide across the sculpted stainless
 * shoulders, 2.04 m roof peak, stretched rear vault enclosing twin tandem rear axles cleanly
 * inside carved twin trapezoidal wheel wells and integrated wide fender flares.
 */
export const LEVIATHAN_SHAPE: CyberShape = {
  sill: [1.22, 0.44],
  stations: [
    { z: -3.22, belt: [1.22, 1.04], top: [1.12, 1.15], sill: 0.84 },
    { z: -2.84, belt: [1.29, 1.09], top: [1.15, 1.20], sill: 0.58 },
    { z: -2.08, belt: [1.31, 1.16], top: [1.15, 1.26] },
    { z: -0.66, belt: [1.31, 1.20], top: [0.95, 2.04] },
    { z: 1.02, belt: [1.31, 1.22], top: [1.08, 1.70] },
    { z: 3.24, belt: [1.29, 1.23], top: [1.17, 1.41] },
    { z: 3.74, belt: [1.27, 1.23], top: [1.20, 1.33], sill: 0.80 },
  ],
  cab: [2, 3, 4],
  wheelRadius: 0.56,
  tyreHalfWidth: 0.195,
  hub: { x: 1.12, z: 2.38 },
  ground: LEVIATHAN_REST_HEIGHT,
}

export function cyberShapeFor(config: number): CyberShape {
  return config === CYBER_CONFIG.leviathan ? LEVIATHAN_SHAPE : CYBER_SHAPE
}

/** The level run of the underside: between the stations where the chin and tail begin to rise. */
export function levelRun(shape: CyberShape): { from: number; to: number } {
  const level = shape.stations.filter(s => s.sill === undefined)
  return { from: level[0].z, to: level[level.length - 1].z }
}

/** The body's corner points in the body frame, xyz triples, for its convex collision hull. */
export function cyberHullPoints(shape: CyberShape): number[] {
  const out: number[] = []
  const [sx, sy] = shape.sill
  for (const s of shape.stations) {
    for (const side of [-1, 1]) {
      out.push(
        side * sx, (s.sill ?? sy) - shape.ground, s.z,
        side * s.belt[0], s.belt[1] - shape.ground, s.z,
        side * s.top[0], s.top[1] - shape.ground, s.z,
      )
    }
  }
  return out
}
