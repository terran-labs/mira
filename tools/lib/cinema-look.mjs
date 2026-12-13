/**
 * The scene's settings must be the world that is filmed (issue 619, 12 December 2026).
 *
 * The capture page is a player in its own room. The room's `welcome` (and any `reset`) hands the
 * page the room's whole world: every world setting the room does not hold goes back to its
 * default (src/net/params.ts applyRoomWorld). A world setting the tool set after the page's hello
 * went out but before the welcome came back is held for the room and set again only if the page
 * is already host when the welcome lands (src/net/index.ts resendUnsent); otherwise it is dropped.
 * On a loaded machine that window is seconds wide, and the 22j Omega master came out on the beta
 * defaults: space bases on, the sun on the wall clock (night at 01:30), the meadow's road layout,
 * while its record said `world.spaceBases 0` and `sun.timeOfDay 18.25`.
 *
 * So the tool waits for the welcome before it sets anything, watches every change the page makes
 * to the scene's settings from then on, reads them back before the first recorded frame, and reads
 * the watch again after the last. The page functions here run in the page by their source
 * (`${fn}`), so each is self-contained.
 */

/**
 * In the page: wait until the room has welcomed this page (or there is no room), set the look,
 * and from then on keep the room's hands off this page's world. Returns how long the wait took
 * (-1 if it never came) and the ids the page does not have.
 *
 * Every world-scope setting the room tries to change (`source` 'remote': a welcome after a
 * reconnect, a `reset` for idleness or a join, a slider from elsewhere) is refused and kept in
 * window.__cinemaLook.blocked. The page films alone in its own room, so the world it was set up
 * with is the only one that should be drawn; the room disagreeing with it changes nothing a
 * capture shows. Every change to a look id that does land is kept in window.__cinemaLook.changes.
 * The guard wraps the registry's `set` once per page and stays for a warm session's later takes.
 */
export async function pageHoldLook({ look, maxMs = 120000 }) {
  const s = window.mira, wall = window.__cinemaWall ?? (() => performance.now())
  const welcomed = () => { const n = window.miraNet; return !n || (n.welcomed === true && n.conn?.state === 'open') }
  const start = wall()
  while (!welcomed() && wall() - start < maxMs) await new Promise((ok) => setTimeout(ok, 50))
  const waitedMs = welcomed() ? Math.round(wall() - start) : -1
  const missing = []
  for (const [id, v] of Object.entries(look)) { if (s.params.get(id)) s.params.set(id, v); else missing.push(id) }
  const state = window.__cinemaLook = window.__cinemaLook ?? { changes: [], off: null }
  state.off?.()
  state.changes = []
  const ids = new Set(Object.keys(look))
  const stop = s.params.onChange?.((id, value, source) => {
    if (ids.has(id)) state.changes.push({ id, value, source: source ?? null, atMs: Math.round(wall() - start) })
  })
  state.off = typeof stop === 'function' ? stop : null
  state.blocked = []
  if (!state.guarded) {
    const reg = s.params, set = reg.set
    reg.set = function (id, raw, source) {
      const p = reg.get(id)
      if (source === 'remote' && p?.def?.scope === 'world' && raw !== p.value) {
        window.__cinemaLook.blocked.push({ id, value: raw, was: p.value, wallMs: Math.round((window.__cinemaWall ?? (() => performance.now()))()) })
        return false
      }
      return set.call(this, id, raw, source)
    }
    state.guarded = true
  }
  return { waitedMs, missing }
}

/** In the page: the look's ids whose value is not the one asked for, and the changes seen since `from`. */
export function pageLookState({ look, from = 0 }) {
  const s = window.mira, have = {}
  for (const id of Object.keys(look)) { const p = s.params.get(id); if (p) have[id] = p.value }
  // What the room did: drops, rejoins and the room's own event lines (world resets among them).
  const n = window.miraNet
  const net = n ? { state: n.conn?.state ?? null, welcomed: n.welcomed ?? null, drops: n.sessionDrops ?? null, rejoins: n.sessionRejoins ?? null, events: (n.events ?? []).map((e) => e.text) } : null
  const L = window.__cinemaLook
  return { have, changes: (L?.changes ?? []).slice(from), seen: L?.changes.length ?? 0, blocked: L?.blocked ?? [], net }
}

/** Equal as a setting: numbers to a part in a million (a slider's step rounding), else strictly. */
function same(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))
  return a === b
}

/**
 * Where the page differs from the look: [{ id, want, have }] for every id the page has (ids it
 * does not have were reported as skipped when the look was set). `sun.timeOfDay` turns with a
 * running day, so it is compared only when the scene holds the sun still (`sun.dayLength` 0).
 */
export function lookDrift(look, have) {
  const drift = []
  for (const [id, want] of Object.entries(look)) {
    if (!(id in have)) continue
    if (id === 'sun.timeOfDay' && look['sun.dayLength'] !== 0) continue
    if (!same(want, have[id])) drift.push({ id, want, have: have[id] })
  }
  return drift
}

/** One line for the log: what changed and who changed it. */
export function driftText(drift, changes = []) {
  const parts = drift.map((d) => `${d.id} ${JSON.stringify(d.have)} (asked ${JSON.stringify(d.want)})`)
  const by = [...new Set(changes.map((c) => c.source ?? 'unknown'))]
  return `${parts.join(', ')}${by.length ? `; changed by ${by.join(', ')}` : ''}`
}

