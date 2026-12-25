/**
 * A UFO visit to one player, drawn the same on every client in the room (#1006).
 *
 * The client of the player visited plans each flight round their position and view, exactly as
 * before, and proposes it (`propose`). Every client, the planner included, then flies the craft
 * from the record the room relays (`record`): the flight's own time is the room clock minus the
 * record's start, never a sum of frame times, so a caller, an onlooker and somebody who joins
 * half way through all sample the same plan at the same instant. The small ways the craft
 * answers the player's driving are worked out from that player's position against the record's
 * anchor, which every client has.
 *
 * With no `record`, `propose` and `now` given it is its own room: a visit on one screen, timed
 * by its own frames (the UFO Studies link, tests).
 */
import * as THREE from 'three/webgpu'
import type { Game, System } from '../../../core/Game'
import { curveOffset } from '../../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { generateCraft, type Craft } from '../craft'
import { headingOf, noseForward } from './forward'
import { terrainCeiling, visitImage, visitObstacles, type VisitTerrain } from './visitClearance'
import {
  continueVisitFlight, planVisitFlight, sampleVisitFlight, visitEase, visitFollowTarget, visitPresence,
  type OpalVisitPlan, visitFarLight,
} from './visitFlight'
import type { OpalVisitChoice } from './opalVisitSwitch'
import { UFO_VISIT_LEAD, visitEnd, type UfoVisit, type VisitFlight } from '../../../../shared/ufoVisits'
import { visitFlightOf, visitPlanOf } from './visitFlight'

export { VISIT_APPROACH_S, VISIT_PAUSE_S, VISIT_DEPART_SLOWER } from './visitFlight'

/** Seconds the player has been in view and materialized before the craft is placed. */
export const VISIT_SETTLE_S = 1.5
/** Seconds for the invisible craft to warm its shaders. */
export const VISIT_PREPARE_S = 2
/** Standoff leaves room for the full hull beneath the HUD in portrait chase view. */
export const VISIT_HOVER_DISTANCE = 104
const REACQUIRE_FADE_S = 1.2
const REACQUIRE_APPROACH_S = 8
const INTERCEPT_SLACK = 72
// Bound plans even if a saved pose, zorb or network correction changes position.
const MAX_LEAD_SPEED = 360
const MAX_YAW_RATE = 1.55
const COAST_SPEED = 8
const REFRAME_WINDOW_S = 2.8
const VIEW_SETTLE_S = 0.65
const CHASE_COAST_CUTOFF = 1
const GREETING_SEEN_S = 0.3
const MISSED_GREETING_S = 0.45
const MAX_SETTLED_VIEW_RATE = 0.4
const HIDDEN_APPROACH_S = 5
const REFRAME_DISTANCE = 112
const NO_REACTION = { x: 0, z: 0, speed: 0 }
/** Seconds past a proposed start with no answer from the room before the planner gives it up. */
const ECHO_GRACE = 2.5

/** One planned flight, as the planner proposes it: the record less who and which craft. */
export interface VisitDraft {
  /** Room seconds the flight's own time is zero. */
  t0: number
  /** Where the visited player is taken to be at t0, and the velocity the plan leads them by. */
  anchor: { x: number; y: number; z: number }
  lead: { x: number; z: number }
  flight: VisitFlight
}

export interface OpalVisitOptions {
  game: Pick<Game, 'scene' | 'camera'>
  terrain: VisitTerrain
  /** The visited player's vehicle as drawn here: ours when the craft comes to us, theirs otherwise. */
  player: () => THREE.Object3D | undefined
  ready: () => boolean
  /** Room seconds, the clock every client samples the flight on. */
  now?: () => number
  /** The newest record of this visit the room relayed, while it plays. */
  record?: () => UfoVisit | undefined
  /**
   * Present on the visited player's own client, which plans the flights: offer one to the room.
   * False when it could not be sent. Absent on every other client, which only flies records.
   */
  propose?: (draft: VisitDraft) => boolean
  /**
   * The light a far player sees in the craft's place: called every frame with the craft's point
   * and how much of it this viewer is too far away to see, 0..1. Zero when the visit ends.
   */
  far?: (x: number, y: number, z: number, level: number, eye: THREE.Vector3) => void
  /** Take the craft back instead of disposing it (a craft built ahead and kept). */
  retire?: (craft: Craft) => void
  choice: OpalVisitChoice
  signal: AbortSignal
  /** Hold automatic idle cruising (Daydream) while the craft is here. */
  hold?: (on: boolean) => void
  /** Called once on natural departure, cancellation or failure. */
  onEnd?: () => void
  build?: (choice: OpalVisitChoice) => Craft
}

