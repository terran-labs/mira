/**
 * The owner's rule of 18 November 2026 (AGENTS.md): this is a non-violent game about
 * exploration, and nothing but physics moves a player's vehicle because of where they drove.
 *
 * Bugs caught: the Hill sending a player in lava back to their pad; the hovercraft's hull
 * guard shooting a sunk craft 59 m up to the surface; a resume refusing a pose in liquid; a
 * same-world rebuild sending the player to a spawn pad; a reload sending them there because the
 * ground has risen over the spot where they parked, or putting them on that ground when the ice
 * slab they left has only drifted on; a bot's self-recovery hop moving a vehicle a
 * person drives.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import { params, worldSeed } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { LocalRescue } from '../../src/modes/Koth'
import { BoundsGuard } from '../../src/modes/Tag'
import { BotBrain } from '../../src/bots/BotBrain'
import { reseatPosition } from '../../src/core/worldEntry'
import { onRescue, type RescueCause } from '../../src/core/rescueLog'
import { parseResume, ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { harness } from './harness'
import { RADIUS, SEA, TOP, driftingFloe, reach, scene } from './floe-scene'
import { emptyFloePlan, floePoseAt, type FloePlan } from '../../src/world/terrain/floes/plan'
import { jetLiquidFloat } from '../../shared/jetLiquidParams'
import { seaLeadShelf } from '../../shared/seaLeadParams'
import { createGridCollider } from '../../src/world/terrain/collider'
import { SEA_ICE_FRICTION } from '../../src/world/terrain/seaIce'
import { LEAD_WATER_EPS, iceTopAt, iceTopGrid, leadPlanOf } from '../../src/world/terrain/seaLeads'
import type { TerrainData } from '../../src/world/terrain/generate'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

/** A pool 20 m deep over flat ground: deep enough that nothing touches the bed while floating. */
const SURFACE = 20

/** Every non-physics write of the vehicle's position, with what made it. */
function watchWrites(v: Vehicle): string[] {
  const writes: string[] = []
  const set = v.body.setTranslation.bind(v.body)
  v.body.setTranslation = (p, wake) => {
    writes.push(new Error().stack?.split('\n')[2]?.trim() ?? 'setTranslation')
    set(p, wake)
  }
  const teleport = v.teleport.bind(v)
  v.teleport = (p, h) => { writes.push(`teleport ${new Error().stack?.split('\n')[2]?.trim()}`); teleport(p, h) }
  return writes
}

/** The player's vehicle held in a liquid, hands off, with the Hill rescue and the bounds guard running as in play. */
function holdIn(kind: VehicleKind, liquid: 'lava' | 'water', start: 'floating' | 'sunk', seconds: number) {
  const h = harness()
  h.terrain.liquidHeightAt = () => SURFACE
  h.terrain.liquidKindAt = () => liquid
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, start === 'floating' ? SURFACE + 1 : 1.5, 0))
  v.isLocal = true
  const rescue = new LocalRescue(h.game as unknown as Game, h.terrain, v)
  const bounds = new BoundsGuard(v, h.terrain)
  const writes = watchWrites(v)
  for (let i = 0; i < Math.round(seconds / 0.02); i++) {
    h.step(v)
    game.time += 0.02
    rescue.check()
    bounds.postPhysics()
  }
  return { v, writes, rescue }
}

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(vehicle => vehicle.kind)

describe('a player in a liquid is moved by nothing but physics', () => {
  for (const liquid of ['lava', 'water'] as const) for (const start of ['floating', 'sunk'] as const) {
    it.each(KINDS)(`%s held ${start} in deep ${liquid} for a minute`, (kind) => {
      const { v, writes, rescue } = holdIn(kind, liquid, start, 60)
      expect(writes).toEqual([])
      const p = v.body.translation()
      expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
      // In lava the Hill counts the player as stuck (off the hill) for as long as it stays in.
      if (liquid === 'lava' && p.y < SURFACE) expect(rescue.stuck).toBe(true)
    }, 60_000)
  }
})

