import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { filterChat, MAX_CHAT_LENGTH } from '../../shared/chat'
import { BOT_ID_BASE } from '../../shared/protocol'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle } from '../../src/vehicles'
import type { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { coverFrame, cyberSolarArray, cyberSolarDelay, solarReach } from '../../src/vehicles/cyber/solarTonneau'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import type { TowGear } from '../../src/bots/rescue/TowRescue'
import { BotGear } from '../../src/weapons/BotGear'
import { EVENTS } from '../../src/bots/banter/data/events'
import { VOICES, VOICE_IDS } from '../../src/bots/banter/voices'
import { expand, type Context } from '../../src/bots/banter/grammar'
import { seededRandom } from '../../src/bots/random'
import { Picker } from '../../src/bots/banter/grammar'
import {
  CAMPFIRE_GHOST_STORIES,
  isCampfireNight,
  isGhostStoryRequest,
} from '../../src/bots/play/campfireStories'
import {
  CAMPFIRE_KEEP_OUT,
  CAMPFIRE_RADIUS,
  SolarCampfireDirector,
  campfirePerimeterWaypoint,
  campfireSlotPoints,
  isSolarLeviathan,
} from '../../src/bots/play/SolarCampfire'
import { botsSolarCampfire } from '../../src/bots/params'
import { testWorld } from './pilot/world'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  vi.unstubAllGlobals()
})

