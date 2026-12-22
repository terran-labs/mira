/**
 * Rescue decisions as invariants: a stuck bot is noticed in bounded time, at most three go,
 * nobody goes with the setting off, a rescue attempt always ends, and the accident-prone bot's
 * mishap rate stays near its setting over a long session.
 */
import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { MAX_RESCUERS, MishapSchedule, STUCK_AFTER, chooseRescuers, stuckKind, type Candidate } from '../../../src/bots/rescue/rules'
import { HostRescue } from '../../../src/bots/rescue/HostRescue'
import { TowRescue, type TowGear } from '../../../src/bots/rescue/TowRescue'
import { emptyInput } from '../../../src/core/Input'
import { params } from '../../../shared/params'
import { bungeeAllowed } from '../../../src/weapons/bungee/params'
import type { Vehicle } from '../../../src/vehicles/Vehicle'
import type { BotBrain, BotTerrain } from '../../../src/bots/BotBrain'
import type { Pilot } from '../../../src/bots/pilot/types'

const crowd = (n: number, over: Partial<Candidate> = {}): Candidate[] =>
  Array.from({ length: n }, (_, i) => ({ id: i, distance: 20 + i * 5, loyalty: 0.3, withPlayer: false, able: true, ...over }))

describe('rescue rules', () => {
  it('notices a stuck, bogged or flipped bot once its trouble passes the limit, and not before', () => {
    expect(stuckKind({ stuck: 0, flipped: 0, bog: 0 })).toBeNull()
    expect(stuckKind({ stuck: STUCK_AFTER.stuck - 0.1, flipped: 0, bog: 0 })).toBeNull()
    expect(stuckKind({ stuck: STUCK_AFTER.stuck, flipped: 0, bog: 0 })).toBe('wedged')
    expect(stuckKind({ stuck: 9, flipped: 0, bog: STUCK_AFTER.bog })).toBe('bogged')
    expect(stuckKind({ stuck: 0, flipped: STUCK_AFTER.flipped, bog: 0 })).toBe('flipped')
    // The coordinator checks twice a second, so noticing takes at most the limit plus half a second.
    expect(Math.max(...Object.values(STUCK_AFTER)) + 0.5).toBeLessThanOrEqual(6)
  })

  it('never sends more than the most rescuers, however many could go', () => {
    for (let n = 0; n < 12; n++) {
      for (const stuckFor of [0, 10, 60]) {
        const going = chooseRescuers(crowd(n, { distance: 5 }), { stuckFor, helpers: 0, tag: false, enabled: true })
        expect(going.length).toBeLessThanOrEqual(MAX_RESCUERS)
        const more = chooseRescuers(crowd(n, { distance: 5 }), { stuckFor, helpers: 1, tag: false, enabled: true })
        expect(more.length).toBeLessThanOrEqual(MAX_RESCUERS - 1)
      }
    }
  })

  it('sends nobody with "Bots rescue each other" off', () => {
    expect(chooseRescuers(crowd(6, { distance: 1, eager: true }), { stuckFor: 60, helpers: 0, tag: false, enabled: false })).toEqual([])
  })

  it('the loyal one stays with its player at first; guilt and time change minds', () => {
    const loyal: Candidate = { id: 1, distance: 40, loyalty: 0.8, withPlayer: true, able: true }
    const free: Candidate = { id: 2, distance: 60, loyalty: 0.3, withPlayer: false, able: true }
    expect(chooseRescuers([loyal, free], { stuckFor: 0, helpers: 0, tag: false, enabled: true })).toEqual([2])
    expect(chooseRescuers([loyal], { stuckFor: 30, helpers: 0, tag: false, enabled: true })).toEqual([1])
  })

  it('a rescue attempt always ends, even when the hook never catches', () => {
    const body = (x: number) => {
      const p = new Vector3(x, 0, 0)
      return { body: { isValid: () => true, translation: () => p, rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), mass: () => 30, applyTorqueImpulse() {} }, kind: 'buggy', input: emptyInput() } as unknown as Vehicle
    }
    const rescuer = body(40), stuck = body(0)
    const terrain = { heightAt: () => 0, normalAt: (_x: number, _z: number, out: Vector3) => out.set(0, 1, 0), size: 400 } as unknown as BotTerrain
    const gear: TowGear = { fire() {}, reel() {}, hold() {}, release() {}, attachedTo: () => false, flying: () => false }
    // A pilot that drives the rescuer straight at its goal, a metre per step.
    const pilot = { profile: {}, reset() {}, drive(goal: { x: number; z: number }) { const p = rescuer.body.translation() as Vector3; const d = Math.hypot(goal.x - p.x, goal.z - p.z) || 1; p.x += (goal.x - p.x) / d * Math.min(1, d); p.z += (goal.z - p.z) / d * Math.min(1, d); return { stuckFor: 0, airborne: false, flipped: false } } } as unknown as Pilot
    const tow = new TowRescue(rescuer, stuck, terrain, gear, pilot, { kind: 'wedged', pull: { x: 1, z: 0 } })
    let t = 0
    while (!tow.finished && t < 600) { tow.step(0.02, emptyInput()); t += 0.02 }
    expect(tow.phase).toBe('failed')
    expect(t).toBeLessThan(150)
  })

  it('the accident-prone bot\'s mishaps stay near their configured rate over a long session', () => {
    for (const perHour of [1, 3, 6, 12]) {
      const hours = 200
      const schedule = new MishapSchedule(`seed${perHour}`, 0, () => perHour)
      let count = 0, last = -Infinity, closest = Infinity
      for (let t = 0; t < hours * 3600; t += 0.5) if (schedule.due(t)) { schedule.happened(t); count++; closest = Math.min(closest, t - last); last = t }
      const rate = count / hours
      expect(rate, `${perHour}/h`).toBeGreaterThan(perHour * 0.85)
      expect(rate, `${perHour}/h`).toBeLessThan(perHour * 1.15)
      expect(closest).toBeGreaterThanOrEqual(240)
    }
    const off = new MishapSchedule('off', 0, () => 0)
    let any = false
    for (let t = 0; t < 36000; t += 0.5) any ||= off.due(t)
    expect(any).toBe(false)
  })

  it('a mishap that comes due while the bot is busy waits for it, and a new rate applies at once', () => {
    // The bug: a turn that came due while the bot was busy was used up, so a bot that was
    // nearly always busy never had a mishap at all.
    let perHour = 3
    const schedule = new MishapSchedule('busy', 0, () => perHour)
    let t = 0
    while (!schedule.due(t)) t += 0.5
    // Busy for ten minutes: still due all along, until it happens.
    for (let k = 0; k < 1200; k++) { t += 0.5; expect(schedule.due(t)).toBe(true) }
    schedule.happened(t)
    expect(schedule.due(t + 239)).toBe(false)
    // Turned up to the most: the next comes within about four minutes plus a short wait, not
    // after the long gap the old rate drew.
    perHour = 12
    let u = t
    while (!schedule.due(u)) u += 0.5
    expect(u - t).toBeGreaterThanOrEqual(240)
    expect(u - t).toBeLessThan(240 + 60 * 8)
  })
})

