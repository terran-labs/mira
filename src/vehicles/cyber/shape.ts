/**
 * The Cyber truck's drawing (issue 450): authentic folded-stainless proportions shared by the
 * physics hull (Cyber.ts) and the photorealistic sculpted body (CyberSkin.ts).
 *
 * Heights stand on the ground at y = 0; the physics origin rides `ground` above it, so both
 * subtract `ground`. Standard uses the axle stations,
 * sill and glass break of blender/standard.py. The other builds keep their wider arches.
 */
import { CYBER_CONFIG } from './params'
import { LEVIATHAN_CARRY } from './leviathanCarry'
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
// Offroad datum at the bumper centre. The projector sits behind the two
// swept corners of the light bar. Both the lens and the beam read this.
export const OFFROAD_NOSE = 2.80
export const OFFROAD_TAIL = 2.84
// The 6x6 stretches the cabin vertically. Recess its bar in the drawing
// so the installed cap and the collision peak both clear the cave lane.
export const roofBarHeight = (six: boolean) => six ? 0.028 : 0.048
export const CANTRAIL_WIDTH = 0.036
export const CANTRAIL_SEAL = 0.026
export const OFFROAD_PEAK = 0.50
export const OFFROAD_GLASS_END = -0.858
/** One straight fold from the tailgate to the ridge, including the glass seam. */
export const deckHeight = (y: number) => 1.358 + (y + OFFROAD_TAIL) * (CYBER_HEIGHT - 1.358) / (OFFROAD_PEAK + OFFROAD_TAIL)
export const beltHeight = (y: number) => 1.358 + (y + OFFROAD_TAIL) * (1.110 - 1.358) / (2.56 + OFFROAD_TAIL)
const TUMBLEHOME = 0.395
export const sideGlassX = (y: number, z: number) => 1 - TUMBLEHOME * (z - beltHeight(y))
/** Steel below the windows on Tracks and the tandem truck, before the carry. */
export const doorSkinX = (h: number) => 0.987 + (h - 0.622) * (h < 0.622 ? 0.24 : 0.022)
export const deckEdge = (y: number) => sideGlassX(y, deckHeight(y))
export const coverHalf = (y: number, scaleX: number) => deckEdge(y) - (CANTRAIL_WIDTH + CANTRAIL_SEAL) / scaleX
export const BAJA_TYRE_SCALE = 1.17
export const BAJA_LIFT = 0.14
export const TRACK_CHASSIS_LIFT = 0.125
export const offroadNoseAt = (x: number) =>
  OFFROAD_NOSE - 0.069 * Math.min(0.67, Math.abs(x)) - 0.587 * Math.max(0, Math.abs(x) - 0.67)
export const OFFROAD_PROJECTOR = { x: 0.785, h: 0.642, inset: 0.025 }
// The raised projector and both bumper returns clear the uphill idler
// even with the chassis lowered 100 mm at full compression.
export const TRACK_LAMP_RISE = 0.23
export const TRACK_WHEEL_OUTSET = 0.05
export const LEVIATHAN_WHEEL_OUTSET = 0.04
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
    // Keep the skid ramps inside the armour. The upper points follow
    // the hood, windshield, roof break and vault in the panel drawing.
    { z: -OFFROAD_NOSE, belt: [0.67, 0.90], top: [0.67, 1.026], sill: 0.88 },
    { z: -2.56, belt: [1.00, 1.10], top: [1.00, 1.11], sill: 0.76 },
    { z: -2.18, belt: [1.06, 0.99], top: [0.954, 1.243] },
    { z: -OFFROAD_PEAK, belt: [1.00, 1.03], top: [deckEdge(OFFROAD_PEAK), CYBER_HEIGHT + roofBarHeight(false)] },
    { z: -OFFROAD_GLASS_END, belt: [1.00, 1.05], top: [deckEdge(OFFROAD_GLASS_END), deckHeight(OFFROAD_GLASS_END)] },
    { z: 2.38, belt: [1.05, 1.06], top: [0.976, 1.42] },
    { z: OFFROAD_TAIL, belt: [0.99, 1.06], top: [1, 1.358], sill: 0.74 },
  ],
  cab: [2, 3, 4],
  wheelRadius: 0.45,
  tyreHalfWidth: 0.152,
  hub: { x: 0.905, z: 1.85 },
  ground: CYBER_DRAWING_GROUND,
}

/**
 * Leviathan 6x6 mega-chassis (config 3), carried from the common cabin frame:
 * 7.02 m long (z = -3.02 to +4.00), 2.50 m belt width, 2.05 m roof plus light bar, stretched rear
 * vault enclosing twin tandem rear axles cleanly inside a shared trapezoidal wheel well.
 */