describe('Cyber Leviathan solarActive state', () => {
  it('activates only on a stationary dry Cyber Leviathan with solarArray enabled, and drops immediately when driving', () => {
    params.set(cyberSolarArray.def.id, 1)
    params.set(cyberSolarDelay.def.id, 0.25)

    const hStd = harness()
    ;(hStd.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const std = createVehicle(hStd.game, hStd.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.standard) as Cyber

    const hLevi = harness()
    ;(hLevi.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const levi = createVehicle(hLevi.game, hLevi.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.leviathan) as Cyber

    try {
      for (let i = 0; i < 60; i++) {
        std.fixedUpdate(FIXED_DT)
        hStd.world.step()
        std.postPhysics(FIXED_DT)
        std.update(FIXED_DT, 1)

        levi.fixedUpdate(FIXED_DT)
        hLevi.world.step()
        levi.postPhysics(FIXED_DT)
        levi.update(FIXED_DT, 1)
      }

      expect(std.solarActive).toBe(false)
      expect(isSolarLeviathan(std)).toBe(false)
      expect(levi.solarActive).toBe(true)
      expect(isSolarLeviathan(levi)).toBe(true)

      // Applying throttle stows/deactivates solar campfire host state immediately.
      levi.input.y = 1
      levi.update(FIXED_DT, 1)
      expect(levi.solarActive).toBe(false)
      expect(isSolarLeviathan(levi)).toBe(false)
    } finally {
      std.dispose()
      hStd.world.free()
      levi.dispose()
      hLevi.world.free()
    }
  })
})

describe('Solar campfire geometry helpers', () => {
  it('places every circle slot safely outside the deployed Leviathan canopy and avoids hazards', () => {
    const cover = coverFrame(true)
    const span = solarReach(cover)
    const minCanopyClearance = Math.max(span.side, span.aft) + 1.5
    const hazardTerrain = {
      size: 400,
      heightAt: (x: number, z: number) => (x > 9 && x < 16 && z > -4 && z < 4 ? -3 : 0),
      liquidHeightAt: () => -1,
    } as unknown as BotTerrain

    const slots = campfireSlotPoints(0, 0, 0, 0, 5, hazardTerrain)
    expect(slots).toHaveLength(5)
    for (const slot of slots) {
      const dist = Math.hypot(slot.x, slot.z)
      expect(dist).toBeGreaterThanOrEqual(minCanopyClearance)
      expect(dist).toBeGreaterThanOrEqual(CAMPFIRE_RADIUS - 2)
      // Must have shifted away from the liquid pit.
      expect(hazardTerrain.heightAt(slot.x, slot.z)).toBeGreaterThan(-1)
    }

    // Perimeter waypoint bends around the Leviathan instead of cutting through CAMPFIRE_KEEP_OUT.
    const wp = campfirePerimeterWaypoint(-15, 0.2, 0, 0, 12.5, 0.2)
    expect(Math.hypot(wp.x, wp.z)).toBeGreaterThanOrEqual(CAMPFIRE_RADIUS)
  })
})

describe('Solar campfire banter templates', () => {
  const BANNED_WORD = /\b(fire|fires|fired|firing|shot|shots|hit|hits|dead|died|dies|die|death|deaths|deadly|gun|guns|knocked out|kill\w*|weapons?|shoot\w*|blood\w*|hurt\w*|hate\w*|stupid|idiots?|sex\w*|drunk|drugs?|suicide|murder\w*)\b/i
  const BANNED_STEM = /laser|weapon|shoot|kill|eliminat|destroy|destruct|explod|explos/i
  const RETIRED = /Mira Buggy|\bClassic\b|\btag beams?\b|\bBig Red\b|\bPesters?\b|\bBungee\b/i
  const DASHES = /[\u2014\u2013]|--/

  it('expands every campfire template and 3-beat ghost story across every voice cleanly with no banned words or dashes', () => {
    const r = seededRandom(42)
    const keys = [
      'solar.campfire.join',
      'solar.campfire.hook',
      'solar.campfire.chat',
      'solar.campfire.leave',
      'solar.campfire.ghost.react',
      'solar.campfire.ghost.solo',
    ] as const
    const ctx: Context = { me: 'Temolin', role: 'Dust Clerk', player: 'Sam', other: 'Mibiwise', planet: 'volcanic', sea: 'lava' }
    let checked = 0

    const assertCleanLine = (label: string, tpl: string) => {
      const line = expand(tpl, ctx, r)
      checked++
      expect(line.length, `${label}: ${line}`).toBeLessThanOrEqual(MAX_CHAT_LENGTH)
      expect(filterChat(line), `${label}: ${line}`).toBe(line)
      expect(line).not.toMatch(/[{}[\]]/)
      expect(line).not.toMatch(BANNED_WORD)
      expect(line).not.toMatch(BANNED_STEM)
      expect(line).not.toMatch(RETIRED)
      expect(line).not.toMatch(DASHES)
    }

    for (const key of keys) {
      const pool = EVENTS[key]
      expect(pool).toBeDefined()
      for (const voice of ['any', ...VOICE_IDS] as const) {
        const templates = pool[voice] ?? []
        expect(templates.length, `${key}/${voice}`).toBeGreaterThan(0)
        for (const tpl of templates) {
          for (let i = 0; i < 4; i++) assertCleanLine(`${key}/${voice}`, tpl)
        }
      }
    }

    expect(CAMPFIRE_GHOST_STORIES.length).toBeGreaterThanOrEqual(8)
    for (const story of CAMPFIRE_GHOST_STORIES) {
      expect(story.beats).toHaveLength(3)
      for (let b = 0; b < story.beats.length; b++) {
        for (let i = 0; i < 6; i++) assertCleanLine(`${story.id}#${b}`, story.beats[b])
      }
    }
    expect(checked).toBeGreaterThan(300)

    expect(isCampfireNight(21.5)).toBe(true)
    expect(isCampfireNight(2.0)).toBe(true)
    expect(isCampfireNight(12.0)).toBe(false)
    expect(isCampfireNight(Number.NaN)).toBe(false)

    expect(isGhostStoryRequest('tell us a ghost story!')).toBe(true)
    expect(isGhostStoryRequest('Got any spooky stories for tonight?')).toBe(true)
    expect(isGhostStoryRequest('another story please')).toBe(true)
    expect(isGhostStoryRequest('follow me')).toBe(false)
  })
})

describe('Bungee slack charging tether', () => {
  it('hooks at campfire spacing with positive slack, zero pull force, and reverse charge flow', () => {
    params.set('bungee.allowed', true)
    params.set('bungee.vehicles', true)

    const world = createWorld(0)
    const makeVehicle = (x: number, z: number) => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 1, z))
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.2, 0.7, 2.2), body)
      return {
        body,
        object: new THREE.Group(),
        noseLocal: (out: THREE.Vector3) => out.set(0, 0.25, -2.2),
        towHitchLocal: (out: THREE.Vector3) => out.set(0, 0.2, 2.2),
      }
    }
    const bot = makeVehicle(12.5, 0)
    const target = makeVehicle(0, 0)

    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', {})
    const game = { world, scene: new THREE.Scene(), time: 0, input: { state: { fire: false } } } as unknown as ConstructorParameters<typeof BotGear>[0]
    const gear = new BotGear(game, 1000, bot as unknown as MiraBuggy, {
      vehicleOf: (id) => (id === 1000 ? (bot as unknown as MiraBuggy) : id === 1 ? (target as unknown as MiraBuggy) : undefined),
      vehicleIds: () => [1000, 1],
      idOfBody: (h) => (h === target.body.handle ? 1 : h === bot.body.handle ? 1000 : null),
      owns: () => true,
      lagOf: () => 0,
      wrapSize: () => 0,
      now: () => game.time,
      heldElsewhere: () => false,
      responding: () => false,
      sendCord: () => {},
      sendYoink: () => {},
      fireRed: () => {},
      launchPester: () => false,
    })

    try {
      // Step 0: launch hook; Step 1+: hold with slack=true.
      gear.act({ gear: 'bungee', target: target as unknown as MiraBuggy, phase: 'press', aimUp: 0.4 })
      game.time += FIXED_DT
      gear.fixedUpdate(FIXED_DT)
      world.step()

      for (let i = 0; i < 120; i++) {
        gear.act({ gear: 'bungee', target: target as unknown as MiraBuggy, phase: 'hold', aimUp: 0.4, reel: false, slack: true })
        game.time += FIXED_DT
        gear.fixedUpdate(FIXED_DT)
        world.step()
      }

      const cord = gear.bungee.cordOf(1000)
      expect(cord).toEqual({ flying: false, to: 1 })
      // Neither vehicle moved toward the other (zero pull).
      expect(Math.hypot(target.body.translation().x, target.body.translation().z)).toBeLessThan(0.05)
      expect(Math.abs(bot.body.translation().x - 12.5)).toBeLessThan(0.05)
      // Reverse charge flow (-1): beads stream from Leviathan into bot.
      expect(gear.bungee.tension).toBe(0)
      expect((gear.bungee as unknown as { mine?: { flow: number; pull: number } }).mine?.pull).toBe(0)
      expect((gear.bungee as unknown as { mine?: { flow: number } }).mine?.flow).toBe(-1)
    } finally {
      gear.dispose()
      world.free()
    }
  })
})