describe('a player on its roof in a shallow pool is moved by nothing but physics', () => {
  // The owner's report on v26.11.1802: he fell into a lava pool and the game "reset" him. It
  // was the automatic uprighting, which measured from the bed, firing under the lava. Lava
  // also held a flipped buggy on its roof for good until the hull's capsize moment
  // (liquidHull.ts, CAPSIZE).
  for (const liquid of ['lava', 'water'] as const) it(`a buggy on its roof in shallow ${liquid} for a minute`, () => {
    const h = harness()
    h.terrain.liquidHeightAt = () => 0.8
    h.terrain.liquidKindAt = () => liquid
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 0.7, 0))
    v.isLocal = true
    v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI), true)
    const writes = watchWrites(v)
    h.step(v, 3000)
    expect(writes).toEqual([])
    // And the liquid rolls it back onto its wheels, by physics: Flip upright is a convenience.
    const r = v.body.rotation()
    expect(1 - 2 * (r.x * r.x + r.z * r.z)).toBeGreaterThan(0.9)
  }, 60_000)

  it('Flip upright on U still works there, as the player\'s own choice', () => {
    const h = harness()
    h.terrain.liquidHeightAt = () => 0.8
    h.terrain.liquidKindAt = () => 'lava'
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 0.7, 0))
    v.isLocal = true
    v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI), true)
    h.step(v, 200)
    input.requestFlip()
    h.step(v, 2)
    const r = v.body.rotation()
    expect(1 - 2 * (r.x * r.x + r.z * r.z)).toBeGreaterThan(0.95)
  })
})

describe('every vehicle leaves a pool under its own power', () => {
  // Bugs caught: the jet held on a lava bed by the lava's grip with its lift discarded; any
  // vehicle a player could only leave by being moved. A round pool over a level bed and shore,
  // so this measures the liquid alone. The bound is the pool's radius at walking pace (1 m/s):
  // a vehicle slower than a person walking out has not escaped under its own power.
  const RADIUS = 25, BOUND_S = RADIUS / 1
  for (const liquid of ['lava', 'water'] as const) for (const depth of [1.5, 4, 12]) for (const start of ['surface', 'bed'] as const) {
    it.each(KINDS)(`%s from the ${start} of ${depth} m of ${liquid}`, (kind) => {
      const h = harness()
      h.terrain.liquidHeightAt = (x, z) => Math.hypot(x, z) < RADIUS ? depth : -Infinity
      h.terrain.liquidKindAt = (x, z) => Math.hypot(x, z) < RADIUS ? liquid : null
      const input = new Input(new EventTarget() as unknown as Window)
      ;(h.game as unknown as { input: Input }).input = input
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, start === 'surface' ? depth + 1 : 1.2, 0))
      v.isLocal = true
      h.step(v, 150)
      // Full ahead; the jet climbs on its lift (E) and then pitches forward, as a player flies out.
      let out = Infinity
      for (let i = 0; i < BOUND_S / 0.02 && out === Infinity; i++) {
        Object.assign(input.state, kind === 'jet' ? { y: i < 150 ? 0 : 0.4, z: 1 } : { y: 1 })
        h.step(v)
        const p = v.body.translation()
        if (Math.hypot(p.x, p.z) > RADIUS + 2) out = i * 0.02
      }
      expect(out).toBeLessThan(BOUND_S)
    })
  }
})

describe('the Jet under the float rule (beta, issue 632) is moved by nothing but physics and still leaves', () => {
  // With jet.liquidFloat on, its engines are dead under water and lava: it floats up, then flies off.
  const floatRule = () => {
    params.set(jetLiquidFloat.def.id, 1)
    }
  for (const liquid of ['lava', 'water'] as const) for (const start of ['floating', 'sunk'] as const) {
    it(`jet held ${start} in deep ${liquid} for a minute`, () => {
      floatRule()
      const { v, writes } = holdIn('jet', liquid, start, 60)
      expect(writes).toEqual([])
      const p = v.body.translation()
      expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
    }, 60_000)
  }
  const RADIUS = 25, BOUND_S = RADIUS / 1
  for (const liquid of ['lava', 'water'] as const) for (const depth of [1.5, 4, 12]) for (const start of ['surface', 'bed'] as const) {
    it(`jet from the ${start} of ${depth} m of ${liquid}`, () => {
      floatRule()
      const h = harness()
      h.terrain.liquidHeightAt = (x, z) => Math.hypot(x, z) < RADIUS ? depth : -Infinity
      h.terrain.liquidKindAt = (x, z) => Math.hypot(x, z) < RADIUS ? liquid : null
      const input = new Input(new EventTarget() as unknown as Window)
      ;(h.game as unknown as { input: Input }).input = input
      const v = createVehicle(h.game, h.terrain, 'jet', new THREE.Vector3(0, start === 'surface' ? depth + 1 : 1.2, 0))
      v.isLocal = true
      h.step(v, 150)
      // As a player would: hold lift (E) until clear of the surface, then pitch forward and fly out.
      let out = Infinity, clear = false
      for (let i = 0; i < BOUND_S / 0.02 && out === Infinity; i++) {
        const p = v.body.translation()
        clear ||= p.y > depth + 3
        Object.assign(input.state, { y: clear ? 0.4 : 0, z: 1 })
        h.step(v)
        const q = v.body.translation()
        if (Math.hypot(q.x, q.z) > RADIUS + 2) out = i * 0.02
      }
      expect(out).toBeLessThan(BOUND_S)
    })
  }
})

