/**
 * How far each instrument crescent reads at full, per vehicle (the Foreman, 25 November 2026,
 * approving: "speed arc full at about 1.15 times the active vehicle's top speed, from the
 * registry"). The speed crescent used to be full at a fixed 140 mph, which a buggy passes at
 * about two thirds of its top speed and a jet in seconds, so it sat pinned at full.
 *
 * Top speeds come from the parameter registry, so retuning a vehicle moves its crescent with it.
 * Read by id, not by importing the vehicles, so the interface does not pull vehicle code in.
 * Where a vehicle's top speed is not one parameter, the relation is written out below with where
 * it was measured.
 *
 * The altitude crescent keeps its single scale for now; a per-vehicle height range (above the
 * ground) is waiting on the owner and would be one more function beside speedFullScale.
 */
import { params } from '../../../shared/params'
import type { VehicleKind } from '../../vehicles'

/** The crescent is full a little above top speed, so top speed reads nearly full, never pinned. */
export const SPEED_HEADROOM = 1.15
/** The old fixed scale, 140 mph in m/s: the fallback for a vehicle with no known top speed. */
export const FALLBACK_TOP_SPEED = 140 / 2.23694

type ParamRef = ReturnType<typeof params.get>
let buggySpeedP: ParamRef
let jetDragP: ParamRef
let jetThrustP: ParamRef
let hoverTopP: ParamRef
let tankSpeedP: ParamRef
let cyberSpeedP: ParamRef
let omegaSpeedP: ParamRef

const readPositive = (p: ParamRef, fallback: number): number => {
  const v = Number(p?.value)
  return Number.isFinite(v) && v > 0 ? v : fallback
}
const buggySpeedVal = () => readPositive(buggySpeedP ??= params.get('buggy.speed'), 30)
const jetDragVal = () => readPositive(jetDragP ??= params.get('jet.drag'), 0.0029)
const jetThrustVal = () => readPositive(jetThrustP ??= params.get('jet.flightThrust'), 2)
const hoverTopVal = () => readPositive(hoverTopP ??= params.get('hover.topSpeed'), 112)
const tankSpeedVal = () => readPositive(tankSpeedP ??= params.get('tank.speed'), 25)
const cyberSpeedVal = () => readPositive(cyberSpeedP ??= params.get('cyber.topSpeed'), 64)
const omegaSpeedVal = () => readPositive(omegaSpeedP ??= params.get('omega.speed'), 42)

/**
 * The buggy's top speed per unit of `buggy.speed`: 101.8 m/s at its default of 30 (the handling
 * report, Balanced preset, 25 November 2026: top speed rolling forward from rest, uncapped). The
 * motor's target is `buggy.speed` times ten in wheel speed and drag holds it below that, so the
 * report's ratio stands in for a formula; it scales with the parameter.
 */
export const BUGGY_TOP_PER_SPEED = 101.8 / 30
const JET_SPEED_COEFF = 19.4 / (2 * 1.225 * 50)
/**
 * The jet's top speed from its flight drag and thrust (Jet.ts, jet.drag's note): at sea level full
 * thrust, `jet.flightThrust` times weight, balances drag at 19.4 / (drag x 1.225 x 50) m/s for the
 * default thrust of 2, and in proportion to thrust. Capped at SPEED_CAP: today's jet (its drag
 * gives no practical limit) reaches it; the jet-flight retune (about 110 m/s at full throttle)
 * brings the formula well under it.
 */
export function jetTopSpeed(drag = jetDragVal(), thrust = jetThrustVal()): number {
  const s = (thrust * JET_SPEED_COEFF) / drag
  return s < SPEED_CAP ? s : SPEED_CAP
}
/**
 * The fastest the handling report measures anything going: the jet on today's drag stops at
 * 400 m/s (25 November 2026), a cap in the physics rather than the vehicle's.
 */
export const SPEED_CAP = 400
/**
 * The hovercraft's top speed on the flat: its air drag is set so full thrust balances it at
 * hover.topSpeed (Hovercraft.ts), 112 m/s (400 km/h) by default.
 */
export function hoverTopSpeed(top = hoverTopVal()): number {
  return top < SPEED_CAP ? top : SPEED_CAP
}

/** Top speed in m/s of the vehicle being driven. */
export function topSpeed(kind: VehicleKind | string): number {
  switch (kind) {
    case 'buggy': case 'buggy-syn3h': case 'buggy-classic': return BUGGY_TOP_PER_SPEED * buggySpeedVal()
    case 'cyber': return cyberSpeedVal()
    case 'jet': return jetTopSpeed()
    case 'hovercraft': return hoverTopSpeed()
    // The tank's speed parameter is its target ground speed in m/s (Tank.ts).
    case 'tank': return tankSpeedVal()
    case 'omega': return omegaSpeedVal()
    case 'rey': return 45
    default: return FALLBACK_TOP_SPEED
  }
}

/** The speed, in m/s, at which the speed crescent reads full for this vehicle. */
export const speedFullScale = (kind: VehicleKind | string): number => SPEED_HEADROOM * topSpeed(kind)

/** The height, in metres, at which the altitude crescent reads full: today one scale for all. */
export const HEIGHT_FULL_SCALE = 600
/**
 * The altitude crescent's full scale for this vehicle. A stub: every vehicle reads 600 m above the
 * sea, as before. Waiting on the owner: height above the ground, full at a per-vehicle range (a big
 * jump for ground vehicles, the cruising band for the jet), would be decided here.
 */
export const heightFullScale = (_kind: VehicleKind | string): number => HEIGHT_FULL_SCALE