export const LEVIATHAN_SHAPE: CyberShape = {
  sill: [1.16, 0.40],
  stations: [
    ...OFFROAD_SHAPE.stations.map(({ z, top, belt }, i): Station => {
      const m = LEVIATHAN_CARRY.elements
      const height = i === OFFROAD_SHAPE.cab[1] ? CYBER_HEIGHT + roofBarHeight(true) : top[1]
      const sill = i === 0 ? 0.88 : i === 1 ? 0.68 : i === 6 ? 0.80 : undefined
      return {
        z: z * m[10] + m[14],
        belt: [Math.min(1.25, belt[0] * m[0]), belt[1] * m[5]],
        top: [top[0] * m[0], height * m[5]], sill,
      }
    }),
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
export const BAJA_WHEEL_OUTSET = 0.14 - (CYBER_BAJA_TYRE_HALF_WIDTH - OFFROAD_SHAPE.tyreHalfWidth) * (1 + (BAJA_TYRE_SCALE - 1) * 0.5)
export const BAJA_LIP = OFFROAD_SHAPE.hub.x + BAJA_WHEEL_OUTSET + CYBER_BAJA_TYRE_HALF_WIDTH + 0.037
// At 42 degrees of lock the tread shoulder sweeps inward to x = 0.47 m.
// Seat the pan, wheel tubs and suspension on the same return.
export const BAJA_TUB_X = 0.44
// The belt falls toward the nose, but the fold between the two steel
// sheets stays level. Keep the lower face planar too, angled inward to
// a 1.086 m half-width at the middle of the sill.
export const BAJA_CREASE = 0.89
export const bajaRocker = (y: number) => beltHeight(y) - 0.725
const lowerSlope = (sideGlassX(0, BAJA_CREASE) - 1.086) / (BAJA_CREASE - bajaRocker(0))
export function bajaPanelX(y: number, z: number) {
  const width = z >= BAJA_CREASE ? sideGlassX(y, z)
    : sideGlassX(y, BAJA_CREASE) + lowerSlope * (z - BAJA_CREASE)
  // Both corners return to the stock width at the ends of the light bars.
  return 1 + (width - 1) * Math.max(0, Math.min(1, (2.525 - y) / 0.266, (y + OFFROAD_TAIL - 0.012) / 0.268))
}

// The knobby chassis follows the steel at both crowns and rocker edges.
// Preserve the cab indices and the approach and departure ramps.
const bumperZ = OFFROAD_TAIL - 0.24
const rearCrown = 2.1
const doorStation = (station: Station): Station => ({
  ...station, belt: [bajaPanelX(-station.z, BAJA_CREASE), BAJA_CREASE],
})
const BAJA_SHAPE: CyberShape = {
  ...OFFROAD_SHAPE,
  stations: [
    OFFROAD_SHAPE.stations[0],
    { ...OFFROAD_SHAPE.stations[1], belt: [1, 0.67] },
    { ...OFFROAD_SHAPE.stations[2], belt: [BAJA_LIP, 1.034] },
    ...OFFROAD_SHAPE.stations.slice(3, 5).map(doorStation),
    { z: rearCrown, belt: [BAJA_LIP, 1.034], top: [deckEdge(-rearCrown), deckHeight(-rearCrown)] },
    doorStation(OFFROAD_SHAPE.stations[5]),
    { z: bumperZ, belt: [BAJA_LIP - 0.065, 0.65], top: [deckEdge(-bumperZ), deckHeight(-bumperZ)], sill: 0.435 },
    { ...OFFROAD_SHAPE.stations.at(-1)!, sill: 0.585 },
  ],
}

/**
 * The wheel arches in the side view: each is (z, y) points in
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

// The lip and the suspension stop read the same inside edge. The broad
// shoulder has to clear the tire at steering lock, not just straight ahead.
export function cyberArches(config: number): readonly ArchOutline[] {
  function opening(axleZ: number[], foot: number, knee: number, crown: number, top: number, bottom: number, elbow: number): ArchOutline {
    const rear = axleZ.at(-1)!, front = axleZ[0]
    return { axleZ, points: [
      [rear + foot, bottom], [rear + knee, elbow], [rear + crown, top],
      [front - crown, top], [front - knee, elbow], [front - foot, bottom],
    ] }
  }
  if (config === CYBER_CONFIG.standard) {
    return [-CYBER_FRONT, CYBER_REAR].map(z => opening([z], 0.561, 0.545, 0.305, 0.963, 0.316, 0.554))
  }
  if (config === CYBER_CONFIG.leviathan) {
    return [
      opening([-2.061], 0.659, 0.642, 0.335, 1.208, 0.436, 0.750),
      opening([1.6325, 2.8325], 0.641, 0.625, 0.346, 1.27, 0.435, 0.782),
    ]
  }
  return [-1.924, 1.776].map(z => config === CYBER_CONFIG.tracks
    ? opening([z], 0.984, 0.947, 0.405, 0.982, 0.396, 0.744)
    : opening([z], 0.612, 0.601, 0.335, 1.014, 0.384, 0.605))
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
  if (config === CYBER_CONFIG.knobby) return BAJA_SHAPE
  if (config === CYBER_CONFIG.tracks) return OFFROAD_SHAPE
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