describe('nets that may move a player are for broken states only', () => {
  // What a same-world rebuild does to the player is held by rebuild-keeps-pose-945.test.ts.
  it('a standing place is at the same x and z, on the ground or the liquid, whichever is higher', () => {
    const terrain = { heightAt: () => 4, liquidHeightAt: () => 9 }
    const p = reseatPosition({ x: 120, z: -40 }, terrain)
    expect([p.x, p.z]).toEqual([120, -40])
    expect(p.y).toBeGreaterThan(9)
    expect(p.y).toBeLessThan(12)
    expect(reseatPosition({ x: 0, z: 0 }, { heightAt: () => 4 }).y).toBeGreaterThan(4)
  })

  it('a bot recovery hop never moves a vehicle a person drives', () => {
    const h = harness()
    const you = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1.5, 0))
    const brain = new BotBrain(h.game, h.terrain, you, you, 0)
    // A brain marks the vehicle it is built for as a bot's; here a person has it again.
    you.isLocal = true
    brain.requestRecovery = () => { you.teleport(new THREE.Vector3(50, 2, 50)); return true }
    const writes = watchWrites(you)
    brain.recover()
    expect(writes).toEqual([])
  })
})

describe('an ice slab that drifted on while a player was away (#1019)', () => {
  const turn = (a: number): number => Math.abs(Math.atan2(Math.sin(a), Math.cos(a)))

  // The bug: the slab's body put in its new place in one step, under a vehicle left at its old one.
  it.each(KINDS)('%s resting on it: after a pause of 1 second, 1 minute and 1 hour its place on the ice is unchanged to a centimetre', kind => {
    const s = scene(kind, new THREE.Vector3(0, TOP + 5, 0), RADIUS, driftingFloe(RADIUS)), a = s.floes.arrival()!
    s.v.teleport(new THREE.Vector3(a.x + 4, s.floes.topAt(a.x + 4, a.z) + s.v.restHeight(), a.z), a.heading)
    Object.assign(s.input.state, { brakes: true })
    s.step(Math.round(5 / FIXED_DT))
    for (const seconds of [1, 60, 3600]) {
      const from = s.place(), speed = s.v.body.linvel()
      s.wait(seconds); s.step()
      const to = s.place(), slab = s.floes.view(), clock = floePoseAt(s.plan, 0, s.time(), { x: 0, z: 0, yaw: 0 })
      expect(Math.hypot(to.x - from.x, to.z - from.z)).toBeLessThan(0.01)
      expect(turn(to.heading - from.heading)).toBeLessThan(0.01)
      // Not thrown: a parked vehicle is still parked. And the slab is where every other player has it.
      expect(Math.hypot(s.v.body.linvel().x, s.v.body.linvel().z)).toBeLessThan(Math.hypot(speed.x, speed.z) + 0.5)
      expect(Math.hypot(slab.x[0] - clock.x, slab.z[0] - clock.z)).toBeLessThan(0.01)
      s.step(Math.round(1 / FIXED_DT))
      expect(s.v.body.translation().y).toBeGreaterThan(SEA)
    }
  }, 60_000)

  it.each([
    ['in the water beside it', (): number => reach(driftingFloe(RADIUS)) + 5, SEA + 0.2],
    ['on ground far from it', (): number => 300, 0.7],
    ['in the air above it', (): number => 0, TOP + 4],
  ] as const)('is no rescue: a vehicle %s is not moved', (_where, away, y) => {
    for (const kind of ['buggy', 'hovercraft'] as const) {
      const s = scene(kind, new THREE.Vector3(0, TOP + 40, 0), RADIUS, driftingFloe(RADIUS)), f = s.floes.view()
      s.v.teleport(new THREE.Vector3(f.x[0] + away(), y, f.z[0]), 0)
      s.step(2)
      const carried: unknown[] = [], real = s.v.carryPose.bind(s.v)
      s.v.carryPose = (...pose) => { carried.push(pose); real(...pose) }
      const from = s.v.body.translation()
      s.wait(60); s.step()
      const to = s.v.body.translation()
      expect(carried).toEqual([])
      expect(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z)).toBeLessThan(0.5)
    }
  }, 60_000)

  it.each([['gone', () => emptyFloePlan(4096, SEA)], ['another one, planned afresh in the same water', () => ({ ...driftingFloe(RADIUS), homeX: Float64Array.of(6) })]] as const)('its slab %s: the vehicle stays where it is and physics takes over', (_what, next) => {
    const s = scene('buggy', new THREE.Vector3(0, TOP + 5, 0), RADIUS, driftingFloe(RADIUS)), a = s.floes.arrival()!
    s.v.teleport(new THREE.Vector3(a.x, a.y + s.v.restHeight(), a.z), a.heading)
    s.step(Math.round(3 / FIXED_DT))
    const place = s.floes.placeOf(s.v)!, from = s.v.body.translation()
    s.wait(60); s.replan(next()); s.step()
    const to = s.v.body.translation()
    expect(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z)).toBeLessThan(0.5)
    // Nor does a pose saved on the old slab find a home on the new one.
    expect(s.floes.poseOfPlace(place)).toBeNull()
  }, 60_000)
})

