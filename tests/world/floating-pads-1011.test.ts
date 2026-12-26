/**
 * Lily pads and lotuses slide out of every vehicle's way and come home (issue 1011).
 *
 * The bugs this catches: a vehicle runs straight over pads that had room to move, a pad slides
 * through another pad or up the beach, one never comes home or jumps, and pads nobody is near cost
 * time. Distances come from the settings and each vehicle's own bounds, so retuning moves them.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { padHullGap, padNotice, padReturn, padStemReach } from '../../shared/padParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { FloatingPads, newPad, type Pad, type PadMover } from '../../src/world/terrain/floatingPads'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { padMovers } from '../../src/world/terrain/padMovers'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'

const SIZE = 2048
const open = { level: () => 0, afloat: () => true, taken: () => false }
type Hull = Pick<PadMover, 'halfLength' | 'halfWidth' | 'air'> & { name: string }

/** A hull on the water at (x, z), heading along `turn` at `speed`. */
function mover(hull: Hull, x: number, z: number, turn: number, speed: number): PadMover {
  const fx = Math.sin(turn), fz = Math.cos(turn)
  return { ...hull, x, z, bottom: -0.2, top: 1.5, fx, fz, vx: fx * speed, vz: fz * speed }
}
/** Metres of a pad under a hull's box; 0 or less is clear of it. */
function covered(pad: Pad, m: PadMover, home = false): number {
  const dx = wrapDelta(m.x, pad.x, SIZE_NOW) + (home ? 0 : pad.ox), dz = wrapDelta(m.z, pad.z, SIZE_NOW) + (home ? 0 : pad.oz)
  const ex = Math.max(0, Math.abs(dx * m.fz - dz * m.fx) - m.halfWidth), ez = Math.max(0, Math.abs(dx * m.fx + dz * m.fz) - m.halfLength)
  return pad.radius - Math.hypot(ex, ez)
}
let SIZE_NOW = SIZE
/** The deepest any two pads cross, beyond how they were planted. */
function crossing(pads: readonly Pad[]): number {
  let worst = 0
  for (const a of pads) if (a.moving) for (const { pad: b, apart } of a.near ?? []) {
    worst = Math.max(worst, apart - Math.hypot(wrapDelta(a.x, b.x, SIZE_NOW) + b.ox - a.ox, wrapDelta(a.z, b.z, SIZE_NOW) + b.oz - a.oz))
  }
  return worst
}

let fleet: Hull[] = []
beforeAll(async () => {
  await initPhysics()
  fleet = VEHICLE_KINDS.map(({ kind }) => {
    const h = harness()
    const [m] = padMovers(createVehicle(h.game, h.terrain, kind, new Vector3(0, 2, 0), 0).body, undefined, [])
    const { halfLength, halfWidth, air } = m
    h.world.free()
    return { name: kind, halfLength, halfWidth, air }
  })
})
afterEach(() => { SIZE_NOW = SIZE; applyPlanet('volcanic', 1); snapSeaLevel() })

