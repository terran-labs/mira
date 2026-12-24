/**
 * The submarine Hovercraft's hull in a moving fluid (#716): one model for water and air.
 *
 * Every hull cell and every lifting surface gets a force normal to the hull's deck from the flow
 * that reaches it (the craft's own velocity plus spin times arm, less the water's own motion):
 *
 *   N = q * (CLa*S * sin(a + d) * |cos(a + d)| + Cdc*A * sin(a) * |sin(a)|),  q = rho * |v|^2 / 2
 *
 * a linear lifting term (slender-wing theory for the hull, finite-wing slopes for the planes) and
 * a crossflow drag term. `a` is the local angle of attack and `d` a control plane's deflection.
 * The density is the water's where the cell is wet and the air's where it is dry, so one hull
 * slides from water to air and back without a switch.
 *
 * Mass. The sub model has always held the craft neutrally buoyant: its displacement balances its
 * weight, so in water it handles as a hull of about 3.2 tonnes (1000 kg/m^3 times its 3.2 m^3).
 * Out of the water its free-flooding spaces drain and it handles as its dry mass (registry,
 * `hover.sub.dryMass`). Fluid forces are worked out against that equivalent mass and scaled to
 * the game's contact mass (hover.mass, 12 kg), the same assumption buoyancy already makes.
 *
 * Stability. Lifting as a thin flat plate (slender-wing theory), the broad hull would put its
 * lift about 1.6 m ahead of the centre of mass and make the craft unstable in pitch (neutral
 * point about 0.6 m ahead, `neutralPointAft(0, 1)`). Under water at speed that diverges in a few
 * hundredths of a second, which no plane can catch; real submarines are round for this reason.
 * The thick, round-sided hull is treated instead as a bluff body that only drags across the
 * flow (`hover.sub.hullLift`, default 0), and lift comes from the foils: the swept wings, the
 * bow planes and the duct shroud.
 *
 * A flight computer works those planes, the wings as all-moving stern planes and the bow planes
 * against them, toward zero angle of attack, within real deflection and rate limits, as on a
 * fly-by-wire jet or a submarine's planesman. Their authority is their lift, so it grows with
 * dynamic pressure: huge in water, modest in air, nothing at rest. When the planes reach their
 * limit the craft is allowed to be imperfect; nothing else helps it.
 *
 * Plain numbers in and out (no Rapier), so a quick script or a test can drive it directly.
 */
import { hoverHull } from './kit'
import { LOWWING } from './lowwing'

/** A cell of the sealed hull: centre and half sizes in the craft frame (x right, y up, z aft). */
export interface HullCell {
  x: number; y: number; z: number
  halfWidth: number; halfHeight: number; halfLength: number
  volume: number
  /** Lift slope times area, m^2 per radian (slender-wing share of this cell). */
  cla: number
  /** Crossflow drag coefficient times planform area, m^2. */
  cdc: number
}

/** A lifting surface: a plane, the wing or the duct shroud. */
export interface LiftSurface {
  x: number; y: number; z: number
  cla: number
  cdc: number
  /** How the commanded deflection turns it: 1 stern plane, -1 bow plane, 0 fixed. */
  gear: 1 | -1 | 0
}

/** Crossflow drag coefficient of a flat, blunt section broadside to the flow (Hoerner). */
export const CROSSFLOW_CD = 1.2

/** The hull as paired port and starboard cells, from the drawn Lowwing profile. */
export const HULL_CELLS: readonly HullCell[] = (() => {
  const profile = hoverHull(LOWWING)
  // Slender-wing (Jones) lift: each station lifts 2 pi q a d(s^2) where its semispan s grows past
  // every station ahead of it; nothing where the span shrinks. For this planform it all sits in
  // the nose's first metre: the hull's lift acts about 1.6 m ahead of the centre of mass.
  let maxS2 = profile[0][1] ** 2
  return profile.slice(1).flatMap((end, i) => {
    const start = profile[i]
    const [z, width, top, bottom, center, exponent] = start.map((value, axis) => (value + end[axis]) * .5)
    const halfLength = (end[0] - start[0]) * .5
    const halfHeight = (top + bottom) * .5
    const y = center + (top - bottom) * .5
    const halfWidth = width * .5
    let fill = 0
    for (let j = 0; j < 8; j++) fill += (1 - ((j + .5) / 8) ** exponent) ** (1 / exponent) / 8
    const volume = 8 * halfWidth * halfHeight * halfLength * fill
    const s2 = end[1] ** 2
    const grow = s2 > maxS2 ? s2 - maxS2 : 0
    if (s2 > maxS2) maxS2 = s2
    // Split the station's 2 pi d(s^2) between its two cells.
    const cla = Math.PI * grow
    const cdc = CROSSFLOW_CD * (2 * halfWidth) * (2 * halfLength)
    return [-halfWidth, halfWidth].map(x => ({ x, y, z, halfWidth, halfHeight, halfLength, volume, cla, cdc }))
  })
})()

