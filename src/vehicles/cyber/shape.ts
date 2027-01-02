/**
 * The Cyber truck's drawing (issue 450): authentic folded-stainless proportions shared by the
 * physics hull (Cyber.ts) and the photorealistic sculpted body (CyberSkin.ts).
 *
 * Heights stand on the ground at y = 0; the physics origin rides `ground` above it, so both
 * subtract `ground`. Standard uses the axle stations,
 * sill and glass break of blender/standard.py. The other builds keep their wider arches.
 */
import { CYBER_CONFIG } from './params'
import { rear, retro, yaw } from './bumperPorts.json'

/**
 * Reference ground offset baked into the unlifted sculpted GLB drawings (metres below the physics
 * origin). Cyber's lifted suspension raises `body.translation().y` above this baseline so the body
 * and wheel arches sit visibly higher over the 35"/42" tyres with clean wheel-well daylight.
 */
export const CYBER_DRAWING_GROUND = 0.645
export const LEVIATHAN_DRAWING_GROUND = 0.76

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

// The origin is midway between the bumpers. The axles have unequal overhangs.
export const CYBER_HALF_LENGTH = 2.84145
export const CYBER_FRONT = CYBER_HALF_LENGTH - 0.8783
export const CYBER_REAR = CYBER_HALF_LENGTH - 1.1696
export const CYBER_HEIGHT = 1.7938
export const CYBER_SHAPE: CyberShape = {
  sill: [0.79, 0.257],
  stations: [
    // Tuck the collision ramps inside the bumper skins. On a steep bank a
    // low tail can prop the truck up and unload both driven rear tires.
    { z: -CYBER_HALF_LENGTH, belt: [0.67, 0.96], top: [0.67, 1.012], sill: 0.935 },
    { z: -2.57, belt: [1, 1.107], top: [1, 1.108], sill: 0.65 },
    { z: -2.18, belt: [1.0158, 1.026], top: [0.954, 1.243], sill: 0.49 },
    { z: -1.42, belt: [1, 1.16], top: [0.868, 1.492] },
    { z: -0.50, belt: [1, 1.205], top: [0.768, CYBER_HEIGHT] },
    { z: 0.91, belt: [1, 1.272], top: [0.866, 1.612] },
    { z: 1.135, belt: [1.0158, 1.026], top: [0.88, 1.583] },
    { z: 2.50, belt: [1, 1.32], top: [0.976, 1.407], sill: 0.42 },
    { z: CYBER_HALF_LENGTH, belt: [0.99, 0.66], top: [1, 1.363], sill: 0.59 },
  ],
  cab: [2, 4, 5],
  wheelRadius: 0.254 + 0.285 * 0.65,
  tyreHalfWidth: 0.1425,
  hub: { x: 0.886, z: (CYBER_FRONT + CYBER_REAR) / 2 },
  ground: CYBER_DRAWING_GROUND,
}

/** The generated Behemoth and Tracks share this wider shell. */
export const OFFROAD_SHAPE: CyberShape = {
  sill: [0.98, 0.34],
  stations: [
    { z: -2.84, belt: [0.98, 0.90], top: [0.94, 1.05], sill: 0.88 }, // nose fascia + steep approach
    { z: -2.35, belt: [1.05, 0.94], top: [0.96, 1.12], sill: 0.76 }, // raked steel front skid / bumper corner
    { z: -1.78, belt: [1.06, 0.99], top: [0.96, 1.18] },             // base of raked windshield
    { z: -0.45, belt: [1.06, 1.03], top: [0.78, 1.83] },             // razor-sharp triangular roof apex
    { z: 0.95, belt: [1.06, 1.05], top: [0.88, 1.56] },              // back of cab / vault start
    { z: 2.38, belt: [1.05, 1.06], top: [0.95, 1.38] },              // rear quarter shoulder
    { z: 2.85, belt: [1.04, 1.06], top: [0.95, 1.34], sill: 0.74 },  // vertical tailgate & diffuser
  ],
  cab: [2, 3, 4],
  wheelRadius: 0.45,
  tyreHalfWidth: 0.152,
  hub: { x: 0.905, z: 1.85 },
  ground: CYBER_DRAWING_GROUND,
}

