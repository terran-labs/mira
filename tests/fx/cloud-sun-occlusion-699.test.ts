/**
 * Blocking invariants for #699: sun disc, glare, lens flare, and direct light must not
 * punch at full strength through thick cumulus clouds while clear sky and thin cirrus stay intact.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform, vec3, vec4 } from 'three/tsl'
import {
  CLOUD_SUN_EXTINCTION,
  CLOUD_SUN_HDR_CEIL,
  CLOUD_SUN_SOLID,
  CLOUD_SUN_THIN,
  CLOUD_SUN_TRIGGER_LO,
  cloudBacklitCoreOcclusionCpu,
  cloudCompositeHdr,
  cloudFlareVisibilityCpu,
  cloudHdrBackgroundScaleCpu,
  cloudSolarExcessTrans,
  cloudSolarExcessTransCpu,
  sunProbeCloudOpenCpu,
} from '../../src/fx/post/sunGlare'
import { THIN_LAYER_CAP } from '../../src/fx/post/cloudStrata'
import { STRATA_SOLID, STRATA_THIN } from '../../src/fx/post/PostChain'
import { CLOUD_SHADOW_DARKEST, cloudShadowLight, cloudShadowStrength } from '../../src/world/weather/cloudShadow'
import { buildStages } from '../lib/shaderScope'

const SUN_DISC_HDR = 60800
/**
 * The brightest light behind a cloud that is not the sun's disc, measured in all ten worlds at noon and with a low sun (#1562):
 * a bright spot in Obsidian's sky. And the dimmest disc of the same measurement, Mars's at 5 degrees through its dust.
 */
const BRIGHTEST_SKY_HDR = 28.7
const DIMMEST_DISC_HDR = 416