export const HULL_VOLUME = HULL_CELLS.reduce((sum, cell) => sum + cell.volume, 0)

/**
 * The sub pose's lifting surfaces, from the drawn geometry (src/vehicles/hover/lowwing.ts wing,
 * HoverBody's sub-pose proxy box, Torpedo.ts bow planes). Finite-wing lift slopes:
 * a = 2 pi AR / (AR + 2), times cos(sweep) for the swept wing.
 *  - Swept wing, 2 x 0.42 m^2 at 1.5 m aft and 0.75 m up, AR 5.8, 26 deg sweep: 4.2 per rad.
 *  - Bow planes, 2 x 0.21 m^2 at 1.72 m forward, AR about 2.3: 3.4 per rad.
 *  - Duct shroud, a 0.9 x 1.2 m slot ring at 1.3 m aft: about 2.5 per rad on 1.08 m^2.
 */
export const LIFT_SURFACES: readonly LiftSurface[] = [
  // The wing and the duct cowl lie over the hull's own planform: broadside to the flow the hull
  // shadows them, so their crossflow drag is already the hull's and is not counted twice.
  { x: .65, y: .75, z: 1.5, cla: 4.2 * .42, cdc: 0, gear: 1 },
  { x: -.65, y: .75, z: 1.5, cla: 4.2 * .42, cdc: 0, gear: 1 },
  { x: .74, y: .215, z: -1.72, cla: 3.4 * .21, cdc: CROSSFLOW_CD * .21, gear: -1 },
  { x: -.74, y: .215, z: -1.72, cla: 3.4 * .21, cdc: CROSSFLOW_CD * .21, gear: -1 },
  { x: 0, y: .4, z: 1.3, cla: 2.5 * 1.08, cdc: 0, gear: 0 },
]

/**
 * The controlled planes' pitching power per unit dynamic pressure and per radian of deflection,
 * m^3: each geared plane's lift slope times its arm fore or aft of the centre. The stern planes
 * aft and the bow planes ahead, turned opposite ways, pitch the hull the same way.
 */
export const PLANE_PITCH_POWER = LIFT_SURFACES.reduce((sum, s) => sum + Math.abs(s.gear) * s.cla * Math.abs(s.z), 0)

/**
 * Pitch stiffness per unit dynamic pressure, m^3 per radian of angle of attack, with the planes
 * geared at `gearing` and the hull lifting at `hullLift` times plate theory: the sum of each
 * surface's lift slope times its arm aft of the centre of mass. Positive is stable (the nose
 * turns into the flow). Its ratio to the total lift slope is the neutral point.
 */
export function pitchStiffness(gearing = 0, hullLift = 1): { stiffness: number; liftSlope: number } {
  let liftSlope = 0, stiffness = 0
  for (const c of HULL_CELLS) { liftSlope += c.cla * hullLift; stiffness += c.cla * hullLift * c.z }
  for (const s of LIFT_SURFACES) {
    // A geared plane adds gear * gearing times its own lift per radian of hull angle of attack.
    const k = s.cla * (1 + s.gear * gearing)
    liftSlope += k; stiffness += k * s.z
  }
  return { stiffness, liftSlope }
}

/**
 * Pitch neutral point, metres aft of the centre of mass; negative means ahead, that is
 * statically unstable. With the hull lifting as a flat plate and the planes fixed it is
 * about 0.6 m ahead: the bare hull is unstable in pitch.
 */
export function neutralPointAft(gearing = 0, hullLift = 1): number {
  const { stiffness, liftSlope } = pitchStiffness(gearing, hullLift)
  return Math.abs(liftSlope) > 1e-9 ? stiffness / liftSlope : 0
}

/** Result of one surface's force: newtons along the deck normal and its damping slope. */
export interface NormalForce { n: number; k: number }

/**
 * Force normal to the deck on one cell or surface, newtons, positive along the craft's up.
 * `axial` is the flow's speed along the nose (positive moving nose first) and `normal` its
 * speed along the craft's up axis, both relative to the fluid. `k` is |dN/d(normal)|, the
 * damping slope, so the caller can integrate the damping part stably at any density.
 */
