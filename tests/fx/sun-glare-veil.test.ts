/**
 * Issue 495: the sun glare hid a low sun's glow on Desert when nothing visibly covered it.
 *
 * The pose: Desert at a sun about 6 degrees up, a spire 29 px from the disc on an 800 px frame,
 * Desert's thin high veil over the sun, the reworked shafts on (a beta preview). The glare probe
 * read the veil through the shafts' continuous transmittance and counted the disc as half covered.
 * These hold what a player sees: a sun that shows keeps its glow; a covered one loses it smoothly.
 */
import { describe, expect, it } from 'vitest'
import { CLOUD_SOLID, CLOUD_THIN, STRATA_SOLID, STRATA_THIN, SUN_PROBE, SUN_TAPS } from '../../src/fx/post/PostChain'
import { GOD_RAY_LOOKS } from '../../src/fx/post/godRays'
import { THIN_LAYER_CAP } from '../../src/fx/post/cloudStrata'
import { postSunGlare, postSunGlareReach } from '../../src/fx/post/params'
import { sunGlareFactorCpu, sunProbeCloudOpenCpu, sunSeenCpu } from '../../src/fx/post/sunGlare'

const FRAME_H = 800
/** The probe's taps in pixels from the sun's centre (PostChain.ts sunSeen). */
const taps = Array.from({ length: SUN_TAPS }, (_, i) => {
  const r = Math.sqrt((i + 0.5) / SUN_TAPS) * SUN_PROBE * FRAME_H, a = i * 2.39996323
  return { x: Math.cos(a) * r, y: Math.sin(a) * r }
})
/** Depth openness at each tap with an occluder's edge `edgePx` to the left of the sun's centre (negative: over it). */
const depthWithEdge = (edgePx: number) => taps.map(t => (t.x > -edgePx ? 1 : 0))
const glare = postSunGlare.value, reach = postSunGlareReach.value
const px = (p: number) => p / FRAME_H

describe('the sun glare through a thin veil (issue 495)', () => {
  it('reproduces the fault: the shafts\' transmittance counted a thin veil as a covered sun', () => {
    // The spire at 29 px is outside the probe: every depth tap sees sky.
    expect(depthWithEdge(29).every(v => v === 1)).toBe(true)
    // What the probe read before, with the reworked shafts' (1 - opacity)^power, at a veil of 0.4.
    for (const look of Object.values(GOD_RAY_LOOKS)) {
      const before = sunSeenCpu(depthWithEdge(29), Math.pow(1 - 0.4, look.cloudPower))
      expect(sunGlareFactorCpu(glare, before, px(15), reach), look.name).toBeLessThan(0.8)
    }
  })

  it('a sun that shows through a thin veil keeps its glow', () => {
    // Every thin layer the strata can draw (up to THIN_LAYER_CAP) and the one-layer look's thin edge.
    for (const [thin, solid, cap] of [[STRATA_THIN, STRATA_SOLID, THIN_LAYER_CAP], [CLOUD_THIN, CLOUD_SOLID, CLOUD_THIN]] as const) {
      for (let op = 0; op <= cap + 1e-9; op += 0.05) {
        const seen = sunSeenCpu(depthWithEdge(29), sunProbeCloudOpenCpu(op, thin, solid))
        for (const d of [5, 15]) expect(sunGlareFactorCpu(glare, seen, px(d), reach), `veil ${op.toFixed(2)} at ${d} px`).toBeGreaterThan(0.9)
      }
    }
  })

  it('a sun really covered loses its glow, and fades smoothly as the cover closes', () => {
    // Terrain sliding over the disc from beside it to wholly over it.
    let last = sunGlareFactorCpu(glare, sunSeenCpu(depthWithEdge(29), 1), px(15), reach)
    for (let edge = 29; edge >= -12; edge -= 1) {
      const f = sunGlareFactorCpu(glare, sunSeenCpu(depthWithEdge(edge), 1), px(15), reach)
      expect(f).toBeLessThanOrEqual(last + 1e-9)
      expect(last - f, `edge at ${edge} px`).toBeLessThan(0.15)
      last = f
    }
    expect(last).toBeLessThan(0.5)
    // Cloud thickening over the sun to solid: the same, with no step.
    for (const [thin, solid] of [[STRATA_THIN, STRATA_SOLID], [CLOUD_THIN, CLOUD_SOLID]] as const) {
      let prev = 1
      for (let op = 0; op <= 1.0001; op += 0.02) {
        const f = sunGlareFactorCpu(glare, sunSeenCpu(depthWithEdge(29), sunProbeCloudOpenCpu(op, thin, solid)), px(15), reach)
        expect(f).toBeLessThanOrEqual(prev + 1e-9)
        expect(prev - f).toBeLessThan(0.1)
        prev = f
      }
      expect(prev).toBeLessThan(0.5)
    }
  })

  it('changes nothing where the glare already behaved: clear sky, and the shipped shafts\' path', () => {
    for (const [thin, solid] of [[STRATA_THIN, STRATA_SOLID], [CLOUD_THIN, CLOUD_SOLID]] as const) {
      expect(sunProbeCloudOpenCpu(0, thin, solid)).toBe(1)
      // The shipped (not reworked) path read cloud with exactly these thresholds.
      for (let op = 0; op <= 1; op += 0.01) {
        const t = Math.min(1, Math.max(0, (op - thin) / (solid - thin)))
        expect(sunProbeCloudOpenCpu(op, thin, solid)).toBeCloseTo(1 - t * t * (3 - 2 * t), 12)
      }
    }
    expect(sunProbeCloudOpenCpu(Number.NaN, STRATA_THIN, STRATA_SOLID)).toBe(1)
  })
})