describe('every vehicle leaves an open lead in sea ice under its own power (#892)', () => {
  // A round lead in a frozen sea, built from the real lead code: the ice collider is the shelved
  // heightfield seaLeads.ts makes, the water is where its top lies below the sea, the bed is 12 m
  // down. The shelving ice may meet in the middle above the bed; that is the lead's bottom. A vehicle in the water drives out up the shelf onto the ice. The bound is the lead's outer
  // radius at walking pace.
  const SEA = 0, BED = -12, OPEN = 20, SHELF = seaLeadShelf.value, OUTER = OPEN + SHELF, BOUND_S = OUTER / 1
  function lead() {
    const h = harness(9.81, false)
    const size = 256, cell = 2, n = size / cell + 1
    const data = { size, cell, resolution: n, heights: new Float32Array(n * n).fill(BED) } as unknown as TerrainData
    const plan = leadPlanOf([0, 0, 0, 0, OUTER], SHELF, size, SEA)
    const tops = iceTopGrid(data, plan)
    createGridCollider(h.world, data, data.heights, 0, 0, 1)
    createGridCollider(h.world, data, tops, 0, 0, SEA_ICE_FRICTION)
    h.world.step()
    const top = (x: number, z: number) => iceTopAt(data, tops, x, z)
    h.terrain.heightAt = (x, z) => Math.max(BED, top(x, z))
    h.terrain.liquidHeightAt = (x, z) => top(x, z) < SEA - LEAD_WATER_EPS ? SEA : -Infinity
    h.terrain.liquidKindAt = (x, z) => top(x, z) < SEA - LEAD_WATER_EPS ? 'water' : null
    return { h, top }
  }
  for (const start of ['surface', 'bed'] as const) {
    it.each(KINDS)(`%s from the ${start} of a lead`, (kind) => {
      const { h, top } = lead()
      const input = new Input(new EventTarget() as unknown as Window)
      ;(h.game as unknown as { input: Input }).input = input
      // The bottom of the lead is the shelving ice where it meets in the middle, or the bed.
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, start === 'surface' ? SEA + 1 : h.terrain.heightAt(0, 0) + 1.2, 0))
      v.isLocal = true
      const writes = watchWrites(v)
      h.step(v, 150)
      let out = Infinity
      for (let i = 0; i < BOUND_S / 0.02 && out === Infinity; i++) {
        Object.assign(input.state, kind === 'jet' ? { y: i < 150 ? 0 : 0.4, z: 1 } : { y: 1 })
        h.step(v)
        const p = v.body.translation()
        // Out: on the solid ice beyond the shelf, standing on it, not flying over it.
        if (Math.hypot(p.x, p.z) > OUTER + 2 && top(p.x, p.z) >= SEA && p.y > SEA - 0.5) out = i * 0.02
      }
      expect(writes).toEqual([])
      expect(out).toBeLessThan(BOUND_S)
    })
  }

  it('a vehicle resting on the ice 3 m from a lead does not move when the ice collider is rebuilt under it', () => {
    const { h } = lead()
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(OUTER + 3, SEA + 1, 0))
    h.step(v, 250)
    const before = { ...v.body.translation() }
    // The window moving: the ice heightfield is removed and built again, shifted by whole cells.
    const size = 256, cell = 2, n = size / cell + 1
    const data = { size, cell, resolution: n, heights: new Float32Array(n * n).fill(BED) } as unknown as TerrainData
    const tops = iceTopGrid(data, leadPlanOf([0, 0, 0, 0, OUTER], SHELF, size, SEA))
    h.world.forEachCollider(c => { if (Math.abs(c.friction() - SEA_ICE_FRICTION) < 1e-6) h.world.removeCollider(c, true) })
    createGridCollider(h.world, data, tops, 8, 0, SEA_ICE_FRICTION)
    h.step(v, 100)
    const after = v.body.translation()
    expect(Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z)).toBeLessThan(0.02)
  })
})

