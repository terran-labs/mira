/** Fire's singer. All times are room seconds, distances are metres in the
 * plate row's frame (+X past the last plate, +Z toward the road). */
import {
  CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_REVISIT_COOLDOWN, CREATURE_VISIT,
  toQuarters, VISIT_NEAR, VISIT_FAR, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { isBotId, type WireVehicleKind } from '../../../../shared/protocol'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import { CHIME_INTAKE as intake, CHIME_STRIDES } from '../../chime/singer'
import { creatureRoom, takeCreatureEvent } from '../events'

/** The first turn of the head precedes the closer, sung reply. */
export const CHIME_NOTICE = 16

export interface ChimeCue {
  breathAt: number
  noteAt: number
  endAt: number
  /** Zero outside the note, otherwise the strength of the sounding crest. */
  gain: number
  /** The three notes are 0, 1 and 2. Plate 3 is their chord. */
  plate: number
  /** A vehicle to harmonize with, if this phrase answers a visitor. */
  visitorId?: number
  /** Fixed at the start of a visit, even if the driver swaps vehicles. */
  vehicle?: WireVehicleKind
}

export interface ChimeMotion {
  bow?: number
  cue?: ChimeCue
  /** Signed turn toward the listener, including the ease in and out. */
  look: number
  listening: number
  /** Continuous strides since leaving home. An integer ends on both feet. */
  strides: number
  pace: number
  sideways: boolean
}

export interface ChimeVisitor {
  id: number
  vehicle?: WireVehicleKind
  x: number
  z: number
  vx: number
  vz: number
  radius: number
}

const ease = (t: number) => {
  const x = Math.max(0, Math.min(1, t))
  return x*x*(3-2*x)
}

// The ash plates speak at 0, 4, 8 and 12 seconds on a thirty second loop.
// Begin the intake before each plate moves. Finish the release before the
// following intake, including at the seam of the room clock.
export function chimeCue(breathAt: number, now: number, plate: number, visitorId?: number, vehicle?: WireVehicleKind): ChimeCue {
  const noteAt = breathAt + intake, endAt = noteAt + 2.1
  const gain = ease((now-noteAt)/.55) * ease((endAt-now)/1.04)
  return { breathAt, noteAt, endAt, gain, plate, visitorId, vehicle }
}

function word(now: number) {
  const start = Math.floor((now+intake)/30)*30
  const plate = Math.floor((now+intake-start)/4)
  return plate < 4 ? chimeCue(start + 4*plate - intake, now, plate) : undefined
}

interface Home { x: number; z: number; yaw: number; size: number }

// Older visitors may still ask on a written beat. Rebuild that timing exactly.
function answer(start: number, who: number, vehicle?: WireVehicleKind) {
  const current = word(start)
  const next = word(start+4)
  if (next) return next
  return chimeCue(current ? current.breathAt+4 : start, start, 3, who, vehicle)
}

const plan = CREATURE_PLANS.fireChime
function replies(home: Home) {
  const c = Math.cos(home.yaw), s = Math.sin(home.yaw)
  let stop: {id: number; since: number; x: number; z: number; asked: boolean} | undefined
  let previous: CreatureEvent | undefined
  let reply: ChimeCue | undefined
  return (now: number, guest: ChimeVisitor | undefined, distance: number) => {
    const room = creatureRoom()
    const agreed = room && takeCreatureEvent(plan,0,0,now)
    if (agreed?.kind === CREATURE_VISIT && !isBotId(agreed.who)) {
      const cue = answer(agreed.start, agreed.who, agreed.chimeVehicle)
      const d = wrapDistance(home.x,home.z,agreed.x/4,agreed.z/4,home.size)
      if (Math.abs(agreed.end - (cue.breathAt+4)) < .001 && d >= VISIT_NEAR-.2 && d <= VISIT_FAR+.2) {
        reply = cue
        previous = agreed
      }
    }
    if (reply && now >= reply.breathAt+4) reply = undefined
    if (!guest || isBotId(guest.id) || (room && !room.speaksFor(guest.id)) ||
        distance < Math.max(VISIT_NEAR,guest.radius+2) || distance > VISIT_FAR || Math.hypot(guest.vx,guest.vz) > .45) {
      stop = undefined
    } else if (!stop || stop.id !== guest.id || Math.hypot(stop.x-guest.x,stop.z-guest.z) > .55) {
      stop = { id:guest.id, since:now, x:guest.x, z:guest.z, asked:false }
    } else if (!reply && !stop.asked && now-stop.since >= 1.35 &&
        (previous?.who !== guest.id || now >= previous.end + CREATURE_REVISIT_COOLDOWN)) {
      const start = now + (room ? CREATURE_EVENT_LEAD : 0)
      // The glass keeps its own pitches. Wait until there is a whole beat free
      // for the vehicle's name before spending this driver's one visit.
      const cue = answer(start, guest.id, guest.vehicle)
      if (cue.visitorId === undefined) return
      previous = {
        plan, group:0, member:0, kind:CREATURE_VISIT, who:guest.id, start, end:cue.breathAt+4,
        x:toQuarters(wrapCoord(home.x + c*guest.x + s*guest.z,home.size)),
        z:toQuarters(wrapCoord(home.z - s*guest.x + c*guest.z,home.size)),
      }
      stop.asked = true
      // A proposal can be refused. Even the driver waits for the echo.
      if (room) room.send(previous)
      else reply = cue
    }
    return reply && now >= reply.breathAt ? chimeCue(reply.breathAt,now,reply.plate,reply.visitorId,reply.vehicle) : undefined
  }
}

/** One visit, independent of camera and detail. Only a vehicle can change
 * the course of a phrase or a walk. A step finishes before it is reversed. */
export function chimeEncounter(beat: number, home: Home = {x:0,z:0,yaw:0,size:2048}) {
  let respond = replies(home)
  let last = NaN, leave = -Infinity, back = Infinity
  let sideways = false, look = 0, listening = 0
  let motion: ChimeMotion = { look, listening, strides: 0, pace: 0, sideways }
  const beats = CHIME_STRIDES + .5, duration = beats * beat
  // Half a beat to build up speed, three strides including the ease out.
  const ramp = (t: number) => {
    const u = Math.max(0, Math.min(beats,t/beat))
    return u < .5 ? u*u : u > CHIME_STRIDES ? CHIME_STRIDES-(beats-u)**2 : u-.25
  }
  return (now: number, visitors: readonly ChimeVisitor[]): ChimeMotion => {
    // The next room ping can trim a few milliseconds off the clock.
    // Hold this step and its agreed reply until the clock catches up.
    if (now <= last && last-now <= 1) return motion
    if (now < last) {
      leave = -Infinity
      back = Infinity
      respond = replies(home)
      look = listening = 0
    }
    const dt = Number.isFinite(last) ? Math.max(0,now-last) : 0
    last = now
    let guest: ChimeVisitor | undefined, nearest = CHIME_NOTICE, danger = Infinity
    let yieldSide = false, occupied = false
    for (const v of visitors) {
      const d = Math.hypot(v.x,v.z)
      if (d < nearest || (d === nearest && guest && v.id < guest.id)) {
        guest = v
        nearest = d
      }
      const speed2 = v.vx*v.vx + v.vz*v.vz
      const clearance = v.radius + 1
      if (d < clearance + 4) occupied = true
      if (speed2 < .01) continue
      const t = -(v.x*v.vx + v.z*v.vz)/speed2
      if (t <= 0 || t > 6 || t >= danger || d > 55) continue
      if (Math.hypot(v.x+t*v.vx, v.z+t*v.vz) >= clearance) continue
      danger = t
      // A car following the row needs the crossing step. A car coming
      // from the road leaves the space past the end of the row free.
      yieldSide = Math.abs(v.vx) > Math.abs(v.vz)
    }

    const attention = guest ? ease((CHIME_NOTICE-nearest)/5) : 0
    const turn = guest ? guest.z/Math.max(1,nearest) : 0
    look += (turn*attention-look)*(1-Math.exp(-dt*2.7))
    listening += (attention-listening)*(1-Math.exp(-dt*1.95))

    const cue = respond(now,guest,nearest) ?? word(now)

    if (danger < Infinity && (leave === -Infinity || now >= back+duration)) {
      leave = now
      back = Infinity
      sideways = yieldSide
    }
    if (now >= leave+duration && !occupied && danger === Infinity && back === Infinity && Number.isFinite(leave)) back = now
    const elapsed = leave === -Infinity ? 0 : Math.min(now-leave, back+duration-now)
    const strides = ramp(elapsed)
    const pace = ease(elapsed/(.5*beat)) * ease((duration-elapsed)/(.5*beat))
    motion = { cue, look, listening, strides, pace, sideways }
    return motion
  }
}
