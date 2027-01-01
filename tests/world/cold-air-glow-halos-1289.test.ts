import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityLevel } from '../../src/core/quality'
import { coldLampGain } from '../../src/world/coldAir'
import { celebrationById } from '../../src/world/creatures/celebrations'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { activeFestiveStructures } from '../../src/world/yetiCamp/celebration'
import { createCampAir } from '../../src/world/yetiCamp/coldAir'

it('keeps light out of empty doorways when a celebration changes, and out of daylight', () => {
  const air = createCampAir((x, z) => .04 * x - .08 * z)
  const { mesh } = air
  try {
    expect(mesh.material.blending).toBe(THREE.AdditiveBlending)
    expect(mesh.material.depthWrite).toBe(false)
    expect(mesh.material.depthTest).toBe(true)
    for (const cycle of [celebrationById('christmas')!, celebrationById('holi')!, null]) {
      air.update(30, 1, 12, cycle)
      expect(mesh.visible).toBe(true)
      const doors = activeFestiveStructures(cycle).filter(k => k.endsWith('Tent') || k === 'presentHut')
      expect(mesh.geometry.drawRange.count / 6).toBe(1 + doors.length)
    }
    air.update(31, 0, 12, celebrationById('christmas')!)
    expect(mesh.visible).toBe(false)
  } finally {
    air.dispose()
  }
  expect(trackedAcrossWater().has(mesh)).toBe(false)
})

it('limits headlight scatter to lit, above-water lamps in cold worlds across quality changes', () => {
  const original = qualityLevel.value
  try {
    for (const tier of [2, 3, 4, 5]) {
      params.set(qualityLevel.def.id, tier)
      for (const look of [LOOK_GLACIAL, LOOK_ALPINE]) {
        expect(coldLampGain(look, 1, 1, -1)).toBeGreaterThan(0)
        expect(coldLampGain(look, 0, 1, -1)).toBe(0)
        expect(coldLampGain(look, 1, 0, -1)).toBe(0)
        expect(coldLampGain(look, 1, 1, 1)).toBe(0)
      }
      expect(coldLampGain(0, 1, 1, -1)).toBe(0)
    }
  } finally {
    params.set(qualityLevel.def.id, original)
  }
})