describe('a reload whose ground has risen over the saved spot (#968)', () => {
  // The harness floor is the new ground, at 0. Each vehicle was saved lying on its side and moving,
  // on ground that then lay well below it.
  afterEach(() => { vi.unstubAllGlobals() })
  for (const liquid of [false, true]) it.each(KINDS)(`%s resumes at the same spot, upright on ${liquid ? 'the liquid now over it' : 'the new surface'}`, (kind) => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const h = harness(), level = liquid ? SURFACE : 0
    if (liquid) { h.terrain.liquidHeightAt = () => SURFACE; h.terrain.liquidKindAt = () => 'water' }
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 2, 0))
    v.isLocal = true
    // No pad: from here on, asking for one is the bug.
    const pad = vi.fn(() => ({ position: new THREE.Vector3(0, 2, 0), heading: 0 }))
    h.terrain.spawnPoint = pad; h.terrain.materializationPoint = pad
    const facing = 0.7
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), facing)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2))
    const saved: ResumeSnapshot = {
      version: 1, savedAt: Date.now(), room: 'lobby', seed: worldSeed.value, wasHost: true, world: {}, kind,
      colors: { body: '#123456', accent: '#abcdef' }, p: [120, -15, -40], q: [q.x, q.y, q.z, q.w], v: [8, 0, 3], w: [0, 1, 0],
      wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
    }
    const session = new ResumeSession({ game: h.game as unknown as Game, terrain: h.terrain, player: v, room: 'lobby', saved, storage: { setItem: () => {} }, toast: () => {} })
    const rescues: RescueCause[] = [], off = onRescue(cause => rescues.push(cause))
    try {
      expect(session.restoreOnEntry(true)).toBe(true)
      const at = v.body.translation(), up = () => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
      expect([at.x, at.z]).toEqual([120, -40])
      expect(at.y - v.restHeight()).toBeCloseTo(level, 3)
      expect(up()).toBeCloseTo(1, 5)
      const bounds = new BoundsGuard(v, h.terrain), writes = watchWrites(v)
      for (let i = 0; i < 150; i++) { h.step(v); bounds.postPhysics() }
      expect(writes).toEqual([])
      expect(rescues).toEqual([])
      expect(pad).not.toHaveBeenCalled()
      const after = v.body.translation()
      expect(Math.hypot(after.x - 120, after.z + 40), 'still where it was parked').toBeLessThan(2)
      expect(up()).toBeGreaterThan(0.9)
      if (!liquid) expect(v.contactHeight(), 'on the surface').toBeGreaterThan(-0.5)
    } finally { off(); session.dispose() }
  })
})

