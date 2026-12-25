import { headingOf } from './forward'
import { terrainCeiling, type FlightPoint, type VisitObstacle, type VisitTerrain } from './visitClearance'
import type { VisitFlight, VisitLeg } from '../../../../shared/ufoVisits'

export const VISIT_APPROACH_S = 14
export const VISIT_PAUSE_S = 7
export const VISIT_DEPART_SLOWER = 1.3
const FOLLOW_METRES = 18
const BOB_METRES = 0.7
const SAFE_GAP = 9
// Monotone interpolation can reach twice the secant speed between nodes.
export const VISIT_PROFILE_CLIMB_MPS = 36
export const VISIT_PROFILE_DESCENT_MPS = 38
const NEAR_REACH = 195
const FAR_REACH = 420

const clamp01 = (v: number) => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0
const mix = (a: number, b: number, t: number) => a + (b - a) * t
/** Zero velocity and acceleration at both ends. */
export const visitEase = (v: number) => {
  const t = clamp01(v)
  return t * t * t * (10 + t * (-15 + 6 * t))
}
const angle = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from))
const quadratic = (a: number, b: number, c: number, t: number) => mix(mix(a, b, t), mix(b, c, t), t)

interface Leg {
  start: FlightPoint
  control: FlightPoint
  exitControl?: FlightPoint
  entrySlope?: number
  entryFloor?: number
  end: FlightPoint
  drift: FlightPoint
  duration: number
  follow?: number
  heights: number[]
  reachFrom: number
  reachTo: number
}

const pathTime = (leg: Leg, t: number) => leg.exitControl ? t : visitEase(t)

function legPoint(leg: Leg, u: number): FlightPoint {
  if (leg.exitControl) return {
    x: mix(quadratic(leg.start.x, leg.control.x, leg.exitControl.x, u), quadratic(leg.control.x, leg.exitControl.x, leg.end.x, u), u),
    z: mix(quadratic(leg.start.z, leg.control.z, leg.exitControl.z, u), quadratic(leg.control.z, leg.exitControl.z, leg.end.z, u), u),
  }
  return {
    x: quadratic(leg.start.x, leg.control.x, leg.end.x, u),
    z: quadratic(leg.start.z, leg.control.z, leg.end.z, u),
  }
}

function derivative(leg: Leg, u: number): FlightPoint {
  if (leg.exitControl) return {
    x: 3 * quadratic(leg.control.x - leg.start.x, leg.exitControl.x - leg.control.x, leg.end.x - leg.exitControl.x, u),
    z: 3 * quadratic(leg.control.z - leg.start.z, leg.exitControl.z - leg.control.z, leg.end.z - leg.exitControl.z, u),
  }
  return {
    x: 2 * mix(leg.control.x - leg.start.x, leg.end.x - leg.control.x, u),
    z: 2 * mix(leg.control.z - leg.start.z, leg.end.z - leg.control.z, u),
  }
}

function buildLeg(leg: Leg, terrain: VisitTerrain, hoverY: number, radius: number, obstacles: readonly VisitObstacle[], altitudeOffset: number, greeting = false): void {
  const exit = leg.exitControl ?? leg.control
  const length = Math.hypot(leg.control.x - leg.start.x, leg.control.z - leg.start.z)
    + Math.hypot(exit.x - leg.control.x, exit.z - leg.control.z)
    + Math.hypot(leg.end.x - exit.x, leg.end.z - exit.z)
  const spans = Math.max(1, Math.ceil((length * 1.875 + Math.hypot(leg.drift.x, leg.drift.z)) / 32))
  leg.heights = Array.from({ length: spans + 1 }, () => -Infinity)
  for (let i = 0; i < spans; i++) {
    const a = i / spans, b = (i + 1) / spans
    const ua = pathTime(leg, a), ub = pathTime(leg, b)
    const start = legPoint(leg, ua), end = legPoint(leg, ub)
    const tangent = derivative(leg, ua), endTangent = derivative(leg, ub)
    // The restricted Bézier's control points bound the entire span.
    const width = (ub - ua) / (leg.exitControl ? 3 : 2)
    const cx = start.x + tangent.x * width, cz = start.z + tangent.z * width
    const ex = end.x - endTangent.x * width, ez = end.z - endTangent.z * width
    const follow = leg.follow ?? 0
    const top = terrainCeiling(terrain, {
      minX: Math.min(start.x, cx, ex, end.x) + Math.min(a * leg.drift.x, b * leg.drift.x) - follow,
      maxX: Math.max(start.x, cx, ex, end.x) + Math.max(a * leg.drift.x, b * leg.drift.x) + follow,
      minZ: Math.min(start.z, cz, ez, end.z) + Math.min(a * leg.drift.z, b * leg.drift.z) - follow,
      maxZ: Math.max(start.z, cz, ez, end.z) + Math.max(a * leg.drift.z, b * leg.drift.z) + follow,
    }, radius, hoverY - radius, Math.max(mix(leg.reachFrom, leg.reachTo, a), mix(leg.reachFrom, leg.reachTo, b)), obstacles)
    const height = top + radius + SAFE_GAP + altitudeOffset + (greeting ? BOB_METRES : 0)
    if (i === 0) leg.entryFloor = height
    leg.heights[i] = Math.max(leg.heights[i], height)
    leg.heights[i + 1] = Math.max(leg.heights[i + 1], height)
  }
}

