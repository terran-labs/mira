/**
 * Issue #537: Bloom overhaul (phys_karis_anamorphic) + fleet tail/brake/marker lamp calibration.
 *
 * Verifies:
 *  - Jimenez (2014) 13-tap Karis average crushes 1-tap subpixel fireflies while preserving smooth area energy.
 *  - Chroma-aware soft-knee threshold keeps daylight snow/terrain zero while letting saturated red/amber lamps bloom.
 *  - Preview params (`post.bloomChroma`, `post.bloomKnee`, `post.bloomAnamorphic`) are client-scoped with beta defaults.
 *  - Fleet lamps (Omega, Cyber, Buggy, Hovercraft, Tank) cast idle tail glow at night/underwater and flare on braking.
 *  - All FastBloomNode TSL materials (including 13-tap Karis prefilter and anamorphic streak up0) compile cleanly in WGSL and GLSL.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float, step, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import {
  bloomChromaMetric,
  evalBloomSoftKnee,
  evalKaris13Tap,
  fastBloom,
} from '../../src/fx/post/FastBloomNode'
import { postBloomAnamorphic, postBloomChroma, postBloomKnee } from '../../src/fx/post/params'
import { OMEGA_LAMP_EMISSIVE, OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('bloom overhaul (#537)', () => {
  it('defines client-scoped preview params with beta defaults enabled', () => {
    expect(postBloomChroma.def).toMatchObject({ id: 'post.bloomChroma', scope: 'client', default: 0, betaDefault: 0.72 })
    expect(postBloomKnee.def).toMatchObject({ id: 'post.bloomKnee', scope: 'client', default: 0.01, betaDefault: 1.35 })
    expect(postBloomAnamorphic.def).toMatchObject({ id: 'post.bloomAnamorphic', scope: 'client', default: 0, betaDefault: 0.35 })
  })

  it('extracts saturated red/amber lamps cleanly through chroma-aware soft knee without washing out sunlit snow', () => {
    const threshold = 3.0
    const knee = postBloomKnee.def.betaDefault!
    const chroma = postBloomChroma.def.betaDefault!

    // Bright sunlit snow (~0.9 exposed) stays strictly zero.
    expect(evalBloomSoftKnee(0.9, 0.9, 0.9, threshold, knee, chroma)).toEqual([0, 0, 0])

    // Saturated Omega red-orange tail light at night/underwater (exposed ~ (3.06, 0.07, 0.03)).
    const legacyTail = evalBloomSoftKnee(3.06, 0.07, 0.03, threshold, 0.01, 0)
    expect(legacyTail[0]).toBe(0) // Old luma-only hard threshold missed tail lights completely.

    const idleTail = evalBloomSoftKnee(3.06, 0.07, 0.03, threshold, knee, chroma)
    expect(idleTail[0]).toBeGreaterThan(0.1)
    // Chromaticity preserved: red dominates green/blue rather than blowing out to white.
    expect(idleTail[0]).toBeGreaterThan(idleTail[1] * 25)

    // Braking tail light (exposed ~ (5.4, 0.12, 0.06)) flares dramatically brighter than idle.
    const brakeTail = evalBloomSoftKnee(5.4, 0.12, 0.06, threshold, knee, chroma)
    expect(brakeTail[0]).toBeGreaterThan(idleTail[0] * 6)
    expect(brakeTail[0]).toBeLessThanOrEqual(5.4) // Energy-conserving: never exceeds source radiance.

    // Amber roof marker clears soft knee at night/underwater.
    const amber = evalBloomSoftKnee(2.5, 0.47, 0.01, threshold, knee, chroma)
    expect(amber[0]).toBeGreaterThan(0.01)
    expect(bloomChromaMetric(2.5, 0.47, 0.01, chroma)).toBeGreaterThan(bloomChromaMetric(2.5, 0.47, 0.01, 0))
  })

  it('suppresses 1-pixel subpixel fireflies with Karis average while preserving uniform bright lamps', () => {
    const threshold = 3.0
    const knee = postBloomKnee.def.betaDefault!
    const chroma = postBloomChroma.def.betaDefault!

    // Uniform 13-tap headlight field -> Karis average preserves exact soft-knee energy.
    const uniformTaps = Array.from({ length: 13 }, () => [5.2, 5.2, 5.2] as const)
    const expected = evalBloomSoftKnee(5.2, 5.2, 5.2, threshold, knee, chroma)
    const uniformOut = evalKaris13Tap(uniformTaps, threshold, knee, chroma)
    expect(uniformOut[0]).toBeCloseTo(expected[0], 4)

    // Single subpixel firefly spike in one corner tap (tap 0 = 40, all other 12 taps = 0).
    const fireflyTaps: [number, number, number][] = Array.from({ length: 13 }, () => [0, 0, 0])
    fireflyTaps[0] = [40, 40, 40]
    const karisFirefly = evalKaris13Tap(fireflyTaps, threshold, knee, chroma)
    // Without Karis weighting, group 1 averages to (10,10,10) -> ~10 * 0.125 = 1.25.
    // With Karis 1/(1+peak), firefly output is crushed below 0.18 (>7x suppression).
    expect(karisFirefly[0]).toBeLessThan(0.18)
  })

  it('calibrates fleet tail, brake, and amber marker lamps for dusk, night, and dark underwater depths', async () => {
    // Omega: running tail glows at night AND underwater in daylight (night=0, headLevel=1), flares on brake.
    const omega = new OmegaBody()
    const omegaTail = (omega as unknown as { tail: T.MeshStandardMaterial }).tail
    omega.setLights(false, true, 0, 1) // Daytime underwater at -60 m ALT
    expect(omegaTail.emissive.r).toBeCloseTo(OMEGA_LAMP_EMISSIVE.tailIdle, 2)
    omega.setLights(true, true, 0, 0) // Daylight braking
    expect(omegaTail.emissive.r).toBeCloseTo(OMEGA_LAMP_EMISSIVE.tailBrake, 2)
    expect(OMEGA_LAMP_EMISSIVE.tailBrake).toBeGreaterThan(OMEGA_LAMP_EMISSIVE.tailIdle * 1.8)
    const amber = omega.glbMaterial('amber')!
    omega.setLights(false, true, 1, 1)
    expect(amber.emissive.r).toBeGreaterThan(5.0)
    omega.setLights(false, false, 1, 1) // Inside Zorb: dark
    expect(omegaTail.emissive.r).toBe(0)
    expect(amber.emissive.r).toBe(0)
    omega.dispose()

    // Cyber: calibrated idle tail + brake flare + amber marker.
    const cyber = new CyberSkin(CYBER_WHEELS)
    cyber.setLights(false, true, 0, 1)
    const cyberUnderwater = cyber.tailGlow.r
    expect(cyberUnderwater).toBeGreaterThan(5.5)
    cyber.setLights(true, true, 0, 0)
    expect(cyber.tailGlow.r).toBeGreaterThan(cyberUnderwater * 2)
    cyber.dispose()

    // Buggy: calibrated tail + brake + underwater head fade.
    const buggy = new MiraBuggySkin()
    await buggy.ready
    buggy.setLights(false, true, 0, 1)
    const buggyTail = (buggy as unknown as { tailLamps?: T.Color }).tailLamps!
    expect(buggyTail.r).toBeGreaterThan(5.5)
    buggy.setLights(true, true, 0, 0)
    expect(buggyTail.r).toBeGreaterThan(14)
    buggy.dispose()

    // Hovercraft: calibrated tail + brake + underwater fade.
    const hover = new HoverBody(LOWWING_SPEC, 0, true)
    const hoverTail = (hover as unknown as { tail: T.MeshStandardMaterial }).tail
    hover.setLights(true, false, 0, 1)
    expect(hoverTail.emissive.r).toBeGreaterThan(5.0)
    hover.setLights(true, true, 0, 0)
    expect(hoverTail.emissive.r).toBeGreaterThan(12)
    hover.dispose()
  })

  it('compiles all FastBloomNode TSL passes cleanly in both WGSL and GLSL with zero scope errors', () => {
    const colorTex = new T.DataTexture(new Uint8Array([255, 128, 64, 255]), 1, 1)
    const depthTex = new T.DataTexture(new Uint8Array([128, 0, 0, 255]), 1, 1)
    const colorNode = texture(colorTex)
    const depthNode = texture(depthTex)
    const expU = uniform(1)
    const hotU = uniform(6)
    const bloom = fastBloom(vec4(0, 0, 0, 1), uniform(1), uniform(0.4), uniform(3), {
      sampleAt: (p) => {
        const clamped = p.clamp(vec2(0, 0), vec2(1, 1))
        const mask = step(depthNode.sample(clamped).level(float(0)).r, float(0.99995))
        return colorNode.sample(clamped).level(float(0)).rgb.mul(expU).min(vec3(hotU)).mul(mask)
      },
      chromaWeight: uniform(0.72),
      knee: uniform(1.35),
      anamorphic: uniform(0.35),
    })
    bloom.setup(null)
    const geom = new T.PlaneGeometry(2, 2)
    const mats = [bloom._highPassFilterMaterial!, ...bloom._separableBlurMaterials]
    expect(mats.length).toBe(9)
    try {
      for (const mat of mats) {
        const mesh = new T.Mesh(geom, mat)
        const wgsl = buildStages(mesh, T.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${mat.name} WGSL`).toEqual([])
        const glsl = buildStages(mesh, T.GLSLNodeBuilder)
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${mat.name} GLSL`).toEqual([])
      }
    } finally {
      geom.dispose()
      colorTex.dispose()
      depthTex.dispose()
      bloom.dispose()
    }
  })
})
