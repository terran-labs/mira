/**
 * Shots under water (#733). The owner, 15 December 2026: "Lasers should be much, much more gentler
 * underwater. More like little glowing clouds... Slower. Less splashes and bursts" and, of the red
 * laser, "Bring it back, but have it be gentler". The coordinator's decisions the same day: nothing
 * is shoved under water, a direct hit included; tags still count; every player sees the same shot.
 *
 * Bugs these catch:
 *  - a shot under water flying at its air speed, or two clients disagreeing on where it is;
 *  - Plasma Thunder fizzling at the nose when fired under water (the old quench), or detonating,
 *    skipping or bursting under water (the owner, 26 November 2026: "The red laser should not
 *    detonate underwater");
 *  - a shot fired from below that never picks up its air speed where it leaves the water;
 *  - any shove under water: an impact on the seabed pushing vehicles (the old Blast.at gap), or a
 *    hit that is not soft;
 *  - the room refusing a fair hit that came slowly through the water.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { ShotInfo } from '../../shared/protocol'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Lasers, type LaserHooks } from '../../src/gear/Lasers'
import { laserLifetime, laserSpeed, laserWaterRange, laserWaterSpeed, underwaterSeconds } from '../../src/gear/params'
import { bigRedSpeed, bigRedWaterSpeed } from '../../src/gear/bigRedParams'
import { surfacedAt, type V3 } from '../../src/gear/thunderRules'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'

beforeAll(initPhysics)
afterEach(() => vi.unstubAllGlobals())

const SHOOTER = 7
/** Open sea, its surface at 1 m, everywhere. */
const SEA = () => 1

interface Log { hits: { victim: number; red: boolean; soft?: boolean }[]; impacts: number; worldHits: number; detonations: number; bursts: number; quenches: number }

function world(hooks: Partial<LaserHooks> = {}, sea: (x: number, z: number) => number = SEA, kind: 'water' | 'lava' = 'water') {
  const physics = createWorld(0)
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  // A seabed 40 m down.
  physics.createCollider(RAPIER.ColliderDesc.cuboid(4000, 0.5, 4000).setTranslation(0, -40.5, 0))
  const game = { world: physics, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: {}, time: 0, renderer: { toneMappingExposure: 1 } } as unknown as Game
  const log: Log = { hits: [], impacts: 0, worldHits: 0, detonations: 0, bursts: 0, quenches: 0 }
  const terrain = { liquidHeightAt: sea, liquidLevelAt: sea, liquidKindAt: (x: number, z: number) => (Number.isFinite(sea(x, z)) ? kind : null), heightAt: () => -40, surfaceAt: () => 'rock' as const }
  const lasers = new Lasers(game, {
    bodyOf: () => undefined, judgedId: () => null, isVehicleBody: () => false,
    onHit: (_s, _shot, victim, _at, _dir, red, soft) => log.hits.push(soft ? { victim, red, soft } : { victim, red }),
    // Every push a shot gives, tag or Thunder, at any share: none may come from under water.
    onImpact: () => { log.impacts++ },
    onWorldHit: () => { log.worldHits++ },
    onDetonate: () => { log.detonations++ },
    onQuench: () => { log.quenches++ },
    onBurst: () => { log.bursts++ },
    terrain: () => terrain,
    ownsShot: () => true,
    ...hooks,
  })
  const run = (steps: number) => { for (let i = 0; i < steps; i++) { lasers.fixedUpdate(FIXED_DT); physics.step(); (game as { time: number }).time += FIXED_DT } }
  return { physics, scene: game.scene, lasers, log, run }
}

const shot = (o: V3, d: V3, red: boolean): ShotInfo => ({ id: 1, o, d, boost: 0, t: 0, ...(red ? { k: 'red' as const } : {}) })
const speedOf = (v: THREE.Vector3) => v.length()
const isComet = (obj: THREE.Object3D) => obj instanceof THREE.Mesh
  && !Array.isArray(obj.material) && obj.material.name === 'gear underwater comet'

describe('the surfacing rule', () => {
  it('finds where a rising flight leaves the water, and is null for one that stays under', () => {
    const flat = () => 1
    expect(surfacedAt([0, -3, 0], [0, -2, -10], flat)).toBeNull()
    expect(surfacedAt([0, 2, 0], [0, 3, -10], flat)).toBe(0)
    const t = surfacedAt([0, 0, 0], [0, 2, -10], flat)!
    expect(2 * t).toBeGreaterThanOrEqual(1)
    expect(2 * t).toBeLessThan(1.01)
    // A trough between the ends lets a level flight out there.
    const trough = (_x: number, z: number) => (z < -4 && z > -6 ? -0.5 : 1)
    expect(surfacedAt([0, 0, 0], [0, 0, -10], trough)).not.toBeNull()
  })
})

