/**
 * The hovercraft's lean into a turn (issue #409, Hovercraft.ts hoverBankTarget). Bugs these
 * catch: a craft that turns flat or leans the wrong way with the lean switched on; a brake spin
 * that leans no harder than a plain turn (the owner: "especially when brakes are held"); a craft
 * that rolls itself onto its back, on ground or water, at any setting; and a lean that leaks
 * into production, where both settings are 0.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { applyChannelDefaults, params } from '../../shared/params'
import { hoverBrakeTurnBank, hoverTurnBank } from '../../shared/previewParams'
import { HOVER_BANK_MOST, Hovercraft, hoverBankTarget } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { applyChannelDefaults('production'); for (const p of params.all()) params.set(p.def.id, p.def.default) })

const q = new T.Quaternion()
const axis = (v: Hovercraft, x: number, y: number, z: number) => new T.Vector3(x, y, z).applyQuaternion(q.copy(v.body.rotation()))
const upOf = (v: Hovercraft) => axis(v, 0, 1, 0).y
/** Degrees the hull leans to its right: right side down is positive. */
const leanRight = (v: Hovercraft) => -Math.asin(T.MathUtils.clamp(axis(v, 1, 0, 0).y, -1, 1)) * T.MathUtils.RAD2DEG
const finite = (v: Hovercraft) => { const p = v.body.translation(), w = v.body.angvel(); return [p.x, p.y, p.z, w.x, w.y, w.z].every(Number.isFinite) }

/** A craft settled on its pads and moving, over flat ground or deep water. */
function craft(surface: 'ground' | 'water') {
  const h = surface === 'water' ? harness(9.81, false) : harness()
  if (surface === 'water') { h.terrain.heightAt = () => -30; h.terrain.liquidHeightAt = () => 5 }
  const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, surface === 'water' ? 7 : 2, 0))
  v.isLocal = false
  h.step(v, 150)
  v.body.setLinvel({ x: 0, y: 0, z: -12 }, true)
  v.input.y = 0.5
  h.step(v, 40)
  return { h, v }
}
/** Hold a turn and return the mean lean to the right over its second half, and the least up.y seen. */
function turn(surface: 'ground' | 'water', steer: number, brakes: boolean, steps = 150) {
  const { h, v } = craft(surface)
  v.input.x = steer; v.input.brakes = brakes
  let sum = 0, n = 0, least = 1
  for (let i = 0; i < steps; i++) {
    h.step(v)
    least = Math.min(least, upOf(v))
    if (i >= steps / 2) { sum += leanRight(v); n++ }
  }
  const ok = finite(v)
  v.dispose(); h.world.free()
  return { lean: sum / n, least, ok }
}
const leanOn = (turnBank = hoverTurnBank.def.betaDefault!, brakeBank = hoverBrakeTurnBank.def.betaDefault!) => { params.set('hover.turnBank', turnBank); params.set('hover.brakeTurnBank', brakeBank) }

describe('the bank a turn asks for', () => {
  it('is nothing in production, where both settings are 0', () => {
    expect(hoverTurnBank.def.default).toBe(0)
    expect(hoverBrakeTurnBank.def.default).toBe(0)
    expect(hoverTurnBank.def.scope).toBe('world')
    expect(hoverBrakeTurnBank.def.scope).toBe('world')
    for (const steer of [-1, -0.3, 0, 0.6, 1]) for (const spin of [-3, -1, 0, 1, 2.75]) for (const brakes of [false, true]) {
      expect(hoverBankTarget(steer, spin, brakes, 0, 0, 2.75)).toBe(0)
    }
  })

  it('previews in the beta, leaning harder in a brake turn', () => {
    expect(hoverTurnBank.def.betaDefault).toBeGreaterThan(0)
    expect(hoverBrakeTurnBank.def.betaDefault).toBeGreaterThan(0)
    const plain = hoverBankTarget(1, 1, false, 13, 15, 2.75), hard = hoverBankTarget(1, 2.75, true, 13, 15, 2.75)
    expect(plain).toBeGreaterThan(0)
    expect(hard).toBeGreaterThan(plain * 1.5)
    // Mirrored to the left, and the stick alone leads before any spin has built.
    expect(hoverBankTarget(-1, -1, false, 13, 15, 2.75)).toBeCloseTo(-plain, 9)
    expect(hoverBankTarget(1, 0, false, 13, 15, 2.75)).toBeGreaterThan(0)
    expect(hoverBankTarget(-1, 1, false, 13, 15, 2.75)).toBeLessThanOrEqual(0)
  })

  it('never passes its bound, at any setting or input, and is always finite', () => {
    for (const steer of [-9, -1, 0, 1, 9, Number.NaN]) for (const spin of [-50, -2.75, 0, 2.75, 50, Number.NaN, Infinity]) for (const brakes of [false, true]) for (const bank of [0, 13, 25, 400]) {
      const want = hoverBankTarget(steer, spin, brakes, bank, bank, 2.75)
      expect(Number.isFinite(want)).toBe(true)
      expect(Math.abs(want)).toBeLessThanOrEqual(HOVER_BANK_MOST)
    }
  })
})

describe.each(['ground', 'water'] as const)('the hovercraft turning over %s', surface => {
  it('leans into the turn with the lean on, and turns flat with it off', () => {
    const flat = turn(surface, 1, false)
    leanOn()
    const right = turn(surface, 1, false), left = turn(surface, -1, false)
    // Into the turn: right side down turning right, left side down turning left.
    expect(right.lean).toBeGreaterThan(3)
    expect(left.lean).toBeLessThan(-3)
    expect(right.lean).toBeGreaterThan(flat.lean + 3)
    for (const run of [flat, right, left]) { expect(run.ok).toBe(true); expect(run.least).toBeGreaterThan(0.8) }
  })

  it('leans harder in a brake turn than in a plain one', () => {
    leanOn()
    const plain = turn(surface, 1, false), hard = turn(surface, 1, true)
    expect(hard.lean).toBeGreaterThan(plain.lean * 1.3)
    expect(hard.lean).toBeLessThan(HOVER_BANK_MOST + 6)
    expect(hard.least).toBeGreaterThan(0.75)
  })

  it('rocks from side to side through rapid brake reversals and never goes over, even at the settings\' most', () => {
    for (const [turnBank, brakeBank] of [[13, 15], [25, 25]] as const) {
      leanOn(turnBank, brakeBank)
      const { h, v } = craft(surface)
      v.input.brakes = true
      let least = 1, mostRight = 0, mostLeft = 0
      for (let i = 0; i < 720; i++) {
        // A reversal every third of a second, then every sixth: faster than the hull can settle.
        v.input.x = Math.floor(i / (i < 360 ? 20 : 10)) % 2 ? -1 : 1
        h.step(v)
        least = Math.min(least, upOf(v))
        mostRight = Math.max(mostRight, leanRight(v)); mostLeft = Math.min(mostLeft, leanRight(v))
        expect(finite(v)).toBe(true)
      }
      expect(least, `${turnBank}/${brakeBank}`).toBeGreaterThan(0.7)
      // It rocks both ways.
      expect(mostRight).toBeGreaterThan(3)
      expect(mostLeft).toBeLessThan(-3)
      // And comes back level when the stick and brakes are let go.
      v.input.x = 0; v.input.brakes = false
      h.step(v, 240)
      expect(Math.abs(leanRight(v))).toBeLessThan(3)
      expect(upOf(v)).toBeGreaterThan(0.97)
      v.dispose(); h.world.free()
    }
  })
})
