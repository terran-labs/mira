/**
 * Lift me out (#542): a player shut in by shaped ground presses U and is flown out over it. The bugs
 * these would catch: a press that leaves them in the pocket, on their roof or in the air; the game
 * lifting somebody who did not ask (AGENTS.md: nothing but physics moves a player for where they
 * drove); and the way out check calling a bank drivable that a vehicle cannot drive up, which would
 * leave a player shut in with no button.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, createWorld, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { heightfieldDesc } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { climbOf, lookOut, type Pocket } from '../../src/build/wayOut'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const N = 129, CELL = 4, SIZE = (N - 1) * CELL
const DRIVEN = VEHICLE_KINDS.map(v => v.kind).filter(kind => climbOf(kind) > 0)

/** A floor `flat` metres across the middle, then a bank of this slope, `high` metres up, and level ground beyond. */
function shutIn(kind: VehicleKind, flat: number, slope: number, high: number) {
  const world = createWorld(9.81), heights = new Float32Array(N * N)
  for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
    const r = Math.hypot(ix * CELL - SIZE / 2, iz * CELL - SIZE / 2)
    // Level again behind the crest, then down, so there is open ground to be set down on.
    heights[iz * N + ix] = Math.max(0, Math.min(high, (r - flat) * slope, high - (r - flat - high / slope - 10) * 0.8))
  }
  world.createCollider(heightfieldDesc({ resolution: N, cell: CELL, size: SIZE, heights } as unknown as TerrainData, 0))
  const at = (x: number, z: number): number => {
    const fx = Math.min(N - 1.001, Math.max(0, (x + SIZE / 2) / CELL)), fz = Math.min(N - 1.001, Math.max(0, (z + SIZE / 2) / CELL))
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz, h = (a: number, b: number) => heights[b * N + a]
    return (h(ix, iz) * (1 - tx) + h(ix + 1, iz) * tx) * (1 - tz) + (h(ix, iz + 1) * (1 - tx) + h(ix + 1, iz + 1) * tx) * tz
  }
  const input = new Input(new EventTarget() as unknown as Window)
  const game = { world, scene: new THREE.Scene(), time: 0, input } as unknown as Game
  const terrain = {
    size: SIZE, heightAt: at, dispose() {}, spawnPoint: () => ({ position: new THREE.Vector3(0, 2, 0), heading: 0 }),
    normalAt: (x: number, z: number, out: THREE.Vector3) => out.set(at(x - 1, z) - at(x + 1, z), 2, at(x, z - 1) - at(x, z + 1)).normalize(),
  } as unknown as Terrain
  world.step()
  const v = createVehicle(game, terrain, kind, new THREE.Vector3(0, 1.6, 0), 0)
  v.isLocal = true
  const step = (seconds: number, each?: () => boolean | void) => {
    for (let i = 0; i < seconds / FIXED_DT; i++) {
      if (each?.()) return
      v.fixedUpdate(FIXED_DT); world.step(); v.postPhysics(FIXED_DT)
      ;(game as unknown as { time: number }).time += FIXED_DT
    }
  }
  const look = (): Pocket | null => {
    const p = v.body.translation()
    const it = lookOut({ origin: 0, ground: at, shaped: () => true }, p.x, p.y - v.restHeight(), p.z, climbOf(kind), () => true)
    for (;;) { const s = it.next(); if (s.done) return s.value }
  }
  const out = () => { const p = v.body.translation(); return Math.hypot(p.x, p.z) }
  const upright = () => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
  return { v, input, at, step, look, out, upright, free() { v.dispose(); world.free() } }
}

describe('Lift me out', () => {
  it.each(DRIVEN)('%s: pressed, it is over the bank, on its wheels and still; not pressed, it is not moved', kind => {
    const p = shutIn(kind, 20, 4, 40)
    p.step(2)
    const pocket = p.look()
    expect(pocket).not.toBeNull()
    p.v.liftTo = pocket
    p.step(4)
    expect(p.v.canLift).toBe(true)
    expect(p.out()).toBeLessThan(6)

    let writes = 0
    const set = p.v.body.setTranslation.bind(p.v.body)
    p.v.body.setTranslation = (t, wake) => { writes++; set(t, wake) }
    p.input.requestFlip()
    // The driver leans on the throttle the whole way: it changes nothing until it is down.
    p.step(14, () => { p.input.state.y = p.v.lifting ? 1 : 0; return false })
    expect(p.v.lifting).toBe(false)
    expect(pocket!.holds(p.v.body.translation().x, p.v.body.translation().z)).toBe(false)
    expect(p.upright()).toBeGreaterThan(0.8)
    const at = p.v.body.translation()
    expect(at.y - p.at(at.x, at.z)).toBeLessThan(p.v.restHeight() + 1)
    // Flown the whole way, never placed.
    expect(writes).toBe(0)
    expect(p.look()).toBeNull()
    p.free()
  }, 60_000)

  it('a press does nothing while there is a way to drive out', () => {
    const p = shutIn('buggy', 20, 0.3, 40)
    p.step(2)
    expect(p.look()).toBeNull()
    expect(p.v.canLift).toBe(false)
    p.input.requestFlip()
    p.step(1)
    expect(p.v.lifting).toBe(false)
    expect(p.out()).toBeLessThan(3)
    p.free()
  })

  it('on its roof in a pocket, U rights it first and lifts it out next', () => {
    const p = shutIn('buggy', 20, 4, 40)
    p.step(1)
    p.v.liftTo = p.look()
    p.v.body.setTranslation({ x: 0, y: 1.2, z: 0 }, true)
    p.v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI), true)
    p.step(1.2)
    expect(p.v.canFlip).toBe(true)
    expect(p.v.canLift).toBe(false)
    p.input.requestFlip()
    p.step(4)
    expect(p.v.lifting).toBe(false)
    expect(p.upright()).toBeGreaterThan(0.8)
    expect(p.v.canLift).toBe(true)
    p.input.requestFlip()
    p.step(12)
    expect(p.out()).toBeGreaterThan(20)
    p.free()
  }, 30_000)

  it('opening the Zorb lets go', () => {
    const p = shutIn('buggy', 20, 4, 40)
    p.step(2)
    p.v.liftTo = p.look()
    p.step(1)
    p.input.requestFlip()
    p.step(1)
    expect(p.v.lifting).toBe(true)
    p.input.state.zorb = true
    p.step(1)
    expect(p.v.lifting).toBe(false)
    p.free()
  })
})

describe('the way out check and the vehicles agree', () => {
  it.each(DRIVEN)('%s drives out of a hollow the check calls open, right up to its limit', kind => {
    const p = shutIn(kind, 12, climbOf(kind) * 0.97, 60)
    p.v.isLocal = false
    p.step(1.5)
    expect(p.look()).toBeNull()
    let high = 0
    p.step(40, () => { p.v.input.y = 1; const t = p.v.body.translation(); high = Math.max(high, p.at(t.x, t.z)); return high > 59 })
    expect(high).toBeGreaterThan(59)
    p.free()
  }, 60_000)
})