export interface VisitReaction { x: number; z: number; speed: number }
export interface OpalVisitPlan {
  readonly inbound: Leg
  readonly outbound: Leg
  readonly greeting: Leg
  readonly hover: FlightPoint & { y: number; yaw: number }
  readonly approach: number
  readonly pause: number
  readonly depart: number
  readonly total: number
  readonly continued?: true
}

export interface FlightJoin extends FlightPoint {
  y: number
  vx: number
  vy: number
  vz: number
  reach: number
}

export function planVisitFlight(
  terrain: VisitTerrain, hover: OpalVisitPlan['hover'], radius: number, side: number,
  playerVelocity: FlightPoint = { x: 0, z: 0 }, obstacles: readonly VisitObstacle[] = [],
  approach = VISIT_APPROACH_S, altitudeOffset = 0, join?: FlightJoin,
): OpalVisitPlan {
  const pause = VISIT_PAUSE_S, depart = VISIT_APPROACH_S * VISIT_DEPART_SLOWER
  const fx = Math.sin(hover.yaw), fz = Math.cos(hover.yaw)
  const offset = (front: number, lateral: number, lead = 0) => ({
    x: hover.x + fx * front - fz * lateral * side + playerVelocity.x * lead,
    z: hover.z + fz * front + fx * lateral * side + playerVelocity.z * lead,
  })
  const drift = (seconds: number) => ({ x: playerVelocity.x * seconds, z: playerVelocity.z * seconds })
  const meet = offset(0, 0, approach)
  const leave = offset(0, 0, approach + pause)
  const approachScale = approach / VISIT_APPROACH_S
  const inbound: Leg = {
    start: offset(320 * approachScale, 105 * approachScale),
    control: offset(135 * approachScale, 74 * approachScale), end: hover,
    drift: drift(approach), duration: approach, heights: [], reachFrom: FAR_REACH, reachTo: NEAR_REACH,
  }
  if (join) {
    inbound.start = join
    inbound.control = {
      x: join.x + (join.vx - playerVelocity.x) * approach / 3,
      z: join.z + (join.vz - playerVelocity.z) * approach / 3,
    }
    inbound.exitControl = inbound.end
    inbound.reachFrom = join.reach
  }
  const greeting: Leg = {
    start: meet, control: meet, end: meet, drift: drift(pause), duration: pause, heights: [],
    reachFrom: NEAR_REACH, reachTo: NEAR_REACH, follow: FOLLOW_METRES,
  }
  const outbound: Leg = {
    start: leave, control: offset(-12, -135, approach + pause), end: offset(255, -220, approach + pause),
    drift: drift(depart), duration: depart, heights: [], reachFrom: NEAR_REACH, reachTo: FAR_REACH,
  }
  buildLeg(inbound, terrain, hover.y, radius, obstacles, altitudeOffset)
  buildLeg(greeting, terrain, hover.y, radius, obstacles, altitudeOffset, true)
  buildLeg(outbound, terrain, hover.y, radius, obstacles, altitudeOffset)
  // Spread a sharp rise across the preceding spans and a drop across the following
  // spans. Share one endpoint at each phase boundary to preserve continuity.
  const arrivalEnd = inbound.heights.length - 1, greetingEnd = greeting.heights.length - 1
  const profile = [
    ...inbound.heights.slice(0, arrivalEnd), Math.max(inbound.heights[arrivalEnd], greeting.heights[0]),
    ...greeting.heights.slice(1, greetingEnd), Math.max(greeting.heights[greetingEnd], outbound.heights[0]),
    ...outbound.heights.slice(1),
  ]
  const timeAt = (i: number) => {
    if (i <= arrivalEnd) return approach * i / arrivalEnd
    if (i <= arrivalEnd + greetingEnd) return approach + pause * (i - arrivalEnd) / greetingEnd
    return approach + pause + depart * (i - arrivalEnd - greetingEnd) / (outbound.heights.length - 1)
  }
  if (join) profile[0] = Math.max(profile[0], join.y)
  profile[profile.length - 1] += 28
  for (let i = 1; i < profile.length; i++) {
    profile[i] = Math.max(profile[i], profile[i - 1] - VISIT_PROFILE_DESCENT_MPS * (timeAt(i) - timeAt(i - 1)))
  }
  for (let i = profile.length - 2; i >= 0; i--) {
    profile[i] = Math.max(profile[i], profile[i + 1] - VISIT_PROFILE_CLIMB_MPS * (timeAt(i + 1) - timeAt(i)))
  }
  inbound.heights = profile.slice(0, arrivalEnd + 1)
  greeting.heights = profile.slice(arrivalEnd, arrivalEnd + greetingEnd + 1)
  outbound.heights = profile.slice(arrivalEnd + greetingEnd)
  return { inbound, greeting, outbound, hover, approach, pause, depart, total: approach + pause + depart }
}