describe('lily pads part for a vehicle (#1011)', () => {
  it('a pad with open water round it is clear of every vehicle before the bow arrives, without a jump, then drifts home', () => {
    for (const hull of fleet) for (const speed of [2, 6, 14, 25]) for (const off of [0, 0.6, -1.4]) for (const dt of [1 / 60, 1 / 25]) {
      const pad = newPad(off, 0, 1.1), sim = new FloatingPads(SIZE, open), say = `${hull.name} at ${speed} m/s, ${off} m off its line`
      sim.setPads(SIZE, [pad])
      const needs = hull.halfWidth + hull.air + padHullGap.value + pad.radius + Math.abs(off)
      let worst = 0, step = 0, x = 0, z = 0
      for (let at = -60; at < 30; at += speed * dt) {
        const m = mover(hull, 0, at, 0, speed)
        sim.step(dt, [m])
        step = Math.max(step, Math.hypot(pad.ox - x, pad.oz - z)); x = pad.ox; z = pad.oz
        worst = Math.max(worst, covered(pad, m))
        expect(Math.hypot(pad.ox, pad.oz)).toBeLessThanOrEqual(padStemReach.value + 1e-6)
      }
      if (needs <= padStemReach.value) expect(worst, `${say}: run over, metres`).toBeLessThanOrEqual(0.02)
      expect(step / dt, `${say}: jumped, metres a second`).toBeLessThan(8)
      for (let t = 0; t < padReturn.value * 5; t += dt) sim.step(dt, [])
      expect([pad.ox, pad.oz, pad.turn, pad.sink, sim.movingCount], say).toEqual([0, 0, 0, 0, 0])
    }
  })

  it('a crowded pond never lets two pads cross, whoever drives through it, and settles to how it was planted', () => {
    const pads: Pad[] = []
    for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) pads.push(newPad(i * 2.7 - 11, j * 2.7 - 11 + (i % 2) * 0.2, 1 + ((i * 7 + j * 3) % 4) * 0.08))
    for (const dt of [1 / 20, 1 / 30, 1 / 60]) {
      const sim = new FloatingPads(SIZE, open)
      sim.setPads(SIZE, pads)
      let worst = 0
      for (let t = 0; t < 20; t += dt) {
        // Two weaving across each other's path and one parked in the middle.
        const cars = fleet.slice(0, 3).map((hull, i) => i === 2 ? mover(hull, 1, 1, 0.4, 0)
          : mover(hull, 14 * Math.sin(t * 0.8 + i * 2), 14 * Math.sin(t * 0.61 + i), Math.atan2(Math.cos(t * 0.8 + i * 2) * 0.8, Math.cos(t * 0.61 + i) * 0.61), 9))
        sim.step(dt, cars)
        worst = Math.max(worst, crossing(pads))
      }
      expect(worst).toBeLessThan(0.01)
      for (let t = 0; t < padReturn.value * 12; t += dt) sim.step(dt, [])
      expect(sim.movingCount, `pads not home at ${Math.round(1 / dt)} steps a second`).toBe(0)
    }
  })

  it('a hull flying over, passing beneath or far away moves nothing, and resting pads are not even looked at', () => {
    const pad = newPad(0, 0, 1.2), sim = new FloatingPads(SIZE, open), hull = { ...fleet[0], air: 0 }
    sim.setPads(SIZE, [pad])
    for (let i = 0; i < 60; i++) sim.step(1 / 60, [{ ...mover(hull, 0, 0, 0, 10), bottom: 30, top: 32 }, { ...mover(hull, 0, 0, 0, 5), bottom: -4, top: -2 }])
    expect([pad.ox, pad.oz]).toEqual([0, 0])
    sim.step(1 / 60, [mover(hull, 300, 300, 0, 20)])
    expect(sim.looked).toBe(0)
    sim.step(1 / 60, [])
    expect(sim.looked).toBe(0)
  })
})

// Every world steps every biome's plants. A pad grid with no size once looped for ever on all but the Tropic.
it.each(['ice', 'swamp', 'volcanic'] as const)('stepping the Tropic plants on %s, where none grow, returns', planet => {
  applyPlanet(planet, canonicalSeed(planet))
  snapSeaLevel()
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const flora = new TropicFlora(new Scene(), new HeightSampler(sharedTerrain(canonicalSeed(planet), currentTerrainSettings())), new PerspectiveCamera(), undefined, world)
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(300, 2, -120))
  world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.5, 2), body)
  world.step()
  flora.stepSprings(body, 1 / 60)
  expect(flora.pads.looked).toBe(0)
  flora.dispose()
  const bare = new FloatingPads(0, open)
  bare.setPads(0, [newPad(0, 0, 1)])
  expect(bare.step(1 / 60, [mover(fleet[0], 300, -120, 0, 5)])).toBeTypeOf('boolean')
  world.free()
})

