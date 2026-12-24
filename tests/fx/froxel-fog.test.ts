/**
 * The froxel volume (issue 403, stage 2a), what must stay true:
 *
 *  - A distance maps to one place in the volume and back, and a lookup never reads the slice in
 *    the next tile of the atlas: either would draw one depth's light at another.
 *  - A lamp lights only the air in its beam, by a bounded share, and the nearest lamps are the
 *    ones kept. A list nobody refreshed lights nothing: a beam never lingers after its vehicle.
 *  - A swinging beam lets its history go, and a cell with no history takes the new frame whole.
 *  - The volume fades out before its far end, so nothing steps where it hands over.
 *  - Levels below Cinematic do not build it, and production ships it off.
 */
import { describe, expect, it } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { LEVELS, presetFor, type QualityLevel } from '../../src/core/quality'
import { FroxelFogNode } from '../../src/fx/post/froxelFog'
import {
  FROXEL_BLEND, FROXEL_FAR, FROXEL_HANDOFF, FROXEL_LAMPS, FROXEL_LAMP_DENSITY_CAP, FROXEL_LAMP_EMISSION_CAP,
  FROXEL_LAMP_EYE_FADE_FAR, FROXEL_LAMP_EYE_FADE_NEAR, FROXEL_NEAR, LAMP_REACH_SCALE, atlasCell, atlasUv, froxelBlend,
  froxelCoordinate, froxelDistance, froxelFade, froxelGrid, froxelLampEmission, froxelLampEyeFade, froxelLampMistDensity,
  froxelLampSoftCap, lampShare, sliceSpan, type FroxelLamp,
} from '../../src/fx/post/froxelGrid'
import { addFroxelLamp, beginFroxelLamps, froxelLampsNow } from '../../src/fx/post/froxelLamps'
import * as P from '../../src/fx/post/params'

describe('the grid', () => {
  it('is none at 0 and the two sizes the levels use', () => {
    expect(froxelGrid(0)).toBeNull()
    expect(froxelGrid(Number.NaN)).toBeNull()
    expect(froxelGrid(-8)).toBeNull()
    expect(froxelGrid(48)).toMatchObject({ width: 96, height: 54, slices: 48, tilesX: 8, tilesY: 6, atlasWidth: 768, atlasHeight: 324 })
    expect(froxelGrid(64)).toMatchObject({ width: 128, height: 72, slices: 64, tilesX: 8, tilesY: 8, atlasWidth: 1024, atlasHeight: 576 })
    // Anything else is bounded: never a volume too big to afford.
    for (const n of [1, 7, 20, 63, 100, 1e9]) {
      const g = froxelGrid(n)!
      expect(g.slices).toBeGreaterThanOrEqual(16)
      expect(g.slices).toBeLessThanOrEqual(64)
      expect(g.tilesX * g.tilesY).toBeGreaterThanOrEqual(g.slices)
    }
  })

  it('maps a distance to a depth coordinate and back', () => {
    expect(froxelDistance(0)).toBeCloseTo(FROXEL_NEAR, 9)
    expect(froxelDistance(1)).toBeCloseTo(FROXEL_FAR, 6)
    for (const d of [0.7, 1, 3, 12, 80, 300, 599]) expect(froxelDistance(froxelCoordinate(d))).toBeCloseTo(d, 6)
    // Outside the volume it clamps to its ends, and never returns anything not finite.
    expect(froxelCoordinate(0)).toBe(0)
    expect(froxelCoordinate(-5)).toBe(0)
    expect(froxelCoordinate(Number.NaN)).toBe(0)
    expect(froxelCoordinate(1e9)).toBe(1)
  })

  it('has short slabs by the camera and long ones far off, end to end with no gap', () => {
    const g = froxelGrid(48)!
    let end = FROXEL_NEAR
    for (let k = 0; k < g.slices; k++) {
      const span = sliceSpan(g, k)
      expect(span.near).toBeCloseTo(end, 6)
      expect(span.far).toBeGreaterThan(span.near)
      end = span.far
    }
    expect(end).toBeCloseTo(FROXEL_FAR, 4)
    // A headlight's beam is about a metre wide near the vehicle: the first slabs are shorter than that.
    expect(sliceSpan(g, 0).far - sliceSpan(g, 0).near).toBeLessThan(0.2)
    expect(sliceSpan(g, 20).far - sliceSpan(g, 20).near).toBeLessThan(2)
  })

  it('never reads across a tile\'s border, and finds its cell again', () => {
    for (const n of [48, 64]) {
      const g = froxelGrid(n)!
      for (let k = 0; k < g.slices; k += 5) for (const [u, v] of [[0, 0], [1, 1], [0.5, 0.5], [-3, 7], [0.999, 0.001]]) {
        const at = atlasUv(g, u, v, k)
        const tx = k % g.tilesX, ty = Math.floor(k / g.tilesX)
        // Half a texel inside the tile on every side: a bilinear read touches no other slice.
        expect(at.x * g.atlasWidth).toBeGreaterThanOrEqual(tx * g.width + 0.5 - 1e-9)
        expect(at.x * g.atlasWidth).toBeLessThanOrEqual((tx + 1) * g.width - 0.5 + 1e-9)
        expect(at.y * g.atlasHeight).toBeGreaterThanOrEqual(ty * g.height + 0.5 - 1e-9)
        expect(at.y * g.atlasHeight).toBeLessThanOrEqual((ty + 1) * g.height - 0.5 + 1e-9)
        expect(atlasCell(g, at.x, at.y).slice).toBe(k)
      }
      // A slice past either end reads the end slice, not a tile that is not there.
      expect(atlasCell(g, atlasUv(g, 0.5, 0.5, -4).x, atlasUv(g, 0.5, 0.5, -4).y).slice).toBe(0)
      expect(atlasCell(g, atlasUv(g, 0.5, 0.5, 999).x, atlasUv(g, 0.5, 0.5, 999).y).slice).toBe(g.slices - 1)
    }
  })
})

