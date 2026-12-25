import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyInput } from '../../src/core/Input'
import { steeringError, type BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Daydream } from '../../src/bots/Daydream'
import { daydreamLabel, daydreamSecondsAt } from '../../src/bots/daydreamControl'
import { DuckFollower } from '../../src/bots/duck'
import { Mind } from '../../src/bots/mind/Mind'
import { createNavigator } from '../../src/bots/nav/grid'
import { GROUND_PROFILE } from '../../src/bots/pilot/ground'
import type { DriveGoal, Pilot } from '../../src/bots/pilot/types'
import { WildlifeWatchDirector } from '../../src/bots/play/WildlifeWatch'
import { TowRescue, type TowGear } from '../../src/bots/rescue/TowRescue'
import { difficultyScale, skill } from '../../src/bots/skills'
import { aimDirection, interceptPoint, pincerOffset } from '../../src/bots/tactics'
import { BanterDirector, type BanterBot, type BanterPlayer, type BanterWorld } from '../../src/bots/banter/Director'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { clearWildlifeSources, registerWildlifeSource } from '../../src/world/wildlifeRegistry'

function fakeTerrain(wrapSize?: number): BotTerrain {
  return {
    size: wrapSize ?? 2048,
    wrapSize,
    heightAt: () => 10,
    normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new THREE.Vector3(0, 12, 0), heading: 0 }),
    dispose: () => {},
  }
}

function fakeVehicle(id: string, pos: { x: number; y: number; z: number }, kind: Vehicle['kind'] = 'buggy'): Vehicle {
  const translation = { ...pos }
  const linvel = { x: 0, y: 0, z: 0 }
  const rotation = { x: 0, y: 0, z: 0, w: 1 }
  const body = {
    isValid: () => true,
    translation: () => translation,
    linvel: () => linvel,
    rotation: () => rotation,
    angvel: () => ({ x: 0, y: 0, z: 0 }),
    mass: () => 500,
    applyTorqueImpulse: vi.fn(),
  }
  return {
    id,
    name: id,
    kind,
    isLocal: false,
    botDriven: true,
    detached: false,
    zorbed: false,
    teleportSeq: 0,
    body,
    state: {
      translation: () => translation,
      linvel: () => linvel,
      rotation: () => rotation,
      angvel: () => ({ x: 0, y: 0, z: 0 }),
    },
    input: emptyInput(),
    object: { userData: {} },
    teleport: vi.fn(),
  } as unknown as Vehicle
}

function fakePilot(): Pilot & { lastGoal: DriveGoal | null } {
  const pilot = {
    profile: GROUND_PROFILE,
    lastGoal: null as DriveGoal | null,
    drive(goal: DriveGoal, input: ReturnType<typeof emptyInput>) {
      pilot.lastGoal = { ...goal }
      input.y = 0.6
      input.x = 0.25
      return { stuckFor: 0, airborne: false, flipped: false }
    },
    reset: vi.fn(),
  }
  return pilot
}

