/**
 * The Jet in water and lava under the float rule (issue 632, `jet.liquidFloat`, on in beta).
 *
 * The owner, 12 December 2026, on beta v26.12.1203: "I just intentionally crashed the jet into a
 * lake and it's still driving around under here ... In hover mode it's just completely stuck
 * sitting there not able to move". Bugs these catch: thrust that moves the Jet under a liquid; a
 * Jet that stays under instead of floating up; no attitude control to fight the tumble; a Jet
 * that cannot fly off once it is back at the surface. How deep it goes and how fast it rises
 * are tuning, reported on the issue, not pinned here.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { jetLiquidDepth, jetLiquidFloat, jetLiquidTumble, jetLiquidWobble } from '../../shared/jetLiquidParams'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Jet } from '../../src/vehicles/Jet'
import { lavaSinkDepth } from '../../src/vehicles/lava'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const SURFACE = 60
type Keys = Partial<{ x: number; y: number; z: number; w: number }>

/** A Jet in a deep pool, driven through the game's input state as a local player drives it. */
function rig(liquid: 'water' | 'lava', wings: boolean) {
  params.set(jetLiquidFloat.def.id, 1)
  const h = harness()
  h.terrain.liquidKindAt = () => liquid
  h.terrain.liquidHeightAt = () => SURFACE
  const jet = new Jet(h.game, h.terrain, new Vector3(0, SURFACE + 3, 0))
  const state = (h.game as unknown as { input: { state: { x: number; y: number; z: number; w: number; special: boolean } } }).input.state
  state.special = wings
  h.step(jet, 2)
  return {
    jet,
    /** Place it this deep, at rest and level, then step with these keys held. */
    sink(depth: number) {
      jet.body.setTranslation({ x: 0, y: SURFACE - depth, z: 0 }, true)
      jet.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      jet.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      jet.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true)
    },
    step(keys: Keys, n = 1) {
      for (let i = 0; i < n; i++) { Object.assign(state, { x: 0, y: 0, z: 0, w: 0 }, keys); h.step(jet) }
    },
    dispose() { jet.dispose(); h.world.free() },
  }
}

const CASES = [['water', false], ['water', true], ['lava', false], ['lava', true]] as const
const label = (liquid: string, wings: boolean) => `${liquid}, ${wings ? 'wings' : 'hover'} mode`

describe('the Jet under a liquid', () => {
  it.each(CASES)('goes nowhere on its thrusters (%s, wings %s)', (liquid, wings) => {
    // Horizontal travel in 3 s from 15 m down with each held input, against none.
    const travel = (keys: Keys) => {
      const r = rig(liquid, wings)
      r.sink(15)
      r.step({})
      const a = r.jet.body.translation()
      let most = 0
      for (let i = 0; i < 3 / FIXED_DT; i++) {
        r.step(keys)
        const p = r.jet.body.translation()
        if (p.y > SURFACE - jetLiquidDepth.value - 1) break
        most = Math.max(most, Math.hypot(p.x - a.x, p.z - a.z))
      }
      r.dispose()
      return most
    }
    const still = travel({})
    for (const keys of [{ z: 1 }, { z: 1, y: 1 }, { z: -1 }, { y: -1 }, { x: 1, w: 1 }]) {
      expect(travel(keys), `${label(liquid, wings)} ${JSON.stringify(keys)}`).toBeLessThan(still + 0.5)
    }
  })

  it.each(CASES)('floats up to its surface with no input (%s, wings %s)', (liquid, wings) => {
    const r = rig(liquid, wings)
    r.sink(20)
    let top = -Infinity
    for (let i = 0; i < 20 / FIXED_DT; i++) {
      r.step({})
      top = Math.max(top, r.jet.body.translation().y)
    }
    const p = r.jet.body.translation()
    r.dispose()
    expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
    // Lava carries it at its float line; water at its waterline.
    expect(top, label(liquid, wings)).toBeGreaterThan(SURFACE - (liquid === 'lava' ? lavaSinkDepth.value : 0) - 0.3)
  })

  it.each(CASES)('turns on the player\'s attitude input (%s, wings %s)', (liquid, wings) => {
    // How far it turns in 1 s from level, 15 m down, with roll and pitch held, against none. The
    // entry and rising tumble are switched off: this measures the player's own authority, and the
    // wandering tumble starts at a random phase on each jet.
    const turned = (keys: Keys) => {
      const r = rig(liquid, wings)
      params.set(jetLiquidTumble.def.id, 0)
      params.set(jetLiquidWobble.def.id, 0)
      r.sink(15)
      r.step(keys, Math.round(1 / FIXED_DT))
      const q = r.jet.body.rotation()
      r.dispose()
      return 2 * Math.acos(Math.min(1, Math.abs(new Quaternion(q.x, q.y, q.z, q.w).w)))
    }
    const drift = turned({})
    expect(turned({ x: 1 }), `${label(liquid, wings)} roll`).toBeGreaterThan(drift + 0.3)
    expect(turned({ y: 1 }), `${label(liquid, wings)} pitch`).toBeGreaterThan(drift + 0.3)
  })

  it.each(['water', 'lava'] as const)('flies off from its surface in hover mode (%s)', (liquid) => {
    const r = rig(liquid, false)
    r.sink(15)
    let top = -Infinity
    for (let i = 0; i < 20 / FIXED_DT && top < SURFACE + 5; i++) {
      r.step({ z: 1 })
      top = Math.max(top, r.jet.body.translation().y)
    }
    r.dispose()
    expect(top).toBeGreaterThan(SURFACE + 5)
  })
})