/** A single visible continuation with the same incoming position and velocity. */
export function continueVisitFlight(
  terrain: VisitTerrain, hover: OpalVisitPlan['hover'], radius: number, side: number,
  velocity: FlightPoint, obstacles: readonly VisitObstacle[], altitudeOffset: number, join: FlightJoin,
): OpalVisitPlan | null {
  const plan = planVisitFlight(terrain, hover, radius, side, velocity, obstacles, 4.5, altitudeOffset, join)
  const leg = plan.inbound
  // The first Hermite handle must clear the certified first span even when the
  // old leg was descending. Reject the join rather than moving the shown craft.
  const seconds = leg.duration / (leg.heights.length - 1)
  const slope = join.vy * seconds
  const floor = leg.entryFloor ?? Infinity
  if (leg.heights[0] > join.y || Math.min(join.y, join.y + slope / 3) < floor) return null
  // Derivative of the first Hermite span is a quadratic Bézier. Its three
  // control speeds bound the entire span, including an incoming nonzero speed.
  const endSlope = profileSlope(leg.heights, 1)
  const middleSpeed = (3 * (leg.heights[1] - join.y) - slope - endSlope) / seconds
  if ([join.vy, middleSpeed, endSlope / seconds].some(speed =>
    speed < -2 * VISIT_PROFILE_DESCENT_MPS || speed > 2 * VISIT_PROFILE_CLIMB_MPS,
  )) return null
  leg.entrySlope = slope
  return { ...plan, continued: true }
}

function profileSlope(heights: number[], i: number): number {
  if (i === 0 || i === heights.length - 1) return 0
  const inSlope = heights[i] - heights[i - 1], outSlope = heights[i + 1] - heights[i]
  return inSlope * outSlope > 0 ? 2 * inSlope * outSlope / (inSlope + outSlope) : 0
}

function sampleHeight(leg: Leg, t: number): number {
  const heights = leg.heights
  const span = t * (heights.length - 1)
  const i = Math.min(heights.length - 2, Math.floor(span))
  const u = span - i
  // Interior spans are monotone. The continuation certifies its first Hermite handle separately.
  const a = heights[i], b = heights[i + 1]
  const m0 = i === 0 && leg.entrySlope !== undefined ? leg.entrySlope : profileSlope(heights, i)
  const m1 = profileSlope(heights, i + 1)
  return mix(a, b, u * u * (3 - 2 * u)) + u * (1 - u) * ((1 - u) * m0 - u * m1)
}

function legOrientation(leg: Leg, t: number) {
  const facing = derivative(leg, pathTime(leg, t))
  // Derivative of the easing times the Bézier tangent, plus the linear lead.
  const rate = leg.exitControl ? 1 : 30 * t * t * (1 - t) * (1 - t)
  const vx = (facing.x * rate + leg.drift.x) / leg.duration
  const vz = (facing.z * rate + leg.drift.z) / leg.duration
  const speed = Math.hypot(vx, vz)
  if (!leg.exitControl && Math.hypot(leg.drift.x, leg.drift.z) < 0.1) {
    return { yaw: headingOf(facing.x, facing.z), turn: 1 }
  }
  // If closing motion cancels the lead, hold the previous heading until the path
  // gives a useful direction again.
  return { yaw: headingOf(vx, vz), turn: visitEase(speed / 5) }
}

function sampleLeg(leg: Leg, time: number) {
  const t = clamp01(time)
  const u = pathTime(leg, t)
  const position = legPoint(leg, u)
  return {
    x: position.x + leg.drift.x * t, z: position.z + leg.drift.z * t,
    y: sampleHeight(leg, t),
    ...legOrientation(leg, t), pitch: 0, roll: 0, glow: 0, reach: mix(leg.reachFrom, leg.reachTo, t),
  }
}

