import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { hoverSubMode } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { swell } from '../../shared/hoverSubParams'
import { createHovercraftPilot } from '../../src/bots/pilot/hovercraft'
import { POD_ARC_S, POD_BREACH_S, POD_BREACH_SPEED, POD_CRUISE_DEPTH, POD_SPRINT_SPEED } from '../../src/bots/play/HoverPodBreach'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { params.set(hoverSubMode.def.id, hoverSubMode.def.default); params.set(swell.def.id, swell.def.default) })

function sea(height: number, pitch = 0, roll = 0) {
  params.set(hoverSubMode.def.id, 1)
  const h = harness()
  h.terrain.liquidKindAt = () => 'water'
  h.terrain.liquidHeightAt = () => 40
  // Calm water: the rocking swell (#716) has its own test.
  params.set(swell.def.id, 0)
  const v = new Hovercraft(h.game, h.terrain, new Vector3(0, 40 + height, 0))
  const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch)
  rotation.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), roll))
  v.body.setRotation(rotation, true)
  v.isLocal = false
  v.wingsOpen = true
  return { ...h, v, body: v.body, dispose() { v.dispose(); h.world.free() } }
}

describe('hovercraft surface crossing', () => {
  it('flies a dry hop the same whatever the dive input: ballast and drive need water', () => {
    // In the air only gravity, the air and the planes act (#716); the tanks and duct do nothing.
    const hop = (dive: number) => {
      const h = sea(2, .12)
      try {
        h.body.setLinvel({ x: 0, y: 2, z: -14 }, true)
        h.body.setAngvel({ x: -.3, y: 0, z: 0 }, true)
        h.v.input.z = dive
        h.v.input.y = 1
        h.step(h.v, 36)
        expect(h.v.wingsOpen).toBe(true)
        const w = h.body.angvel(), l = h.body.linvel()
        return [w.x, w.y, w.z, l.x, l.y, l.z]
      } finally { h.dispose() }
    }
    const rise = hop(1), dive = hop(-1)
    expect(rise.every(Number.isFinite)).toBe(true)
    for (let i = 0; i < rise.length; i++) expect(rise[i]).toBeCloseTo(dive[i], 4)
  })

  it('loads the stern and pitches forward on a shallow nose-up exit', () => {
    const h = sea(.04, .13)
    try {
      h.body.setLinvel({ x: 0, y: 1.4, z: -12 }, true)
      h.step(h.v)
      expect(h.body.userForce().y).toBeGreaterThan(0)
      expect(h.body.userTorque().x).toBeLessThan(0)
    } finally { h.dispose() }
  })

  it('loads the low side on an oblique entry', () => {
    const h = sea(.03, -.22, .27)
    try {
      h.body.setLinvel({ x: 3, y: -7, z: -14 }, true)
      h.step(h.v)
      expect(h.body.userForce().y).toBeGreaterThan(0)
      expect(h.body.userTorque().z).toBeLessThan(0)
    } finally { h.dispose() }
  })

  it('heaves straight up or down at rest as the tanks fill', () => {
    // Pitch under way follows the path (tests/vehicles2/hover-sub-grace-716.test.ts).
    const atRest = (trim: number) => {
      const h = sea(-3)
      try {
        h.v.input.z = trim
        h.step(h.v, 75)
        return { vy: h.body.linvel().y, pitchRate: Math.abs(h.body.angvel().x) }
      } finally { h.dispose() }
    }
    const upRest = atRest(1), downRest = atRest(-1)
    expect(upRest.vy).toBeGreaterThan(.3)
    expect(downRest.vy).toBeLessThan(-.3)
    expect(upRest.pitchRate).toBeLessThan(.2)
    expect(downRest.pitchRate).toBeLessThan(.2)
  })

  it('lets a bot sprint, breach and return to depth control using its real pilot', () => {
    const h = sea(-POD_CRUISE_DEPTH)
    try {
      h.v.botDriven = true
      h.body.setLinvel({ x: 0, y: 0, z: -POD_BREACH_SPEED }, true)
      const pilot = createHovercraftPilot(h.v, h.terrain)
      const drive = (subMode: 'breach' | 'dive') => {
        pilot.drive({
          x: 0, z: -350, speed: POD_SPRINT_SPEED, noReverse: true, subMode, subDepth: POD_CRUISE_DEPTH,
          pose: { pos: h.body.translation(), linvel: h.body.linvel(), rot: h.body.rotation() },
        }, h.v.input, FIXED_DT)
        h.step(h.v)
      }
      for (let i = 0; i < 2 / FIXED_DT; i++) drive('dive')
      expect(-h.body.linvel().z).toBeGreaterThanOrEqual(POD_BREACH_SPEED)
      expect(h.body.translation().y).toBeLessThan(38.5)
      for (let i = 0; i < POD_BREACH_S / FIXED_DT && h.body.translation().y <= 40.65; i++) drive('breach')
      expect(h.body.translation().y).toBeGreaterThan(40.65)
      expect(h.v.wingsOpen).toBe(true)
      for (let i = 0; i < POD_ARC_S / FIXED_DT && h.body.translation().y >= 39.5; i++) drive('dive')
      expect(h.body.translation().y).toBeLessThan(39.5)
      expect(h.v.wingsOpen).toBe(true)
    } finally { h.dispose() }
  })
})
