import { describe, expect, it } from 'vitest'
import {
  absorbCreatureShieldLaser,
  absorbCreatureShieldShot,
  createCreatureShieldState,
  createShieldBounce,
  stepCreatureShield,
  type ShieldActor,
} from '../../src/world/creatures/shield'
import { asideTarget, visitTarget } from '../../src/world/creatures/visit'
import { creaturePose, creatureStanding, newCreaturePose } from '../../src/world/creatures/pose'
import { keelBow, keelClearance, keelWeight } from '../../src/world/seabed/keelBend'
import { generateTerrain } from '../../src/world/terrain/generate'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { identityFaunaFrame } from '../../src/world/creatures/worldFauna/species'
import * as THREE from 'three/webgpu'

describe('creatures and seabed toroidal wrap-seam & non-finite resilience', () => {
  it('triggers defensive Zorb shields cleanly across the ±1024 m world wrap seam for vehicles, laser impacts, and live shots', () => {
    const wrapSize = 2048
    const actor: ShieldActor = { x: 1023.4, y: 10, z: 25, radius: 1.1, naturalEscape: false }

    // Vehicle approaching from across the seam at x = -1023.4 (true wrapped distance = 1.2 m < 1.1 + 1.5 m).
    const state = createCreatureShieldState()
    const bounce = createShieldBounce()
    const hit = stepCreatureShield(
      state,
      actor,
      [{ id: 7, x: -1023.4, y: 10, z: 25, vx: -8, vy: 0, vz: 0, radius: 1.5 }],
      10,
      1.0,
      bounce,
      undefined,
      undefined,
      wrapSize,
    )
    expect(hit).toBe(true)
    expect(bounce.vehicleId).toBe(7)
    // Outward normal from +1023.4 toward wrapped image +1024.6 is +X, so rebound pushes +X cleanly.
    expect(bounce.vx).toBeGreaterThan(2)
    expect(Number.isFinite(bounce.vx + bounce.vy + bounce.vz + bounce.wx + bounce.wy + bounce.wz)).toBe(true)

    // Laser impact landing at x = -1023.6 (wrapped delta = +1.0 m) triggers localized shield pulse.
    const laserState = createCreatureShieldState()
    const laserHit = absorbCreatureShieldLaser(laserState, actor, -1023.6, 10, 25, 0.5, 12, wrapSize)
    expect(laserHit).toBe(true)
    expect(laserState.pulseSeq).toBe(1)
    expect(laserState.impactX).toBeGreaterThan(0.9)

    // Live in-flight shot crossing x = -1023.5 (wrapped delta = +1.1 m) intercepts cleanly.
    const shotState = createCreatureShieldState()
    const shotHit = absorbCreatureShieldShot(shotState, actor, -1023.5, 10, 25, -40, 0, 0, 1 / 60, 14, wrapSize)
    expect(shotHit).toBe(true)
    expect(shotState.pulseSeq).toBe(1)
  })

  it('keeps creature poses, visits, aside targets, Alpine fauna update, and seabed keelBend finite on NaN/Infinity inputs', () => {
    // Seabed keelBend non-finite guards
    expect(keelWeight(NaN, 0)).toBe(0)
    expect(keelClearance(NaN, 5, 1)).toBe(Infinity)
    const bow = keelBow(4, 0.5, 3, 1.5, NaN)
    expect(Number.isFinite(bow.aside + bow.height)).toBe(true)

    // Real Alpine terrain fauna lifecycle + NaN update resilience
    const alpine = PLANETS.find((p) => p.id === 'alpine')!
    const data = generateTerrain(4, settingsForRecipe(alpine), { resolution: 129 })
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 20, 0)
    const fakeGame = { scene, camera, isPaused: false } as unknown as Parameters<typeof createAlpineFauna>[0]
    const fauna = createAlpineFauna(
      fakeGame,
      (x, z) => sampler.heightAt(x, z),
      () => 0,
      false,
      undefined,
      identityFaunaFrame(),
      undefined,
      undefined,
      data.size,
    )
    try {
      fauna.update(NaN)
      fauna.update(Infinity)
      fauna.update(1)

      const pose = newCreaturePose(4)
      creaturePose(fauna.creatures, 0, 0, NaN, (x, z) => sampler.heightAt(x, z), pose)
      expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.roll)).toBe(true)

      const seat = { x: 0, z: 0, hx: 1, hz: 0 }
      expect(creatureStanding(fauna.creatures, 0, 0, NaN, seat)).toBe(-1)
      expect(visitTarget(fauna.creatures.groups[0], 0, seat, NaN, Infinity)).toBeUndefined()
      expect(asideTarget(fauna.creatures.groups[0], 0, seat, NaN, 0)).toBeUndefined()
    } finally {
      fauna.dispose()
    }
  })
})