describe('the handover at the volume\'s far end', () => {
  it('is whole through most of the volume and nothing at its end, with no step', () => {
    expect(froxelFade(0)).toBe(1)
    expect(froxelFade(FROXEL_FAR * (1 - FROXEL_HANDOFF))).toBe(1)
    expect(froxelFade(FROXEL_FAR)).toBe(0)
    expect(froxelFade(1e9)).toBe(0)
    let previous = 1
    for (let d = 0; d <= FROXEL_FAR + 20; d += 1) {
      const f = froxelFade(d)
      expect(f).toBeLessThanOrEqual(previous)
      expect(previous - f).toBeLessThan(0.02)
      previous = f
    }
  })
})

describe('the blend with the last frame', () => {
  it('is the steady blend in still air and the whole new frame where there is no history', () => {
    expect(froxelBlend(0.5, 0.5, 0.5, 0)).toBe(FROXEL_BLEND)
    for (const [u, v, s] of [[-0.1, 0.5, 0.5], [0.5, 1.2, 0.5], [0.5, 0.5, -0.01], [0.5, 0.5, 1.01], [Number.NaN, 0.5, 0.5]]) expect(froxelBlend(u, v, s, 0)).toBe(1)
  })

  it('lets the history go as the light changes: a swinging beam leaves no trail', () => {
    let previous = froxelBlend(0.5, 0.5, 0.5, 0)
    for (let c = 0.05; c <= 1.0001; c += 0.05) {
      const now = froxelBlend(0.5, 0.5, 0.5, c)
      expect(now).toBeGreaterThanOrEqual(previous)
      previous = now
    }
    // A beam that left a cell (all its light gone) is gone from it in one frame, and one that arrived is there in one.
    expect(froxelBlend(0.5, 0.5, 0.5, 1)).toBe(1)
    expect(froxelBlend(0.5, 0.5, 0.5, 5)).toBe(1)
    expect(froxelBlend(0.5, 0.5, 0.5, Number.NaN)).toBe(1)
    // A small flicker of the moving sample keeps most of the history.
    expect(froxelBlend(0.5, 0.5, 0.5, 0.2)).toBeLessThan(0.2)
  })
})

