import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { BOT_ID_BASE } from '../../shared/protocol'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Jet } from '../../src/vehicles/Jet'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain } from '../../src/bots/BotBrain'
import { createPilot } from '../../src/bots/pilot'
import { Mind } from '../../src/bots/mind/Mind'
import { GrappleRideDirector, RIDE_BANTER_COOLDOWN_S } from '../../src/bots/play/GrappleRide'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function setupHarness(kind: 'hovercraft' | 'jet' | 'buggy') {
  const w = testWorld(() => 0, 1200, 8)
  const player = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 1, 15))
  const startY = kind === 'jet' ? 2 : 1.2
  const botVehicle =
    kind === 'jet'
      ? new Jet(w.game, w.terrain, new THREE.Vector3(0, startY, 0), 0)
      : kind === 'hovercraft'
        ? new Hovercraft(w.game, w.terrain, new THREE.Vector3(0, startY, 0), 0)
        : new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, startY, 0))
  const botId = BOT_ID_BASE
  const brain = new BotBrain(w.game, w.terrain, botVehicle, player, 0)
  brain.mind = new Mind(botVehicle, w.terrain, createPilot(botVehicle, w.terrain)!, { seed: `ride:${kind}` })

  let now = 0
  let cord: { flying: boolean; to: number | null } | null = null
  let rescuing = false
  let racing = false
  const events: { botId: number; key: string; ctx: Record<string, string> }[] = []

  const director = new GrappleRideDirector({
    now: () => now,
    racing: () => racing,
    people: () => [{ id: 1, name: 'Nova' }],
    playerCord: () => cord,
    bot: (id) => (id === botId ? { id: botId, brain, vehicle: botVehicle } : null),
    terrain: w.terrain,
    rescuing: () => rescuing,
    sayEvent: (id, key, ctx) => {
      events.push({ botId: id, key, ctx })
      return true
    },
  })

  const stepFor = (seconds: number) => {
    const steps = Math.round(seconds / FIXED_DT)
    for (let i = 0; i < steps; i++) {
      now += FIXED_DT
      if (i % 30 === 0) director.update()
      brain.fixedUpdate(FIXED_DT)
      botVehicle.fixedUpdate(FIXED_DT)
      w.world.step()
      botVehicle.postPhysics(FIXED_DT)
    }
    director.update()
  }

  return {
    director,
    brain,
    botVehicle,
    botId,
    events,
    setCord: (next: { flying: boolean; to: number | null } | null) => { cord = next },
    setRescuing: (next: boolean) => { rescuing = next },
    setRacing: (next: boolean) => { racing = next },
    advanceClock: (dt: number) => { now += dt },
    stepFor,
    dispose: () => {
      director.dispose()
      botVehicle.dispose()
      player.dispose()
      w.free()
    },
  }
}

describe('GrappleRideDirector', () => {
  it('hooks a bot hovercraft into a rate-limited wild carving ride and clears on unhook', () => {
    const r = setupHarness('hovercraft')
    try {
      r.setCord({ flying: false, to: r.botId })
      r.director.update()
      expect(r.director.active()).toEqual([{ botId: r.botId, playerId: 1 }])
      expect(r.brain.directive?.kind).toBe('control')
      expect(r.events).toHaveLength(1)
      expect(r.events[0]).toEqual({ botId: r.botId, key: 'grapple.ride.hovercraft', ctx: { player: 'Nova' } })

      const startPos = r.botVehicle.body.translation()
      r.stepFor(3.5)
      const moved = r.botVehicle.body.translation()
      const speed = Math.hypot(r.botVehicle.body.linvel().x, r.botVehicle.body.linvel().z)
      expect(Math.hypot(moved.x - startPos.x, moved.z - startPos.z)).toBeGreaterThan(8)
      expect(speed).toBeGreaterThan(6)

      // Rapid unhook + re-hook respects per-bot banter cooldown.
      r.setCord(null)
      r.director.update()
      expect(r.director.active()).toEqual([])
      expect(r.brain.directive).toBeNull()

      r.setCord({ flying: false, to: r.botId })
      r.director.update()
      expect(r.director.active()).toHaveLength(1)
      expect(r.events).toHaveLength(1)

      // Past cooldown, a new hook speaks again.
      r.setCord(null)
      r.director.update()
      r.advanceClock(RIDE_BANTER_COOLDOWN_S + 1)
      r.setCord({ flying: false, to: r.botId })
      r.director.update()
      expect(r.events).toHaveLength(2)
    } finally {
      r.dispose()
    }
  })

  it('launches a grappled bot jet into an energetic climb and announces jet line', () => {
    const r = setupHarness('jet')
    try {
      r.setCord({ flying: false, to: r.botId })
      r.director.update()
      expect(r.events).toHaveLength(1)
      expect(r.events[0].key).toBe('grapple.ride.jet')
      expect(r.brain.directive?.kind).toBe('control')

      r.stepFor(2.5)
      const pos = r.botVehicle.body.translation()
      expect(pos.y).toBeGreaterThan(8)

      r.setCord(null)
      r.director.update()
      expect(r.brain.directive).toBeNull()
    } finally {
      r.dispose()
    }
  })

  it('ignores buggies, disabled bots.grappleRide, races, and active rescues', () => {
    const buggy = setupHarness('buggy')
    try {
      buggy.setCord({ flying: false, to: buggy.botId })
      buggy.director.update()
      expect(buggy.director.active()).toEqual([])
      expect(buggy.events).toEqual([])
    } finally {
      buggy.dispose()
    }

    const hover = setupHarness('hovercraft')
    try {
      params.set('bots.grappleRide', false)
      hover.setCord({ flying: false, to: hover.botId })
      hover.director.update()
      expect(hover.director.active()).toEqual([])

      params.set('bots.grappleRide', true)
      hover.setRescuing(true)
      hover.director.update()
      expect(hover.director.active()).toEqual([])

      hover.setRescuing(false)
      hover.setRacing(true)
      hover.director.update()
      expect(hover.director.active()).toEqual([])

      hover.setRacing(false)
      hover.director.update()
      expect(hover.director.active()).toHaveLength(1)

      params.set('bots.grappleRide', false)
      hover.director.update()
      expect(hover.director.active()).toEqual([])
      expect(hover.brain.directive).toBeNull()
    } finally {
      hover.dispose()
    }
  })
})