describe.each([false, true])('a shot under water (Thunder: %s)', (red) => {
  const waterSpeed = () => (red ? bigRedWaterSpeed.value : laserWaterSpeed.value)
  const airSpeed = () => (red ? bigRedSpeed.value : laserSpeed.value)

  it('keeps the last wet frame soft and grows the beam from the exit, even between steps (#1836)', () => {
    const w = world()
    const { lasers } = w
    try {
      // Half a wet step from the surface. The first physics tick ends at the crossing.
      const rise = 0.6 * waterSpeed() * FIXED_DT
      lasers.spawn(SHOOTER, shot([0, SEA() - rise / 2, 0], [0, 0.6, -0.8], red))
      w.run(1)
      const exit = lasers.shotState(SHOOTER, 1)!
      expect(exit.under).toBe(false)
      for (const alpha of [0, 0.5, 1]) {
        lasers.update(FIXED_DT, alpha)
        expect(lasers.drawnSpan(SHOOTER, 1)).toBeNull()
        expect(w.scene.children.some(o => isComet(o) && o.visible && trackedAcrossWater().get(o) === 'below')).toBe(true)
      }
      w.run(1)
      let length = 0
      for (const alpha of [0.25, 0.5, 1]) {
        lasers.update(FIXED_DT, alpha)
        const { tail, head } = lasers.drawnSpan(SHOOTER, 1)!
        expect(tail.distanceTo(exit.pos)).toBeLessThan(1e-5)
        expect(head.y).toBeGreaterThan(exit.pos.y)
        expect(head.distanceTo(tail)).toBeGreaterThan(length)
        length = head.distanceTo(tail)
      }
      // A free bolt must eventually leave the waterline behind.
      w.run(Math.ceil(40 / (airSpeed() * FIXED_DT)))
      lasers.update(FIXED_DT, 1)
      expect(lasers.drawnSpan(SHOOTER, 1)!.tail.y).toBeGreaterThan(exit.pos.y)
    } finally { lasers.dispose() }
  })

  it('draws one continuous glow during flight and removes it on exit without leaving beads', () => {
    const w = world()
    w.lasers.spawn(SHOOTER, shot([0, -3, 0], [0, 0.6, -0.8], red))
    const flightSteps = Math.ceil(3 / (0.6 * waterSpeed() * FIXED_DT))
    for (let i = 0; i < flightSteps; i++) {
      w.run(1)
      w.lasers.update(FIXED_DT, 1)
    }
    const comets = w.scene.children.filter(isComet)
    expect(comets).toHaveLength(1)
    expect(comets[0].visible).toBe(true)
    expect(trackedAcrossWater().get(comets[0])).toBe('below')
    expect(w.lasers.moteCount).toBe(0)
    // Cross at most the remaining metre of water and advance the visual to the air beam.
    w.run(Math.ceil((2 / (0.6 * waterSpeed())) / FIXED_DT))
    w.lasers.update(FIXED_DT, 1)
    expect(w.lasers.shotState(SHOOTER, 1)?.under).toBe(false)
    expect(w.scene.children.some(isComet)).toBe(false)
    expect(trackedAcrossWater().has(comets[0])).toBe(false)
    expect(w.lasers.moteCount).toBe(0)
    w.lasers.dispose()
  })

  it('fired under water, flies at the underwater speed, the same for the shooter and an onlooker, and never goes off', () => {
    const shooter = world(), onlooker = world({ ownsShot: () => false })
    const s = shot([0, -10, 0], [0, 0, -1], red)
    shooter.lasers.spawn(SHOOTER, s); onlooker.lasers.spawn(SHOOTER, s)
    shooter.run(60); onlooker.run(60)
    const a = shooter.lasers.shotState(SHOOTER, 1)!, b = onlooker.lasers.shotState(SHOOTER, 1)!
    expect(a.under).toBe(true)
    expect(speedOf(a.vel)).toBeCloseTo(waterSpeed(), 6)
    expect(b.pos.toArray()).toEqual(a.pos.toArray())
    // About a second of flight at the slow speed, not the air speed.
    expect(-a.pos.z).toBeGreaterThan(waterSpeed() * 0.8)
    expect(-a.pos.z).toBeLessThan(waterSpeed() * 1.2)
    for (const w of [shooter, onlooker]) expect([w.log.detonations, w.log.bursts, w.log.quenches, w.log.impacts]).toEqual([0, 0, 0, 0])
  })

  it('fades away once it has run its reach under water, with no burst and no push', () => {
    const w = world()
    w.lasers.spawn(SHOOTER, shot([0, -10, 0], [0, 0, -1], red))
    const seconds = laserWaterRange.value / waterSpeed()
    w.run(Math.ceil((seconds + 0.5) / FIXED_DT))
    expect(w.lasers.shotState(SHOOTER, 1)).toBeNull()
    expect([w.log.detonations, w.log.bursts, w.log.impacts, w.log.worldHits]).toEqual([0, 0, 0, 0])
  })

  it('fired from the air into the sea, slows where it goes in, and agrees on that point everywhere', () => {
    const shooter = world(), onlooker = world({ ownsShot: () => false })
    const s = shot([0, 6, 0], [0, -0.2, -1], red)
    shooter.lasers.spawn(SHOOTER, s); onlooker.lasers.spawn(SHOOTER, s)
    shooter.run(30); onlooker.run(30)
    const a = shooter.lasers.shotState(SHOOTER, 1)!
    expect(a.under).toBe(true)
    expect(a.pos.y).toBeLessThan(1)
    expect(speedOf(a.vel)).toBeCloseTo(waterSpeed(), 6)
    expect(onlooker.lasers.shotState(SHOOTER, 1)!.pos.toArray()).toEqual(a.pos.toArray())
    expect([shooter.log.detonations, shooter.log.bursts, shooter.log.quenches]).toEqual([0, 0, 0])
  })

  it('fired from below toward the surface, picks up its air speed where it leaves the water', () => {
    const w = world()
    // 2 m down, climbing gently: out within a second at the slow speed.
    w.lasers.spawn(SHOOTER, shot([0, -1, 0], [0, 0.6, -0.8], red))
    w.run(60)
    const a = w.lasers.shotState(SHOOTER, 1)
    // Either still flying in the air at its air speed, or already gone a long way off.
    if (a) {
      expect(a.under).toBe(false)
      expect(a.pos.y).toBeGreaterThan(1)
      if (!red) expect(speedOf(a.vel)).toBeGreaterThan(airSpeed() * 0.9)
      else expect(speedOf(a.vel)).toBeCloseTo(airSpeed(), 6)
    }
    expect(w.log.quenches).toBe(0)
  })

  it('ends on the seabed in a soft bloom that pushes nothing: no impact push, no flora shove', () => {
    const w = world()
    const impact = vi.spyOn(w.lasers.fx, 'impact')
    w.lasers.spawn(SHOOTER, shot([0, -30, 0], [0, -1, 0], red))
    w.run(Math.ceil(3 / FIXED_DT))
    expect(w.lasers.shotState(SHOOTER, 1)).toBeNull()
    expect(impact).not.toHaveBeenCalled()
    expect([w.log.impacts, w.log.worldHits, w.log.detonations, w.log.bursts]).toEqual([0, 0, 0, 0])
    w.lasers.update(0.016, 1)
    expect(w.lasers.moteCount).toBeGreaterThan(0)
  })

  it('tags a vehicle it meets under water softly: a tag, never Thunder, and no shove', () => {
    let handle = -1
    const w = world({ judgedId: (h) => (h === handle ? 41 : null) })
    const body = w.physics.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -10, -6))
    w.physics.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.6, 1), body)
    w.physics.step()
    handle = body.handle
    w.lasers.spawn(SHOOTER, shot([0, -10, 0], [0, 0, -1], red))
    w.run(120)
    expect(w.log.hits).toEqual([{ victim: 41, red: false, soft: true }])
    expect([w.log.impacts, w.log.detonations, w.log.bursts]).toEqual([0, 0, 0])
  })
})