describe('a lamp in the volume', () => {
  const lamp: FroxelLamp = { x: 10, y: 2, z: -5, dx: 1, dy: 0, dz: 0, reach: 18, slope: 0.25, r: 1, g: 0.9, b: 0.8 }

  it('lights its beam and nothing else', () => {
    expect(lampShare(lamp, 10.5, 2, -5)).toBeGreaterThan(0.5)
    // Behind it, past its reach, and well outside the cone: nothing.
    expect(lampShare(lamp, 9, 2, -5)).toBe(0)
    expect(lampShare(lamp, 10 + 18.01, 2, -5)).toBe(0)
    expect(lampShare(lamp, 15, 2 + 5, -5)).toBe(0)
    expect(lampShare(lamp, 15, 2, -5 - 5)).toBe(0)
  })

  it('is brightest on its axis and dims along and across the beam', () => {
    let previous = 1
    for (let along = 0.2; along < 18; along += 0.4) {
      const onAxis = lampShare(lamp, 10 + along, 2, -5)
      expect(onAxis, `along ${along}`).toBeLessThanOrEqual(previous + 1e-12)
      previous = onAxis
      const radius = along * lamp.slope
      expect(lampShare(lamp, 10 + along, 2 + radius * 0.5, -5)).toBeLessThanOrEqual(onAxis)
      expect(lampShare(lamp, 10 + along, 2 + radius * 0.5, -5)).toBeGreaterThan(0)
    }
  })

  it('is bounded and finite whatever it is given', () => {
    const broken: FroxelLamp[] = [
      { ...lamp, reach: 0 }, { ...lamp, reach: -3 }, { ...lamp, slope: 0 }, { ...lamp, slope: 1e9 },
      { ...lamp, reach: Number.NaN }, { ...lamp, dx: Number.NaN }, { ...lamp, x: Number.POSITIVE_INFINITY },
    ]
    for (const l of [lamp, ...broken]) for (const p of [[10, 2, -5], [11, 2, -5], [1e6, -1e6, 3], [Number.NaN, 2, -5]]) {
      const share = lampShare(l, p[0], p[1], p[2])
      expect(Number.isFinite(share)).toBe(true)
      expect(share).toBeGreaterThanOrEqual(0)
      expect(share).toBeLessThanOrEqual(1)
    }
  })
})

describe('the lamps kept for the volume', () => {
  it('are the nearest to the camera, and dark or broken ones are left out', () => {
    beginFroxelLamps(0, 0, 0)
    for (let i = 0; i < FROXEL_LAMPS + 6; i++) addFroxelLamp(100 - i * 5, 0, 0, 1, 0, 0, 18, 0.2, 1, 1, 1)
    addFroxelLamp(1, 0, 0, 1, 0, 0, 18, 0.2, 0, 0, 0)
    addFroxelLamp(1, 0, 0, 1, 0, 0, 0, 0.2, 1, 1, 1)
    addFroxelLamp(Number.NaN, 0, 0, 1, 0, 0, 18, 0.2, 1, 1, 1)
    const { lamps, count } = froxelLampsNow()
    expect(count).toBe(FROXEL_LAMPS)
    const kept = lamps.slice(0, count).map(l => l.x).sort((a, b) => a - b)
    // The 14 were at 100, 95, ... 35: the nearest eight are 35 to 70.
    expect(kept).toEqual([35, 40, 45, 50, 55, 60, 65, 70])
  })

  it('a list nobody refreshed lights nothing', () => {
    beginFroxelLamps(0, 0, 0)
    addFroxelLamp(5, 0, 0, 1, 0, 0, 18, 0.2, 1, 1, 1)
    expect(froxelLampsNow().count).toBe(1)
    // The next frame no vehicle drew: the same list is stale.
    expect(froxelLampsNow().count).toBe(0)
    beginFroxelLamps(0, 0, 0)
    expect(froxelLampsNow().count).toBe(0)
  })
})