describe('bots brain, nav, rescue, banter, and Daydream audit', () => {
  afterEach(() => {
    clearWildlifeSources()
  })

  it('Mind.flee runs away across the +/-1024 m wrap seam instead of toward the threat or cancelling', () => {
    const terrain = fakeTerrain(2048)
    const bot = fakeVehicle('bot-1', { x: 1020, y: 10, z: 0 })
    // Threat is 10 m east across the wrap seam (at x = -1018, nearest image to +1020 is +1030).
    const threat = fakeVehicle('threat', { x: -1018, y: 10, z: 0 })
    const pilot = fakePilot()
    const mind = new Mind(bot, terrain, pilot, { seed: 'flee-wrap' })

    mind.flee(threat, 10)
    const input = emptyInput()
    mind.step(0.05, input)

    expect(mind.activity.kind).toBe('flee')
    expect(mind.activity.until).toBeGreaterThan(0)
    expect(mind.activity.destination).not.toBeNull()
    // Threat is to the east (+X across the seam), so bot must flee west (destination.x < 1020).
    expect(mind.activity.destination!.x).toBeLessThan(1000)
  })

  it('Mind.step ignores non-finite bot positions without poisoning internal state', () => {
    const terrain = fakeTerrain(2048)
    const bot = fakeVehicle('bot-nan', { x: 10, y: 10, z: 20 })
    const pilot = fakePilot()
    const mind = new Mind(bot, terrain, pilot, { seed: 'nan-pose' })
    const input = emptyInput()

    mind.step(0.05, input, { x: Number.NaN, y: 10, z: 20 })
    mind.step(0.05, input, { x: 10, y: 10, z: 20 })
    expect(pilot.lastGoal).not.toBeNull()
    expect(Number.isFinite(pilot.lastGoal!.x)).toBe(true)
    expect(Number.isFinite(pilot.lastGoal!.z)).toBe(true)
  })

  it('GridNavigator.route returns null immediately on non-finite endpoints without A* flood', () => {
    const terrain = fakeTerrain(256)
    const nav = createNavigator(terrain)
    try {
      expect(nav.route({ x: 0, z: 0 }, { x: Number.NaN, z: 0 }, GROUND_PROFILE)).toBeNull()
      expect(nav.lastQuery.expansions).toBe(0)
      expect(nav.route({ x: Number.NaN, z: 0 }, { x: 20, z: 20 }, GROUND_PROFILE)).toBeNull()
      expect(nav.route({ x: 0, z: 0 }, { x: Number.POSITIVE_INFINITY, z: 0 }, { ...GROUND_PROFILE, flies: true })).toBeNull()
    } finally {
      nav.dispose()
    }
  })

  it('Daydream preserves human touch external input when engaged and released before stepping', () => {
    const terrain = fakeTerrain(2048)
    const player = fakeVehicle('player', { x: 0, y: 10, z: 0 })
    player.isLocal = true
    player.botDriven = false
    const pilot = fakePilot()
    const external = emptyInput()
    const state = emptyInput()
    const game = {
      tick: 1,
      input: { suspended: false, typing: false, state, external },
    }
    const daydream = new Daydream(game as never, terrain, player, { pilot })
    try {
      // First engagement steps once and writes auto.y = 0.6.
      expect(daydream.engageNow()).toBe(true)
      daydream.fixedUpdate(0.02)
      expect(external.y).toBe(0.6)
      // Release zeroes Daydream's own output cleanly.
      daydream.noteActivity()
      expect(external.y).toBe(0)
      expect(state.y).toBe(0)

      // Human holds touch stick at 0.6, then Daydream engages and is immediately cancelled before fixedUpdate.
      external.y = 0.6
      expect(daydream.engageNow()).toBe(true)
      daydream.noteActivity()
      expect(external.y).toBe(0.6)
      expect(player.teleport).not.toHaveBeenCalled()
    } finally {
      daydream.dispose()
    }
  })

  it('daydreamControl guards non-finite slider positions and labels', () => {
    expect(daydreamSecondsAt(Number.NaN)).toBe(0)
    expect(daydreamSecondsAt(Number.POSITIVE_INFINITY)).toBe(0)
    expect(daydreamLabel(Number.NaN)).toBe('off')
    expect(daydreamLabel(Number.POSITIVE_INFINITY)).toBe('off')
  })

  it('WildlifeWatchDirector.release never clobbers another system control directive (e.g. HostRescue)', () => {
    const terrain = fakeTerrain(2048)
    const botV = fakeVehicle('bot-watch', { x: 0, y: 10, z: 0 })
    const brain = {
      remote: false,
      directive: null,
      raceGoal: null,
      match: null,
      creatureGoal: null,
      holdRecovery: false,
      trouble: { stuck: 0, flipped: 0, bog: 0 },
    } as unknown as BotBrain

    registerWildlifeSource((visit) => {
      visit(10, 10, 0, 1.0, 5.0, 'deer-1', 'deer', true, 0)
    })

    let now = 100
    let rescuing = false
    const watch = new WildlifeWatchDirector({
      now: () => now,
      explore: () => true,
      bots: () => [{ id: 100, brain, vehicle: botV }],
      terrain,
      rescuing: () => rescuing,
      say: () => true,
    }, 'test-watch')

    watch.update()
    expect(watch.watchingBotId).toBe(100)
    expect(brain.directive?.kind).toBe('control')

    // HostRescue supersedes the bot's directive with its own control directive.
    const rescueDirective = { kind: 'control' as const, step: () => true }
    brain.directive = rescueDirective
    rescuing = true
    now += 1
    watch.update()

    expect(watch.watchingBotId).toBeNull()
    expect(brain.directive).toBe(rescueDirective)
  })

  it('BanterDirector uses toroidal wrap distances for rescue news and nearest-bot selection', () => {
    const botNearSeam: BanterBot = {
      id: 100, name: 'Temolin', role: 'Dust Clerk',
      x: -1018, y: 10, z: 0, speed: 0,
      activity: 'explore', caption: 'exploring',
      stuckFor: 0, flippedFor: 0, bogFor: 0, airFor: 0, resets: 0, nearLava: false, sight: null,
    }
    const botMidMap: BanterBot = {
      id: 101, name: 'Vesper', role: 'Scout',
      x: 100, y: 10, z: 0, speed: 0,
      activity: 'explore', caption: 'exploring',
      stuckFor: 0, flippedFor: 0, bogFor: 0, airFor: 0, resets: 0, nearLava: false, sight: null,
    }
    const player: BanterPlayer = {
      id: 1, name: 'Alex', x: 1020, y: 10, z: 0, speed: 0,
      airFor: 0, idleFor: 0, kind: 'buggy', flippedFor: 0, stuckFor: 0,
    }
    let now = 0
    const world: BanterWorld = {
      wrapSize: 2048,
      now: () => now,
      bots: () => [botNearSeam, botMidMap],
      players: () => [player],
      hour: () => 12,
      planet: () => 'alpine',
      sea: () => 'water',
      cloudy: () => false,
      feature: () => null,
    }
    const said: { bot: number; text: string }[] = []
    const director = new BanterDirector(world, {
      say: (bot, text) => said.push({ bot, text }),
      direct: () => true,
      allows: () => true,
    }, { seed: 'wrap-banter' })

    // Initial roster sync at t = 0 produces no arrival chatter.
    director.tick()
    expect(said).toHaveLength(0)

    // Player at +1020 asks "who are you"; Temolin at -1018 is 10 m away across the seam (vs Vesper at +100, 920 m away).
    now = 10
    director.hear(1, 'who are you')
    now = 15
    director.tick()

    expect(said.length).toBeGreaterThan(0)
    expect(said[0].bot).toBe(100)
  })

  it('TowRescue aborts cleanly when vehicle pose becomes non-finite', () => {
    const terrain = fakeTerrain(2048)
    const rescuer = fakeVehicle('r', { x: 0, y: 10, z: 0 })
    const stuck = fakeVehicle('s', { x: 12, y: 10, z: 0 })
    const pilot = fakePilot()
    const gear: TowGear = {
      fire: vi.fn(),
      reel: vi.fn(),
      hold: vi.fn(),
      release: vi.fn(),
      attachedTo: () => false,
      flying: () => false,
    }
    const tow = new TowRescue(rescuer, stuck, terrain, gear, pilot, { kind: 'wedged', pull: { x: -1, z: 0 } })
    const pos = stuck.body.translation() as { x: number; y: number; z: number }
    pos.x = Number.NaN
    const phase = tow.step(0.02, emptyInput())
    expect(phase).toBe('failed')
    expect(gear.release).toHaveBeenCalledWith(stuck)
  })

  it('tactics, skills, steeringError, and DuckFollower stay finite on non-finite inputs', () => {
    expect(steeringError({ x: Number.NaN, z: -1 }, { x: 1, z: 0 })).toBe(0)
    expect(difficultyScale(Number.NaN)).toBe(1)
    expect(skill(Number.NaN, 'unit', Number.NaN)).toBe(0)
    const ip = interceptPoint({ x: 0, z: 0 }, Number.NaN, { x: 10, z: 20 }, { x: 5, z: 0 }, Number.NaN)
    expect(ip).toEqual({ x: 10, z: 20 })
    expect(pincerOffset(0, 2, Number.NaN)).toBe(0)
    const aim = aimDirection({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -10 }, { x: 0, y: 0, z: 0 }, 50, Number.NaN, () => 0.5)
    expect(aim.every(Number.isFinite)).toBe(true)

    const bot = fakeVehicle('duck', { x: 0, y: 10, z: 0 })
    const leader = fakeVehicle('leader', { x: 0, y: 10, z: -10 })
    const duck = new DuckFollower(bot, 0)
    duck.follow(leader)
    const res = duck.step(0.02, { x: Number.NaN, z: 0 }, { x: 0, z: -10 }, 0.5, () => true)
    expect(Number.isFinite(res.x)).toBe(true)
    expect(Number.isFinite(res.z)).toBe(true)
    expect(res.limit).toBe(0)
  })
})
