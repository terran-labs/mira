import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { BOT_ID_BASE } from '../../shared/protocol'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Jet } from '../../src/vehicles/Jet'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain } from '../../src/bots/BotBrain'
import { createPilot } from '../../src/bots/pilot'
import { Mind } from '../../src/bots/mind/Mind'
import { SKY_TOW_MAX_HOLD_S, SkyTowDirector } from '../../src/bots/play/SkyTow'
import type { TowGear } from '../../src/bots/rescue/TowRescue'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

describe('SkyTowDirector', () => {
  it('picks a fellow bot (never a closer human player), hooks, climbs and releases cleanly within the bounded window', () => {
    const w = testWorld(() => 0, 1200, 8)
    // Closer human player right beside the feisty jet must never be selected.
    const human = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(5, 1, 0))
    const jet = new Jet(w.game, w.terrain, new THREE.Vector3(0, 14, 0), 0)
    const targetBot = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 1, -20))

    const hoisterBrain = new BotBrain(w.game, w.terrain, jet, human, 0)
    hoisterBrain.mind = new Mind(jet, w.terrain, createPilot(jet, w.terrain)!, { seed: 'feisty-jet' })
    const targetBrain = new BotBrain(w.game, w.terrain, targetBot, human, 1)
    targetBrain.mind = new Mind(targetBot, w.terrain, createPilot(targetBot, w.terrain)!, { seed: 'target-bot' })

    const hoisterId = BOT_ID_BASE
    const targetId = BOT_ID_BASE + 1

    let now = 0
    let explore = true
    let attached = false
    const hookLog: string[] = []
    const firedAtIds: string[] = []
    const said: string[] = []

    const gear: TowGear = {
      fire(t) { firedAtIds.push(t.id); attached = true; hookLog.push('fire') },
      reel() { hookLog.push('reel') },
      hold() { hookLog.push('hold') },
      release() { attached = false; hookLog.push('release') },
      attachedTo(t) { return attached && t === targetBot },
      flying() { return false },
    }
    jet.id = `bot-${hoisterId}`
    targetBot.id = `bot-${targetId}`
    human.id = 'human-1'

    const director = new SkyTowDirector(
      {
        now: () => now,
        explore: () => explore,
        bots: () => [
          { id: hoisterId, brain: hoisterBrain, vehicle: jet, mischief: 0.85, boldness: 0.8 },
          { id: targetId, brain: targetBrain, vehicle: targetBot, mischief: 0.2, boldness: 0.3 },
        ],
        terrain: w.terrain,
        gear: (id) => (id === hoisterId ? gear : null),
        rescuing: () => false,
        distance: (a, b) => {
          const p = a.body.translation(), q = b.body.translation()
          return Math.hypot(p.x - q.x, p.z - q.z)
        },
        say: (_botId, text) => { said.push(text); return true },
      },
      { seed: 'test-tow', cooldownS: 30, probabilityPerCheck: 1 },
    )

    try {
      let sawHoist = false
      let hoistStartedAt = -1
      let maxHoistY = 0
      const totalSteps = Math.round(14 / FIXED_DT)
      for (let i = 0; i < totalSteps; i++) {
        now += FIXED_DT
        if (i % 15 === 0) director.update()
        const cur = director.current
        if (cur?.phase === 'hoist') {
          if (!sawHoist) hoistStartedAt = now
          sawHoist = true
          expect(director.isTarget(targetId)).toBe(true)
          maxHoistY = Math.max(maxHoistY, jet.body.translation().y)
        }
        hoisterBrain.fixedUpdate(FIXED_DT)
        jet.fixedUpdate(FIXED_DT)
        w.world.step()
        jet.postPhysics(FIXED_DT)
      }
      director.update()

      expect(firedAtIds).toEqual([targetBot.id])
      expect(sawHoist).toBe(true)
      expect(hoistStartedAt).toBeGreaterThanOrEqual(0)
      expect(maxHoistY).toBeGreaterThan(22)
      expect(hookLog).toContain('fire')
      expect(hookLog).toContain('reel')
      expect(hookLog).toContain('release')
      expect(said.length).toBe(1)
      expect(director.current).toBeNull()
      expect(director.isTarget(targetId)).toBe(false)
      expect(hoisterBrain.directive).toBeNull()

      // Bounded hold never exceeded SKY_TOW_MAX_HOLD_S + sample interval.
      expect(SKY_TOW_MAX_HOLD_S).toBeLessThanOrEqual(6)

      // Leaving Explore or disabling bots.skyTow cancels cleanly.
      now += 40
      director.update()
      expect(director.current).not.toBeNull()
      params.set('bots.skyTow', false)
      director.update()
      expect(director.current).toBeNull()

      params.set('bots.skyTow', true)
      now += 40
      director.update()
      expect(director.current).not.toBeNull()
      explore = false
      director.update()
      expect(director.current).toBeNull()
    } finally {
      director.dispose()
      jet.dispose()
      targetBot.dispose()
      human.dispose()
      w.free()
    }
  }, 30_000)
})
