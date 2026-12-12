/**
 * The start-state check (issue 619; AGENTS.md, "Filming principle: vehicles are already living in
 * the scene", the owner, 11 December 2026): no vehicle may spawn, settle onto its suspension, rock,
 * light its lamps, open its throttle or start from rest inside the first second of recorded frames,
 * unless the scene says the shot is about that.
 *
 * tools/cinema.mjs samples every vehicle on each of the first `fps` recorded frames (sampleStart, run
 * in the page) and this module judges the samples. A vehicle is parked when its mean speed over the
 * second is under PARKED_SPEED, otherwise moving.
 *
 *   parked   faults when its body travels up or down more than SETTLE_TRAVEL, moves vertically
 *            faster than SETTLE_VSPEED, pitches or rolls through more than SETTLE_TILT degrees, or its
 *            lamps change by more than LAMP_CHANGE of their brightest
 *   moving   faults when it starts from rest (under REST_SPEED on the first frame, over
 *            MOVING_SPEED later) or opens its throttle from zero (under THROTTLE_IDLE on the first
 *            frame, over THROTTLE_OPEN later)
 *   any      faults when it appears after the first frame (a spawn in view)
 *
 * The rule is about what the viewer sees: a vehicle that is never in frame during that second
 * (its centre never projects inside the picture, with IN_VIEW_MARGIN to spare for its size) is
 * reported "off camera" with its numbers and never faults.
 *
 * The thresholds are first values (11 December 2026), set before any take was measured: every run
 * prints the measured numbers, pass or fail, so they can be tuned from real takes.
 */

/** Mean speed over the second under which a vehicle counts as parked, m/s. */
export const PARKED_SPEED = 0.5
/** Most a parked body may travel up and down over the second (a settle onto its suspension), m. */
export const SETTLE_TRAVEL = 0.02
/** Fastest a parked body may move vertically, m/s. */
export const SETTLE_VSPEED = 0.05
/** Most a parked body may pitch or roll over the second (rocking as it settles), degrees. */
export const SETTLE_TILT = 0.5
/** Most a parked vehicle's lamps may change, as a share of their brightest over the second. */
export const LAMP_CHANGE = 0.05
/** Under this on the first frame, a moving vehicle started from rest, m/s. */
export const REST_SPEED = 1
/** ... if it is over this later in the second, m/s. */
export const MOVING_SPEED = 3
/** How far outside the picture (in normalised device units, 1 is the edge) a centre still counts as in frame. */
export const IN_VIEW_MARGIN = 0.1
/** Throttle (drive or thrust, absolute) under this on the first frame is idle. */
export const THROTTLE_IDLE = 0.05
/** ... and over this later in the second is a throttle opened in view. */
export const THROTTLE_OPEN = 0.2

const round = (n, d = 3) => Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null

/**
 * `allowStart` from a scene: true or a reason (every vehicle), or { "<id>": "reason" } per vehicle
 * (ids as the samples name them: "player", "bot0"...). Returns a function id -> reason or null.
 */
export function readAllowStart(raw) {
  if (raw === undefined || raw === false || raw === null) return () => null
  if (raw === true) return () => 'allowStart: true'
  if (typeof raw === 'string') return () => raw
  if (typeof raw === 'object' && !Array.isArray(raw)) return (id) => (typeof raw[id] === 'string' || raw[id] === true) ? (raw[id] === true ? 'allowStart' : raw[id]) : null
  throw new Error('allowStart: true, a reason, or { "<vehicle>": "reason" }')
}

/**
 * Judge the first second of samples. `samples` is a list of frames, each a list of
 * { id, y, vy, speed, pitch, roll, throttle, lamps } (pitch and roll in degrees), one per vehicle
 * present on that frame. Returns { ok, vehicles: [{ id, state, measured, faults, allowed }] } with
 * the measured numbers for every vehicle, pass or fail.
 */