describe('which levels build it', () => {
  it('none below High on desktop or below Cinematic on a phone, and defaults on in production and beta', () => {
    const levels = LEVELS.map((_, i) => i as QualityLevel)
    for (const level of levels) {
      const slices = Number(presetFor(level)['post.froxelSlices'])
      if (['High', 'Cinematic', 'Ultra'].includes(LEVELS[level].name)) expect(froxelGrid(slices)).not.toBeNull()
      else expect(froxelGrid(slices), LEVELS[level].name).toBeNull()
      // A phone's High is over its GPU budget: no volume there until a measurement says otherwise (#860).
      const phone = Number(presetFor(level, 'mobile')['post.froxelSlices'])
      expect(froxelGrid(phone) !== null, `mobile level ${level}`).toBe(level >= 4)
    }
    // High's grid is the small one: under a third of Cinematic's cells.
    const high = froxelGrid(Number(presetFor(3)['post.froxelSlices']))!, cinematic = froxelGrid(Number(presetFor(4)['post.froxelSlices']))!
    expect(high.width * high.height * high.slices).toBeLessThan(cinematic.width * cinematic.height * cinematic.slices / 3)
    expect(P.postFroxelFog.def.default).toBe(1)
  })

  it('disables mipmaps on the compute storage atlas and render targets', () => {
    const node = new FroxelFogNode(froxelGrid(48)!, new PerspectiveCamera(), undefined)
    try {
      const storage = (node as unknown as { gatheredStorage: { generateMipmaps: boolean; mipmapsAutoUpdate: boolean } }).gatheredStorage
      expect(storage.generateMipmaps).toBe(false)
      expect(storage.mipmapsAutoUpdate).toBe(false)
      for (const rt of node.renderTargets) expect(rt.texture.generateMipmaps).toBe(false)
    } finally {
      node.dispose()
    }
  })
})

