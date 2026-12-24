/**
 * Takes (src/core/captureTake.ts, issue 619): a capture recorded once can be filmed again.
 * Bugs these catch: a replayed vehicle that drifts from the recorded one (physics, controls or its
 * own state not carried), a take that does not survive its file, a replay that plays the wrong step
 * when its timeline starts at another step, and a bot's mind left switched off after a replay.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics, FIXED_DT } from '../../src/core/physics'
import { VEHICLE_KINDS, createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Game } from '../../src/core/Game'
import { TakePlayer, TakeRecorder, decodeTake, encodeTake, restoreState, snapshotState, timelineSteps, type TakeSource } from '../../src/core/captureTake'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

type Kind = (typeof VEHICLE_KINDS)[number]['kind']

/** Controls that change every few steps, as a driver's would: steer, throttle, brakes, the special toggle. */
function drive(v: Vehicle, step: number, salt: number): void {
  const i = v.input
  i.x = Math.sin(step * 0.07 + salt); i.y = Math.cos(step * 0.05 + salt) * 0.8; i.z = step % 90 < 60 ? 1 : -0.4; i.w = Math.sin(step * 0.03 + salt)
  i.brakes = step % 70 > 62; i.special = step > 120 && step < 160
}

/** One world, one vehicle, a game stand-in with the take hook, stepped as Game.step does. */
function rig(kind: Kind, at: T.Vector3, heading: number) {
  const h = harness()
  const game = h.game as unknown as Game & { captureTake: Game['captureTake']; time: number }
  game.time = 3600
  const v = createVehicle(h.game, h.terrain, kind, at, heading)
  v.isLocal = false
  const source: TakeSource = { subjects: () => [{ key: 'bot0', vehicle: v }], clock: () => ({ time: game.time, tick: 0 }) }
  const step = (controls: (n: number) => void, n: number) => {
    for (let k = 0; k < n; k++) {
      controls(k)
      v.fixedUpdate(FIXED_DT)
      h.world.step()
      game.captureTake?.afterPhysics()
      v.postPhysics(FIXED_DT)
      game.time += FIXED_DT
    }
  }
  return { h, game, v, source, step, done: () => { v.dispose(); h.world.free() } }
}

const STEPS = 220

