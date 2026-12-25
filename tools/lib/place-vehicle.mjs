/**
 * Set the player's vehicle down for a picture, and return only once it is there and at rest (#927).
 *
 *   import { placeVehicle } from './lib/place-vehicle.mjs'
 *   await placeVehicle(page, { x: 34, z: 424, heading: 1.2 })
 *
 * A bare `mira.player.teleport` on a fresh page is lost: the page says it is playing while the vehicle
 * is still beaming in, and the arrival puts it back at its spawn on every physics step. This lets go of
 * the arrival first (placeAtStart), holds the brakes, and waits until the vehicle has stood still for a
 * second of game time, so nothing starts on the first frame (AGENTS.md, the filming principle).
 *
 * at: { x, z, heading?, clearance? }, on the ground or the liquid's surface, `clearance` metres above it.
 * options.within: how far it may slide while settling, metres. It throws if the vehicle ends up further
 * away, or has not come to rest after options.timeoutS.
 */
import { placeAtStart } from './cinema-look.mjs'

/**
 * Let go of the arriving vehicle, once, as soon as the game is playing. Every later placement then holds.
 * For a script that sets the vehicle down itself: in the air, under water or already driving, where
 * placeVehicle, which parks it, does not fit.
 */
export async function endArrival(page, { timeoutS = 60 } = {}) {
  if (!await page.evaluate(`(${letGo})(window.mira, ${timeoutS})`)) throw new Error(`endArrival: the game was not playing after ${timeoutS} s`)
}

/** In the page, by its source. */
async function letGo(s, timeoutS) {
  const end = performance.now() + timeoutS * 1000
  while (!s.shell.playing || s.shell.transitioning) {
    if (performance.now() > end) return false
    await new Promise(done => setTimeout(done, 50))
  }
  if (s.player.object.userData.materializing) s.materialize.cancel(s.player)
  return true
}

const STILL_TICKS = 50 // one second (FIXED_HZ, src/core/physics.ts)

export async function placeVehicle(page, at, { within = 5, timeoutS = 60 } = {}) {
  const seen = await page.evaluate(`(${placeAndSettle})(window.mira, ${placeAtStart}, ${JSON.stringify({ at, within, timeoutS, still: STILL_TICKS })})`)
  if (seen.problem) throw new Error(`placeVehicle: asked for (${at.x}, ${at.z}), ${seen.problem}; it is at (${seen.position.join(', ')})`)
  return seen
}

/** In the page, by its source: it can use nothing from this file but its arguments. */
async function placeAndSettle(s, place, { at, within, timeoutS, still }) {
  const { held } = place(s, at)
  s.game.input.external.brakes = true
  const round = n => Math.round(n * 10) / 10
  const wrap = s.terrain.wrapSize || 0, across = d => wrap ? d - wrap * Math.round(d / wrap) : d
  const end = performance.now() + timeoutS * 1000
  let since = s.game.tick
  for (;;) {
    await new Promise(done => setTimeout(done, 50))
    const b = s.player.body, p = b.translation(), v = b.linvel(), w = b.angvel()
    const position = [p.x, p.y, p.z].map(round), metres = Math.hypot(across(p.x - at.x), across(p.z - at.z))
    if (metres > within) return { held, position, problem: `but it moved ${round(metres)} m away` }
    if (Math.hypot(v.x, v.y, v.z) > .1 || Math.hypot(w.x, w.y, w.z) > .1) since = s.game.tick
    if (s.game.tick - since >= still) return { held, position }
    if (performance.now() > end) return { held, position, problem: `but it was not at rest after ${timeoutS} s` }
  }
}
