import { afterEach, describe, expect, it } from 'vitest'
import type { WebGPURenderer } from 'three/webgpu'
import { params } from '../../shared/params'
import { flashSwitches } from '../../src/core/flashSwitches'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { newCreaturePose, type CreaturePose } from '../../src/world/creatures/pose'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import {
  SNOW_DEFORM_MAX_BRUSHES, SNOW_DEFORM_WORDS, SnowDeformSystem,
  snowDeformSharedBuffer, type SnowDeformVehicle,
} from '../../src/world/terrain/snowDeform'

const saved = params.snapshot('all'), enabled = flashSwitches.snowDeform1
let field: SnowDeformSystem
afterEach(() => {
  field.dispose()
  flashSwitches.snowDeform1 = enabled
  params.applySnapshot(saved)
})

function stage() {
  field = new SnowDeformSystem()
  flashSwitches.snowDeform1 = true
  params.set(qualityProfile.def.id, 2)
  params.set(qualityLevel.def.id, 3)
  const pose = newCreaturePose(2)
  pose.moving = true
  pose.feet[0].z = .27
  pose.feet[1].z = -.27
  const state = { passes: 0, visits: 0, scale: 1, snow: true, look: LOOK_GLACIAL as number, cam: 0, webgpu: true }
  const family = {
    visitYetiFeet(visit: (p: CreaturePose, scale: number, slot: number) => void, outdoors?: boolean) {
      expect(outdoors).toBe(true)
      state.visits++
      visit(pose, state.scale, 1)
    },
  }
  const step = (vehicles: SnowDeformVehicle[] = [], dt = 1/60) => {
    const renderer = { backend: { isWebGPUBackend: state.webgpu }, compute() { state.passes++ } } as unknown as WebGPURenderer
    field.update(renderer, dt, state.cam, 0, state.look, vehicles, () => 0, () => state.snow, 0, 0, family, 512)
    return field.stats().brushesLastFrame
  }
  const data = () => (field as unknown as { brushData: Float32Array }).brushData
  return { pose, state, step, data }
}

describe('Yeti soles share the toroidal rut field (#1286, #1576)', () => {
  it('separates both feet, skips held plants and stamps the final landing without sweeping a stride', () => {
    const { pose, step, data, state } = stage()
    expect(step()).toBe(2)
    const b = data()
    expect(b[11]).toBe(-b[23])
    expect(b[11]).not.toBe(0)
    expect(b[1]).toBeGreaterThan(b[4])
    expect(b[13]).toBeLessThan(-b[16])
    expect(b[6]).toBeGreaterThan(0)
    expect(step()).toBe(0)
    expect(state.passes).toBe(1)
    const foot = pose.feet[1]
    foot.stance = 0
    foot.x = .7
    expect(step()).toBe(0)
    foot.x = 1.4
    foot.stance = 1
    pose.moving = false
    expect(step()).toBe(1)
    expect(data()).toBe(b)
    expect(b[0]).toBeGreaterThanOrEqual(foot.x)
    expect(b[2]).toBeGreaterThan(b[0])
    expect(b[23]).toBe(b[11])
    expect(step()).toBe(0)
  })

  it('scales the heel, depth and rim, with continuous placement across a world seam', () => {
    const { pose, state, step, data } = stage()
    step()
    const adult = data().slice(0, 7)
    state.scale = .5
    state.cam = 255
    pose.feet[0].x = -255
    expect(step()).toBe(1)
    expect(data()[0]).toBeCloseTo(257, 1)
    for (const i of [4, 5, 6]) expect(data()[i]).toBeLessThan(adult[i])
    field.clear()
    expect(step()).toBe(1)
  })

  it('rejects sitting, lifted, underground, nonfinite, distant and non-snow contacts', () => {
    const { pose, state, step, data } = stage()
    pose.moving = false
    expect(step()).toBe(0)
    pose.moving = true
    const [a, b] = pose.feet
    a.lift = .08; b.y = -5
    expect(step()).toBe(0)
    a.lift = 0; a.x = NaN; b.x = 50; b.y = 0
    expect(step()).toBe(0)
    a.x = 2; b.x = 2; state.snow = false
    expect(step()).toBe(0)
    expect(data().every(Number.isFinite)).toBe(true)
  })

  it('keeps all wheel patches at saturation, then admits the pending foot in the same dispatch', () => {
    const { step, data, state, pose } = stage()
    const wheels = Array.from({ length: SNOW_DEFORM_MAX_BRUSHES }, () => ({ x: 1, y: .4, z: 0, radius: .4, width: .4 }))
    const v = {
      body: {
        isValid: () => true, translation: () => ({ x: 0, y: 0, z: 0 }),
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), linvel: () => ({ x: 0, y: 0, z: 1 }),
      },
      getWaterWheels: () => wheels,
    }
    expect(step([v])).toBe(wheels.length)
    const buffer = snowDeformSharedBuffer(), b = data()
    expect(b[b.length - 1]).toBe(0)
    wheels.pop()
    expect(step([v])).toBe(wheels.length + 1)
    expect(b[b.length - 1]).not.toBe(0)
    expect(b[11]).toBe(0)
    expect(step([v])).toBe(wheels.length + 1)
    expect(step([v])).toBe(wheels.length)
    // The same patch of land must support both the rig's soles and Omega's tyres.
    pose.feet[0].x++
    wheels.pop()
    expect(step([v])).toBe(wheels.length + 1)
    expect(state.passes).toBe(5)
    expect(snowDeformSharedBuffer()).toBe(buffer)
    expect(field.vramBytes).toBe(SNOW_DEFORM_WORDS * 4 + b.byteLength)
  })

  it('never visits feet or schedules work off probe, off snow, on mobile or WebGL, and leaves Alpine to vehicles', () => {
    const { state, step } = stage()
    flashSwitches.snowDeform1 = false
    step()
    flashSwitches.snowDeform1 = true
    params.set(qualityProfile.def.id, 1)
    step()
    params.set(qualityProfile.def.id, 2)
    state.webgpu = false
    step()
    state.webgpu = true
    state.look = 0
    step()
    expect(field.vramBytes).toBe(0)
    expect(state.passes).toBe(0)
    state.look = LOOK_ALPINE
    expect(step()).toBe(0)
    state.look = LOOK_GLACIAL
    expect(step([], 0)).toBe(0)
    expect(state.visits).toBe(0)
  })
})