describe('takes', () => {
  it.each(VEHICLE_KINDS.map(k => k.kind))('%s: a replay from another start pose and other controls is the recorded drive, step for step', kind => {
    // The recording: dropped onto the ground and driven about.
    const a = rig(kind, new T.Vector3(0, 3, 0), 0)
    const recorder = new TakeRecorder(a.source)
    a.game.captureTake = recorder
    const poses: number[][] = [], drawn: number[][] = []
    const q = new T.Quaternion(), c = new T.Vector3()
    a.step(n => { drive(a.v, n, 0) }, 0)
    for (let n = 0; n < STEPS; n++) {
      a.step(() => drive(a.v, n, 0), 1)
      const p = a.v.body.translation()
      poses.push([p.x, p.y, p.z])
      a.v.drawnCentre(1, c); a.v.drawnQuaternion(1, q)
      drawn.push([c.x, c.y, c.z, q.x, q.y, q.z, q.w])
    }
    const take = decodeTake(JSON.parse(JSON.stringify(encodeTake(recorder.take()))))
    const after = snapshotState(a.v)
    a.done()

    // The replay: another place, another heading, other controls of its own, which the take replaces.
    const b = rig(kind, new T.Vector3(40, 6, -25), 1.3)
    b.step(n => drive(b.v, n, 2), 30)
    const player = new TakePlayer(take, b.source, 0)
    b.game.captureTake = player
    for (let n = 0; n < STEPS; n++) {
      b.step(() => drive(b.v, n, 2), 1)
      const p = b.v.body.translation()
      expect([p.x, p.y, p.z], `step ${n} body`).toEqual(poses[n])
      // Drawn where the recording drew it: the position exactly; the rotation to a millionth, as Rapier
      // renormalises a rotation it is given (a float's last bit, far below a pixel).
      b.v.drawnCentre(1, c); b.v.drawnQuaternion(1, q)
      expect([c.x, c.y, c.z], `step ${n} drawn`).toEqual(drawn[n].slice(0, 3))
      const turn = [q.x, q.y, q.z, q.w].map((x, j) => Math.abs(x - drawn[n][3 + j]))
      expect(Math.max(...turn), `step ${n} drawn rotation`).toBeLessThan(1e-6)
    }
    const report = player.finish()
    expect(report).toMatchObject({ steps: STEPS, played: STEPS, inputs: STEPS, bodies: STEPS, keyframes: 1, buildMismatches: 0, clockMismatches: 0 })
    // The vehicle's own state (wheels, suspension, wings, smoothing) came out where the recording's did.
    // Numbers to 5 parts in ten thousand (Rapier's renormalized quaternion's last bit runs through
    // swept-cylinder wheel contact spring loads, ~1.3e-4), the rest exactly.
    const mine = new Map(snapshotState(b.v).map(([path, v]) => [path.join('.'), v]))
    const same = (x: unknown, y: unknown): boolean => {
      if (typeof x === 'number' && typeof y === 'number') return Math.abs(x - y) <= 5e-4 * Math.max(1, Math.abs(x), Math.abs(y))
      if (x && y && typeof x === 'object' && typeof y === 'object' && 'a' in x && 'a' in y) return (x.a as number[]).every((n, i) => same(n, (y.a as number[])[i]))
      return JSON.stringify(x) === JSON.stringify(y)
    }
    const differ = after.filter(([path, v]) => !same(mine.get(path.join('.')), v)).map(([path, v]) => `${path.join('.')} ${JSON.stringify(v)} vs ${JSON.stringify(mine.get(path.join('.')))}`)
    expect(differ).toEqual([])
    // Never a WebAssembly pointer: one written back would point into another object's memory.
    expect(after.filter(([path]) => path.some(k => k.startsWith('__'))).map(([path]) => path.join('.'))).toEqual([])
    // Nor a body's or collider's handle: another run's slot names another collider, or none.
    expect(after.filter(([path]) => path.includes('handle')).map(([path]) => path.join('.'))).toEqual([])
    b.done()
  })

  it('plays the recorded step its timeline place stands for: held before the take, let go after it', () => {
    const a = rig('buggy', new T.Vector3(0, 3, 0), 0)
    const recorder = new TakeRecorder(a.source, { timelineSteps: 10 })
    a.game.captureTake = recorder
    a.step(n => drive(a.v, n, 0), 40)
    const take = recorder.take()
    a.done()
    // The replay's timeline starts 5 steps after its first: it plays recorded step k at its step k - 5.
    const b = rig('buggy', new T.Vector3(9, 3, 9), 0)
    const player = new TakePlayer(take, b.source, 10 - 5)
    b.game.captureTake = player
    b.step(n => drive(b.v, n, 3), 1)
    const p = b.v.body.translation(), o = 5 * 13
    expect([p.x, p.y, p.z]).toEqual(Array.from(take.body.slice(o, o + 3)))
    b.step(n => drive(b.v, n, 3), 40)
    const r = player.finish()
    expect(r).toMatchObject({ steps: 41, played: 35, after: 6, before: 0 })
    b.done()
    // And one that starts later than the take: held at its first step.
    const c = rig('buggy', new T.Vector3(9, 3, 9), 0)
    const held = new TakePlayer(take, c.source, -3)
    c.game.captureTake = held
    c.step(n => drive(c.v, n, 3), 5)
    expect(held.finish()).toMatchObject({ before: 3, played: 2 })
    c.done()
    expect(timelineSteps(3600, 3600 + 0.1, FIXED_DT)).toBe(5)
    expect(timelineSteps(3600, 3600 + 0.101, FIXED_DT)).toBe(6)
  })

  it('quiets the bots\' minds while it plays and gives them back', () => {
    const a = rig('buggy', new T.Vector3(0, 3, 0), 0)
    const recorder = new TakeRecorder(a.source)
    a.game.captureTake = recorder
    a.step(() => {}, 3)
    let thought = 0
    const brain = { fixedUpdate() { thought++ } }
    const player = new TakePlayer(recorder.take(), { ...a.source, brains: () => [brain] }, 0)
    brain.fixedUpdate()
    expect(thought).toBe(0)
    player.finish()
    brain.fixedUpdate()
    expect(thought).toBe(1)
    expect(Object.prototype.hasOwnProperty.call(brain, 'fixedUpdate')).toBe(true)
    a.done()
  })

  it('refuses a fleet without a vehicle the take records, and a damaged take', () => {
    const a = rig('buggy', new T.Vector3(0, 3, 0), 0)
    const recorder = new TakeRecorder(a.source)
    a.game.captureTake = recorder
    a.step(() => {}, 2)
    const take = recorder.take()
    expect(() => new TakePlayer(take, { ...a.source, subjects: () => [{ key: 'player', vehicle: a.v }] }, 0)).toThrow(/bot0/)
    const encoded = encodeTake(take)
    expect(() => decodeTake({ ...encoded, steps: 3 })).toThrow(/damaged/)
    expect(() => decodeTake({ ...encoded, version: 2 as 1 })).toThrow(/version/)
    a.done()
  })

  it('snapshots numbers, flags, text and typed arrays, never the scene graph, and restores only what still fits', () => {
    const shared = { n: 1 }
    const thing = {
      a: 1, b: true, c: 'drive', d: null, e: Number.NaN, f: new Float32Array([1, 2]), g: { h: [3, { i: 4 }] },
      object: { x: 9 }, mesh: new T.Object3D(), v: new T.Vector3(1, 2, 3), s: shared, t: shared, fn: () => 1,
    }
    const snap = snapshotState(thing)
    const paths = snap.map(([p]) => p.join('.'))
    expect(paths).toEqual(expect.arrayContaining(['a', 'b', 'c', 'd', 'e', 'f', 'g.h.0', 'g.h.1.i', 'v.x', 's.n']))
    expect(paths.some(p => p.startsWith('object') || p.startsWith('mesh') || p.startsWith('t.') || p === 'fn')).toBe(false)
    const other = { ...thing, a: 5, b: false, c: 'coast', e: 0, f: new Float32Array(2), g: { h: [0, { i: 0 }] }, v: new T.Vector3(), s: { n: 0 } }
    const r = restoreState(other, [...snap, [['a'], 'text'], [['missing', 'x'], 1]])
    expect(other).toMatchObject({ a: 1, b: true, c: 'drive', g: { h: [3, { i: 4 }] }, s: { n: 1 } })
    expect(other.e).toBeNaN()
    expect(Array.from(other.f)).toEqual([1, 2])
    expect(other.v.toArray()).toEqual([1, 2, 3])
    expect(r.skipped).toBe(2)
  })
})
