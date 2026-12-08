/**
 * The Cyber truck's drawing (issue 450): the few numbers its folded body is lofted from, with no
 * renderer import, so the physics hull (Cyber.ts) and the drawn body (CyberSkin.ts) are cut from
 * the same sheet. Heights here stand on the ground at y = 0; the body's origin rides `ground`
 * above it, so both subtract that.
 */
import { CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT } from './params'

/**
 * A station along the body: z (nose at -Z), and the half-profile's belt and top edges. The sill
 * is the same all along, except where a station lifts it (`sill`): the chin and the tail.
 */
export interface Station { readonly z: number; readonly belt: readonly [x: number, y: number]; readonly top: readonly [x: number, y: number]; readonly sill?: number }
export interface CyberShape {
  readonly sill: readonly [x: number, y: number]
  readonly stations: readonly Station[]
  /** Indices of the stations the canopy spans (the screen's base, the roof's peak, the cab's back). */
  readonly cab: readonly [number, number, number]
  /** Standard wheel radius and tyre half width, and the half track and half wheelbase the arches sit over. */
  readonly wheelRadius: number
  readonly tyreHalfWidth: number
  readonly hub: { readonly x: number; readonly z: number }
  /** How far the drawing's ground lies below the body's origin. */
  readonly ground: number
}
/**
 * The four-wheeled truck: 5.55 m long, 2.4 m wide at the belt, 1.78 m to the roof's peak. The
 * tub narrows to its sill, so the tyres stand outside it under the arches.
 *
 * Its axles sit near its corners and its underside is raked up to the nose and the tail, so the
 * tyres meet the ground before the body does. Measured on 8 December 2026 with a 0.9 m front
 * overhang: nosing off the lip of a 4 m lava pool at about 57 degrees, the truck stood on its
 * nose with its belly still afloat and its front tyres 0.27 m short of the ground, and stayed
 * there for the rest of the run (tests/vehicles2/no-reset.test.ts).
 */
export const CYBER_SHAPE: CyberShape = {
  sill: [1.0, 0.42],
  stations: [
    { z: -2.70, belt: [1.11, 0.87], top: [0.98, 0.97], sill: 0.76 },
    { z: -2.30, belt: [1.14, 0.90], top: [1.00, 1.00] },
    { z: -1.65, belt: [1.18, 0.96], top: [1.02, 1.04] },
    { z: -0.45, belt: [1.20, 1.00], top: [0.78, 1.78] },
    { z: 1.15, belt: [1.20, 1.02], top: [0.94, 1.44] },
    { z: 2.40, belt: [1.17, 1.02], top: [1.01, 1.20] },
    { z: 2.85, belt: [1.16, 1.02], top: [1.04, 1.12], sill: 0.72 },
  ],
  cab: [2, 3, 4],
  wheelRadius: 0.62, tyreHalfWidth: 0.21, hub: { x: 1.25, z: 2.2 },
  ground: CYBER_REST_HEIGHT,
}

/**
 * The Leviathan 6x6 mega-chassis (config 3): 7.15 m long, 2.84 m wide at the belt, 2.16 m to
 * the roof's peak, with an extended vault bed over two tandem rear axles. Short nose and tail
 * overhangs with high approach/departure rake so the front tyres always reach a pool lip before
 * the chin.
 */
export const LEVIATHAN_SHAPE: CyberShape = {
  sill: [1.18, 0.54],
  stations: [
    { z: -3.20, belt: [1.31, 1.06], top: [1.16, 1.18], sill: 0.94 },
    { z: -2.75, belt: [1.35, 1.10], top: [1.18, 1.22] },
    { z: -1.95, belt: [1.40, 1.18], top: [1.21, 1.27] },
    { z: -0.55, belt: [1.42, 1.22], top: [0.94, 2.16] },
    { z: 1.25, belt: [1.42, 1.24], top: [1.12, 1.76] },
    { z: 3.35, belt: [1.39, 1.24], top: [1.20, 1.44] },
    { z: 3.95, belt: [1.37, 1.24], top: [1.24, 1.35], sill: 0.90 },
  ],
  cab: [2, 3, 4],
  wheelRadius: 0.76, tyreHalfWidth: 0.27, hub: { x: 1.50, z: 2.65 },
  ground: LEVIATHAN_REST_HEIGHT,
}

export function cyberShapeFor(config: number): CyberShape {
  return config === CYBER_CONFIG.leviathan ? LEVIATHAN_SHAPE : CYBER_SHAPE
}

/** The level run of the underside: between the stations where the chin and the tail begin to rise. */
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
      out.push(side * sx, (s.sill ?? sy) - shape.ground, s.z, side * s.belt[0], s.belt[1] - shape.ground, s.z, side * s.top[0], s.top[1] - shape.ground, s.z)
    }
  }
  return out
}