describe('a reload by a player who was parked on a drifting ice slab (#1019, #968)', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  // The bugs: ground that rose where the slab used to be takes the player off a slab that is still
  // there; a slab that is gone leaves them under that ground; and anything but physics moves them after.
  it('goes to the slab first, then on top of ground that rose over the spot, then to the spot as saved, and after that only physics moves it', () => {
    const drifting = (): FloePlan => ({ ...driftingFloe(RADIUS), amp: Float32Array.of(40) })
    const visit = (s: ReturnType<typeof scene>, saved: ResumeSnapshot | null) => {
      s.h.terrain.icePlace = v => s.floes.placeOf(v)
      s.h.terrain.icePose = (place, room) => s.floes.poseOfPlace(place, room)
      Object.assign(s.input.state, { brakes: true })
      const kept: string[] = []
      const session = new ResumeSession({ game: s.h.game as unknown as Game, terrain: s.h.terrain, player: s.v, room: 'lobby', saved, storage: { setItem: (_key: string, value: string) => { kept.push(value) } }, toast: () => {} })
      return { session, kept, restored: session.restoreOnEntry(true) }
    }
    const before = scene('buggy', new THREE.Vector3(0, TOP + 5, 0), RADIUS, drifting()), at = before.floes.view()
    before.v.teleport(new THREE.Vector3(at.x[0] + 4, before.floes.topAt(at.x[0] + 4, at.z[0]) + before.v.restHeight(), at.z[0]), 0.7)
    // After the first scene: the physics engine reads its clock from `window` on its very first step.
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const parked = visit(before, null)
    before.step(Math.round(5 / FIXED_DT))
    const spot = before.place()
    parked.session.save(); parked.session.dispose()
    const saved = parseResume(parked.kept[0])!, [x, y, z] = saved.p
    expect(saved.ice, 'saved with its place on the slab').toBeDefined()

    const RISEN = TOP + 4
    for (const [slab, risen] of [[true, true], [false, true], [false, false]]) {
      const now = `slab ${slab ? 'there' : 'gone'}, ground ${risen ? 'risen' : 'as it was'}`
      // Five minutes on: the slab has drifted clear of the spot, and the player starts somewhere else.
      const s = scene('buggy', new THREE.Vector3(300, SEA + 2, 300), RADIUS, slab ? drifting() : emptyFloePlan(4096, SEA), before.time() + 300)
      if (risen) {
        s.h.terrain.heightAt = (px, pz) => Math.max(Math.abs(px - x), Math.abs(pz - z)) < 6 ? RISEN : 0
        s.h.world.createCollider(RAPIER.ColliderDesc.cuboid(6, RISEN / 2, 6).setTranslation(x, RISEN / 2, z).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
      }
      s.step()
      const back = visit(s, saved), b = s.v.body, seat = s.v.restHeight()
      const rescues: RescueCause[] = [], off = onRescue(cause => rescues.push(cause))
      try {
        expect(back.restored, now).toBe(true)
        const p = b.translation()
        if (slab) {
          expect(Math.hypot(p.x - x, p.z - z), `${now}: the slab has moved on`).toBeGreaterThan(RADIUS + 10)
          expect(Math.hypot(s.place().x - spot.x, s.place().z - spot.z), `${now}: its spot on the ice`).toBeLessThan(0.02)
        } else {
          expect(Math.hypot(p.x - x, p.z - z), now).toBeLessThan(0.001)
          expect(p.y, now).toBeCloseTo(risen ? RISEN + seat : y, 3)
        }
        const bounds = new BoundsGuard(s.v, s.h.terrain), writes = watchWrites(s.v)
        for (let i = 0; i < Math.round(3 / FIXED_DT); i++) { s.step(); bounds.postPhysics() }
        expect(writes, now).toEqual([])
        expect(rescues, now).toEqual([])
        const after = b.translation()
        if (slab) expect(Math.hypot(s.place().x - spot.x, s.place().z - spot.z), `${now}: still parked there`).toBeLessThan(0.1)
        else if (risen) expect(after.y, `${now}: still on the ground`).toBeGreaterThan(RISEN)
        else expect(after.y, `${now}: into the water the slab left`).toBeLessThan(y - 0.3)
      } finally { off(); back.session.dispose() }
    }
  }, 60_000)
})
