import { afterEach, describe, expect, it } from 'vitest'
import {
  ARCHIPELAGO_LOOK,
  evalSurfField,
  evalSurfVertexHeight,
  packSurfUniformFrame,
  placeSurfBreaks,
  setActiveSurfBreaks,
  surfMaxAmplitude,
  type SurfBreak,
  type Vec4Like,
} from '../../shared/water/surfBreaks'
import { cleanReportText } from '../../shared/report'

afterEach(() => {
  setActiveSurfBreaks([], 2048)
})

const vec4 = (): Vec4Like => ({ x: 0, y: 0, z: 0, w: 0 })

describe('shared/water/surfBreaks degenerate-input guards', () => {
  it('returns [] from placeSurfBreaks on degenerate cell, resolution, or truncated heights', () => {
    const validHeights = new Float32Array(33 * 33).fill(-15)
    expect(
      placeSurfBreaks({
        seed: 4,
        size: 512,
        resolution: 33,
        cell: 0,
        heights: validHeights,
        settings: { look: ARCHIPELAGO_LOOK },
      }),
    ).toEqual([])
    expect(
      placeSurfBreaks({
        seed: 4,
        size: 512,
        resolution: 33,
        cell: Number.NaN,
        heights: validHeights,
        settings: { look: ARCHIPELAGO_LOOK },
      }),
    ).toEqual([])
    expect(
      placeSurfBreaks({
        seed: 4,
        size: 512,
        resolution: 33,
        cell: 16,
        heights: new Float32Array(10),
        settings: { look: ARCHIPELAGO_LOOK },
      }),
    ).toEqual([])
  })

  it('places breaks cleanly when terrain coordinates wrap near the -half edge', () => {
    const res = 33
    const size = 512
    const heights = new Float32Array(res * res).fill(-14)
    const breaks = placeSurfBreaks({
      seed: 7,
      size,
      resolution: res,
      cell: size / (res - 1),
      heights,
      settings: { look: ARCHIPELAGO_LOOK },
      layout: { spawns: [{ x: -size / 2, z: -size / 2 }] },
    })
    expect(breaks.length).toBeGreaterThan(0)
    for (const b of breaks) {
      expect(Number.isFinite(b.cx + b.cz + b.ux + b.uz + b.rx + b.rz + b.wavelength)).toBe(true)
    }
  })

  it('skips degenerate zero-radius or non-finite SurfBreak entries in eval, vertex, maxAmp, and uniform packing', () => {
    const bad: SurfBreak = {
      cx: 0,
      cz: 0,
      ux: 1,
      uz: 0,
      rx: 0,
      rz: 100,
      wavelength: 0,
      phase0: Number.NaN,
      groupPhase0: 0,
      heightScale: Number.POSITIVE_INFINITY,
    }
    const good: SurfBreak = {
      cx: 0,
      cz: 0,
      ux: 1,
      uz: 0,
      rx: 140,
      rz: 110,
      wavelength: 50,
      phase0: 0.4,
      groupPhase0: 1.1,
      heightScale: 1,
    }
    const sample = evalSurfField([bad, good], 2048, 10, 0, 12, 5, 9.81, 6.5, {
      height: 0, dhdx: 0, dhdz: 0, dhdt: 0, crest: 0, foam: 0, weight: 0,
    })
    expect(Number.isFinite(sample.height + sample.dhdx + sample.dhdz + sample.dhdt + sample.crest + sample.foam)).toBe(true)

    const vh = evalSurfVertexHeight([bad, good], 2048, 10, 0, 12, 5, 9.81, 6.5, 4)
    expect(Number.isFinite(vh)).toBe(true)

    setActiveSurfBreaks([bad, good], 2048)
    expect(Number.isFinite(surfMaxAmplitude(false, false))).toBe(true)

    const geom = [vec4(), vec4(), vec4()]
    const dir = [vec4(), vec4(), vec4()]
    const phase = [vec4(), vec4(), vec4()]
    const world = vec4()
    const packed = packSurfUniformFrame(5, 9.81, false, false, geom, dir, phase, world)
    expect(packed).toBe(1)
    for (const v of [...geom, ...dir, ...phase, world]) {
      expect(Number.isFinite(v.x + v.y + v.z + v.w)).toBe(true)
    }
  })
})

describe('shared/report cleanReportText non-finite maxLen guard', () => {
  it('returns empty string when maxLen is NaN, Infinity, or sub-1', () => {
    expect(cleanReportText('hello world', Number.NaN)).toBe('')
    expect(cleanReportText('hello world', Number.POSITIVE_INFINITY)).toBe('')
    expect(cleanReportText('hello world', 0.5)).toBe('')
    expect(cleanReportText('hello world', 5)).toBe('hello')
  })
})
