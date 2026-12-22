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
import { jetLiquidAttitude, jetLiquidDepth, jetLiquidFloat, jetLiquidTumble, jetLiquidWobble } from '../../shared/jetLiquidParams'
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
    /** Place it this deep, at rest and level, facing `heading`, then step with these keys held. */
    sink(depth: number, heading = 0) {
      jet.body.setTranslation({ x: 0, y: SURFACE - depth, z: 0 }, true)
      jet.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      jet.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      jet.body.setRotation({ x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) }, true)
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

  // The owner's design: "throttle and steering inputs should let the player attempt to fix the
  // tumble while it rose so they emerged vertically". With the tumble on at the registry's
  // defaults, the player's authority must out-turn the wander, and a player steering the nose up
  // must surface nose first, whatever phase the wander starts in (it follows the heading at entry).
  it('lets the player out-turn the tumble: authority beats the wander on every axis', () => {
    const r = rig('water', false)
    const inertia = (r.jet as unknown as { cachedInertia: { x: number; y: number; z: number } }).cachedInertia
    r.dispose()
    const weakest = jetLiquidAttitude.value * Math.min(inertia.x, inertia.y, inertia.z)
    const wander = jetLiquidWobble.value * (inertia.x + inertia.z) / 2
    expect(weakest).toBeGreaterThan(wander)
  })

  it.each([[false, 0], [false, 1.6], [false, 3.1], [false, 4.7], [true, 0], [true, 1.6], [true, 3.1], [true, 4.7]] as const)(
    'a player steering the nose up surfaces nose first despite the tumble (wings %s, heading %s)', (wings, heading) => {
      // A player: while the nose is below 0.85 of straight up, pitch and yaw toward the sky in
      // proportion to how far off it is; once it is up, let go. The tumble runs at its defaults.
      const r = rig('water', wings)
      r.sink(15, heading)
      let noseY = -1, surfaced = false
      for (let i = 0; i < 15 / FIXED_DT && !surfaced; i++) {
        const q = r.jet.body.rotation()
        // World up in the Jet's frame is row 1 of R; its forward is -z, so the nose's height is -R12.
        const upX = 2 * (q.x * q.y + q.w * q.z), upY = 1 - 2 * (q.x * q.x + q.z * q.z)
        noseY = -(2 * (q.y * q.z - q.w * q.x))
        const clampUnit = (v: number) => Math.max(-1, Math.min(1, v))
        r.step(noseY < 0.85 ? { y: clampUnit(-3 * upY), w: clampUnit(3 * upX) } : {})
        surfaced = r.jet.body.translation().y > SURFACE - jetLiquidDepth.value
      }
      r.dispose()
      expect(surfaced).toBe(true)
      expect(noseY, `wings ${wings}, heading ${heading}`).toBeGreaterThan(0.5)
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

  it('reports zero thrust readout while immersed and clears immersed and catch state on teleport, park, and world reset', () => {
    const r = rig('water', true)
    r.sink(10)
    r.step({ z: 1 }, 4)
    expect(r.jet.thrustMuted).toBe(true)
    expect(r.jet.thrustReadout).toBe(0)

    // Swapping away (park) or teleporting onto dry land clears stale immersion immediately.
    r.jet.setParked(true)
    expect(r.jet.thrustMuted).toBe(false)
    r.jet.setParked(false)

    r.sink(10)
    r.step({ z: 1 }, 4)
    expect(r.jet.thrustMuted).toBe(true)
    r.jet.teleport(new Vector3(0, SURFACE + 5, 0), 0)
    expect(r.jet.thrustMuted).toBe(false)

    // Flying above water then teleporting into hover mode must not fire a spurious repulsor catch burst.
    r.step({ z: 1 }, 4)
    expect(r.jet.wingsOpen).toBe(true)
    r.jet.teleport(new Vector3(0, SURFACE + 5, 0), 0)
    r.jet.input.special = false
    r.step({})
    r.jet.update(FIXED_DT, 1)
    expect(r.jet.object.userData.repulsorBurst).toBe(0)

    r.sink(10)
    r.step({ z: 1 }, 4)
    expect(r.jet.thrustMuted).toBe(true)
    r.jet.resetForWorld()
    expect(r.jet.thrustMuted).toBe(false)
    r.dispose()
  })
})
