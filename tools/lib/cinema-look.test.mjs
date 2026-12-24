import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { serveStable } from '../serve-stable.mjs'
import { lookDrift, pageHoldLook, pageLookState, placeAtStart, portTaken, servedMismatch, startGuard } from './cinema-look.mjs'

// The 22j look (issue 619): the beta defaults it overrides are space bases on, the sun on the wall clock.
const LOOK = { 'sun.dayLength': 0, 'sun.timeOfDay': 18.25, 'world.spaceBases': 0, 'bots.count': 0, 'gfx.quality': 5 }
const DEFAULTS = { 'sun.dayLength': -1, 'sun.timeOfDay': 1.5, 'world.spaceBases': 1, 'bots.count': 4, 'gfx.quality': 3 }
const WORLD = new Set(['sun.dayLength', 'sun.timeOfDay', 'world.spaceBases', 'bots.count'])

/**
 * A page as the capture sees it: a parameter registry, and a room whose welcome arrives
 * `welcomeMs` after the page loaded and hands the page the room's world as src/net/params.ts
 * applyRoomWorld does: every world setting the room does not hold back to its default. The room
 * holds nothing the page set before the welcome (the page was not host yet; resendUnsent drops it).
 */
function fakePage({ welcomeMs }) {
  const values = { ...DEFAULTS }, listeners = []
  const params = {
    get: (id) => id in values ? { value: values[id], def: { scope: WORLD.has(id) ? 'world' : 'client' } } : undefined,
    set: (id, v, source = 'local') => { values[id] = v; for (const l of listeners) l(id, v, source); return true },
    onChange: (l) => { listeners.push(l); return () => listeners.splice(listeners.indexOf(l), 1) },
  }
  const room = {}
  const net = { welcomed: false, conn: { state: 'connecting' } }
  const applyRoomWorld = () => { for (const id of WORLD) params.set(id, id in room ? room[id] : DEFAULTS[id], 'remote') }
  const welcome = () => { net.conn.state = 'open'; applyRoomWorld(); net.welcomed = true }
  // Once welcomed, the page's own changes reach the room (onParamChange sends them).
  params.onChange((id, v, source) => { if (source === 'local' && net.welcomed && WORLD.has(id)) room[id] = v })
  const timer = setTimeout(welcome, welcomeMs)
  globalThis.window = { mira: { params }, miraNet: net, __cinemaWall: () => performance.now() }
  return { values, params, reset: () => { for (const id of Object.keys(room)) delete room[id]; applyRoomWorld() }, done: () => clearTimeout(timer) }
}

test('the look holds when the room welcomes the page after the tool is ready to set it', async () => {
  const page = fakePage({ welcomeMs: 40 })
  try {
    const held = await pageHoldLook({ look: LOOK, maxMs: 2000 })
    await new Promise((ok) => setTimeout(ok, 80))
    assert.deepEqual(lookDrift(LOOK, pageLookState({ look: LOOK }).have), [], 'every setting is the scene\'s, as filmed with one sub-frame')
    assert.ok(held.waitedMs >= 0, 'the welcome was waited for')
    assert.deepEqual(held.missing, [])
  } finally { page.done(); delete globalThis.window }
})

test('setting the look before the welcome loses it to the room (the fault, reproduced without the wait)', async () => {
  const page = fakePage({ welcomeMs: 20 })
  try {
    for (const [id, v] of Object.entries(LOOK)) page.params.set(id, v)
    await new Promise((ok) => setTimeout(ok, 60))
    const drift = lookDrift(LOOK, pageLookState({ look: LOOK }).have).map((d) => d.id)
    assert.deepEqual(drift.sort(), ['bots.count', 'sun.dayLength', 'sun.timeOfDay', 'world.spaceBases'])
  } finally { page.done(); delete globalThis.window }
})

test('a room reset during the shot cannot change the world filmed, and is reported', async () => {
  const page = fakePage({ welcomeMs: 0 })
  try {
    await pageHoldLook({ look: LOOK, maxMs: 2000 })
    page.reset() // the room's idle reset: every world setting back to the beta defaults
    const after = pageLookState({ look: LOOK })
    assert.deepEqual(lookDrift(LOOK, after.have), [], 'the page keeps the scene\'s world')
    assert.deepEqual(after.blocked.map((b) => b.id).sort(), ['bots.count', 'sun.dayLength', 'sun.timeOfDay', 'world.spaceBases'])
    assert.ok(after.blocked.every((b) => b.value === DEFAULTS[b.id] && b.was === LOOK[b.id]))
    // The page's own changes still land: the guard refuses only the room's.
    page.params.set('sun.timeOfDay', 18.5)
    assert.equal(page.values['sun.timeOfDay'], 18.5)
    // A warm session's next take wraps nothing twice and starts a fresh list.
    await pageHoldLook({ look: LOOK, maxMs: 2000 })
    assert.deepEqual(pageLookState({ look: LOOK }).blocked, [])
    page.reset()
    assert.equal(pageLookState({ look: LOOK }).blocked.length, 4)
  } finally { page.done(); delete globalThis.window }
})