describe.each(['archipelago', 'swamp'] as const)('on the public %s', planet => {
  it('pads part for every vehicle and stay off the shore and each other', () => {
    const seed = canonicalSeed(planet)
    applyPlanet(planet, seed)
    snapSeaLevel()
    const sea = seaLevel(), sampler = new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
    SIZE_NOW = sampler.data.size
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const host = planet === 'swamp' ? createGrove(new Scene(), sampler, () => sea, [], () => sea, world)!
      : new TropicFlora(new Scene(), sampler, new PerspectiveCamera(), undefined, world)
    try {
      if (host instanceof TropicFlora) host.getLayout()
      const { pads } = host, { all } = pads
      expect(all.length).toBeGreaterThan(20)
      // The pads with the most company, each in a different pool.
      const crowd = (p: Pad) => all.filter(o => Math.hypot(wrapDelta(p.x, o.x, SIZE_NOW), wrapDelta(p.z, o.z, SIZE_NOW)) < 9).length
      const pools: Pad[] = []
      for (const p of [...all].sort((a, b) => crowd(b) - crowd(a))) {
        if (pools.length < 6 && pools.every(o => Math.hypot(wrapDelta(p.x, o.x, SIZE_NOW), wrapDelta(p.z, o.z, SIZE_NOW)) > 40)) pools.push(p)
      }
      // Three weaving through each pool: along a shore a pad may turn from room to none, and must not jump.
      let jump = 0
      const was = new Map<Pad, [number, number]>()
      for (const dt of [1 / 60, 1 / 25]) for (const pool of all.filter((_, i) => i % 9 === 0)) {
        for (let t = 0; t < 7; t += dt) {
          const cars = fleet.slice(0, 3).map((hull, i) => ({ ...mover(hull, pool.x + 11 * Math.sin(t * 0.9 + i * 2), pool.z + 11 * Math.sin(t * 0.7 + i),
            Math.atan2(Math.cos(t * 0.9 + i * 2) * 0.9, Math.cos(t * 0.7 + i) * 0.7), 10), bottom: sea - 0.2, top: sea + 1.5 }))
          pads.step(dt, cars)
          for (const p of all) {
            if (!p.moving) continue
            const [ox, oz] = was.get(p) ?? [0, 0]
            jump = Math.max(jump, Math.hypot(p.ox - ox, p.oz - oz) / dt)
            was.set(p, [p.ox, p.oz])
          }
        }
        for (let t = 0; t < padReturn.value * 12 && pads.movingCount; t += dt) pads.step(dt, [])
        expect(pads.movingCount).toBe(0)
        was.clear()
      }
      expect(jump, 'a pad jumped, metres a second').toBeLessThan(8.01)
      const dt = 1 / 50, lines: string[] = []
      let most = 0, slowest = 0, before = 0, after = 0
      for (const hull of fleet) {
        let still = 0, slid = 0
        for (const [i, pool] of pools.entries()) {
          const turn = i * 1.1, speed = [4, 10, 18][i % 3], over = new Set<Pad>(), overHome = new Set<Pad>()
          for (let at = -45; at < 45; at += speed * dt) {
            const m = { ...mover(hull, pool.x + Math.sin(turn) * at, pool.z + Math.cos(turn) * at, turn, speed), bottom: sea - 0.2, top: sea + 1.5 }
            const t0 = performance.now()
            pads.step(dt, [m])
            slowest = Math.max(slowest, performance.now() - t0)
            most = Math.max(most, pads.looked)
            expect(crossing(all)).toBeLessThan(0.01)
            for (const p of all) {
              if (covered(p, m) > 0.15) over.add(p)
              if (covered(p, m, true) > 0.15) overHome.add(p)
              if (!p.moving) continue
              for (let k = 0; k < 12; k++) {
                const a = k * Math.PI / 6, depth = sea - sampler.heightAt(p.x + p.ox + Math.cos(a) * p.radius, p.z + p.oz + Math.sin(a) * p.radius)
                expect(depth, `${hull.name}: a pad slid aground`).toBeGreaterThan(0)
              }
            }
          }
          still += overHome.size; slid += over.size
          for (let t = 0; t < padReturn.value * 12 && pads.movingCount; t += dt) pads.step(dt, [])
          expect(pads.movingCount, `${hull.name}: pads not home`).toBe(0)
        }
        before += still; after += slid
        lines.push(`${hull.name} ${still}->${slid}`)
      }
      console.log('PADS', planet, seed, { pads: all.length, pools: pools.length, runOver: lines.join(', '), before, after, jump: +jump.toFixed(2), most, slowestMs: +slowest.toFixed(2) })
      expect(after, `pads run over: ${before} if they held still`).toBeLessThan(before / 3)
      pads.step(dt, [])
      expect(pads.looked).toBe(0)
      expect(padNotice.value).toBeGreaterThan(0)
    } finally {
      host.dispose()
      world.free()
    }
  }, 40_000)
})
