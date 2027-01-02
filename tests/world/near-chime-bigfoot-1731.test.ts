import { expect, it } from 'vitest'
import { SkinnedMesh } from 'three/webgpu'
import { presetFor } from '../../src/core/quality'
import { createBigfoot } from '../../src/world/creatures/bigfoot'
import { bigfootLevel } from '../../src/world/creatures/bigfootAlpine'
import { chimeLevel } from '../../src/world/creatures/obsidianFauna/chimeSite'

it('keeps the coarse shapes of the choir and Bigfoot beyond 25 m', () => {
  for (const [profile, level] of [['mobile', 2], ['desktop', 3], ['desktop', 4]] as const) {
    const preset = presetFor(level, profile)
    const chime = (m: number) => chimeLevel(m*m, profile === 'mobile', Number(preset['fauna.range']), Number(preset['fauna.detail']))
    const walker = (m: number) => bigfootLevel(m, Number(preset['fauna.residentNear']), Number(preset['fauna.residentMid']))
    for (const shape of [chime, walker]) {
      expect([24, 24.99, 25].map(shape)).toEqual([1, 1, 1])
      expect(shape(100)).toBe(2)
    }
    expect(chime(1)).toBe(0)
    const full = Number(preset['fauna.residentNear'])
    if (full > 0) expect(walker(full - .01)).toBe(0)
    expect(walker(full)).toBe(1)
  }
  // A player can ask for a longer full coat than the plain coat setting allows.
  expect(bigfootLevel(39, 40, 20)).toBe(0)
  expect(bigfootLevel(45, 40, 20)).toBe(1)
})

it('draws the middle coat at 24 m on the phone and desktop', () => {
  for (const [profile, level] of [['mobile', 2], ['desktop', 3]] as const) {
    const preset = presetFor(level, profile)
    const model = createBigfoot({ mobile: profile === 'mobile' })
    try {
      model.setLevel(bigfootLevel(24, Number(preset['fauna.residentNear']), Number(preset['fauna.residentMid'])))
      let drawn = 0
      model.object.traverseVisible(mesh => {
        if (mesh instanceof SkinnedMesh) drawn += mesh.geometry.index!.count / 3
      })
      expect(drawn).toBeGreaterThan(0)
      expect(drawn).toBe(model.triangles[1])
    } finally { model.dispose() }
  }
})
