import { afterEach, describe, expect, it } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import { LEVELS, presetFor, type QualityLevel, type QualityProfile } from '../../src/core/quality'
import { postMistLevel, postMistMatch } from '../../src/fx/post/params'
import { FroxelFogNode } from '../../src/fx/post/froxelFog'
import { froxelGrid } from '../../src/fx/post/froxelGrid'
import type { FroxelSunInputs } from '../../src/fx/post/froxelSun'
import { aerialLive } from '../../src/world/sky/aerialPerspective'
import { aerialDensityNow, aerialHeightNow } from '../../src/world/weather/fog'
import { addedMistDensity, mistMatch, sceneMistDensity, setVolumeMistShare } from '../../src/world/weather/mistLayer'
import { atmosphereValue } from '../../src/world/weather/params'

// The owner's rule for #954: fog is equally thick at every graphics level, and the upper levels only light
// it better. What a player would see if these broke: the far shore clearing or hazing over on a level step.
const saved = new Map<string, ParamValue>()
const set = (id: string, value: ParamValue) => { if (!saved.has(id)) saved.set(id, params.get(id)!.value); params.set(id, value) }
const aerialWas = aerialLive.on
afterEach(() => {
  for (const [id, value] of saved) params.set(id, value)
  saved.clear()
  aerialLive.on = aerialWas
  setVolumeMistShare(0)
})

const match = (value: number) => set(postMistMatch.def.id, value)
const levels = Object.keys(LEVELS).map(Number) as QualityLevel[]
const applyLevel = (level: QualityLevel, profile: QualityProfile) => {
  for (const [id, value] of Object.entries(presetFor(level, profile))) set(id, value)
}

describe('the added mist is the same at every level (#954)', () => {
  it('leaves the scene as shipped by default, whatever the volume draws', () => {
    expect(postMistMatch.def.default).toBe(0)
    aerialLive.on = 1
    match(0)
    for (const share of [0, 0.5, 1]) { setVolumeMistShare(share); expect(aerialDensityNow()).toBe(0) }
  })

  it.each(['desktop', 'mobile'] as const)('gives every level the mist the volume lights (%s)', (profile) => {
    aerialLive.on = 1
    match(1)
    const mist = addedMistDensity(atmosphereValue())
    expect(mist).toBeGreaterThan(0)
    for (const level of levels) {
      applyLevel(level, profile)
      for (const share of [0, 1]) { setVolumeMistShare(share); expect(aerialDensityNow(), `level ${level}`).toBeCloseTo(mist, 12) }
    }
  })

  it('gives no level any mist when it is set to none', () => {
    aerialLive.on = 1
    match(2)
    for (const share of [0, 1]) { setVolumeMistShare(share); expect(aerialDensityNow()).toBe(0) }
  })

  it('fades in with the volume where a level draws less of it, and never goes past the whole', () => {
    match(1)
    set(postMistLevel.def.id, 0)
    const whole = addedMistDensity(1)
    let last = -1
    for (const share of [0, 0.25, 0.5, 0.75, 1]) {
      setVolumeMistShare(share)
      const now = sceneMistDensity(1)
      expect(now).toBeGreaterThan(last)
      last = now
    }
    expect(last).toBeCloseTo(whole, 12)
    setVolumeMistShare(0)
    expect(sceneMistDensity(1)).toBe(0)
    for (const bad of [NaN, -2, 9]) {
      setVolumeMistShare(bad)
      expect(sceneMistDensity(1)).toBeGreaterThanOrEqual(0)
      expect(sceneMistDensity(1)).toBeLessThanOrEqual(whole)
    }
  })

  it('draws none on a world without air, and reads any other setting as shipped', () => {
    match(1)
    expect(sceneMistDensity(0)).toBe(0)
    expect(sceneMistDensity(-1)).toBe(0)
    for (const other of [NaN, 0.5, 3, -1]) expect(mistMatch(other)).toBe(0)
  })

  it('lights the mist where the scene draws it: at the same height', () => {
    const inputs = { source: { sunDirection: { x: 0, y: 1, z: 0 } }, light: () => null, shadowsEnabled: () => false, reversedDepth: false, mistMatch: 1 } as unknown as FroxelSunInputs
    const node = new FroxelFogNode(froxelGrid(8)!, new PerspectiveCamera(), undefined, inputs)
    try {
      const sun = (node as unknown as { sun: { update(air: number): void; mist: { value: number }; invHeight: { value: number } } }).sun
      sun.update(1)
      expect(sun.mist.value).toBeCloseTo(addedMistDensity(1), 12)
      expect(1 / sun.invHeight.value).toBeCloseTo(aerialHeightNow(), 6)
    } finally { node.dispose() }
  })
})