describe('SolarCampfireDirector integration', () => {
  it('gathers bots into a campfire circle around a deployed Cyber Leviathan, hooks grapples, chats, and releases on stow', () => {
    params.set(cyberSolarArray.def.id, 1)
    params.set(cyberSolarDelay.def.id, 0.2)
    params.set(botsSolarCampfire.def.id, true)

    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const levi = createVehicle(w.game, w.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.leviathan) as Cyber
    levi.id = 'human-1'
    levi.isLocal = true

    const botSpawns = [
      new THREE.Vector3(24, 1.2, -14),
      new THREE.Vector3(-22, 1.2, -16),
      new THREE.Vector3(-18, 1.2, 24),
    ]
    const bots = botSpawns.map((pos, idx) => {
      const id = BOT_ID_BASE + idx
      const vehicle = new MiraBuggy(w.game, w.terrain, pos, idx * 1.4)
      vehicle.id = `bot-${id}`
      const brain = new BotBrain(w.game, w.terrain, vehicle, levi, idx)
      brain.mind = new Mind(vehicle, w.terrain, createPilot(vehicle, w.terrain)!, { seed: `campfire-bot-${idx}` })
      return { id, vehicle, brain }
    })

    const attachedBots = new Set<number>()
    const gearLog: string[] = []
    const spoken: { botId: number; key: string; text: string }[] = []
    const r = seededRandom(99)
    const picker = new Picker(r)

    let now = 0
    let explore = true
    const director = new SolarCampfireDirector(
      {
        now: () => now,
        explore: () => explore,
        hosts: () => [{ id: 1, name: 'Sam', vehicle: levi }],
        bots: () => bots.map((b) => ({ id: b.id, brain: b.brain, vehicle: b.vehicle })),
        terrain: w.terrain,
        gear: (botId): TowGear => ({
          fire: () => {
            gearLog.push(`fire:${botId}`)
            attachedBots.add(botId)
          },
          reel: () => gearLog.push(`reel:${botId}`),
          hold: () => gearLog.push(`hold:${botId}`),
          slack: () => gearLog.push(`slack:${botId}`),
          release: () => {
            if (attachedBots.delete(botId)) gearLog.push(`release:${botId}`)
          },
          attachedTo: (target) => target === levi && attachedBots.has(botId),
          flying: () => false,
        }),
        rescuing: () => false,
        distance: (a, b) => {
          const pa = a.body.translation()
          const pb = b.body.translation()
          return Math.hypot(pa.x - pb.x, pa.z - pb.z)
        },
        sayEvent: (botId, key, ctx) => {
          const voice = VOICE_IDS[(botId - BOT_ID_BASE) % VOICE_IDS.length]
          const pool = EVENTS[key]
          const list = pool?.[voice] ?? pool?.any ?? []
          const text = picker.line(`${key}:${botId}`, list, { ...ctx, me: `Bot${botId}`, role: VOICES[voice].job, planet: 'volcanic', sea: 'lava' }, true)
          if (!text) return false
          spoken.push({ botId, key, text })
          return true
        },
      },
      { seed: 'campfire-test' },
    )

    try {
      // First settle and unfold the Leviathan canopy before stepping director.
      for (let i = 0; i < 60; i++) {
        now += FIXED_DT
        levi.fixedUpdate(FIXED_DT)
        for (const b of bots) {
          b.brain.fixedUpdate(FIXED_DT)
          b.vehicle.fixedUpdate(FIXED_DT)
        }
        w.world.step()
        levi.postPhysics(FIXED_DT)
        levi.update(FIXED_DT, 1)
        for (const b of bots) b.vehicle.postPhysics(FIXED_DT)
      }
      expect(levi.solarActive).toBe(true)

      // Run 26 seconds of physics so bots drive in, park around the circle, attach slack grapples, and chat.
      const totalSteps = Math.round(26 / FIXED_DT)
      for (let i = 0; i < totalSteps; i++) {
        now += FIXED_DT
        if (i % 30 === 0) director.update()
        levi.fixedUpdate(FIXED_DT)
        for (const b of bots) {
          b.brain.fixedUpdate(FIXED_DT)
          b.vehicle.fixedUpdate(FIXED_DT)
        }
        w.world.step()
        levi.postPhysics(FIXED_DT)
        levi.update(FIXED_DT, 1)
        for (const b of bots) b.vehicle.postPhysics(FIXED_DT)
      }
      director.update()

      expect(director.current).not.toBeNull()
      expect(attachedBots.size).toBeGreaterThanOrEqual(2)
      expect(gearLog.some((e) => e.startsWith('slack:'))).toBe(true)
      expect(gearLog.some((e) => e.startsWith('reel:'))).toBe(false)

      // Leviathan stayed parked calmly in place with solar panels still open.
      const leviPos = levi.body.translation()
      expect(Math.hypot(leviPos.x, leviPos.z)).toBeLessThan(0.5)
      expect(levi.solarActive).toBe(true)

      // Bots kept clear of the solar canopy.
      for (const b of bots) {
        const bp = b.vehicle.body.translation()
        expect(Math.hypot(bp.x - leviPos.x, bp.z - leviPos.z)).toBeGreaterThan(CAMPFIRE_KEEP_OUT - 1)
      }

      // Banter progressed through join -> hook -> chat.
      const keys = new Set(spoken.map((s) => s.key))
      expect(keys.has('solar.campfire.join')).toBe(true)
      expect(keys.has('solar.campfire.hook')).toBe(true)
      expect(keys.has('solar.campfire.chat')).toBe(true)

      // Unhooking a single bot removes only that bot without dissolving the rest of the circle.
      const firstId = [...attachedBots][0]
      director.unhooked(1, firstId)
      expect(attachedBots.has(firstId)).toBe(false)
      expect(director.current).not.toBeNull()

      // Driving/stowing the Leviathan drops all remaining grapples cleanly and says leave line.
      levi.input.y = 1
      levi.update(FIXED_DT, 1)
      expect(levi.solarActive).toBe(false)
      director.update()

      expect(director.current).toBeNull()
      expect(attachedBots.size).toBe(0)
      for (const b of bots) expect(b.brain.directive).toBeNull()
      expect(spoken.some((s) => s.key === 'solar.campfire.leave')).toBe(true)
    } finally {
      director.dispose()
      levi.dispose()
      for (const b of bots) {
        b.brain.dispose()
        b.vehicle.dispose()
      }
      w.free()
    }
  }, 30_000)

  it('tells multi-beat space ghost stories with listener reactions, handles chat requests, and aborts cleanly if storyteller unhooks', () => {
    params.set(cyberSolarArray.def.id, 1)
    params.set(cyberSolarDelay.def.id, 0.2)
    params.set(botsSolarCampfire.def.id, true)

    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const levi = createVehicle(w.game, w.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.leviathan) as Cyber
    levi.id = 'human-1'
    levi.isLocal = true

    const botSpawns = [
      new THREE.Vector3(16, 1.2, -10),
      new THREE.Vector3(-15, 1.2, -11),
      new THREE.Vector3(-12, 1.2, 16),
    ]
    const botNames = ['Temolin', 'Mibiwise', 'Welowick']
    const bots = botSpawns.map((pos, idx) => {
      const id = BOT_ID_BASE + idx
      const vehicle = new MiraBuggy(w.game, w.terrain, pos, idx * 1.4)
      vehicle.id = `bot-${id}`
      const brain = new BotBrain(w.game, w.terrain, vehicle, levi, idx)
      brain.mind = new Mind(vehicle, w.terrain, createPilot(vehicle, w.terrain)!, { seed: `ghost-bot-${idx}` })
      return { id, vehicle, brain }
    })

    const attachedBots = new Set<number>()
    const spoken: { botId: number; key: string; text: string }[] = []
    const r = seededRandom(77)
    const picker = new Picker(r)

    let now = 0
    const stepFrame = () => {
      now += FIXED_DT
      levi.fixedUpdate(FIXED_DT)
      for (const b of bots) {
        b.brain.fixedUpdate(FIXED_DT)
        b.vehicle.fixedUpdate(FIXED_DT)
      }
      w.world.step()
      levi.postPhysics(FIXED_DT)
      levi.update(FIXED_DT, 1)
      for (const b of bots) b.vehicle.postPhysics(FIXED_DT)
    }

    const director = new SolarCampfireDirector(
      {
        now: () => now,
        explore: () => true,
        hosts: () => [{ id: 1, name: 'Sam', vehicle: levi }],
        bots: () => bots.map((b) => ({ id: b.id, brain: b.brain, vehicle: b.vehicle })),
        terrain: w.terrain,
        gear: (botId): TowGear => ({
          fire: () => { attachedBots.add(botId) },
          reel: () => {},
          hold: () => {},
          slack: () => {},
          release: () => { attachedBots.delete(botId) },
          attachedTo: (target) => target === levi && attachedBots.has(botId),
          flying: () => false,
        }),
        rescuing: () => false,
        distance: (a, b) => {
          const pa = a.body.translation()
          const pb = b.body.translation()
          return Math.hypot(pa.x - pb.x, pa.z - pb.z)
        },
        hour: () => 21.5,
        botName: (botId) => botNames[botId - BOT_ID_BASE] ?? `Bot${botId}`,
        sayEvent: (botId, key, ctx) => {
          const voice = VOICE_IDS[(botId - BOT_ID_BASE) % VOICE_IDS.length]
          const pool = EVENTS[key]
          const list = pool?.[voice] ?? pool?.any ?? []
          const fullCtx: Context = {
            ...ctx,
            me: botNames[botId - BOT_ID_BASE] ?? `Bot${botId}`,
            role: VOICES[voice].job,
            planet: 'volcanic',
            sea: 'lava',
          }
          const text = picker.line(`${key}:${botId}`, list, fullCtx, true)
          if (!text) return false
          spoken.push({ botId, key, text })
          return true
        },
        sayTemplate: (botId, template, ctx) => {
          const voice = VOICE_IDS[(botId - BOT_ID_BASE) % VOICE_IDS.length]
          const fullCtx: Context = {
            ...ctx,
            me: botNames[botId - BOT_ID_BASE] ?? `Bot${botId}`,
            role: VOICES[voice].job,
            planet: 'volcanic',
            sea: 'lava',
          }
          const text = expand(template, fullCtx, r)
          if (!text) return false
          spoken.push({ botId, key: 'solar.campfire.ghost.beat', text })
          return true
        },
      },
      { seed: 'campfire-ghost-test' },
    )

    try {
      for (let i = 0; i < 60; i++) stepFrame()
      expect(levi.solarActive).toBe(true)

      // Advance up to 60 s until Story #1 completes (3 beats + listener reaction).
      const maxSteps1 = Math.round(60 / FIXED_DT)
      let activeStoryId: string | null = null
      let activeTellerId: number | null = null
      for (let i = 0; i < maxSteps1; i++) {
        stepFrame()
        if (i % 30 === 0) director.update()
        if (!activeStoryId && director.current?.story) {
          activeStoryId = director.current.story.id
          activeTellerId = director.current.story.tellerId
        }
        if ((director.current?.storiesTold ?? 0) >= 1) break
      }

      expect(activeStoryId).not.toBeNull()
      expect(activeTellerId).not.toBeNull()
      expect(director.current?.storiesTold).toBe(1)
      expect(director.current?.story).toBeNull()

      const storyBeats = spoken.filter((s) => s.key === 'solar.campfire.ghost.beat')
      expect(storyBeats).toHaveLength(3)
      expect(storyBeats.every((s) => s.botId === activeTellerId)).toBe(true)

      const react = spoken.find((s) => s.key === 'solar.campfire.ghost.react')
      expect(react).toBeDefined()
      expect(react!.botId).not.toBe(activeTellerId)
      expect(react!.text).toContain(botNames[activeTellerId! - BOT_ID_BASE])

      // Player asks in chat for another ghost story; director selects a different one promptly.
      expect(director.hear(1, 'Tell us a spooky story!')).toBe(true)
      let secondStoryId: string | null = null
      let secondTellerId: number | null = null
      for (let i = 0; i < Math.round(15 / FIXED_DT); i++) {
        stepFrame()
        if (i % 30 === 0) director.update()
        if (director.current?.story) {
          secondStoryId = director.current.story.id
          secondTellerId = director.current.story.tellerId
          break
        }
      }
      expect(secondStoryId).not.toBeNull()
      expect(secondStoryId).not.toBe(activeStoryId)

      // Unhooking the active storyteller mid-story cleanly aborts without trailing beats from that bot.
      const beforeUnhookCount = spoken.length
      director.unhooked(1, secondTellerId!)
      for (let i = 0; i < Math.round(6 / FIXED_DT); i++) {
        stepFrame()
        if (i % 30 === 0) director.update()
      }
      expect(director.current?.story).toBeNull()
      expect(spoken.slice(beforeUnhookCount).some((s) => s.botId === secondTellerId)).toBe(false)
    } finally {
      director.dispose()
      levi.dispose()
      for (const b of bots) {
        b.brain.dispose()
        b.vehicle.dispose()
      }
      w.free()
    }
  }, 45_000)
})
