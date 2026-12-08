/**
 * Hovercraft bots breaching together (issue 455), what must stay true:
 *
 *  - A pod forms only from free hovercraft bots over deep open water with a clear run ahead.
 *  - It goes under, forms up, sprints, breaches as one, and hands every bot back when it is done.
 *  - It gives up, and hands the bots back, the moment the water ahead is shallow or a bot is
 *    wanted elsewhere. It never leaves a bot holding a directive.
 */
import { describe, expect, it } from 'vitest'
import type { InputState } from '../../../src/core/Input'
import type { BrainDirective } from '../../../src/bots/BotBrain'
import {
  HoverPodBreach, POD_BREACH_SPEED, POD_DEPTH, POD_FORM_S, POD_RUN, POD_SLOTS, podCorridorClear, podHeading, podWaterDepth, type PodBot, type PodHooks,
} from '../../../src/bots/play/HoverPodBreach'
import type { DriveGoal, Pilot } from '../../../src/bots/pilot/types'
import type { Vehicle } from '../../../src/vehicles/Vehicle'

const SEA = 10
/** A sea 30 m deep everywhere, unless `bed` says otherwise. */
function scene(count: number, bed: (x: number, z: number) => number = () => 30, kinds: string[] = []) {
  let now = 0
  const goals = new Map<number, DriveGoal>()
  const bots: (PodBot & { pos: { x: number; y: number; z: number }; vel: { x: number; y: number; z: number } })[] = []
  for (let i = 0; i < count; i++) {
    const pos = { x: i * 20, y: SEA, z: 0 }, vel = { x: 0, y: 0, z: 0 }
    const vehicle = {
      kind: kinds[i] ?? 'hovercraft', wingsOpen: false,
      // Facing -z: the identity rotation.
      body: { isValid: () => true, translation: () => pos, linvel: () => vel, rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }) },
    } as unknown as Vehicle
    bots.push({ id: 100 + i, vehicle, pos, vel, brain: { directive: null as BrainDirective | null, raceGoal: undefined, clearTrouble() {}, mind: { reset() {} } } })
  }
  const hooks: PodHooks = {
    now: () => now, explore: () => true, bots: () => bots, rescuing: () => false, enabled: () => true, random: () => 0,
    terrain: { heightAt: (x, z) => SEA - bed(x, z), liquidKindAt: () => 'water', liquidHeightAt: () => SEA },
    pilot: vehicle => ({ profile: {} as Pilot['profile'], reset() {}, drive(goal) { goals.set(bots.find(b => b.vehicle === vehicle)!.id, { ...goal }); return { stuckFor: 0, airborne: false, flipped: false } } }),
  }
  const pod = new HoverPodBreach(hooks)
  const input = {} as InputState
  /** One frame: the coordinator, then each bot's directive as its brain would run it. */
  const frame = (dt = 0.1) => {
    now += dt
    pod.update()
    for (const b of bots) if (b.brain.directive?.kind === 'control' && !b.brain.directive.step(dt, input)) b.brain.directive = null
  }
  return { pod, bots, goals, frame, hooks, advance: (s: number) => { now += s } }
}

describe('where a pod can run', () => {
  const sea = (bed: (x: number, z: number) => number): PodHooks['terrain'] => ({ heightAt: (x, z) => SEA - bed(x, z), liquidKindAt: (x, z) => bed(x, z) > 0 ? 'water' : null, liquidHeightAt: () => SEA })

  it('needs deep water the whole way, centre and wings', () => {
    expect(podWaterDepth(sea(() => 30), 0, 0)).toBe(30)
    expect(podWaterDepth(sea(() => -2), 0, 0)).toBe(-Infinity)
    expect(podCorridorClear(sea(() => 30), 0, 0, 0, -1)).toBe(true)
    expect(podCorridorClear(sea(() => POD_DEPTH - 0.5), 0, 0, 0, -1)).toBe(false)
    // A reef across the run, and a reef under one wing only.
    expect(podCorridorClear(sea((_x, z) => z < -80 && z > -100 ? 3 : 30), 0, 0, 0, -1)).toBe(false)
    expect(podCorridorClear(sea((x) => x > 8 ? 3 : 30), 0, 0, 0, -1)).toBe(false)
    // Land past the end of the run does not matter.
    expect(podCorridorClear(sea((_x, z) => z < -(POD_RUN + 20) ? -5 : 30), 0, 0, 0, -1)).toBe(true)
  })

  it('turns away from a shore to find a run, and finds none in a pond', () => {
    // Shore to the north (-z): the heading asked for is blocked, another is found, and it is clear.
    const shore = sea((_x, z) => z < -40 ? -5 : 30)
    const found = podHeading(shore, 0, 0, 0, -1)!
    expect(found).not.toBeNull()
    expect(podCorridorClear(shore, 0, 0, found.dx, found.dz)).toBe(true)
    expect(Math.hypot(found.dx, found.dz)).toBeCloseTo(1, 9)
    expect(podHeading(sea(() => 30), 0, 0, 0, -1)).toEqual({ dx: expect.closeTo(0, 9), dz: expect.closeTo(-1, 9) })
    expect(podHeading(sea((x, z) => Math.hypot(x, z) < 50 ? 30 : -5), 0, 0, 0, -1)).toBeNull()
  })
})