describe('lava is unchanged', () => {
  it('still quenches Plasma Thunder fired into lava', () => {
    const w = world({}, (_x, z) => (z < -40 ? 1 : -Infinity), 'lava')
    w.physics.createCollider(RAPIER.ColliderDesc.cuboid(2000, 0.5, 2000).setTranslation(0, -0.5, 0))
    w.lasers.spawn(SHOOTER, shot([0, 3, 0], [0, -0.04, -1], true))
    w.run(300)
    expect(w.log.quenches).toBe(1)
    expect(w.log.detonations).toBe(0)
  })
})

describe('the room', () => {
  it('waits for a slow shot under water: the longest time under water is its reach at the slower speed', () => {
    expect(underwaterSeconds(30, 10, 7)).toBeCloseTo(30 / 7, 9)
    expect(underwaterSeconds(laserWaterRange.value, laserWaterSpeed.value, bigRedWaterSpeed.value) * 1000)
      .toBeGreaterThanOrEqual(laserWaterRange.value / Math.min(laserWaterSpeed.value, bigRedWaterSpeed.value) * 1000 - 1e-6)
    // A shot that crosses into the sea at the end of its air life and drifts its whole reach still
    // lands inside the window the room now allows.
    const air = laserLifetime(laserSpeed.value)
    const latest = air + laserWaterRange.value / bigRedWaterSpeed.value
    expect(latest).toBeLessThanOrEqual(air + underwaterSeconds(laserWaterRange.value, laserWaterSpeed.value, bigRedWaterSpeed.value) + 1)
  })
})