export function sampleVisitFlight(plan: OpalVisitPlan, t: number, reaction: VisitReaction) {
  const safeT = Number.isFinite(t) ? Math.max(0, Math.min(plan.total, t)) : 0
  if (safeT <= plan.approach) {
    return { ...sampleLeg(plan.inbound, safeT / plan.approach), presence: plan.continued ? 1 : visitEase(safeT / 4) }
  }
  const elapsed = safeT - plan.approach
  if (elapsed >= plan.pause) {
    const u = (elapsed - plan.pause) / plan.depart
    return { ...sampleLeg(plan.outbound, u), presence: 1 - visitEase((u - 0.65) / 0.35) }
  }
  const u = elapsed / plan.pause
  const window = visitEase(u / 0.3) * visitEase((1 - u) / 0.3)
  const arriveYaw = legOrientation(plan.inbound, 1).yaw, leaveYaw = legOrientation(plan.outbound, 0).yaw
  const hover = plan.hover
  const along = sampleLeg(plan.greeting, u)
  const rx = Number.isFinite(reaction.x) ? reaction.x : 0
  const rz = Number.isFinite(reaction.z) ? reaction.z : 0
  const rSpeed = Number.isFinite(reaction.speed) ? reaction.speed : 0
  const side = -Math.cos(hover.yaw) * rx + Math.sin(hover.yaw) * rz
  const yaw = arriveYaw + angle(arriveYaw, hover.yaw) * visitEase(u / 0.35)
    + angle(hover.yaw, leaveYaw) * visitEase((u - 0.65) / 0.35) + window * side * 0.022
  const response = clamp01(rSpeed / 24)
  return {
    x: along.x + window * rx, z: along.z + window * rz,
    y: along.y + window * BOB_METRES * Math.sin(elapsed * 1.7), yaw, turn: 1,
    pitch: 0.12 * window * Math.sin(elapsed * 2), roll: window * (side * 0.012 + 0.09 * Math.sin(elapsed * 1.8)),
    presence: 1, glow: window * (0.24 + 0.75 * response) * (0.65 + 0.35 * Math.sin(elapsed * 3)),
    reach: NEAR_REACH,
  }
}

export function visitPresence(presence: number, distance: number, reach: number, wrapSize?: number): number {
  if (!Number.isFinite(presence) || !Number.isFinite(distance) || !Number.isFinite(reach)) return 0
  const limit = Math.min(reach, wrapSize && wrapSize > 0 ? wrapSize / 2 : Infinity)
  return presence * visitEase((limit - distance) / 36)
}

/**
 * How bright the distant light is (#1006): what distance hides of the hull, the light shows. In a
 * world that wraps, a viewer is shown the nearest copy of the craft, and half a world away that
 * copy changes sides; the light is out before then, so nothing jumps across the sky.
 */
export function visitFarLight(whole: number, presence: number, dx: number, dz: number, wrapSize?: number): number {
  const level = Math.max(0, whole - presence)
  if (!(wrapSize && wrapSize > 0)) return Number.isFinite(level) ? level : 0
  const seam = wrapSize / 2 - Math.max(Math.abs(dx), Math.abs(dz))
  return Number.isFinite(level + seam) ? level * visitEase((seam - 40) / 120) : 0
}

/** Setpoint stays inside the certified greeting footprint, even after sustained driving. */
export function visitFollowTarget(displacement: number): number {
  if (!Number.isFinite(displacement)) return 0
  return FOLLOW_METRES * Math.tanh(displacement / 34)
}

/**
 * A plan as the numbers a room record carries (shared/ufoVisits.ts, #1006): everything the
 * sampler reads, nothing the planner alone used.
 */
export function visitFlightOf(plan: OpalVisitPlan): VisitFlight {
  const point = (p: FlightPoint) => ({ x: p.x, z: p.z })
  const leg = (l: Leg): VisitLeg => ({
    start: point(l.start), control: point(l.control), end: point(l.end), drift: point(l.drift),
    duration: l.duration, heights: [...l.heights], reachFrom: l.reachFrom, reachTo: l.reachTo,
    ...(l.exitControl ? { exitControl: point(l.exitControl) } : {}),
    ...(l.entrySlope === undefined ? {} : { entrySlope: l.entrySlope }),
  })
  return {
    inbound: leg(plan.inbound), greeting: leg(plan.greeting), outbound: leg(plan.outbound),
    hover: { x: plan.hover.x, y: plan.hover.y, z: plan.hover.z, yaw: plan.hover.yaw },
    approach: plan.approach, pause: plan.pause, depart: plan.depart, continued: plan.continued === true,
  }
}

/** The plan a record's numbers describe, for `sampleVisitFlight`. Every client builds the same one. */
export function visitPlanOf(f: VisitFlight): OpalVisitPlan {
  return {
    inbound: f.inbound, greeting: f.greeting, outbound: f.outbound, hover: f.hover,
    approach: f.approach, pause: f.pause, depart: f.depart, total: f.approach + f.pause + f.depart,
    ...(f.continued ? { continued: true as const } : {}),
  }
}