/**
 * Leviathan 6x6 mega-chassis (config 3) matching public/models/vehicles/cyber-leviathan.glb:
 * 7.20 m long (z = -3.20 to +4.00), 2.51 m arch outer width, 2.05 m roof peak, stretched rear
 * vault enclosing twin tandem rear axles cleanly inside carved twin trapezoidal wheel arches.
 */
export const LEVIATHAN_SHAPE: CyberShape = {
  sill: [1.16, 0.40],
  stations: [
    { z: -3.02, belt: [1.16, 1.02], top: [1.10, 1.18], sill: 0.88 },
    { z: -2.54, belt: [1.24, 1.07], top: [1.13, 1.24], sill: 0.68 },
    { z: -1.96, belt: [1.25, 1.13], top: [1.13, 1.31] },
    { z: -0.52, belt: [1.25, 1.17], top: [0.92, 2.05] },
    { z: 1.02, belt: [1.25, 1.19], top: [1.04, 1.74] },
    { z: 3.45, belt: [1.24, 1.20], top: [1.12, 1.54] },
    { z: 4.00, belt: [1.22, 1.20], top: [1.12, 1.49], sill: 0.80 },
  ],
  cab: [2, 3, 4],
  wheelRadius: 0.54,
  tyreHalfWidth: 0.185,
  hub: { x: 1.06, z: 2.38 },
  ground: LEVIATHAN_DRAWING_GROUND,
}

/**
 * The Baja's knobby tyre half-width at tyre size 1 (issue 450, 9 December 2026: it was drawn 13%
 * narrower than its GLB, a pizza cutter under a trophy truck). The hubs move in by the extra
 * width (BAJA_WHEEL_OUTSET, against the old 0.14 m outset of a 0.152 m tyre at the Baja's 1.17
 * tyre size, whose width grows by half its size step) so the outer track is unchanged.
 */
export const CYBER_BAJA_TYRE_HALF_WIDTH = 0.21
export const BAJA_WHEEL_OUTSET = 0.14 - (CYBER_BAJA_TYRE_HALF_WIDTH - OFFROAD_SHAPE.tyreHalfWidth) * (1 + (1.17 - 1) * 0.5)

/**
 * The wheel arches in the side view, from cyber_build.py (ARCHES, BUILDS): each is (z, y) points in
 * the drawing's frame (game z, nose at -Z; y over the drawing's ground), from the arch's rear foot
 * over its top to its front foot. A wheel drawn under an arch never rises into it
 * (cyberMaxHubY); the 6x6's two rear axles share one well.
 */
export interface ArchOutline { readonly axleZ: readonly number[]; readonly points: readonly (readonly [z: number, y: number])[] }
/** Rocketman exhaust mouths. Blender shares the drawing above ground.
 * Subtract the suspension datum once. dir is the force on the truck. */
export const CYBER_THRUSTER_SPEC = {
  rear: [...rear.x.map(x => -x).reverse(), ...rear.x].map(x => ({
    x, y: rear.height - CYBER_SHAPE.ground, z: rear.z, r: rear.radius, dir: [0, 0, -1] as const,
  })),
  lift: [[-0.60, -0.997], [0.60, -0.997], [-0.60, 0.889], [0.60, 0.889]].map(([x, z]) => ({ x, y: 0.254 - CYBER_SHAPE.ground, z, r: 0.115, dir: [0, 1, 0] as const })),
  yaw: [-1, 1].flatMap(side => yaw.z.map(z => ({
    x: side * yaw.x, y: yaw.height - CYBER_SHAPE.ground, z, r: yaw.radius, dir: [-side, 0, 0] as const,
  }))),
  retro: [-retro.x, retro.x].map(x => ({
    x, y: retro.height - CYBER_SHAPE.ground, z: retro.z, r: retro.radius, dir: [0, 0, 1] as const,
  })),
} as const

