// tools/lib/place-vehicle.mjs. Bug caught (#927): a picture of a vehicle taken with the vehicle a kilometre
// away at its spawn, because the arrival put it back after the script placed it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { endArrival, placeVehicle } from './place-vehicle.mjs'

/** A page whose vehicle is still arriving at `pad`, and drifts by `drift` metres a tick once placed. */
function arriving({ cancelWorks = true, drift = 0, pad = [-98, -924] } = {}) {
  let hold = pad, at = [...pad], tick = 0
  class V { constructor(x, y, z) { Object.assign(this, { x, y, z }) } }
  const player = {
    object: { userData: { materializing: true } }, teleport(p) { at = [p.x, p.z] },
    body: { translation: () => ({ x: at[0], y: 1, z: at[1] }), linvel: () => ({ x: hold ? 0 : drift * 50, y: 0, z: 0 }), angvel: () => ({ x: 0, y: 0, z: 0 }) },
  }
  const mira = {
    player, shell: { playing: true, transitioning: false }, terrain: { heightAt: () => 0, wrapSize: 2000 },
    materialize: { cancel() { if (cancelWorks) { hold = null; player.object.userData.materializing = false } } },
    game: { camera: { position: new V(0, 0, 0) }, input: { external: {} }, get tick() { return tick } },
  }
  const step = setInterval(() => { for (let i = 0; i < 10; i++) { tick++; if (hold) at = [...hold]; else at[0] += drift } }, 5)
  // The page runs what it is sent by its source alone, as a browser does.
  const page = { evaluate: source => new Function('window', `return ${source}`)({ mira }) }
  return { page, mira, stop: () => clearInterval(step) }
}

test('a vehicle still arriving is placed, and stays, with its brakes on', async () => {
  const p = arriving()
  try {
    assert.deepEqual(await placeVehicle(p.page, { x: 34, z: 424 }), { held: true, position: [34, 1, 424] })
    assert.equal(p.mira.game.input.external.brakes, true)
  } finally { p.stop() }
})

test('a vehicle put back at its spawn stops the capture', async () => {
  const p = arriving({ cancelWorks: false })
  try { await assert.rejects(placeVehicle(p.page, { x: 34, z: 424 }), /asked for \(34, 424\), but it moved .* it is at \(-98, 1, -924\)/) } finally { p.stop() }
})

test('a vehicle that never comes to rest stops the capture', async () => {
  const p = arriving({ drift: .003 })
  try { await assert.rejects(placeVehicle(p.page, { x: 34, z: 424 }, { within: 1e6, timeoutS: .5 }), /not at rest after 0\.5 s/) } finally { p.stop() }
})

test('the far edge of a round world is next door', async () => {
  const p = arriving({ pad: [-999, 0] }); p.mira.player.teleport = () => {}; p.mira.materialize.cancel = () => {}
  try { assert.equal((await placeVehicle(p.page, { x: 999, z: 0 })).position[0], -999) } finally { p.stop() }
})

test('a script that places the vehicle itself keeps it there, once the arrival is let go', async () => {
  const p = arriving(), s = p.mira, place = () => { s.player.teleport({ x: 34, z: 424 }); return new Promise(done => setTimeout(done, 30)) }
  try {
    await place()
    assert.equal(s.player.body.translation().x, -98, 'without it the arrival wins')
    s.shell.transitioning = true; setTimeout(() => { s.shell.transitioning = false }, 80)
    await endArrival(p.page); await place()
    assert.equal(s.player.body.translation().x, 34)
  } finally { p.stop() }
})

test('a game that never starts stops the capture', async () => {
  const p = arriving(); p.mira.shell.playing = false
  try { await assert.rejects(endArrival(p.page, { timeoutS: .2 }), /not playing after 0\.2 s/) } finally { p.stop() }
})
