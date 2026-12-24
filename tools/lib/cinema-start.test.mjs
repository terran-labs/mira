import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LAMP_CHANGE, PARKED_SPEED, SETTLE_TILT, SETTLE_TRAVEL, THROTTLE_OPEN, judgeStart, readAllowStart, sampleStart, startLines } from './cinema-start.mjs'

// Bugs caught (the owner, 11 December 2026: "the vehicles look like they're organically present in
// the scene and not like they were dropped in, throttle ramped up, etc. on the starting frame"):
// a parked vehicle settling, rocking or lighting up in view; a moving one starting from rest or
// opening its throttle in view; a vehicle spawning after frame 0; and a fault that a scene declared
// (the shot is about the start) still failing the run.

const FPS = 30
/** A second of frames for one vehicle, from a function of the frame index. */
function second(id, at) { return Array.from({ length: FPS }, (_, i) => [{ id, ...at(i / FPS, i) }]) }
const still = { y: 1, vy: 0, speed: 0, pitch: 0, roll: 0, throttle: 0, lamps: 10 }

test('a parked vehicle at rest passes, and its numbers are printed', () => {
  const r = judgeStart(second('bot0', () => ({ ...still, y: 1 + 0.001 * Math.random(), speed: 0.01 })))
  assert.equal(r.ok, true)
  assert.equal(r.vehicles[0].state, 'parked')
  const line = startLines(r)[0]
  assert.match(line, /^start state bot0: ok \(parked, speed .* travel .* pitch .* roll .* throttle .* lamps/)
})

test('a parked vehicle that settles, rocks or lights its lamps in view fails, naming the number', () => {
  const settle = judgeStart(second('bot0', (t) => ({ ...still, y: 1 + 0.06 * Math.exp(-6 * t) * Math.cos(20 * t), vy: -0.3 * Math.exp(-6 * t), speed: 0.3 * Math.exp(-6 * t) })))
  assert.equal(settle.ok, false)
  assert.match(settle.vehicles[0].faults.join(' '), /settles: travels .* m/)
  assert.ok(settle.vehicles[0].measured.travel > SETTLE_TRAVEL)
  const rock = judgeStart(second('player', (t) => ({ ...still, pitch: 2 * Math.exp(-5 * t) * Math.sin(15 * t), roll: 0.1 })))
  assert.equal(rock.ok, false)
  assert.match(rock.vehicles[0].faults[0], /rocks: pitch/)
  assert.ok(rock.vehicles[0].measured.pitchRange > SETTLE_TILT)
  const lamps = judgeStart(second('bot1', (t) => ({ ...still, lamps: t < 0.3 ? 0 : 12 })))
  assert.equal(lamps.ok, false)
  assert.match(lamps.vehicles[0].faults[0], /lamps change by 100%/)
  assert.ok(lamps.vehicles[0].measured.lampChange > LAMP_CHANGE)
  assert.match(startLines(lamps)[0], /^START-STATE FAULT bot1: lamps change/)
})

test('a vehicle already cruising passes; one starting from rest or opening its throttle in view fails', () => {
  const cruise = judgeStart(second('bot0', () => ({ ...still, speed: 12, throttle: 0.6 })))
  assert.equal(cruise.ok, true)
  assert.equal(cruise.vehicles[0].state, 'moving')
  const launch = judgeStart(second('bot0', (t) => ({ ...still, speed: 14 * t, throttle: Math.min(1, 4 * t) })))
  assert.equal(launch.ok, false)
  const faults = launch.vehicles[0].faults.join(' | ')
  assert.match(faults, /starts from rest: 0 m\/s on frame 0/)
  assert.match(faults, /opens its throttle in view/)
  assert.ok(launch.vehicles[0].measured.topThrottle > THROTTLE_OPEN)
  assert.ok(launch.vehicles[0].measured.meanSpeed >= PARKED_SPEED)
})

test('a vehicle that appears after frame 0 is a spawn in view', () => {
  const frames = second('player', () => ({ ...still }))
  for (let i = 10; i < FPS; i++) frames[i].push({ id: 'bot0', ...still, speed: 10, throttle: 0.5 })
  const r = judgeStart(frames)
  assert.equal(r.ok, false)
  assert.match(r.vehicles.find((v) => v.id === 'bot0').faults[0], /appears on frame 10/)
})

test('a scene that declares the start keeps the faults in the record but passes', () => {
  const launch = second('bot0', (t) => ({ ...still, speed: 14 * t, throttle: Math.min(1, 4 * t) }))
  const all = judgeStart(launch, 'the shot is the launch')
  assert.equal(all.ok, true)
  assert.equal(all.vehicles[0].allowed, 'the shot is the launch')
  assert.ok(all.vehicles[0].faults.length > 0)
  assert.match(startLines(all)[0], /^start state bot0: allowed \(the shot is the launch\)/)
  assert.equal(judgeStart(launch, { bot0: 'launch' }).ok, true)
  assert.equal(judgeStart(launch, { bot1: 'another vehicle' }).ok, false)
  assert.throws(() => readAllowStart(3), /allowStart/)
})

test('the page sampler reads body, controls and lamps, and leaves out vehicles that are gone', () => {
  const light = (intensity) => ({ isLight: true, intensity, visible: true })
  const vehicle = (y, vx, lamps, input) => ({
    body: { translation: () => ({ x: 0, y, z: 0 }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), linvel: () => ({ x: vx, y: 0, z: 0 }), isValid: () => true },
    object: { traverse: (f) => lamps.forEach(f) },
    getState: () => ({ input }),
  })
  const gone = { ...vehicle(0, 0, [], {}), body: { ...vehicle(0, 0, [], {}).body, isValid: () => false } }
  const rows = sampleStart({ player: vehicle(1.2, 3, [light(2), light(3), { isLight: false }], { y: -0.4, z: 0 }), bots: { vehicles: [gone, vehicle(5, 0, [], { z: 0.7 })] } })
  assert.deepEqual(rows.map((r) => r.id), ['player', 'bot1'])
  assert.equal(rows[0].lamps, 5); assert.equal(rows[0].speed, 3); assert.equal(rows[0].throttle, 0.4); assert.ok(Math.abs(rows[0].pitch) < 1e-12)
  assert.equal(rows[1].throttle, 0.7)
})

test('a vehicle never in frame in that second is reported off camera and never faults', () => {
  // Bug caught: a player left settling at a spawn pad far off camera failing a take of the bots.
  const settle = (t) => ({ ...still, y: 1 + 0.06 * Math.exp(-6 * t) * Math.cos(20 * t), vy: -0.3 * Math.exp(-6 * t), speed: 0.3 * Math.exp(-6 * t) })
  const off = judgeStart(second('player', (t) => ({ ...settle(t), inView: false })))
  assert.equal(off.ok, true)
  assert.equal(off.vehicles[0].state, 'off camera')
  assert.equal(off.vehicles[0].faults.length, 0)
  assert.match(startLines(off)[0], /^start state player: ok \(off camera, speed/)
  // In frame for even one frame of the second: judged as usual.
  const glimpsed = judgeStart(second('player', (t, i) => ({ ...settle(t), inView: i === 20 })))
  assert.equal(glimpsed.ok, false)
})