const ARCH_FRONT = [[-0.627, 0.414], [-0.627, 0.587], [-0.321, 1.053], [0.376, 0.991], [0.518, 0.701], [0.518, 0.647]] as const
const ARCH_REAR = [[-0.520, 0.705], [-0.287, 1.021], [0.320, 0.997], [0.587, 0.616], [0.587, 0.532], [0.587, 0.456]] as const
const LEVIATHAN_SHARED = [[-3.46, 0.45], [-3.46, 0.80], [-3.18, 1.27], [-1.29, 1.27], [-0.99, 0.75], [-0.99, 0.45]] as const
/** Blender (y ahead, z up) about an axle at Blender y `axle`, stretched `ky` and `tall` -> game (z, y). */
const arch = (axle: number, pts: readonly (readonly [number, number])[], ky: number, tall: number): ArchOutline =>
  ({ axleZ: [-axle], points: pts.map(([dy, z]) => [-(axle + dy * ky), z * tall] as const) })

export function cyberArches(config: number): readonly ArchOutline[] {
  if (config === CYBER_CONFIG.leviathan) {
    return [
      arch(2.061, ARCH_FRONT, 1.20, 1.145),
      { axleZ: [1.6325, 2.8325], points: LEVIATHAN_SHARED.map(([y, z]) => [-y, z] as const) },
    ]
  }
  if (config === CYBER_CONFIG.standard) {
    const opening = [[-0.561, 0.316], [-0.545, 0.554], [-0.305, 0.963],
      [0.305, 0.963], [0.545, 0.554], [0.561, 0.316]] as const
    return [arch(CYBER_FRONT, opening, 1, 1), arch(-CYBER_REAR, opening, 1, 1)]
  }
  const ky = 1.06
  return [arch(1.924, ARCH_FRONT, ky, 1), arch(-1.776, ARCH_REAR, ky, 1)]
}

/** Clearance the drawn tyre keeps from its arch's edge at full compression (metres). */
export const FENDER_MARGIN = 0.02

function segDist(pz: number, py: number, a: readonly [number, number], b: readonly [number, number]): number {
  const abz = b[0] - a[0], aby = b[1] - a[1]
  const t = Math.max(0, Math.min(1, ((pz - a[0]) * abz + (py - a[1]) * aby) / (abz * abz + aby * aby || 1)))
  return Math.hypot(pz - (a[0] + abz * t), py - (a[1] + aby * t))
}

/**
 * Highest a wheel's hub may be drawn, in the body frame (the drawing's height less `ground`), so a
 * tyre of `radius` at body z `z` stays FENDER_MARGIN clear of the arch over it. Infinity when no
 * arch is over that z (a wheel outside every well, as in a test layout).
 */
export function cyberMaxHubY(arches: readonly ArchOutline[], ground: number, z: number, radius: number): number {
  const outline = arches.find(a => {
    const zs = a.points.map(p => p[0])
    return z > Math.min(...zs) && z < Math.max(...zs)
  })
  if (!outline) return Infinity
  const need = radius + FENDER_MARGIN
  const clear = (y: number) => {
    for (let i = 0; i + 1 < outline.points.length; i++) if (segDist(z, y, outline.points[i], outline.points[i + 1]) < need) return false
    return true
  }
  // Up from the arch's foot in 5 mm steps to the first height that touches, then halve the step.
  let lo = Math.min(...outline.points.map(p => p[1])) - radius
  if (!clear(lo)) return lo - ground
  let step = 0.005
  while (clear(lo + step) && lo < 4) lo += step
  for (let k = 0; k < 8; k++) { step /= 2; if (clear(lo + step)) lo += step }
  return lo - ground
}

export function cyberShapeFor(config: number): CyberShape {
  if (config === CYBER_CONFIG.knobby || config === CYBER_CONFIG.tracks) return OFFROAD_SHAPE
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
  if (shape === CYBER_SHAPE) {
    // Carry the recessed bumper contacts through the same mouth centers
    // as the plume roots, preserving the outer ramp at the two ends.
    const { rear, retro, yaw } = CYBER_THRUSTER_SPEC
    for (const p of [...rear, ...retro, ...yaw]) out.push(p.x, p.y, p.z)
  }
  return out
}
