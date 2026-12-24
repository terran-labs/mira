import { afterEach, describe, expect, it } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import { LEVELS, presetFor, type QualityLevel, type QualityProfile } from '../../src/core/quality'
import { postMistMatch } from '../../src/fx/post/params'
import { FroxelFogNode } from '../../src/fx/post/froxelFog'
import { froxelGrid } from '../../src/fx/post/froxelGrid'
import type { FroxelSunInputs } from '../../src/fx/post/froxelSun'
import { aerialLive } from '../../src/world/sky/aerialPerspective'
import { aerialDensityNow, aerialHeightNow } from '../../src/world/weather/fog'
import { addedMistDensity, mistMatch, sceneMistDensity } from '../../src/world/weather/mistLayer'
import { atmosphereValue } from '../../src/world/weather/params'
// These two register settings the volume's light depends on.
import '../../src/world/weather/terrainShade'
import '../../src/vehicles/effects/cones'

// The owner's rule for #954: fog is equally thick at every graphics level, and the upper levels only light
// it better. What a player would see if these broke: the far shore clearing or hazing over on a level step.
const saved = new Map<string, ParamValue>()
const set = (id: string, value: ParamValue) => { if (!saved.has(id)) saved.set(id, params.get(id)!.value); params.set(id, value) }
const aerialWas = aerialLive.on
afterEach(() => {
  for (const [id, value] of saved) params.set(id, value)
  saved.clear()
  aerialLive.on = aerialWas
})

const match = (value: number) => set(postMistMatch.def.id, value)
const levels = Object.keys(LEVELS).map(Number) as QualityLevel[]
const applyLevel = (level: QualityLevel, profile: QualityProfile) => {
  for (const [id, value] of Object.entries(presetFor(level, profile))) set(id, value)
}

describe('the added mist is the same at every level (#954)', () => {
  it('leaves the scene as shipped by default', () => {
    expect(postMistMatch.def.default).toBe(0)
    aerialLive.on = 1
    match(0)
    expect(aerialDensityNow()).toBe(0)
  })

  it.each(['desktop', 'mobile'] as const)('gives every level the mist the volume lights (%s)', (profile) => {
    aerialLive.on = 1
    match(1)
    const mist = addedMistDensity(atmosphereValue())
    expect(mist).toBeGreaterThan(0)
    for (const level of levels) {
      applyLevel(level, profile)
      expect(aerialDensityNow(), `level ${level}`).toBeCloseTo(mist, 12)
    }
  })

  // While the volume fades out below its lowest level it still reads these live. If one of them changed on
  // the step, the mist would change in that frame and the fade would play over a different fog.
  it.each(['desktop', 'mobile'] as const)('reads nothing live that the step below the volume changes (%s)', (profile) => {
    const slices = (level: QualityLevel) => Number(presetFor(level, profile)['post.froxelSlices'])
    const lowest = levels.find(level => slices(level) > 0)!
    expect(lowest).toBeGreaterThan(0)
    const live = [
      'gfx.fogBanks', 'light.headlightCones', 'light.landShadow', 'post.froxelLampGain', 'post.froxelLampForward', 'post.volumetricFogAmbient',
      'post.volumetricFogAnisotropy', 'post.volumetricFogDensity', 'post.volumetricFogDistance', 'post.volumetricFogHeight',
      'post.volumetricFogLook', 'post.volumetricFogShade', 'post.volumetricFogShafts', 'post.mistMatch',
    ]
    const above = presetFor(lowest, profile), below = presetFor((lowest - 1) as QualityLevel, profile)
    for (const id of live) {
      expect(params.get(id), id).toBeDefined()
      expect(below[id], id).toEqual(above[id])
    }
  })

  it('gives no level any mist when it is set to none', () => {
    aerialLive.on = 1
    match(2)
    expect(aerialDensityNow()).toBe(0)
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
