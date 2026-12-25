import { afterEach, expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { planCreatures } from '../../src/world/creatures/plan'
import { creatureStanding } from '../../src/world/creatures/pose'
import { VISIT_KEEPS, visitTarget } from '../../src/world/creatures/visit'
import { creatureTrip, proposeCreatureTrip, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { MEET_BACK } from '../../src/world/creatures/meet'
import { CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT, creatureTripFits, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { SIERRA_DEER_FAMILY, SIERRA_PAD_KEEP_OUT } from '../../src/world/creatures/worldFauna/species'

// The bug this file would catch (#1065): a fawn walks up to a parked vehicle and stops dead ahead
// of it, where the hull hides it from the driver, who looks along that line from the chase camera
// behind. A visitor stops wide of the nose, on the side it comes from, and every client in the
// room is given that same stop.

/** A hull as a box on the ground: the buggy, and the Leviathan, the longest there is (shape.ts). */
const BUGGY = { halfWidth: 1.4, halfLength: 2.2, top: 1.7 }
const WIDEST = { halfWidth: 1.5, halfLength: 3.5, top: 2.05 }
const hullOf = (box: typeof BUGGY) => Math.hypot(box.halfWidth, box.halfLength)
/** The camera this file was written against. A link's start plans for the camera at rest, level and lower (meet.ts, MEET_CAMERA_UP). */
const CAMERA_BACK = 9, CAMERA_UP = 3

/**
 * Whether a chase camera 9 m behind a parked hull and 3 m up, as it rides while a vehicle is driven, sees a
 * point `back` metres above the ground at (across, ahead) of a parked hull, past a box that size.
 * Across is to the vehicle's right.
 */
function seesPast(across: number, ahead: number, back: number, box: typeof BUGGY): boolean {
  const from = [0, CAMERA_UP, -CAMERA_BACK], to = [across, back, ahead]
  const low = [-box.halfWidth, 0, -box.halfLength], high = [box.halfWidth, box.top, box.halfLength]
  let enter = 0, leave = 1
  for (let axis = 0; axis < 3; axis++) {
    const d = to[axis] - from[axis]
    if (Math.abs(d) < 1e-9) { if (from[axis] < low[axis] || from[axis] > high[axis]) return true; continue }
    const a = (low[axis] - from[axis]) / d, b = (high[axis] - from[axis]) / d
    enter = Math.max(enter, Math.min(a, b)); leave = Math.min(leave, Math.max(a, b))
  }
  return enter >= leave
}

/** A vehicle's own right and forward on the ground, for a heading as a spawn has it. */
const frame = (heading: number) => ({ rx: Math.cos(heading), rz: -Math.sin(heading), fx: -Math.sin(heading), fz: -Math.cos(heading) })

function client(seed: number) {
  const terrain = generateTerrain(seed, { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4 })
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const pad = SIERRA_PAD_KEEP_OUT, trees = forestOccupancy(terrain)
  const plan = planCreatures({
    seed, ground, water: 0,
    clear: (x: number, z: number, r: number) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + r && !trees.overlaps(x, z, r),
  }, [SIERRA_DEER_FAMILY])
  return { plan, ground }
}

afterEach(() => { setCreatureRoom(undefined); resetCreatureEvents() })

const SEED = 373048, FAWN = 1

it('stops a visitor wide of a parked nose, on the side it comes from, in view of the chase camera', () => {
  const herd = client(SEED).plan.groups[0]
  const walk = 2.2 + 2.2 * herd.members[FAWN].spec.scale
  let visits = 0
  for (const heading of [0, 1, -2.4]) for (let degrees = 0; degrees < 360; degrees += 15) for (const distance of [5, 7, 9, 12, 13.5]) {
    // The animal stands `degrees` round from the nose, to the right, `distance` from a vehicle at (px, pz).
    const { rx, rz, fx, fz } = frame(heading), px = 120, pz = -40
    const a = degrees * Math.PI / 180, right = Math.sin(a) * distance, front = Math.cos(a) * distance
    const home = { x: px + rx * right + fx * front, z: pz + rz * right + fz * front, hx: 1, hz: 0 }
    if (!visitTarget(herd, FAWN, home, px, pz)) continue
    visits++
    const label = `facing ${heading}, the animal ${degrees} degrees round at ${distance} m`
    for (const box of [BUGGY, WIDEST]) {
      const stop = visitTarget(herd, FAWN, home, px, pz, 1, undefined, { heading, hull: hullOf(box) })!
      expect(stop, label).toBeDefined()
      const across = (stop[0] - px) * rx + (stop[1] - pz) * rz, ahead = (stop[0] - px) * fx + (stop[1] - pz) * fz
      // No nearer than it comes today, and no further from its place (a quarter metre of rounding).
      expect(Math.hypot(across, ahead), `metres from the vehicle, ${label}`).toBeGreaterThan(VISIT_KEEPS - .25)
      expect(Math.hypot(stop[0] - home.x, stop[1] - home.z), `metres walked, ${label}`).toBeLessThan(walk + .25)
      // On the side it comes from; to the left when it comes from dead ahead.
      if (right > .5) expect(across, `to the right, ${label}`).toBeGreaterThan(0)
      else if (right < -.5 || ahead > 0) expect(across, `to the left, ${label}`).toBeLessThan(0)
      // Beside the hull, never in front of it.
      if (ahead > -box.halfLength) expect(Math.abs(across), `metres to the side, ${label}`).toBeGreaterThan(box.halfWidth + 1)
    }
    // And the buggy's driver sees its back past the hull, wherever it came from.
    const stop = visitTarget(herd, FAWN, home, px, pz, 1, undefined, { heading, hull: hullOf(BUGGY) })!
    const across = (stop[0] - px) * rx + (stop[1] - pz) * rz, ahead = (stop[0] - px) * fx + (stop[1] - pz) * fz
    expect(seesPast(across, ahead, MEET_BACK, BUGGY), `seen at ${across.toFixed(2)} across, ${ahead.toFixed(2)} ahead, ${label}`).toBe(true)
  }
  expect(visits, 'visits tried').toBeGreaterThan(60)
  // Dead ahead at seven metres is the picture that was wrong: hidden today, in view beside the nose.
  const home = { x: 120, z: -47, hx: 1, hz: 0 }, today = visitTarget(herd, FAWN, home, 120, -40)!
  expect(seesPast(today[0] - 120, -(today[1] + 40), MEET_BACK, BUGGY), 'straight at the nose is hidden').toBe(false)
  // Someone on foot, or whose heading is not known, is visited as before.
  expect(visitTarget(herd, FAWN, home, 120, -40, 1, undefined, { heading: NaN })).toEqual(today)
})

it('gives every client in the room the same stop beside the nose', () => {
  const sender = client(SEED), receiver = client(SEED)
  const sent: CreatureEvent[] = []
  setCreatureRoom({ active: () => true, speaksFor: id => id === 7, send: e => sent.push(e) })
  const herd = sender.plan.groups[0], seat = { x: 0, z: 0, hx: 1, hz: 0 }, base = 1_800_000_000
  const beside = { ahead: 0, left: 0, right: 0 }
  for (let second = 0; second < herd.cycle && Math.min(beside.ahead, beside.left, beside.right) < 2; second += 7) {
    const now = base + second, start = Math.ceil(now * 2) / 2 + CREATURE_EVENT_LEAD
    // Where the fawn stands when the trip starts, as the proposer works it out.
    if (creatureStanding(sender.plan, 0, FAWN, start, seat) < 14) continue
    for (let k = 0; k < 8; k++) for (const side of ['ahead', 'left', 'right'] as const) {
      // A vehicle seven metres off, turned so that the fawn is dead ahead of it, or half way round to its
      // left or its right. (Straight out to the side it stops wide of the nose already.)
      const dx = Math.cos(k * Math.PI / 4), dz = Math.sin(k * Math.PI / 4), px = seat.x + 7 * dx, pz = seat.z + 7 * dz
      const heading = Math.atan2(dx, dz) + (side === 'ahead' ? 0 : side === 'left' ? -Math.PI / 4 : Math.PI / 4)
      const parked = { heading, hull: hullOf(BUGGY) }
      const before = sent.length
      const built = proposeCreatureTrip(sender.plan, CREATURE_PLANS.sierraDeer, 0, FAWN, CREATURE_VISIT, now, px, pz, 7, parked)
      if (!built) continue
      const label = `at ${second} s, vehicle ${k}, the fawn ${side}`
      expect(sent.length, label).toBe(before + 1)
      // Through the wire, as the room relays it: a record like any other, and one the room accepts.
      const record = decodeCreatureEvent(JSON.parse(JSON.stringify(encodeCreatureEvent(sent.at(-1)!))))!
      expect(record, label).not.toBeNull()
      expect(creatureTripFits(record), `the room accepts it, ${label}`).toBe(true)
      const mine = creatureTrip(sender.plan, record), theirs = creatureTrip(receiver.plan, record)
      expect(mine, `the sender plays its own record, ${label}`).toBeDefined()
      expect(theirs, `another client builds the same walk, ${label}`).toEqual(mine)
      // It is the stop beside the nose where the ground allowed the whole walk there, and then it is in view.
      const wide = visitTarget(herd, FAWN, seat, px, pz, 1, undefined, parked), straight = visitTarget(herd, FAWN, seat, px, pz)
      if (!wide || !straight || (wide[0] === straight[0] && wide[1] === straight[1])) continue
      if (record.x / 4 !== wide[0] || record.z / 4 !== wide[1]) continue
      const { rx, rz, fx, fz } = frame(heading)
      const across = (mine!.far.x - px) * rx + (mine!.far.z - pz) * rz, ahead = (mine!.far.x - px) * fx + (mine!.far.z - pz) * fz
      expect(seesPast(across, ahead, MEET_BACK, BUGGY), `seen at ${across.toFixed(2)} across, ${ahead.toFixed(2)} ahead, ${label}`).toBe(true)
      if (side === 'right') expect(across, label).toBeGreaterThan(0)
      else expect(across, label).toBeLessThan(0)
      beside[side]++
    }
  }
  expect(beside.ahead, 'visits from ahead that stopped beside the nose').toBeGreaterThan(0)
  expect(beside.left, 'visits from the left that stopped beside it').toBeGreaterThan(0)
  expect(beside.right, 'visits from the right that stopped beside it').toBeGreaterThan(0)
})