describe('cloud occlusion of sun disc, glare, lens flare, and direct light (#699)', () => {
  it('keeps clear sky (cloud opacity 0) and ordinary sky/terrain/aurora (<= CLOUD_SUN_HDR_CEIL) bit-for-bit identical', () => {
    expect(cloudSolarExcessTransCpu(0)).toBe(1)
    expect(cloudHdrBackgroundScaleCpu(SUN_DISC_HDR, SUN_DISC_HDR, SUN_DISC_HDR, 0)).toBe(1)
    expect(cloudFlareVisibilityCpu(1)).toBe(1)
    expect(cloudShadowLight(0, 0.5, CLOUD_SHADOW_DARKEST)).toBe(1)

    for (let op = 0; op <= 1.0001; op += 0.05) {
      const clamped = Math.min(1, op)
      expect(cloudHdrBackgroundScaleCpu(0.25, 0.55, 0.95, clamped)).toBeCloseTo(1 - clamped, 12)
      expect(cloudHdrBackgroundScaleCpu(CLOUD_SUN_HDR_CEIL, 0.8, 0.4, clamped)).toBeCloseTo(1 - clamped, 12)
      // Bright daylight blue sky / sunlit horizon HDR must keep exact linear (1 - a)
      // so cloud edges never acquire a dark outline ring (#438 visual audit).
      expect(cloudHdrBackgroundScaleCpu(1.4, 2.1, 2.8, clamped)).toBeCloseTo(1 - clamped, 12)
      expect(cloudHdrBackgroundScaleCpu(CLOUD_SUN_TRIGGER_LO, 4.2, 3.5, clamped)).toBeCloseTo(1 - clamped, 12)
    }
  })

  it('lets the brightest measured sky, haze and ground through a cloud at exactly 1 less its opacity, and the disc not (#1562)', () => {
    // Taken for the sun, a bright horizon went dark behind half open cloud, and small low clouds stood as grey stones.
    for (const peak of [6, 8, 12, BRIGHTEST_SKY_HDR]) for (let op = 0; op <= 1.0001; op += 0.05) {
      const a = Math.min(1, op)
      expect(cloudHdrBackgroundScaleCpu(peak * 0.8, peak * 0.95, peak, a)).toBeCloseTo(1 - a, 12)
    }
    // A disc dimmed by evening dust is still the sun: no brighter through solid cloud than a pale sky.
    for (const disc of [DIMMEST_DISC_HDR, SUN_DISC_HDR]) for (const a of [CLOUD_SUN_SOLID, 0.7, 0.95]) {
      expect(disc * cloudHdrBackgroundScaleCpu(disc, disc, disc, a)).toBeLessThan(CLOUD_SUN_HDR_CEIL)
    }
  })

  it('extinguishes the 60,800 HDR sun disc behind dense cumulus cores instead of leaking 1,216+ radiance', () => {
    // At opacity 0.98 (old early-out floor), linear 1 - a leaked 60,800 * 0.02 = 1,216 HDR radiance.
    const behindCore98 = SUN_DISC_HDR * cloudHdrBackgroundScaleCpu(SUN_DISC_HDR, SUN_DISC_HDR, SUN_DISC_HDR, 0.98)
    expect(behindCore98).toBeLessThan(0.05)

    // At opacity 0.47 (solid overhead cumulus body at density=0.4), solar excess is fully extinguished.
    const behindCumulus47 = SUN_DISC_HDR * cloudHdrBackgroundScaleCpu(SUN_DISC_HDR, SUN_DISC_HDR, SUN_DISC_HDR, 0.47)
    expect(behindCumulus47).toBeLessThan(0.65)
    expect(cloudSolarExcessTransCpu(CLOUD_SUN_SOLID)).toBe(0)
    expect(cloudSolarExcessTransCpu(0.95)).toBe(0)

    // At opacity 1.0 (closed opaque cumulus core), transmitted background is strictly zero.
    expect(SUN_DISC_HDR * cloudHdrBackgroundScaleCpu(SUN_DISC_HDR, SUN_DISC_HDR, SUN_DISC_HDR, 1)).toBe(0)
  })

  it('preserves veiled sun through thin cirrus and fades smoothly and monotonically across cloud edges', () => {
    // Thin cirrus up to CLOUD_SUN_THIN keeps exact linear transmittance.
    for (let op = 0; op <= CLOUD_SUN_THIN + 1e-9; op += 0.05) {
      expect(cloudSolarExcessTransCpu(op)).toBeCloseTo(1 - op, 12)
    }
    // Moderate thin cirrus (0.30) still shows a clearly luminous veiled sun disc while dimming excess glare.
    const behindModerateCirrus = SUN_DISC_HDR * cloudHdrBackgroundScaleCpu(SUN_DISC_HDR, SUN_DISC_HDR, SUN_DISC_HDR, 0.30)
    expect(behindModerateCirrus).toBeGreaterThan(100)
    expect(behindModerateCirrus).toBeLessThan(SUN_DISC_HDR * (1 - 0.30))
    // At max thin-layer opacity (THIN_LAYER_CAP = 0.45), direct sun disc is softly diffused into the cloud veil.
    const behindMaxThin = SUN_DISC_HDR * cloudHdrBackgroundScaleCpu(SUN_DISC_HDR, SUN_DISC_HDR, SUN_DISC_HDR, THIN_LAYER_CAP)
    expect(behindMaxThin).toBeLessThan(2.0)

    // Strictly monotonic, finite, and smooth perceptual fade with no binary cliff.
    let prevTrans = 1
    let prevScale = 1
    let prevLogLum = Math.log10(SUN_DISC_HDR)
    for (let op = 0.01; op <= 1.0001; op += 0.01) {
      const a = Math.min(1, op)
      const trans = cloudSolarExcessTransCpu(a)
      const scale = cloudHdrBackgroundScaleCpu(SUN_DISC_HDR, SUN_DISC_HDR, SUN_DISC_HDR, a)
      expect(Number.isFinite(trans) && trans >= 0 && trans <= 1).toBe(true)
      expect(Number.isFinite(scale) && scale >= 0 && scale <= 1).toBe(true)
      expect(trans).toBeLessThanOrEqual(prevTrans + 1e-12)
      expect(scale).toBeLessThanOrEqual(prevScale + 1e-12)
      const lum = Math.max(0.05, SUN_DISC_HDR * scale)
      const logLum = Math.log10(lum)
      // Smooth perceptual fade across each 1% opacity step (< 0.85 decades per 0.01 opacity step).
      expect(prevLogLum - logLum).toBeLessThan(0.85)
      prevTrans = trans
      prevScale = scale
      prevLogLum = logLum
    }
    expect(CLOUD_SUN_EXTINCTION).toBeGreaterThanOrEqual(12)
    expect(cloudSolarExcessTransCpu(Number.NaN)).toBe(1)
    expect(cloudHdrBackgroundScaleCpu(Number.NaN, 1, 1, Number.NaN)).toBe(1)
  })

  it('dims optical lens flare faster behind diffusing cloud edges and cuts it to zero behind solid cumulus', () => {
    expect(cloudFlareVisibilityCpu(1)).toBe(1)
    expect(cloudFlareVisibilityCpu(0)).toBe(0)
    expect(cloudFlareVisibilityCpu(Number.NaN)).toBe(0)

    const partialSeen = sunProbeCloudOpenCpu(0.55, STRATA_THIN, STRATA_SOLID)
    expect(partialSeen).toBeGreaterThan(0.1)
    expect(partialSeen).toBeLessThan(0.6)
    expect(cloudFlareVisibilityCpu(partialSeen)).toBeLessThan(partialSeen)

    const solidSeen = sunProbeCloudOpenCpu(STRATA_SOLID, STRATA_THIN, STRATA_SOLID)
    expect(solidSeen).toBe(0)
    expect(cloudFlareVisibilityCpu(solidSeen)).toBe(0)
  })

  it('deepens direct sunlight dimming underneath thick cumulus clouds without crushing to black', () => {
    const strength = cloudShadowStrength({
      setting: 1,
      lightY: 0.868,
      cover: 0.45,
      atmosphere: 1,
      matchesClouds: true,
    })
    expect(strength).toBeGreaterThanOrEqual(0.65)
    expect(strength).toBeLessThanOrEqual(CLOUD_SHADOW_DARKEST)
    const underCore = cloudShadowLight(1, 0.2, strength)
    expect(underCore).toBeGreaterThan(0.3)
    expect(underCore).toBeLessThan(0.35)
  })

  it('shades backlit thick cumulus cores while leaving thin silver rims and side-lit clouds intact', () => {
    // Side-lit and front-lit clouds (cos <= 0.45) are bit-for-bit untouched.
    expect(cloudBacklitCoreOcclusionCpu(2.5, 0.2)).toEqual({ single: 1, multi: 1 })
    expect(cloudBacklitCoreOcclusionCpu(2.5, -0.8)).toEqual({ single: 1, multi: 1 })
    // Thin backlit rim (tau = 0.12, cos = 1) keeps bright silver lining.
    const rim = cloudBacklitCoreOcclusionCpu(0.12, 1)
    expect(rim.single).toBeGreaterThan(0.7)
    expect(rim.multi).toBe(1)
    // Thick backlit core directly over the sun (tau = 1.2, cos = 1) cuts forward whiteout steeply.
    const core = cloudBacklitCoreOcclusionCpu(1.2, 1)
    expect(core.single).toBeLessThan(0.05)
    expect(core.multi).toBeLessThan(0.35)
  })

  it('compiles cloudCompositeHdr and cloudSolarExcessTrans cleanly in both WGSL and GLSL', () => {
    const bgU = uniform(new THREE.Vector3(60800, 60800, 60800))
    const cloudU = uniform(new THREE.Vector4(0.8, 0.85, 0.9, 0.92))
    const alphaU = uniform(0.92)
    const mat = new THREE.MeshBasicNodeMaterial()
    const comp = cloudCompositeHdr(vec3(bgU), vec4(cloudU))
    const trans = cloudSolarExcessTrans(alphaU)
    mat.colorNode = comp.add(vec3(trans))

    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat)

    const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
    expect(wgsl.fragment.length).toBeGreaterThan(0)
    expect(wgsl.fragment).toContain('exp')
    expect(wgsl.fragment).toContain('smoothstep')

    const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
    expect(glsl.fragment.length).toBeGreaterThan(0)
    expect(glsl.fragment).toContain('exp')
  })
})
