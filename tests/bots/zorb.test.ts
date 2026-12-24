import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { BOT_ID_BASE, decodeState, encodeState } from '../../shared/protocol'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { BotBrain } from '../../src/bots/BotBrain'
import { createPilot } from '../../src/bots/pilot'
import { Mind } from '../../src/bots/mind/Mind'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

describe('Playful bot Zorb mode', () => {
  it('activates Zorb on sloped terrain for playful bots, steers via zorbView, stays un-rescued, and cleans up', () => {
    // A 30-degree slope hillside so normal.y (~0.866) < 0.94 triggers playful Zorb checks.
    const w = testWorld((_x, z) => Math.max(0, -z * 0.58), 1000, 8)
    const player = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 1, 25))

    let activated = false
    let zorbSteps = 0
    let wireSawZorb = false
    let clearedOnExit = false

    // Seed with high mischief & playfulness to guarantee a playful bot trigger across checks.
    const buggy = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 12, -20))
    const brain = new BotBrain(w.game, w.terrain, buggy, player, 0)
    brain.mind = new Mind(buggy, w.terrain, createPilot(buggy, w.terrain)!, {
      seed: 'playful-zorb-slope',
      personality: { archetype: 'trickster', boldness: 0.8, curiosity: 0.7, patience: 0.3, sociability: 0.5, mischief: 0.9 },
    })

    params.set('bots.playfulZorb', true)
    params.set('bots.freeSpirit', 1)
    params.set('bots.playfulness', 1)

    try {
      let exitedAfterOn = false
      const maxSteps = Math.round(28 / FIXED_DT)
      for (let i = 0; i < maxSteps; i++) {
        brain.fixedUpdate(FIXED_DT)
        if (buggy.input.zorb) {
          activated = true
          zorbSteps++
          expect(buggy.zorbView).not.toBeNull()
          // Verify network protocol wire flag preserves bot input.zorb across clients.
          if (!wireSawZorb) {
            const t = buggy.body.translation(), q = buggy.body.rotation(), v = buggy.body.linvel(), av = buggy.body.angvel()
            const decoded = decodeState(encodeState({
              id: BOT_ID_BASE,
              t: brain.clock,
              p: [t.x, t.y, t.z],
              q: [q.x, q.y, q.z, q.w],
              v: [v.x, v.y, v.z],
              w: [av.x, av.y, av.z],
              input: buggy.input,
              bot: true,
            }))!
            expect(decoded.input.zorb).toBe(true)
            wireSawZorb = true
          }
        } else if (activated) {
          exitedAfterOn = true
          clearedOnExit = buggy.zorbView === null
        }

        buggy.fixedUpdate(FIXED_DT)
        w.world.step()
        buggy.postPhysics(FIXED_DT)

        // Never count rolled ball orientations as flipped or trigger pad rescue during Zorb.
        if (buggy.zorbed) expect(brain.trouble.flipped).toBe(0)
        expect(brain.rescues).toBe(0)
        if (exitedAfterOn && !buggy.zorbed) break
      }

      expect(activated).toBe(true)
      expect(zorbSteps).toBeGreaterThan(20)
      expect(wireSawZorb).toBe(true)
      expect(clearedOnExit).toBe(true)
    } finally {
      brain.dispose()
      buggy.dispose()
      player.dispose()
      w.free()
    }
  }, 30_000)

  it('never triggers playful Zorb on water approach for wheeled bots, while hovercrafts still do and respect bots.playfulZorb', () => {
    const w = testWorld(() => 0, 800, 8, (_x, z) => (z < 0 ? 1 : -10))
    const player = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 1, 40))
    const buggy = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 1, 8))
    const buggyBrain = new BotBrain(w.game, w.terrain, buggy, player, 1)
    buggyBrain.mind = new Mind(buggy, w.terrain, createPilot(buggy, w.terrain)!, {
      seed: 'playful-zorb-water-buggy',
      personality: { archetype: 'trickster', boldness: 0.7, curiosity: 0.7, patience: 0.3, sociability: 0.5, mischief: 0.9 },
    })
    const hover = new Hovercraft(w.game, w.terrain, new THREE.Vector3(20, 1, 8))
    const hoverBrain = new BotBrain(w.game, w.terrain, hover, player, 2)
    hoverBrain.mind = new Mind(hover, w.terrain, createPilot(hover, w.terrain)!, {
      seed: 'playful-zorb-water-hover',
      personality: { archetype: 'trickster', boldness: 0.7, curiosity: 0.7, patience: 0.3, sociability: 0.5, mischief: 0.9 },
    })
    params.set('bots.freeSpirit', 1)
    params.set('bots.playfulness', 1)

    let buggyZorbed = false
    let hoverZorbed = false
    try {
      for (let i = 0; i < Math.round(8 / FIXED_DT); i++) {
        buggyBrain.fixedUpdate(FIXED_DT)
        hoverBrain.fixedUpdate(FIXED_DT)
        if (buggy.input.zorb) buggyZorbed = true
        if (hover.input.zorb) hoverZorbed = true
        buggy.fixedUpdate(FIXED_DT)
        hover.fixedUpdate(FIXED_DT)
        w.world.step()
        buggy.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)
        if (hoverZorbed && i > Math.round(4 / FIXED_DT)) break
      }
      expect(buggyZorbed).toBe(false)
      expect(hoverZorbed).toBe(true)

      params.set('bots.playfulZorb', false)
      hoverBrain.fixedUpdate(FIXED_DT)
      expect(hover.input.zorb).toBe(false)
      expect(hover.zorbView).toBeNull()
    } finally {
      buggyBrain.dispose()
      hoverBrain.dispose()
      buggy.dispose()
      hover.dispose()
      player.dispose()
      w.free()
    }
  })
})
