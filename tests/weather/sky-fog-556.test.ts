/**
 * Issue #556: Sky grid / checkerboard fixes + smooth distant mountain horizon fog blending.
 *
 * Invariants guarded:
 *  - FastBloomNode scales Pass 1 `_srcInvSize` proportionally when `maxBaseSize` caps base width
 *    below 0.25x, and all 9-tap Jimenez tent upsample materials compile cleanly in WGSL and GLSL.
 *  - Aerial perspective finite-chord inscatter scales smoothly with optical depth instead of
 *    collapsing as raw^1.5 when `weather.aerialRayleigh = 0.5` (Desert), while keeping Moon at 0
 *    and Obsidian's dark-violet character intact.
 *  - `weather.aerialHorizon` is registered on `shared/previewParams.ts` (world-scoped, default 1).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { aerialHorizon, aerialMie, aerialRayleigh } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { fastBloom } from '../../src/fx/post/FastBloomNode'
import { applyPlanet } from '../../src/world/planets'
import { aerialPerspective, updateAerialLive, type AerialAir } from '../../src/world/sky/aerialPerspective'
import { createAtmoState, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { currentSkyParams, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => { applyPlanet('volcanic', 1, { source: 'preset' }) })

const RADIUS = 770.3
const NOON = Math.sin((50 * Math.PI) / 180)
const copy = (a: AerialAir): AerialAir => ({ ...a, tauR: [...a.tauR], tauM: [...a.tauM], warm: [...a.warm], ambient: [...a.ambient] })

function airOf(planet: string, altitude: number, sunY = NOON): AerialAir {
  applyPlanet(planet, 1, { source: 'preset' })
  const p = currentSkyParams()
  const atmo = updateAtmoState(createAtmoState(), p, RADIUS, skyAtmoHeight.value, skyAtmoDensity.value, 8)
  atmo.local = 1
  return copy(updateAerialLive(atmo, p, sunY, altitude, true, aerialRayleigh.value, aerialMie.value, true))
}

describe('sky grid & distant horizon fog fixes (#556)', () => {
  it('registers world-scoped weather.aerialHorizon on the parameter registry', () => {
    expect(aerialHorizon.def).toMatchObject({ id: 'weather.aerialHorizon', scope: 'world', default: 1 })
    expect(params.get('weather.aerialHorizon')).toBe(aerialHorizon)
  })

  it('scales FastBloomNode Pass 1 _srcInvSize when maxBaseSize caps downTargets[0] below 0.25x and compiles 9-tap tent upsample cleanly', () => {
    const node = fastBloom(vec4(1, 1, 1, 1), 0.5, 0.4, 3)
    const srcInv = (node as unknown as { _srcInvSize: { value: { x: number; y: number } } })._srcInvSize
    node.setResolutionScale(0.25).setMaxBaseSize(512)
    // At 3840x2160, 0.25x would be 960x540; maxBaseSize caps to 512x288 (~0.133x), so _srcInvSize must scale up (> 1/3840).
    node.setSize(3840, 2160)
    expect(node._downTargets[0].width).toBe(512)
    expect(srcInv.value.x).toBeGreaterThan((1 / 3840) * 1.8)
    expect(srcInv.value.y).toBeGreaterThan((1 / 2160) * 1.8)

    // Uncapped 1920x1080 at 0.25x (480x270) keeps 1/width step.
    node.setSize(1920, 1080)
    expect(srcInv.value.x).toBeCloseTo(1 / 1920, 8)

    node.setup(null)
    const quadGeo = new T.PlaneGeometry(2, 2)
    for (const mat of node._separableBlurMaterials) {
      const mesh = new T.Mesh(quadGeo, mat)
      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const stages = buildStages(mesh, Builder)
        expect(shaderScopeErrors(stages.vertex, stages.fragment, lang), `${mat.name} ${lang}`).toEqual([])
      }
    }
    quadGeo.dispose()
    node.dispose()
  })

  it('keeps Desert distant mountain aerial inscatter Beer-Lambert proportional instead of collapsing as raw^1.5', () => {
    const air = airOf('desert', 295)
    const farPeak = aerialPerspective(air, 180, 1400, 0.2)
    // Far Desert mountain peak seen from 295 m flight altitude must receive meaningful atmospheric inscatter
    // (old raw^1.5 crushed this below 0.04 on blue channel).
    expect(farPeak.light[2]).toBeGreaterThan(0.15)
    expect(farPeak.light[2]).toBeGreaterThan(farPeak.light[0])

    // Airless Moon remains strictly zero.
    const moon = airOf('moon', 295)
    expect(aerialPerspective(moon, 180, 1400, 0.2).light).toEqual([0, 0, 0])

    // Obsidian keeps its deep violet-dark character (never pale bright blue).
    const obs = airOf('obsidian', 295)
    const obsPeak = aerialPerspective(obs, 180, 1400, 0.2)
    expect(obsPeak.light[2]).toBeLessThan(farPeak.light[2])
  })
})