describe('a pod', () => {
  it('forms from two or three free hovercraft bots near one another, and from nothing less', () => {
    expect(scene(1).pod.tryStart()).toBe(false)
    const three = scene(4)
    expect(three.pod.tryStart()).toBe(true)
    expect(three.pod.members).toHaveLength(3)
    expect(three.pod.phase).toBe('form')
    // Not buggies, not bots in a race, not bots already told to do something.
    expect(scene(3, () => 30, ['buggy', 'buggy', 'hovercraft']).pod.tryStart()).toBe(false)
    const busy = scene(2); busy.bots[0].brain.raceGoal = {}
    expect(busy.pod.tryStart()).toBe(false)
    const far = scene(2); far.bots[1].pos.x = 500
    expect(far.pod.tryStart()).toBe(false)
    // And not in shallow water.
    expect(scene(3, () => 4).pod.tryStart()).toBe(false)
  })

  it('goes under, forms up, sprints, breaches as one, and hands every bot back', () => {
    const s = scene(3)
    expect(s.pod.tryStart()).toBe(true)
    s.frame()
    // Forming: every bot is told to dive, to a place of its own across the line.
    for (const b of s.bots) { expect(s.goals.get(b.id)!.subMode).toBe('dive'); expect(s.goals.get(b.id)!.subDepth).toBeGreaterThan(3) }
    expect(new Set(s.bots.map(b => s.goals.get(b.id)!.x.toFixed(1))).size).toBe(3)
    // They get under and into line.
    for (const [i, b] of s.bots.entries()) { b.vehicle.wingsOpen = true; b.pos.x = POD_SLOTS[i].side; b.pos.y = SEA - 4; b.pos.z = -20 + POD_SLOTS[i].ahead }
    s.frame()
    expect(s.pod.phase).toBe('sprint')
    for (const b of s.bots) expect(s.goals.get(b.id)!.speed).toBeGreaterThanOrEqual(POD_BREACH_SPEED)
    // Not fast enough yet: no breach.
    for (const b of s.bots) b.vel.z = -12
    s.frame()
    expect(s.pod.phase).toBe('sprint')
    for (const b of s.bots) b.vel.z = -(POD_BREACH_SPEED + 1)
    s.frame()
    // All of them, in the same frame.
    expect(s.pod.phase).toBe('breach')
    s.frame()
    for (const b of s.bots) expect(s.goals.get(b.id)!.subMode).toBe('breach')
    // Out of the water.
    for (const b of s.bots) b.pos.y = SEA + 3
    s.frame()
    expect(s.pod.phase).toBe('arc')
    s.frame()
    for (const b of s.bots) expect(s.goals.get(b.id)!.subMode).toBe('dive')
    // And back in.
    for (const b of s.bots) b.pos.y = SEA - 2
    s.frame(); s.frame()
    expect(s.pod.phase).toBeNull()
    expect(s.pod.completed).toBe(1)
    for (const b of s.bots) expect(b.brain.directive).toBeNull()
  })

  it('gives up and hands the bots back when the water ahead turns shallow', () => {
    let reef = false
    const s = scene(2, (_x, z) => reef && z < -30 ? 3 : 30)
    expect(s.pod.tryStart()).toBe(true)
    s.frame()
    expect(s.pod.phase).toBe('form')
    reef = true
    s.frame(); s.frame()
    expect(s.pod.phase).toBeNull()
    expect(s.pod.completed).toBe(0)
    for (const b of s.bots) expect(b.brain.directive).toBeNull()
  })

  it('gives up when a bot is wanted elsewhere, or cannot get under in time', () => {
    const taken = scene(3)
    taken.pod.tryStart(); taken.frame()
    taken.bots[1].brain.directive = { kind: 'stay', until: 99 }
    taken.frame(); taken.frame()
    expect(taken.pod.phase).toBeNull()
    expect(taken.bots[0].brain.directive).toBeNull(); expect(taken.bots[2].brain.directive).toBeNull()
    // The other bot keeps what it was given.
    expect(taken.bots[1].brain.directive).toEqual({ kind: 'stay', until: 99 })

    const slow = scene(2)
    slow.pod.tryStart(); slow.frame()
    slow.advance(POD_FORM_S + 1)
    slow.frame(); slow.frame()
    expect(slow.pod.phase).toBeNull()
    for (const b of slow.bots) expect(b.brain.directive).toBeNull()
  })

  it('stops at once when it is switched off, and rests before another', () => {
    const s = scene(3)
    s.pod.tryStart(); s.frame()
    s.hooks.enabled = () => false
    s.frame(); s.frame()
    for (const b of s.bots) expect(b.brain.directive).toBeNull()
    s.hooks.enabled = () => true
    // Straight after one, the coordinator's own look does not start another.
    s.frame()
    expect(s.pod.phase).toBeNull()
  })
})