describe('HostRescue.helpPlayer', () => {
  it('classifies a capsized dry player as flipped so TowRescue applies righting torque, and stands down if they self-right', () => {
    const savedBungee = bungeeAllowed.value
    params.set(bungeeAllowed.def.id, true)
    try {
      const torques: { x: number; y: number; z: number }[] = []
      const playerPos = { x: 0, y: 1, z: 0 }
      let playerRot = { x: 0, y: 0, z: 1, w: 0 } // upside down (upY = -1)
      let playerValid = true
      const playerVehicle = {
        kind: 'buggy',
        body: {
          isValid: () => playerValid,
          translation: () => playerPos,
          rotation: () => playerRot,
          linvel: () => ({ x: 0, y: 0, z: 0 }),
          mass: () => 30,
          applyTorqueImpulse: (imp: { x: number; y: number; z: number }) => { torques.push({ ...imp }) },
        },
        input: emptyInput(),
      } as unknown as Vehicle
      // Flipped pull on flat ground pulls sideways across heading (-z -> +x), anchor at (16, 0).
      const botPos = { x: 16, y: 1, z: 0 }
      const botVehicle = {
        kind: 'buggy',
        body: {
          isValid: () => true,
          translation: () => botPos,
          rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
          linvel: () => ({ x: 0, y: 0, z: 0 }),
          mass: () => 30,
        },
        input: emptyInput(),
      } as unknown as Vehicle
      const brain = {
        trouble: { stuck: 0, flipped: 0, bog: 0 },
        holdRecovery: false,
        directive: null as null | { kind: 'control'; step(dt: number, input: ReturnType<typeof emptyInput>): boolean },
        mind: { reset() {} },
        raceGoal: null,
        rescues: 0,
        clearTrouble() {},
        recover() {},
      }
      let attached = false
      const terrain = {
        heightAt: () => 0,
        normalAt: (_x: number, _z: number, out: Vector3) => out.set(0, 1, 0),
        liquidHeightAt: () => -Infinity,
        size: 400,
      } as unknown as BotTerrain
      const rescue = new HostRescue(terrain, {
        isHost: true,
        connected: true,
        mode: 2,
        vehicleOf: (id) => (id === 1 ? playerVehicle : id === 0xff00 ? botVehicle : undefined),
        botGearHooks: {
          available: () => [],
          threats: () => [],
          act: (_v, req) => {
            if (req.phase === 'press') attached = true
            else if (req.phase === 'release') attached = false
          },
        },
        botCord: () => (attached ? { flying: false, to: 1 } : null),
        displayName: () => 'Temolin',
        people: () => [1],
      }, { vehicles: [botVehicle], brainList: [brain as unknown as BotBrain] }, null, () => {}, () => null)

      // 1. Invalid body returns false cleanly without throwing.
      playerValid = false
      expect(rescue.helpPlayer(1)).toBe(false)
      playerValid = true

      // 2. Capsized dry player dispatches a rescuer that applies rightingTorque once hooked.
      expect(rescue.helpPlayer(1)).toBe(true)
      expect(brain.directive?.kind).toBe('control')
      // Step bot from approach -> brace -> fire -> tow (bot is already at 16 m anchor).
      const input = emptyInput()
      for (let i = 0; i < 60; i++) brain.directive?.step(0.05, input)
      expect(attached).toBe(true)
      expect(torques.length).toBeGreaterThan(0)
      // Rescuer at +X pulls the top (+Y world) toward +X -> negative Z torque (with ground friction).
      expect(torques.some((t) => t.z < -0.1)).toBe(true)

      // 3. Player rolls upright: rightingTorque stops immediately and TowRescue finishes cleanly.
      const torqueCountBeforeUpright = torques.length
      playerRot = { x: 0, y: 0, z: 0, w: 1 }
      for (let i = 0; i < 40; i++) brain.directive?.step(0.05, input)
      expect(torques.length).toBe(torqueCountBeforeUpright)
      rescue.update(0.6)
      expect(attached).toBe(false)
      expect(rescue.active()).toEqual([])

      // 4. Player capsizes, calls help, then self-rights before the bot ever hooks them:
      // HostRescue stands down on its own instead of chasing an upright player.
      playerRot = { x: 0, y: 0, z: 1, w: 0 }
      botPos.x = 60
      expect(rescue.helpPlayer(1)).toBe(true)
      expect(rescue.active().length).toBe(1)
      playerRot = { x: 0, y: 0, z: 0, w: 1 }
      rescue.update(0.6)
      rescue.update(0.6)
      expect(rescue.active()).toEqual([])
      expect(brain.directive).toBeNull()
    } finally {
      params.set(bungeeAllowed.def.id, savedBungee)
    }
  })
})