/**
 * Whether anything already answers `port` on either loopback address (issue 619). serve-stable
 * listens on 127.0.0.1 only, so a server another worktree holds on ::1 or on every address lets
 * it start anyway, and Chrome, resolving beta.localhost to ::1 first, can load that other
 * server's page. Resolves to the addresses that answered.
 */
export async function portTaken(port, { hosts = ['127.0.0.1', '::1'], timeoutMs = 1000 } = {}) {
  const { connect } = await import('node:net')
  const probe = (host) => new Promise((ok) => {
    const socket = connect({ host, port })
    const done = (answered) => { socket.destroy(); ok(answered ? host : null) }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
  return (await Promise.all(hosts.map(probe))).filter(Boolean)
}

/**
 * Whether the page came from the server the tool means (serve-stable's /__served): the same
 * served root, and the same process when the tool started it. Returns a reason to refuse, or null.
 */
export function servedMismatch(answer, { root, pid = null }) {
  if (!answer || typeof answer.root !== 'string') return 'the page\'s server does not say who it is (no /__served): another server answered the port'
  if (answer.root !== root) return `the page was served from ${answer.root}, not ${root}: another server answered the port`
  if (pid !== null && answer.pid !== pid) return `the page was served by process ${answer.pid}, not ${pid} (this run's server): another server answered the port`
  return null
}

/**
 * In the page: set the player down at `at` ({ x, z, heading?, clearance? }) for the shot (issue 619).
 *
 * An arrival still materializing holds the vehicle: every physics step puts it back at the hold
 * point, the arrival pad (src/vehicles/effects/Materialize.ts pin). A hidden or slow window delays
 * the arrival, and on 12 December 2026 the 22j Omega master was set down at its start and pinned
 * back to the pad on the next step, then drove its whole lead from there. So a hold still running
 * is let go first (releasing lands the vehicle on its hold point), and only then is the vehicle
 * teleported. Runs in the page by its source: `s` is window.mira.
 */
export function placeAtStart(s, at) {
  const v = s.player
  const held = v?.object?.userData?.materializing === true
  if (held) s.materialize?.cancel?.(v)
  const V = s.game.camera.position.constructor, t = s.terrain
  const ground = Math.max(t.heightAt(at.x, at.z), t.liquidHeightAt?.(at.x, at.z) ?? -Infinity)
  v.teleport(new V(at.x, ground + (at.clearance ?? 1.2), at.z), at.heading ?? 0)
  return { held }
}

/**
 * In the page: watch the player from where the shot set it down to the first recorded frame
 * (issue 619). `s` is window.mira, `vehicle` the player as set down, `at` its { x, z }.
 *
 * The scene may place its subject itself: a choreography cue with `player: true` and a `place`
 * (src/bots/choreo.ts place: it lets go of any arrival and teleports, perhaps at speed). Moves
 * made inside the timeline's own `place` are the scene's: the place becomes the new reference.
 * Every other move is foreign (an arrival's pin back to the pad, a hold, a swapped vehicle) and
 * `check` reports it. Until the lead runs or the scene places the player, it rests where it was
 * set down (within 10 m); after either, it moves, but never more than 5 m in one frame.
 * `attach` hooks the timeline once it is loaded (bots.choreo.play loads it on first use).
 */
export function startGuard(s, vehicle, at) {
  const ref = { x: at.x, z: at.z }, movers = [], placements = []
  let last = null, inScene = 0, hooked = false
  const tick = () => s.game?.tick ?? null
  const note = (how) => movers.push({ how, tick: tick(), scene: inScene > 0, materializing: vehicle.object?.userData?.materializing === true,
    stack: String(new Error().stack ?? '').split('\n').slice(3, 10).map((l) => l.trim()).join(' < ') })
  const wrap = (obj, name, after) => {
    const f = obj?.[name]
    if (typeof f !== 'function') return false
    obj[name] = function (...args) { note(name); const r = f.apply(this, args); after?.(...args); return r }
    return true
  }
  wrap(vehicle, 'teleport')
  wrap(vehicle.body, 'setTranslation')
  const attach = () => {
    const timeline = s.bots?.choreo?.impl
    if (hooked || typeof timeline?.place !== 'function') return hooked
    const place = timeline.place
    timeline.place = function (v, ...rest) {
      inScene++
      try { return place.call(this, v, ...rest) } finally {
        inScene--
        if (v === vehicle) { const p = vehicle.body.translation(); ref.x = p.x; ref.z = p.z; last = { x: p.x, z: p.z }; placements.push({ tick: tick(), at: [p.x, p.z] }) }
      }
    }
    return (hooked = true)
  }
  const check = (running) => {
    attach()
    const v = s.player, p = v.body.translation()
    const why = (extra) => ({ at: [p.x, p.z].map((n) => Math.round(n)), materializing: v.object?.userData?.materializing === true,
      transitioning: s.shell?.transitioning ?? null, placements: placements.length, movers: movers.filter((m) => !m.scene).slice(-3), ...extra })
    if (v !== vehicle) return why({ swapped: true, metres: 0 })
    if (!running && placements.length === 0) {
      const d = Math.hypot(p.x - ref.x, p.z - ref.z)
      if (d > 10) return why({ swapped: false, metres: Math.round(d) })
    } else {
      const jump = last ? Math.hypot(p.x - last.x, p.z - last.z) : 0
      if (jump > 5) return why({ swapped: false, metres: Math.round(jump), jumped: true })
    }
    last = { x: p.x, z: p.z }
    return null
  }
  return { attach, check, placements, movers }
}