test('lookDrift compares the hour only with the sun held, and numbers to a part in a million', () => {
  assert.deepEqual(lookDrift({ 'sun.timeOfDay': 18.25 }, { 'sun.timeOfDay': 3 }), [])
  assert.deepEqual(lookDrift({ 'sun.dayLength': 0, 'sun.timeOfDay': 18.25 }, { 'sun.dayLength': 0, 'sun.timeOfDay': 18.2500001 }), [])
  assert.deepEqual(lookDrift({ 'sun.dayLength': 0, 'sun.timeOfDay': 18.25 }, { 'sun.dayLength': 0, 'sun.timeOfDay': 1.5 }), [{ id: 'sun.timeOfDay', want: 18.25, have: 1.5 }])
  assert.deepEqual(lookDrift({ 'post.temporal': false, 'not.here': 1 }, { 'post.temporal': true }), [{ id: 'post.temporal', want: false, have: true }])
})

test('servedMismatch refuses a page from another server', () => {
  assert.equal(servedMismatch({ root: '/a/dist', pid: 7 }, { root: '/a/dist', pid: 7 }), null)
  assert.equal(servedMismatch({ root: '/a/dist', pid: 9 }, { root: '/a/dist', pid: null }), null)
  assert.match(servedMismatch(null, { root: '/a/dist' }), /does not say who it is/)
  assert.match(servedMismatch({ root: '/b/dist', pid: 7 }, { root: '/a/dist', pid: 7 }), /served from \/b\/dist/)
  assert.match(servedMismatch({ root: '/a/dist', pid: 8 }, { root: '/a/dist', pid: 7 }), /process 8, not 7/)
})