describe('headlight mist saturation and white-out bounds (#673)', () => {
  const defaultGain = P.postFroxelLampGain.def.default
  const defaultForward = P.postFroxelLampForward.def.default
  const slope30 = Math.tan(Math.PI / 6)

  function integrateRay(
    lamps: readonly FroxelLamp[],
    cam: readonly [number, number, number],
    dir: readonly [number, number, number],
    maxDist: number,
    sigma: number,
    gain = defaultGain,
    forward = defaultForward,
  ): { r: number; g: number; b: number; lum: number } {
    const steps = 120
    const step = (maxDist - FROXEL_NEAR) / steps
    let r = 0, g = 0, b = 0, through = 1
    const sample = { r: 0, g: 0, b: 0 }
    for (let i = 0; i < steps; i++) {
      const d = FROXEL_NEAR + (i + 0.5) * step
      froxelLampEmission(lamps, cam[0] + dir[0] * d, cam[1] + dir[1] * d, cam[2] + dir[2] * d, cam[0], cam[1], cam[2], sigma, gain, forward, sample)
      const transmit = Math.exp(-sigma * step)
      const effLen = sigma * step < 0.001 ? step : (1 - transmit) / sigma
      r += sample.r * through * effLen
      g += sample.g * through * effLen
      b += sample.b * through * effLen
      through *= transmit
    }
    return { r, g, b, lum: r * 0.2126 + g * 0.7152 + b * 0.0722 }
  }

  it('saturates mist density so dense fog bank pockets cannot cause white-out surges', () => {
    expect(froxelLampMistDensity(0)).toBe(0)
    expect(froxelLampMistDensity(-0.01)).toBe(0)
    expect(froxelLampMistDensity(Number.NaN)).toBe(0)
    // Light mist stays near-linear so clear-to-hazy variation remains readable.
    expect(froxelLampMistDensity(0.0002)).toBeGreaterThan(0.00018)
    expect(froxelLampMistDensity(0.0002)).toBeLessThan(0.0002)
    // Monotonic and strictly bounded below the cap even in extreme coastal/valley fog pockets.
    let prev = 0
    for (const s of [0.0005, 0.002, 0.004, 0.008, 0.016, 0.05, 1.0]) {
      const d = froxelLampMistDensity(s)
      expect(d).toBeGreaterThanOrEqual(prev)
      expect(d).toBeLessThanOrEqual(FROXEL_LAMP_DENSITY_CAP)
      prev = d
    }
    // Jumping from ordinary night haze (0.004/m) into a peak fog bank (0.016/m) stays gentle.
    expect(froxelLampMistDensity(0.016) / froxelLampMistDensity(0.004)).toBeLessThan(1.3)
  })

  it('eases beams out near the camera lens while leaving chase-view beams at full strength', () => {
    expect(froxelLampEyeFade(0)).toBe(0)
    expect(froxelLampEyeFade(FROXEL_NEAR)).toBe(0)
    expect(froxelLampEyeFade(FROXEL_LAMP_EYE_FADE_NEAR)).toBe(0)
    expect(froxelLampEyeFade(Number.NaN)).toBe(0)
    let prev = 0
    for (let d = FROXEL_LAMP_EYE_FADE_NEAR; d <= FROXEL_LAMP_EYE_FADE_FAR; d += 0.5) {
      const f = froxelLampEyeFade(d)
      expect(f).toBeGreaterThanOrEqual(prev)
      expect(f).toBeLessThanOrEqual(1)
      prev = f
    }
    expect(froxelLampEyeFade(FROXEL_LAMP_EYE_FADE_FAR)).toBe(1)
    expect(froxelLampEyeFade(12)).toBe(1)
  })

  it('soft-caps summed cell radiance while preserving warm headlight hue', () => {
    const capped = froxelLampSoftCap(100, 90, 60)
    const lum = capped.r * 0.2126 + capped.g * 0.7152 + capped.b * 0.0722
    expect(lum).toBeLessThan(FROXEL_LAMP_EMISSION_CAP)
    expect(lum).toBeGreaterThan(FROXEL_LAMP_EMISSION_CAP * 0.99)
    expect(capped.g / capped.r).toBeCloseTo(0.9, 6)
    expect(capped.b / capped.r).toBeCloseTo(0.6, 6)
    expect(froxelLampSoftCap(-5, Number.NaN, 0)).toEqual({ r: 0, g: 0, b: 0 })
  })

  it('keeps own night beams visible without glare and bounds head-on oncoming vehicles below white-out', () => {
    const omegaReach = 55 * LAMP_REACH_SCALE
    // Own Omega viewed from chase camera 9 m behind, looking slightly ahead along the road.
    const ownOmega: FroxelLamp[] = [
      { x: -0.84, y: 1.15, z: 0, dx: 0, dy: -0.12, dz: -0.993, reach: omegaReach, slope: slope30, r: 1, g: 0.996, b: 0.875 },
      { x: 0.84, y: 1.15, z: 0, dx: 0, dy: -0.12, dz: -0.993, reach: omegaReach, slope: slope30, r: 1, g: 0.996, b: 0.875 },
    ]
    const ownHaze = integrateRay(ownOmega, [0, 3.2, 9], [0, -0.16, -0.987], 35, 0.005)
    expect(ownHaze.lum).toBeGreaterThan(0.05)
    expect(ownHaze.lum).toBeLessThan(0.45)

    // Clear air and zero gain stay strictly dark.
    expect(integrateRay(ownOmega, [0, 3.2, 9], [0, -0.16, -0.987], 35, 0).lum).toBe(0)
    expect(integrateRay(ownOmega, [0, 3.2, 9], [0, -0.16, -0.987], 35, 0.005, 0).lum).toBe(0)

    // Oncoming vehicle shining straight at the camera from 20 m away in night haze, plus an extreme
    // 8-lamp pileup inside a dense fog bank pocket (0.016/m): neither can white out the viewport.
    const oncomingTwo: FroxelLamp[] = [
      { x: -0.84, y: 1.15, z: -20, dx: 0, dy: 0, dz: 1, reach: omegaReach, slope: slope30, r: 1, g: 0.996, b: 0.875 },
      { x: 0.84, y: 1.15, z: -20, dx: 0, dy: 0, dz: 1, reach: omegaReach, slope: slope30, r: 1, g: 0.996, b: 0.875 },
    ]
    const oncomingPileup: FroxelLamp[] = Array.from({ length: FROXEL_LAMPS }, (_, i) => ({
      x: (i % 2 === 0 ? -0.8 : 0.8), y: 1.15, z: -20 - Math.floor(i / 2) * 2,
      dx: 0, dy: 0, dz: 1, reach: omegaReach, slope: slope30, r: 1, g: 0.996, b: 0.875,
    }))
    // Nothing injected right in front of the camera lens inside 1.5 m.
    expect(froxelLampEmission(oncomingTwo, 0, 1.15, -1.0, 0, 1.15, 0, 0.016, defaultGain, defaultForward).r).toBe(0)

    const headOn = integrateRay(oncomingTwo, [0, 1.15, 0], [0, 0, -1], 20, 0.006)
    const pileupInBank = integrateRay(oncomingPileup, [0, 1.15, 0], [0, 0, -1], 20, 0.016)
    expect(headOn.lum).toBeGreaterThan(0.05)
    expect(headOn.lum).toBeLessThan(0.45)
    expect(pileupInBank.lum).toBeLessThan(0.55)
  })
})