export function normalForce(rho: number, axial: number, normal: number, cla: number, cdc: number,
  deflection: number, out: NormalForce): NormalForce {
  const v2 = axial * axial + normal * normal
  if (v2 < 1e-10) { out.n = 0; out.k = 0; return out }
  const q = .5 * rho * v2
  const alpha = Math.atan2(-normal, axial)
  const a = alpha + deflection
  const sinA = Math.sin(alpha)
  // |cos|: a plate's normal force opposes the flow across it whichever end the flow comes from.
  out.n = q * (cla * Math.sin(a) * Math.abs(Math.cos(a)) + cdc * sinA * Math.abs(sinA))
  out.k = .5 * rho * (cla * Math.abs(axial) + 2 * cdc * Math.abs(normal))
  return out
}

/**
 * Scale for a damping force with slope `k` acting on effective mass `m` over one step, so an
 * explicit step never overshoots: (1 - e^-x) / x with x = k dt / m. 1 when the damping is soft,
 * falling toward m / (k dt) as it stiffens (water at speed).
 */
export function implicitDampingScale(k: number, invMass: number, dt: number): number {
  const x = k * invMass * dt
  if (!Number.isFinite(x) || x <= 0) return 1
  return x < 1e-6 ? 1 : (1 - Math.exp(-x)) / x
}

/**
 * Angle between the hull's axis and the flow, radians, measured from whichever end the flow
 * comes from: about zero when moving nose first or tail first along the hull. Positive when the
 * nose sits above the path going forward.
 */
export function attackAngle(axial: number, normal: number): number {
  return axial >= 0 ? Math.atan2(-normal, axial) : Math.atan2(normal, -axial)
}

/**
 * The flight computer's plane command, radians, stern positive: gearing times the angle of
 * attack (`attackAngle`) plus a lead on its rate, clipped to the deflection limit and slewed at
 * the rate limit. Going backward the planes lead, so the command turns the other way. Below
 * walking pace along the hull the flow tells it nothing, so it centres the planes.
 */
export function planeCommand(current: number, alpha: number, alphaRate: number, axialSpeed: number,
  gearing: number, lead: number, limit: number, rate: number, dt: number): number {
  const cur = Number.isFinite(current) ? current : 0
  if (!Number.isFinite(alpha + alphaRate + axialSpeed + gearing + lead + limit + rate + dt) || dt <= 0) return cur
  const speed = Math.abs(axialSpeed)
  const trust = speed <= .5 ? 0 : speed >= 2.5 ? 1 : (speed - .5) / 2
  const raw = (axialSpeed < 0 ? -gearing : gearing) * (alpha + lead * alphaRate) * trust
  const lim = Math.max(0, limit)
  const target = raw > lim ? lim : raw < -lim ? -lim : raw
  const step = Math.max(0, rate) * dt
  const delta = target - cur
  return cur + (delta > step ? step : delta < -step ? -step : delta)
}

/**
 * Slow swell and eddies in the water, m/s, written into `out`, at (x, z) metres from the hull's centre: three long components whose
 * phases differ across the hull's length and beam, so the craft heaves, pitches and rolls with
 * them. Zero mean at every point; fixed directions and phases. Amplitude, period and length are
 * on the registry (hover.sub.swell, hover.sub.swellPeriod, hover.sub.swellLength).
 */
export function swellFlow(x: number, z: number, t: number, amplitude: number, period: number, length: number,
  out: { x: number; y: number; z: number; ax: number; ay: number; az: number }): void {
  out.x = out.y = out.z = out.ax = out.ay = out.az = 0
  if (!(amplitude > 0) || !(period > 0) || !(length > 0)) return
  for (let i = 0; i < 3; i++) {
    const heading = SWELL_HEADING[i]
    const omega = 2 * Math.PI / (period * SWELL_PERIOD[i])
    // Eddies and internal waves are not bound to surface-wave dispersion: their own length.
    const k = 2 * Math.PI / (length * SWELL_LENGTH[i])
    const dx = Math.cos(heading), dz = Math.sin(heading)
    const phase = k * (dx * x + dz * z) - omega * t + SWELL_PHASE[i]
    const a = amplitude * SWELL_SHARE[i]
    const c = Math.cos(phase), s = Math.sin(phase)
    out.x += a * c * dx; out.z += a * c * dz; out.y += a * s
    // Time derivative of the orbit: what the water's own acceleration pushes on the hull.
    out.ax += a * omega * s * dx; out.az += a * omega * s * dz; out.ay -= a * omega * c
  }
}
const SWELL_HEADING = [.35, 2.45, 4.2]
const SWELL_PERIOD = [1, 1.37, .79]
const SWELL_PHASE = [0, 2.1, 4.4]
const SWELL_SHARE = [.55, .3, .25]
const SWELL_LENGTH = [1, .73, 1.31]