type OpalVisitStage = 'waiting' | 'preparing' | 'flying' | 'done'
export type { OpalVisitStage }

export function visitHover(player: THREE.Vector3, view: THREE.Vector3, terrainHeight: (x: number, z: number) => number, radius: number, distance = VISIT_HOVER_DISTANCE) {
  const len = Math.hypot(view.x, view.z)
  const fx = len < 1e-4 ? 0 : view.x / len, fz = len < 1e-4 ? -1 : view.z / len
  const x = player.x + fx * distance
  const z = player.z + fz * distance
  const ground = terrainHeight(x, z)
  const y = Math.max(Number.isFinite(ground) ? ground : player.y, player.y) + radius + 14
  return { x, y, z, yaw: headingOf(-fx, -fz) }
}

/** Critically damped response to a bounded setpoint, integrated for the actual frame duration. */
function track(value: { at: number; velocity: number }, target: number, dt: number) {
  const damping = 3.5
  const error = value.at - target
  const impulse = value.velocity + damping * error
  const decay = Math.exp(-damping * dt)
  value.at = target + (error + impulse * dt) * decay
  value.velocity = (value.velocity - damping * impulse * dt) * decay
}

export function createOpalVisit(o: OpalVisitOptions): System {
  let stage: OpalVisitStage = 'waiting'
  let settled = 0, prepared = 0, t = 0
  let craft: Craft | null = null
  interface Flight { record: UfoVisit; plan: OpalVisitPlan; fadeFrom: number }
  /** The flight being flown, and its accepted replan waiting for its start. */
  let active: Flight | null = null, pending: Flight | null = null
  let seen: UfoVisit | undefined
  /** Room seconds by which a proposal must be answered, or 0 when none is out. */
  let awaiting = 0
  let held = false
  let reacquired = false, reframed = false
  // On its own, the visit is its own room: one record slot and a clock of summed frames.
  let ownClock = 0, ownRecord: UfoVisit | undefined
  const solo = !o.record && !o.propose
  const now = o.now ?? (() => ownClock)
  const record = o.record ?? (() => ownRecord)
  const propose = solo
    ? (draft: VisitDraft) => {
        ownRecord = { who: 0, k: 0, shape: 0, finish: 0, rev: (ownRecord?.rev ?? -1) + 1, ...draft }
        return true
      }
    : o.propose
  let recovered = false, greetingSeen = false
  let settledViewFor = 0, settledMotionFor = 0, greetingVisibleFor = 0, behindFor = 0
  let radius = o.choice.shape.visitScale / 2
  let yaw: number | undefined
  let yawDirection = 1
  const playerPosition = new THREE.Vector3()
  const previousPlayer = new THREE.Vector3()
  const eye = new THREE.Vector3()
  const view = new THREE.Vector3()
  const cameraForward = new THREE.Vector3()
  const previousView = new THREE.Vector3()
  const plannedView = new THREE.Vector3()
  const bendOffset = new THREE.Vector3()
  const crossView = new THREE.Vector3()
  const projected = new THREE.Vector3()
  const playerImage = new THREE.Vector3()
  const velocity = new THREE.Vector2(), frameVelocity = new THREE.Vector2()
  const drift = new THREE.Vector2()
  const displacement = new THREE.Vector2()
  const anchor = new THREE.Vector3()
  const followX = { at: 0, velocity: 0 }, followZ = { at: 0, velocity: 0 }, movement = { at: 0, velocity: 0 }

  const remove = () => {
    if (stage === 'done') return
    stage = 'done'
    o.signal.removeEventListener('abort', remove)
    if (craft) {
      unregisterAcrossWater(craft.object)
      craft.object.removeFromParent()
      if (o.retire) o.retire(craft)
      else craft.dispose()
      craft = null
    }
    o.far?.(0, 0, 0, 0, eye)
    if (held) o.hold?.(false)
    o.onEnd?.()
  }
  if (o.signal.aborted) remove()
  else o.signal.addEventListener('abort', remove, { once: true })

  const place = () => {
    const player = o.player()
    const flown = record()
    // An onlooker's craft waits where the flight was planned if the visited player is not drawn here.
    if (!player && !flown) return
    try {
      const built = o.build ? o.build(o.choice) : noseForward(generateCraft({
        classId: o.choice.shape.classId, form: o.choice.shape.form, seed: o.choice.shape.seed,
        scale: o.choice.shape.visitScale, style: o.choice.finish, lod: 0,
      }))
      if (o.signal.aborted) { if (o.retire) o.retire(built); else built.dispose(); return }
      craft = built
      radius = craft.anchors?.hullEnvelope.boundingRadius ?? radius
      if (player) player.getWorldPosition(previousPlayer)
      else previousPlayer.set(flown!.anchor.x, flown!.anchor.y, flown!.anchor.z)
      const { x, y, z } = previousPlayer
      if (!Number.isFinite(x + y + z)) { remove(); return }
      const top = terrainCeiling(o.terrain, { minX: x, maxX: x, minZ: z, maxZ: z }, radius, y, 60)
      craft.object.position.set(x, Math.max(y, top) + radius + 9, z)
      craft.object.name = 'ufo-studies-visit'
      craft.setPresence(0, 1, 0)
      registerAcrossWater(craft.object, 'above')
      o.game.scene.add(craft.object)
      // Only the planner warms a craft before its first flight: an onlooker's is already due.
      stage = propose ? 'preparing' : 'flying'
      // Only the player visited is kept from idle cruising: the craft came to them.
      if (propose) { held = true; o.hold?.(true) }
    } catch {
      remove()
    }
  }

  function readPlayer(dt: number) {
    const player = o.player()
    if (!player) return null
    player.getWorldPosition(playerPosition)
    const size = o.terrain.wrapSize
    const dx = visitImage(playerPosition.x, previousPlayer.x, size) - previousPlayer.x
    const dz = visitImage(playerPosition.z, previousPlayer.z, size) - previousPlayer.z
    previousPlayer.copy(playerPosition)
    const speed = Math.hypot(dx, dz) / dt
    if (!Number.isFinite(speed) || speed > MAX_LEAD_SPEED * 1.25) return null
    return { dx, dz, speed }
  }

  function greetingOcclusion(pose: { x: number; z: number }, leadX: number, leadZ: number, slope: number): number {
    const targetX = visitImage(pose.x - leadX, eye.x, o.terrain.wrapSize)
    const targetZ = visitImage(pose.z - leadZ, eye.z, o.terrain.wrapSize)
    let occlusion = 0
    for (let i = 1; i < 9; i++) {
      const u = i / 9
      const x = eye.x + (targetX - eye.x) * u
      const z = eye.z + (targetZ - eye.z) * u
      const ground = o.terrain.heightAt(x + leadX, z + leadZ)
      const rendered = o.terrain.renderHeightAt?.(x + leadX, z + leadZ)
      const y = rendered !== undefined && Number.isFinite(rendered) ? Math.max(ground, rendered) : ground
      if (!Number.isFinite(y)) continue
      curveOffset(x, y, z, bendOffset)
      const range = Math.hypot(x - eye.x + bendOffset.x, z - eye.z + bendOffset.z)
      occlusion = Math.max(occlusion, y + bendOffset.y - eye.y - slope * range)
    }
    return occlusion > 0 ? 1 + occlusion / 24 : 0
  }

  function greetingFraming(flight: OpalVisitPlan, lead: { x: number; z: number }): number {
    const camera = o.game.camera
    const projection = camera.projectionMatrix.elements
    // Score the solid hull, while route certification uses the larger bound
    // that also includes banks, halo and other effects.
    const envelope = craft?.anchors?.hullEnvelope
    const halfWidth = o.choice.shape.visitScale / 2
    const halfHeight = Math.max(Math.abs(envelope?.bottomY ?? 0), Math.abs(envelope?.topY ?? 0)) + 0.2 * halfWidth
    let score = 0
    for (const fraction of [0.2, 0.5, 0.8]) {
      const time = flight.approach + flight.pause * fraction
      const pose = sampleVisitFlight(flight, time, NO_REACTION)
      const relative = bentRelativeToEye({ x: pose.x - lead.x * time, y: pose.y, z: pose.z - lead.z * time })
      const depth = relative.dot(cameraForward)
      if (depth <= halfWidth) return Infinity
      projected.copy(relative).add(eye).project(camera)
      const horizontal = (Math.abs(projected.x) + halfWidth * projection[0] / depth) / 0.86
      const vertical = (Math.abs(projected.y - 0.08) + halfHeight * projection[5] / depth) / 0.7
      const range = Math.max(1e-4, Math.hypot(relative.x, relative.z))
      const lowerHullSlope = (relative.y - halfHeight) / range
      score = Math.max(score, horizontal, vertical, greetingOcclusion(pose, lead.x * time, lead.z * time, lowerHullSlope))
    }
    return score
  }

  function chooseGreeting(
    anchor: THREE.Vector3, distance: number, lead: { x: number; z: number }, side: number,
    build: (hover: ReturnType<typeof visitHover>, side: number) => OpalVisitPlan | null,
  ): OpalVisitPlan | null {
    const heightAt = (x: number, z: number) => o.terrain.heightAt(x, z)
    crossView.set(-view.z, 0, view.x)
    const nearX = anchor.x + view.x * distance, nearZ = anchor.z + view.z * distance
    const offset = 24
    const left = heightAt(nearX + crossView.x * offset, nearZ + crossView.z * offset)
    const right = heightAt(nearX - crossView.x * offset, nearZ - crossView.z * offset)
    const openSide = left === right ? side : left < right ? 1 : -1
    const candidates = [[distance, 0], [78, 0], [distance, offset * openSide], [144, 0]]
    let best: OpalVisitPlan | null = null, bestScore = Infinity
    for (const [forward, lateral] of candidates) {
      const origin = lateral ? anchor.clone().addScaledVector(crossView, lateral) : anchor
      const hover = visitHover(origin, view, heightAt, radius, forward)
      hover.yaw = headingOf(anchor.x - hover.x, anchor.z - hover.z)
      const candidate = build(hover, lateral === 0 ? side : Math.sign(lateral))
      if (!candidate) continue
      const score = greetingFraming(candidate, lead)
      if (score <= 1) return candidate
      if (!best || score < bestScore) { best = candidate; bestScore = score }
    }
    return best
  }

  /** Offer a planned flight to the room. It is flown once the room relays it back. */
  function offer(next: OpalVisitPlan, from: { x: number; y: number; z: number }, lead: { x: number; z: number }, t0: number): boolean {
    if (!propose?.({ t0, anchor: { x: from.x, y: from.y, z: from.z }, lead, flight: visitFlightOf(next) })) return false
    awaiting = t0 + ECHO_GRACE
    return true
  }

  /**
   * Plan a flight from afar and offer it, to begin `leadTime` seconds from now: long enough for
   * the record to reach everyone, and for a craft already in view to fade first.
   */
  function beginFlight(leadTime: number, approach?: number) {
    try {
      drift.copy(velocity).clampLength(0, MAX_LEAD_SPEED)
      o.game.camera.getWorldDirection(cameraForward)
      view.copy(cameraForward).setY(0).normalize()
      previousView.copy(view)
      plannedView.copy(view)
      settledViewFor = 0
      const lead = { x: drift.x, z: drift.y }
      // Where the player will be when the flight's own time starts.
      anchor.set(previousPlayer.x + lead.x * leadTime, previousPlayer.y, previousPlayer.z + lead.z * leadTime)
      const side = o.choice.shape.seed % 2 ? -1 : 1
      const ground = o.terrain.heightAt(anchor.x, anchor.z)
      const flightHeight = Number.isFinite(ground) ? Math.max(0, anchor.y - ground - 4) : 0
      const obstacles = visitObstacles(o.game.scene)
      const duration = approach ?? (drift.length() > 120 ? REACQUIRE_APPROACH_S : undefined)
      const build = (hover: ReturnType<typeof visitHover>, direction: number) =>
        planVisitFlight(o.terrain, hover, radius, direction, lead, obstacles, duration, flightHeight)
      const next = drift.length() <= COAST_SPEED && view.lengthSq() > 0.9
        ? chooseGreeting(anchor, VISIT_HOVER_DISTANCE, lead, side, build)
        : build(visitHover(anchor, view, (x, z) => o.terrain.heightAt(x, z), radius), side)
      if ((!next || !offer(next, anchor, lead, now() + leadTime)) && !active) remove()
    } catch {
      if (!active) remove()
    }
  }

  function observeView(dt: number) {
    o.game.camera.getWorldDirection(cameraForward)
    view.copy(cameraForward).setY(0).normalize()
    const stable = Math.abs(cameraForward.y) < 0.35 && view.dot(previousView) >= Math.cos(MAX_SETTLED_VIEW_RATE * dt)
    settledViewFor = stable ? settledViewFor + dt : 0
    settledMotionFor = velocity.length() <= CHASE_COAST_CUTOFF ? settledMotionFor + dt : 0
    previousView.copy(view)
  }

  function bentRelativeToEye(point: { x: number; y: number; z: number }) {
    o.game.camera.getWorldPosition(eye)
    const x = visitImage(point.x, eye.x, o.terrain.wrapSize)
    const z = visitImage(point.z, eye.z, o.terrain.wrapSize)
    const dx = x - eye.x, dz = z - eye.z
    curveOffset(x, point.y, z, bendOffset)
    return bendOffset.set(dx + bendOffset.x, point.y - eye.y + bendOffset.y, dz + bendOffset.z)
  }

  function updateGreetingView(current: ReturnType<typeof sampleVisitFlight>, dt: number) {
    const relative = bentRelativeToEye(current)
    const depth = relative.dot(cameraForward)
    // Only relocate a hull with ample room behind the bent eye plane and a
    // shallow chase angle. A cropped greeting or a viewer looking down stays put.
    const margin = 2.5 * radius
    const hidden = Math.abs(cameraForward.y) < 0.35 && depth < -margin
      && relative.x * view.x + relative.z * view.z < -margin
    behindFor = hidden ? behindFor + dt : 0
    if (greetingSeen) return
    const lit = current.glow > 0.05
      && visitPresence(current.presence, Math.hypot(relative.x, relative.z), current.reach, o.terrain.wrapSize) > 0.6
    if (lit && depth > radius) {
      projected.copy(relative).add(eye).project(o.game.camera)
      if (Math.abs(projected.x) < 0.7 && Math.abs(projected.y) < 0.7 && projected.z >= -1 && projected.z <= 1) {
        greetingVisibleFor += dt
        greetingSeen = greetingVisibleFor >= GREETING_SEEN_S
        return
      }
    }
    greetingVisibleFor = 0
  }

  function reframe(flight: OpalVisitPlan, dt: number) {
    const untilMeeting = flight.approach - t
    if (reacquired || recovered || untilMeeting > REFRAME_WINDOW_S
      || untilMeeting < -flight.pause / 2 || velocity.length() > COAST_SPEED || drift.length() > COAST_SPEED) {
      behindFor = 0
      return
    }
    const current = sampleVisitFlight(flight, t, NO_REACTION)
    if (untilMeeting <= 0) updateGreetingView(current, dt)
    // Chase follows travel above 1 m/s and settles after the vehicle slows.
    // Save the one hidden approach for a missed greeting in the settled view.
    const recover = !greetingSeen && untilMeeting <= -MISSED_GREETING_S
      && behindFor >= MISSED_GREETING_S && settledMotionFor >= VIEW_SETTLE_S
    // Chase can hold the reverse velocity for several seconds before it returns
    // to the nose. Keep the current approach during that part of the coast.
    const reversedCoast = view.dot(plannedView) < -0.5 && velocity.length() > CHASE_COAST_CUTOFF
    if (reversedCoast || settledViewFor < VIEW_SETTLE_S
      || (!recover && (reframed || untilMeeting < 0.4 + UFO_VISIT_LEAD))) return

    const nearby = o.terrain.wrapSize
    playerImage.set(visitImage(previousPlayer.x, current.x, nearby), previousPlayer.y,
      visitImage(previousPlayer.z, current.z, nearby))
    const meeting = sampleVisitFlight(flight, flight.approach + flight.pause / 2, NO_REACTION)
    const dx = meeting.x - playerImage.x, dz = meeting.z - playerImage.z
    const forward = dx * view.x + dz * view.z
    const lateral = Math.abs(dx * view.z - dz * view.x)
    if (!recover && forward > 0 && lateral < 0.13 * forward && meeting.y - playerImage.y < 0.5 * forward) return

    reframed = true
    const ground = o.terrain.heightAt(playerImage.x, playerImage.z)
    const altitude = Number.isFinite(ground) ? Math.max(0, playerImage.y - ground - 4) : 0
    const obstacles = visitObstacles(o.game.scene)
    const lead = { x: velocity.x * 0.25, z: velocity.y * 0.25 }
    const side = o.choice.shape.seed % 2 ? -1 : 1
    let next: OpalVisitPlan | null
    if (recover) {
      recovered = true
      next = chooseGreeting(playerImage, REFRAME_DISTANCE, lead, side, (hover, direction) =>
        planVisitFlight(o.terrain, hover, radius, direction, lead, obstacles, HIDDEN_APPROACH_S, altitude))
    } else {
      // Everyone changes flight at the same room instant, a moment from now, so the new flight
      // joins the old one where the old one will be then.
      const at = t + UFO_VISIT_LEAD
      const joinAt = sampleVisitFlight(flight, at, NO_REACTION)
      const before = sampleVisitFlight(flight, at - 0.01, NO_REACTION)
      const after = sampleVisitFlight(flight, at + 0.01, NO_REACTION)
      const join = { ...joinAt, vx: (after.x - before.x) / 0.02, vy: (after.y - before.y) / 0.02,
        vz: (after.z - before.z) / 0.02 }
      next = chooseGreeting(playerImage, REFRAME_DISTANCE, lead, side, (hover, direction) =>
        continueVisitFlight(o.terrain, hover, radius, direction, lead, obstacles, altitude, join))
    }
    if (!next) return
    drift.set(lead.x, lead.z)
    offer(next, playerImage, lead, now() + UFO_VISIT_LEAD)
  }

  /** Take up the room's newest record of this visit: flown from its start. */
  function adopt() {
    const next = record()
    if (!next || next === seen) return
    seen = next
    awaiting = 0
    pending = { record: next, plan: visitPlanOf(next.flight), fadeFrom: Math.max(1e-3, next.t0 - now()) }
  }

  function start(flight: Flight) {
    active = flight
    pending = null
    // A flight from afar picks its heading afresh; a continued one keeps turning from where it was.
    if (!flight.plan.continued) yaw = undefined
    followX.at = followX.velocity = followZ.at = followZ.velocity = 0
  }

  return {
    update(dt: number) {
      if (stage === 'done' || !(dt > 0) || !Number.isFinite(dt)) return
      ownClock += dt
      if (stage === 'waiting') {
        if (propose) {
          settled = o.ready() && o.player() ? settled + dt : 0
          if (settled >= VISIT_SETTLE_S) place()
        } else if (!record()) remove()
        else if (o.ready()) place()
        return
      }
      if (!craft) return
      const travel = readPlayer(dt)
      if (travel) velocity.lerp(frameVelocity.set(travel.dx / dt, travel.dz / dt), -Math.expm1(-3 * dt))
      if (stage === 'preparing') {
        prepared += dt
        if (prepared >= VISIT_PREPARE_S) {
          stage = 'flying'
          beginFlight(UFO_VISIT_LEAD)
        }
        return
      }
      const clock = now()
      adopt()
      // The room let go of the visit (a new world, or its end came): so does the craft.
      if (seen && !record()) { remove(); return }
      if (pending && clock >= pending.record.t0) start(pending)
      if (!active) {
        // Nothing to fly: an onlooker's record is gone, or the room never answered the planner.
        if (!pending && (!propose || !awaiting || clock > awaiting)) remove()
        return
      }
      const flight = active.plan, flown = active.record
      t = Math.max(0, Math.min(clock - flown.t0, flight.total))
      // How far the visited player has strayed from where the plan expects them: the same on
      // every client, since it comes from their position and the record alone.
      // A visit to a place flies as drawn: nobody's driving moves it.
      const toPlace = !!flown.kind
      if (toPlace) displacement.set(0, 0)
      else if (travel) {
        const size = o.terrain.wrapSize
        displacement.set(
          visitImage(playerPosition.x, flown.anchor.x, size) - flown.anchor.x - flown.lead.x * t,
          visitImage(playerPosition.z, flown.anchor.z, size) - flown.anchor.z - flown.lead.z * t,
        ).clampLength(0, 90)
      }
      if (propose && !toPlace && !pending && !(awaiting && clock <= awaiting)) {
        const untilMeeting = flight.approach - t
        if (!reacquired && !recovered && t >= 1 && untilMeeting > REACQUIRE_FADE_S) {
          const missX = displacement.x + (velocity.x - flown.lead.x) * untilMeeting
          const missZ = displacement.y + (velocity.y - flown.lead.z) * untilMeeting
          if (Math.hypot(missX, missZ) > INTERCEPT_SLACK) {
            // Too far to meet: fade out on everyone's screen and come in again from afar.
            reacquired = true
            beginFlight(REACQUIRE_FADE_S, REACQUIRE_APPROACH_S)
          }
        }
        observeView(dt)
        reframe(flight, dt)
      }
      track(followX, visitFollowTarget(displacement.x), dt)
      track(followZ, visitFollowTarget(displacement.y), dt)
      track(movement, toPlace ? 0 : Math.min(travel?.speed ?? 0, 48), dt)
      const sample = sampleVisitFlight(flight, t, {
        x: followX.at, z: followZ.at, speed: movement.at,
      })
      // The terrain renderer bends both the mesh and the craft from flat world space.
      // Pick the same periodic image as the terrain about the live render camera.
      o.game.camera.getWorldPosition(eye)
      const x = visitImage(sample.x, eye.x, o.terrain.wrapSize)
      const z = visitImage(sample.z, eye.z, o.terrain.wrapSize)
      if (!Number.isFinite(x + sample.y + z + sample.yaw)) return
      // A flight from afar is waiting to start: this one fades out before it does.
      const fade = pending && !pending.plan.continued ? visitEase((pending.record.t0 - clock) / pending.fadeFrom) : 1
      const presence = visitPresence(sample.presence * fade, Math.hypot(x - eye.x, z - eye.z), sample.reach, o.terrain.wrapSize)
      // What distance hides of the hull, the far light shows: one fades as the other comes.
      const whole = visitEase(sample.presence * fade)
      o.far?.(x, sample.y, z, visitFarLight(whole, presence, x - eye.x, z - eye.z, o.terrain.wrapSize), eye)
      craft.object.position.set(x, sample.y, z)
      if (yaw === undefined) yaw = sample.yaw
      const difference = sample.yaw - yaw
      let error = Math.atan2(Math.sin(difference), Math.cos(difference))
      if (Math.abs(error) > Math.PI - 0.08) error = yawDirection * Math.abs(error)
      else if (Math.abs(error) > 0.03 && sample.turn > 0.1) yawDirection = Math.sign(error)
      const maxTurn = MAX_YAW_RATE * dt
      const correction = error * -Math.expm1(-5 * dt)
      yaw += THREE.MathUtils.clamp(correction, -maxTurn, maxTurn) * sample.turn
      craft.object.rotation.set(sample.pitch, yaw, sample.roll, 'YXZ')
      craft.setPresence(presence, 1 - presence, sample.glow * presence)
      craft.update(dt)
      if (!pending && clock >= visitEnd(flown)) remove()
    },
    dispose: remove,
  }
}
