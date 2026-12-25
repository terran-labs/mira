/** Fire's singer. All times are room seconds, distances are metres in the
 * plate row's frame (+X past the last plate, +Z toward the road). */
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
}

export interface ChimeMotion {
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
export const intake = 1.42
export function chimeCue(breathAt: number, now: number, plate: number, visitorId?: number): ChimeCue {
  const noteAt = breathAt + intake, endAt = noteAt + 2.1
  const gain = ease((now-noteAt)/.55) * ease((endAt-now)/1.04)
  return { breathAt, noteAt, endAt, gain, plate, visitorId }
}

function word(now: number) {
  const start = Math.floor((now+intake)/30)*30
  const plate = Math.floor((now+intake-start)/4)
  return plate < 4 ? chimeCue(start + 4*plate - intake, now, plate) : undefined
}

/** One visit, independent of camera and detail. Only a vehicle can change
 * the course of a phrase or a walk. A step finishes before it is reversed. */
export function chimeEncounter(beat: number) {
  let last = NaN, seen: number | undefined, since = 0, answered = false
  let reply: ChimeCue | undefined, leave = -Infinity, back = Infinity
  let sideways = false, look = 0, listening = 0
  let motion: ChimeMotion = { look, listening, strides: 0, pace: 0, sideways }
  const duration = 3.5 * beat
  // Half a beat to build up speed, three strides including the ease out.
  const ramp = (t: number) => {
    const u = Math.max(0, Math.min(3.5,t/beat))
    return u < .5 ? u*u : u > 3 ? 3-(3.5-u)**2 : u-.25
  }
  return (now: number, visitors: readonly ChimeVisitor[]): ChimeMotion => {
    if (last === now) return motion
    if (now < last) {
      leave = -Infinity
      back = Infinity
      seen = reply = undefined
      look = listening = 0
    }
    const dt = Number.isFinite(last) ? Math.max(0,now-last) : 0
    last = now
    let guest: ChimeVisitor | undefined, nearest = 16, danger = Infinity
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

    if (guest?.id !== seen) {
      seen = guest?.id
      since = now
      answered = false
    }
    const attention = guest ? ease((16-nearest)/5) : 0
    const turn = guest ? guest.z/Math.max(1,nearest) : 0
    look += (turn*attention-look)*(1-Math.exp(-dt*2.7))
    listening += (attention-listening)*(1-Math.exp(-dt*1.95))

    let cue = word(now)
    if (reply && now >= reply.breathAt + 4) reply = undefined
    if (guest && !reply && !answered && now-since > 1.35 && nearest < 12 && Math.hypot(guest.vx,guest.vz) < 2.8) {
      // Answer on the next written note, or use the silence after the word.
      if (cue && cue.breathAt >= since+1.35) {
        reply = chimeCue(cue.breathAt, now, cue.plate, guest.id)
      } else if (!cue && !word(now+4)) {
        reply = chimeCue(now, now, 3, guest.id)
      }
      if (reply) answered = true
    }
    if (reply) cue = chimeCue(reply.breathAt,now,reply.plate,reply.visitorId)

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
