/**
 * Lobby planet skylines and cloud tufts (#747, src/ui/galaxy/planetRelief.ts): which worlds are marched and how
 * strongly, the displacement's bounds, the height map's mip chain, and the quality tier that allows it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  chooseRelief, CLOUD_BAND_SHARE, mipCount, NO_RELIEF, RELIEF_FADE_PX, RELIEF_MAX_SHARE, RELIEF_OFF, reliefGlsl, reliefMips,
  reliefShare, type ReliefCandidate, type ReliefTier, type ReliefView,
} from '../../src/ui/galaxy/planetRelief'
import { lobbyQualityPolicy, lobbyRelief, lobbyReliefExaggeration, lobbyReliefTier } from '../../src/ui/galaxy/lobbyQuality'

const TIER: ReliefTier = { worlds: 2, steps: 12, refine: 4, clouds: true }
// Eye at the origin looking down -z; 1 unit of q is 400 canvas pixels; CSS scale 1.
// The view's centre is mid-canvas on an 800 x 800 canvas.
const VIEW: ReliefView = { eye: [0, 0, 0], forward: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], tan: 0.5, halfPixels: 400, scale: 1, centre: [400, 400], size: [800, 800] }
const RELIEF = { spanM: 400, worldRadiusM: 2048 / Math.PI }
// A world of radius r at depth z covers r / (z * tan) * halfPixels pixels: r 1 at z 4 is 200 px.
const world = (index: number, z: number, radius = 1, extra: Partial<ReliefCandidate> = {}): ReliefCandidate =>
  ({ index, centre: [0, 0, -z], radius, ready: true, relief: RELIEF, cloud: 0.5, ...extra })

describe('lobby planet relief (#747)', () => {
  afterEach(() => {
    for (const p of [lobbyRelief, lobbyReliefExaggeration]) params.set(p.def.id, p.def.default)
  })

  it('bounds the displacement and ignores missing or broken relief', () => {
    expect(reliefShare(undefined, 1)).toBe(0)
    expect(reliefShare({ spanM: Number.NaN, worldRadiusM: 600 }, 1)).toBe(0)
    expect(reliefShare({ spanM: 400, worldRadiusM: 0 }, 1)).toBe(0)
    expect(reliefShare(RELIEF, 0)).toBe(0)
    expect(reliefShare(RELIEF, 100)).toBe(RELIEF_MAX_SHARE)
    const share = reliefShare(RELIEF, lobbyReliefExaggeration.value)
    expect(share).toBeGreaterThan(0)
    expect(share).toBeLessThanOrEqual(RELIEF_MAX_SHARE)
  })

  it('builds the whole mip chain by box averages, wrapping columns, down to one texel', () => {
    expect(mipCount(256, 128)).toBe(9)
    expect(mipCount(512, 256)).toBe(10)
    const w = 8, h = 4, data = new Uint8Array(w * h)
    for (let i = 0; i < data.length; i++) data[i] = (i * 37) & 255
    const mips = reliefMips(data, w, h)
    expect(mips.map(m => [m.width, m.height])).toEqual([[8, 4], [4, 2], [2, 1], [1, 1]])
    expect(mips[0].data).toBe(data)
    const avg = (a: number, b: number, c: number, d: number) => (a + b + c + d + 2) >> 2
    expect(mips[1].data[0]).toBe(avg(data[0], data[1], data[8], data[9]))
    // Every level is the mean of the one before (to rounding): the map's average height survives.
    const mean = (m: { data: Uint8Array }) => m.data.reduce((s, v) => s + v, 0) / m.data.length
    for (let l = 1; l < mips.length; l++) expect(Math.abs(mean(mips[l]) - mean(mips[l - 1]))).toBeLessThan(1)
    // A one-row map keeps one row while columns halve.
    expect(reliefMips(new Uint8Array(4), 4, 1).map(m => [m.width, m.height])).toEqual([[4, 1], [2, 1], [1, 1]])
  })

  it('marches the largest visible worlds the tier allows and keeps the fast path for small ones', () => {
    const far = world(0, 40)            // 20 px: fast path
    const mid = world(1, 4)             // 200 px
    const near = world(2, 3)            // about 267 px
    const frame = chooseRelief([far, mid, near], VIEW, TIER, 0.05, 0, 0, -1)
    expect(frame.index).toEqual([2, 1])
    expect(frame.fade[0]).toBeCloseTo(1)
    expect(frame.shape[0]).toBeCloseTo(reliefShare(RELIEF, 0.05))
    expect(frame.shape[1]).toBeCloseTo(CLOUD_BAND_SHARE)
    expect(frame.steps).toEqual([TIER.steps, TIER.refine])
    const one = chooseRelief([far, mid, near], VIEW, { ...TIER, worlds: 1 }, 0.05, 0, 0, -1)
    expect(one.index).toEqual([2, -1])
    expect(chooseRelief([far], VIEW, TIER, 0.05, 0, 0, -1)).toBe(NO_RELIEF)
    expect(chooseRelief([mid], VIEW, RELIEF_OFF, 0.05, 0, 0, -1)).toBe(NO_RELIEF)
    // The chosen world comes first even when another is larger.
    expect(chooseRelief([mid, near], VIEW, { ...TIER, worlds: 1 }, 0.05, 0, 0, 1).index).toEqual([1, -1])
  })

  it('never marches a world wholly off the canvas, however large', () => {
    // Radius 1 at depth 3 is about 267 px; centred 8 units to the side it sits about 2133 px right of the centre.
    const off = world(0, 3, 1, { centre: [8, 0, -3] })
    expect(chooseRelief([off], VIEW, TIER, 0.05, 0, 0, -1)).toBe(NO_RELIEF)
    expect(chooseRelief([off], VIEW, TIER, 0.05, 0, 0, 0)).toBe(NO_RELIEF)
    // Partly on the canvas still counts.
    const edge = world(1, 3, 1, { centre: [1.6, 0, -3] })
    expect(chooseRelief([off, edge], VIEW, TIER, 0.05, 0, 0, -1).index).toEqual([1, -1])
  })

  it('fades smoothly with size on screen, the shader shed and the approach, never starting inside the shell', () => {
    // Between the fade's ends the strength is strictly between 0 and 1.
    const zMid = 400 / (((RELIEF_FADE_PX[0] + RELIEF_FADE_PX[1]) / 2) * 0.5)
    const fading = chooseRelief([world(0, zMid)], VIEW, TIER, 0.05, 0, 0, -1)
    expect(fading.fade[0]).toBeGreaterThan(0); expect(fading.fade[0]).toBeLessThan(1)
    expect(chooseRelief([world(0, 3)], VIEW, TIER, 0.05, 0.5, 0, -1).fade[0]).toBeCloseTo(0.5)
    expect(chooseRelief([world(0, 3)], VIEW, TIER, 0.05, 1, 0, -1)).toBe(NO_RELIEF)
    // Close to the world (the eye within 1.15 outer radii) relief is gone before the shell is reached.
    expect(chooseRelief([world(0, 1.1)], VIEW, TIER, 0.05, 0, 0, -1)).toBe(NO_RELIEF)
    // Diving into the chosen world fades it with the dive.
    expect(chooseRelief([world(0, 3)], VIEW, TIER, 0.05, 0, 0.75, 0).fade[0]).toBeCloseTo(0.25)
    expect(chooseRelief([world(0, 3)], VIEW, TIER, 0.05, 0, 1, 0)).toBe(NO_RELIEF)
  })

  it('skips forming, arriving and unpainted worlds, and gives clouds only to worlds that have them', () => {
    expect(chooseRelief([world(0, 3, 1, { ready: false })], VIEW, TIER, 0.05, 0, 0, -1)).toBe(NO_RELIEF)
    expect(chooseRelief([world(0, 3, 1, { relief: undefined })], VIEW, TIER, 0.05, 0, 0, -1)).toBe(NO_RELIEF)
    const airless = chooseRelief([world(0, 3, 1, { cloud: 0 })], VIEW, TIER, 0.05, 0, 0, -1)
    expect(airless.index[0]).toBe(0); expect(airless.shape[1]).toBe(0); expect(airless.fade[1]).toBe(0)
    const noClouds = chooseRelief([world(0, 3)], VIEW, { ...TIER, clouds: false }, 0.05, 0, 0, -1)
    expect(noClouds.shape[1]).toBe(0)
  })

  it('offers relief from High up, one world on phones, less when warm, none when hot, held still or switched off', () => {
    expect(lobbyReliefTier(2, false, null, true)).toBe(RELIEF_OFF)
    expect(lobbyReliefTier(3, true, null, true)).toMatchObject({ worlds: 1, clouds: true })
    expect(lobbyReliefTier(5, true, null, true).worlds).toBe(1)
    expect(lobbyReliefTier(3, false, null, true).worlds).toBe(1)
    expect(lobbyReliefTier(4, false, null, true)).toMatchObject({ worlds: 2, clouds: true })
    expect(lobbyReliefTier(4, true, 2, true)).toMatchObject({ worlds: 1, clouds: false })
    expect(lobbyReliefTier(4, true, 3, true)).toBe(RELIEF_OFF)
    // Without the thermal guard the host's status is not consulted.
    expect(lobbyReliefTier(4, true, 3, false).worlds).toBe(1)
    expect(lobbyQualityPolicy(5, 4, true, true).relief).toBe(RELIEF_OFF)
    params.set(lobbyRelief.def.id, 0)
    expect(lobbyQualityPolicy(5, null, false, true).relief).toBe(RELIEF_OFF)
  })

  it('writes its GLSL with every value substituted', () => {
    const glsl = reliefGlsl('0.38')
    expect(glsl).not.toContain('${')
    expect(glsl).not.toMatch(/\bNaN\b|undefined/)
  })
})