// Issue 832: the film tool was ported to the release train without the server's half of this check, and
// refused to film any build. The made up answers above could not show it, so ask the real server.
test('the server a film starts answers the check the film makes', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'mira-cinema-served-')))
  let app
  try {
    for (const [file, text] of Object.entries({
      'package.json': '{"type":"module"}', 'tsconfig.json': '{}', 'dist/index.html': 'a build',
      'server/room.ts': 'export class Room {}', 'server/util.ts': 'export const roomName = (name: string) => name',
      'shared/protocol.ts': 'export const maxClientFrameBytes = () => 16384',
    })) { await mkdir(dirname(join(dir, file)), { recursive: true }); await writeFile(join(dir, file), text) }
    app = await serveStable({ dir, port: 0 })
    // As tools/cinema.mjs asks: any failure reads as no answer.
    const answer = await fetch(`http://127.0.0.1:${app.server.address().port}/__served`).then((r) => r.ok ? r.json() : null).catch(() => null)
    assert.equal(servedMismatch(answer, { root: join(dir, 'dist'), pid: process.pid }), null)
  } finally {
    await app?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('portTaken sees a server on ::1 that a 127.0.0.1 bind would not collide with', async (t) => {
  const server = createServer()
  const listening = await new Promise((ok) => { server.once('error', () => ok(false)); server.listen(0, '::1', () => ok(true)) })
  if (!listening) { t.skip('no IPv6 loopback here'); return }
  try {
    const port = server.address().port
    assert.deepEqual(await portTaken(port), ['::1'])
  } finally { await new Promise((ok) => server.close(ok)) }
})


/**
 * The game as the capture's preroll meets it (issue 619): a player whose arrival is still being
 * materialized, held at the pad. Each physics step the hold puts it back at its hold point, as
 * src/vehicles/effects/Materialize.ts pin does; letting go (cancel) lands it there once and ends.
 */
function arrivingPlayer() {
  class V { constructor(x, y, z) { Object.assign(this, { x, y, z }) } }
  const pad = { x: 480, y: 10, z: 6 }
  const player = { at: { ...pad }, object: { userData: { materializing: true } },
    teleport(p) { this.at = { x: p.x, y: p.y, z: p.z } } }
  let hold = { at: pad }
  const materialize = {
    cancel(v) { if (v === player && hold) { player.at = { ...hold.at }; hold = null; delete player.object.userData.materializing } },
    step() { if (hold) player.at = { ...hold.at } },
  }
  const s = { player, materialize, game: { camera: { position: { constructor: V } } }, terrain: { heightAt: () => 5 } }
  return { s, step: () => materialize.step() }
}

test('the player stays where the shot sets it down when its arrival is still holding it', () => {
  const { s, step } = arrivingPlayer()
  const placed = placeAtStart(s, { x: -206.5, z: 207.88, heading: 0.5236, clearance: 1.2 })
  for (let i = 0; i < 15; i++) step() // the preroll's steps before the lead
  assert.equal(placed.held, true)
  assert.deepEqual([s.player.at.x, s.player.at.z], [-206.5, 207.88], 'not pinned back to the pad at 480, 6')
  assert.equal(s.player.at.y, 6.2)
})

test('a player already arrived is only set down', () => {
  const { s, step } = arrivingPlayer()
  s.materialize.cancel(s.player)
  const placed = placeAtStart(s, { x: 1, z: 2 })
  step()
  assert.equal(placed.held, false)
  assert.deepEqual([s.player.at.x, s.player.at.z], [1, 2])
})

/**
 * A page for the start guard (issue 619): a player with a physics body, a frame step that moves it
 * by its velocity, an arrival hold that pins it to the pad (Materialize pin, by setTranslation),
 * and a bot timeline whose `place` lets go of the arrival and teleports, at speed if asked, as
 * src/bots/choreo.ts place does. The Mars master: no `start`, a player place cue in the preroll.
 */
function guardedPage() {
  const pad = { x: 480, z: 6 }
  const body = { p: { x: 0, y: 0, z: 0 }, v: { x: 0, y: 0, z: 0 },
    translation() { return { ...this.p } }, setTranslation(p) { this.p = { ...p } }, setLinvel(v) { this.v = { ...v } } }
  const player = { body, object: { userData: {} }, teleport(p) { body.setTranslation(p); body.v = { x: 0, y: 0, z: 0 } } }
  let hold = null
  const timeline = {
    host: { cancelArrival: () => { hold = null; delete player.object.userData.materializing } },
    place(vehicle, at, speed = 0) { this.host.cancelArrival(vehicle); vehicle.teleport({ x: at[0], y: 0, z: at[1] }); if (speed) vehicle.body.setLinvel({ x: speed, y: 0, z: 0 }) },
  }
  const s = { player, game: { tick: 0 }, bots: { choreo: { impl: timeline } } }
  const step = (dt = 1 / 30) => {
    s.game.tick++
    if (hold) body.setTranslation({ x: hold.x, y: 0, z: hold.z }) // the arrival's pin
    else body.p = { x: body.p.x + body.v.x * dt, y: 0, z: body.p.z + body.v.z * dt }
  }
  const arrive = () => { hold = { ...pad }; player.object.userData.materializing = true }
  return { s, step, arrive, timeline }
}

test('a scene with no start that places its player by a cue films (the Mars master)', () => {
  const { s, step, timeline } = guardedPage()
  s.player.body.setTranslation({ x: -800, y: 0, z: 500 }) // where entry left it
  const guard = startGuard(s, s.player, { x: -800, z: 500 })
  guard.attach()
  const results = []
  for (let i = 0; i < 120; i++) {
    if (i === 29) timeline.place(s.player, [117, 182], 13) // 939 m away, at 13 m/s, before the lead
    step()
    results.push(guard.check(i >= 105))
  }
  assert.deepEqual(results.filter(Boolean), [], 'the cue is the scene placing its subject')
  assert.equal(guard.placements.length, 1)
  assert.ok(Math.abs(s.player.body.p.x - (117 + 13 * 91 / 30)) < 1e-6, 'it drove on from the cue')
})

test('a pin back to the pad after the scene placed its player still refuses', () => {
  const { s, step, arrive, timeline } = guardedPage()
  s.player.body.setTranslation({ x: -800, y: 0, z: 500 })
  const guard = startGuard(s, s.player, { x: -800, z: 500 })
  guard.attach()
  let refused = null
  for (let i = 0; i < 120 && !refused; i++) {
    if (i === 29) timeline.place(s.player, [117, 182], 13)
    if (i === 60) arrive() // an arrival that starts late, as a hidden window leaves it
    step()
    const off = guard.check(i >= 105)
    if (off) refused = { frame: i, ...off }
  }
  assert.ok(refused, 'refused')
  assert.equal(refused.frame, 60)
  assert.deepEqual(refused.at, [480, 6])
  assert.equal(refused.materializing, true)
  assert.ok(refused.movers.some((m) => m.how === 'setTranslation' && !m.scene), 'the pin is named, not the cue')
})

test('with a start and no cue, the 22j pin before the lead still refuses', () => {
  const { s, step, arrive } = guardedPage()
  s.player.teleport({ x: -206.5, y: 0, z: 207.88 })
  const guard = startGuard(s, s.player, { x: -206.5, z: 207.88 })
  arrive()
  step()
  const off = guard.check(false)
  assert.ok(off && off.metres > 700 && !off.jumped)
})