export function judgeStart(samples, allowStart) {
  const allow = typeof allowStart === 'function' ? allowStart : readAllowStart(allowStart)
  const ids = []
  for (const frame of samples) for (const v of frame) if (!ids.includes(v.id)) ids.push(v.id)
  const vehicles = ids.map((id) => {
    const rows = samples.map((frame) => frame.find((v) => v.id === id) ?? null)
    const present = rows.filter(Boolean)
    const first = rows.findIndex(Boolean)
    const range = (k) => present.length ? Math.max(...present.map((r) => r[k])) - Math.min(...present.map((r) => r[k])) : 0
    const most = (k) => present.length ? Math.max(...present.map((r) => Math.abs(r[k]))) : 0
    const meanSpeed = present.reduce((s, r) => s + r.speed, 0) / Math.max(1, present.length)
    const lampTop = Math.max(0, ...present.map((r) => r.lamps))
    const measured = {
      frames: present.length, firstFrame: first, meanSpeed: round(meanSpeed), startSpeed: round(present[0]?.speed ?? 0), topSpeed: round(most('speed')),
      travel: round(range('y'), 4), topVSpeed: round(most('vy')), pitchRange: round(range('pitch')), rollRange: round(range('roll')),
      startThrottle: round(Math.abs(present[0]?.throttle ?? 0)), topThrottle: round(most('throttle')),
      lampChange: round(lampTop > 0 ? range('lamps') / lampTop : 0),
    }
    // Samples without inView (older callers) count as in frame.
    const seen = present.some((r) => r.inView !== false)
    const state = !seen ? 'off camera' : meanSpeed < PARKED_SPEED ? 'parked' : 'moving'
    const faults = []
    if (seen && first > 0) faults.push(`appears on frame ${first}, not frame 0 (a spawn in view)`)
    if (state === 'parked') {
      if (measured.travel > SETTLE_TRAVEL) faults.push(`settles: travels ${measured.travel} m up and down (most ${SETTLE_TRAVEL})`)
      if (measured.topVSpeed > SETTLE_VSPEED) faults.push(`moves vertically at ${measured.topVSpeed} m/s (most ${SETTLE_VSPEED})`)
      if (measured.pitchRange > SETTLE_TILT || measured.rollRange > SETTLE_TILT) faults.push(`rocks: pitch ${measured.pitchRange} and roll ${measured.rollRange} degrees (most ${SETTLE_TILT})`)
      if (measured.lampChange > LAMP_CHANGE) faults.push(`lamps change by ${Math.round(measured.lampChange * 100)}% (most ${LAMP_CHANGE * 100}%)`)
    } else if (state === 'moving') {
      if (measured.startSpeed < REST_SPEED && measured.topSpeed > MOVING_SPEED) faults.push(`starts from rest: ${measured.startSpeed} m/s on frame 0, ${measured.topSpeed} m/s later`)
      if (measured.startThrottle < THROTTLE_IDLE && measured.topThrottle > THROTTLE_OPEN) faults.push(`opens its throttle in view: ${measured.startThrottle} on frame 0, ${measured.topThrottle} later`)
    }
    const allowed = faults.length ? allow(id) : null
    return { id, state, measured, faults, allowed }
  })
  return { ok: vehicles.every((v) => !v.faults.length || v.allowed), vehicles }
}

/** One console line a vehicle: its state and numbers, and its faults. */
export function startLines(result) {
  return result.vehicles.map((v) => {
    const m = v.measured
    const numbers = `${v.state}, speed ${m.startSpeed} to ${m.topSpeed} m/s (mean ${m.meanSpeed}), travel ${m.travel} m, vertical ${m.topVSpeed} m/s, pitch ${m.pitchRange} and roll ${m.rollRange} deg, throttle ${m.startThrottle} to ${m.topThrottle}, lamps ${Math.round(m.lampChange * 100)}%`
    if (!v.faults.length) return `start state ${v.id}: ok (${numbers})`
    if (v.allowed) return `start state ${v.id}: allowed (${v.allowed}): ${v.faults.join('; ')} (${numbers})`
    return `START-STATE FAULT ${v.id}: ${v.faults.join('; ')} (${numbers})`
  })
}

/**
 * Run in the page (by its source, as tools/cinema.mjs installs it) once a recorded frame has been
 * stepped: every vehicle's body, controls and lamps. Self-contained: no outside names.
 */
export function sampleStart(mira) {
  const out = []
  const all = [['player', mira.player], ...(mira.bots?.vehicles ?? []).map((b, i) => [`bot${i}`, b])]
  for (const [id, v] of all) {
    if (!v?.body || !v.object || (v.body.isValid && !v.body.isValid())) continue
    const p = v.body.translation(), q = v.body.rotation(), l = v.body.linvel()
    // Forward (-Z) and right (+X) of the body: pitch and roll as their climb above level, degrees.
    const fy = 2 * (q.y * q.z - q.w * q.x) * -1, ry = 2 * (q.x * q.y + q.w * q.z)
    const deg = (s) => Math.asin(Math.max(-1, Math.min(1, s))) * 180 / Math.PI
    const input = v.getState?.().input ?? v.input ?? {}
    const throttle = Math.max(Math.abs(Number(input.y) || 0), Math.abs(Number(input.z) || 0))
    // In frame: the drawn centre projected through the game camera lands inside the picture.
    let inView = true
    const camera = mira.game?.camera
    if (camera && v.object.getWorldPosition) {
      const c = v.object.getWorldPosition(camera.position.clone()).project(camera)
      inView = c.z > -1 && c.z < 1 && Math.abs(c.x) <= 1.1 && Math.abs(c.y) <= 1.1 // 1 + IN_VIEW_MARGIN: the page has no imports
    }
    let lamps = 0
    v.object.traverse((o) => { if (o.isLight && o.visible !== false) lamps += Number(o.intensity) || 0 })
    out.push({ id, y: p.y, vy: l.y, speed: Math.hypot(l.x, l.y, l.z), pitch: deg(fy), roll: deg(ry), throttle, lamps, inView })
  }
  return out
}
