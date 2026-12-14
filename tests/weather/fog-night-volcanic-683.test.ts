/**
 * Obsidian/Volcanic night fog and near-vs-far bank monotonicity invariants (#683):
 *
 * Bugs these catch:
 * 1. Nighttime `bankColor` reading fixed `NIGHT_SKY_DIR` (+28.5 deg) and `starlightAlbedoScale`
 *    terrain compensation, glowing ~14.7x brighter than night sky/haze radiance on Obsidian at 1.75h.
 * 2. Flowing lava oceans emitting unrealistic coastal sea fog (`weather.fogLavaCoast` defaulting
 *    to true, or Volcanic/Obsidian carrying wet coastal/valley fog banks).
 * 3. Rising rays through a foreground fog bank toward a tall far summit diluting the bank's
 *    optical depth below that of a near coastal ridge directly in front of it (3-tap inversion).
 * 4. WGSL f16, WGSL f32, or GLSL shader scope/syntax regressions in `heightFog` + `bankDepthF16`.
 */
import * as THREE from 'three/webgpu'
import { float, texture, uniform, vec2, vec3 } from 'three/tsl'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { fogLavaCoast, fogNightBankShare, fogNightDensity } from '../../shared/previewParams'
import { applyPlanet, planetById } from '../../src/world/planets'
import { starlightAmbientFill, starlightKeyColor } from '../../src/world/sky/starlightNight'
import { computeBankLitColor, fogLighting, heightFog, updateFogLighting, weatherFog } from '../../src/world/weather/fog'
import { buildFogMap, sampleFogMap } from '../../src/world/weather/fogMap'
import { PLANET_WEATHER } from '../../src/world/weather/planetWeather'
import { activeBankSpan, bankDepthCpu, type BankPlace } from '../../src/world/weather/unifiedFog'
import { shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  updateFogLighting(0)
})

const lum = (r: number, g: number, b: number) => r * 0.2126 + g * 0.7152 + b * 0.0722

describe('Pillar A: nighttime bankColor radiance parity (#683)', () => {
  it('keeps nighttime bankColor within 1.5x of night fogSide on Obsidian at 1.75h (sunY = -0.838) while preserving sunlit dawn', () => {
    applyPlanet('obsidian', 685348, { source: 'preset' })
    updateFogLighting(1)

    // Reproduce Obsidian night lighting at sunY = -0.838 with starlightNight active.
    const nightSkyFill = Number(planetById('obsidian')!.values['sun.nightSkyFill'])
    const keyRgb = starlightKeyColor(1, 1, 1, nightSkyFill)
    const ambRgb = starlightAmbientFill(-0.838, 1, 1, 1, 0, nightSkyFill)
    const skyC = new THREE.Color().setRGB(ambRgb[0], ambRgb[1], ambRgb[2], THREE.LinearSRGBColorSpace)
    const sunC = new THREE.Color().setRGB(keyRgb[0], keyRgb[1], keyRgb[2], THREE.LinearSRGBColorSpace)
    const nightSide = new THREE.Vector3(0.004, 0.003, 0.005).add(fogLighting.scatter)

    const bankNight = computeBankLitColor(skyC, sunC, -0.838, fogLighting.scatter, nightSide)
    const nightLum = lum(nightSide.x, nightSide.y, nightSide.z)
    const bankNightLum = lum(bankNight.x, bankNight.y, bankNight.z)
    expect(bankNightLum).toBeGreaterThan(0)
    expect(bankNightLum / Math.max(nightLum, 1e-6)).toBeLessThanOrEqual(1.5)

    // Sunrise / daytime (sunY = +0.12): bright lit coastal mist remains intact.
    updateFogLighting(0)
    const daySky = new THREE.Color(0.65, 0.72, 0.85)
    const daySun = new THREE.Color(1.8, 1.35, 0.9)
    const bankDawn = computeBankLitColor(daySky, daySun, 0.12, fogLighting.scatter, nightSide)
    expect(lum(bankDawn.x, bankDawn.y, bankDawn.z)).toBeGreaterThan(lum(nightSide.x, nightSide.y, nightSide.z) * 5)
  })
})

describe('Pillar B: dry lava worlds and calmer midnight fog defaults (#683)', () => {
  it('disables lava coastal fog by default and removes wet fog banks from Obsidian and Volcanic', () => {
    expect(fogLavaCoast.def.default).toBe(false)
    expect(fogNightDensity.def.default).toBeLessThanOrEqual(1.0)
    expect(fogNightBankShare.def.default).toBeLessThanOrEqual(0.55)

    for (const id of ['obsidian', 'volcanic'] as const) {
      const w = PLANET_WEATHER[id]
      expect(w['weather.fogBanks'], id).toBe(0)
      expect(w['weather.fogCoast'], id).toBe(0)
      expect(w['weather.fogValley'], id).toBe(0)
      const recipe = planetById(id)!
      expect(Number(recipe.values['weather.fogDensity']), id).toBeLessThanOrEqual(0.00015)
    }

    // With default fogLavaCoast = false, a lava ocean produces zero coastal mist on buildFogMap.
    const lavaWorld = {
      size: 2000,
      heightAt(x: number, z: number) {
        const r = Math.hypot(x, z)
        return r < 600 ? 60 * Math.cos((r / 600) * Math.PI / 2) : -20
      },
      liquidAt(x: number, z: number) {
        return this.heightAt(x, z) < 0 ? 'lava' : null
      },
    }
    const map = buildFogMap(lavaWorld, 0, 7)
    expect(sampleFogMap(map, 700, 0).coast).toBe(0)
    expect(sampleFogMap(map, 550, 0).coast).toBe(0)
  })
})

describe('Pillar C: altitude-bounded active-span bank depth monotonicity (#683)', () => {
  it('never gives a tall far summit behind a coastal ridge less bank optical depth than the ridge itself', () => {
    const sea = 0, bankHeight = 20, valleySoft = 28
    const camY = 10
    // Coastal bank occupies [0, 200 m] along the ray; inland [200 m+] is clear dry air.
    const placeAt = (dist: number): BankPlace => ({ coast: dist <= 200 ? 0.004 : 0, valley: 0, top: 0 })
    const evalRay = (L: number, dy: number) => {
      const y = camY + dy * L
      const span = activeBankSpan(camY, y, L, sea, bankHeight, valleySoft, 0, true, false)
      return bankDepthCpu(
        camY, span.endY, span.activeLength, sea, bankHeight, valleySoft,
        { cam: placeAt(0), mid: placeAt(0.5 * span.activeLength), end: placeAt(span.activeLength) },
      )
    }

    const dy = 0.15
    const tauNearRidge = evalRay(200, dy) // ridge at 200 m, y = 40 m
    const tauFarSummit = evalRay(600, dy) // summit directly behind at 600 m, y = 100 m
    const tauVeryFar = evalRay(1400, dy) // far peak directly behind at 1400 m, y = 220 m
    expect(tauNearRidge).toBeGreaterThan(0.1)
    expect(tauFarSummit).toBeGreaterThanOrEqual(tauNearRidge - 1e-6)
    expect(tauVeryFar).toBeCloseTo(tauFarSummit, 6)

    // Perched upland valley (y = 150 m, top = 155 m) viewed from sea level stays unclipped (tActive = 1).
    const uplandSpan = activeBankSpan(10, 150, 900, sea, bankHeight, valleySoft, 155, true, true)
    expect(uplandSpan.tActive).toBe(1)
    expect(uplandSpan.endY).toBe(150)
  })

  for (const [label, Builder, hasF16, lang] of [
    ['wgsl-f16', THREE.WGSLNodeBuilder, true, 'wgsl'],
    ['wgsl-f32', THREE.WGSLNodeBuilder, false, 'wgsl'],
    ['glsl', THREE.GLSLNodeBuilder, false, 'glsl'],
  ] as const) {
    it(`compiles heightFog with active-span banks cleanly in ${label}`, () => {
      const mapTex = new THREE.DataTexture(new Uint16Array(16), 2, 2, THREE.RGBAFormat, THREE.HalfFloatType)
      const banks = {
        map: texture(mapTex),
        weights: uniform(new THREE.Vector2(0.004, 0.003)),
        invSize: uniform(1 / 2048),
        height: uniform(22),
        detail: uniform(2),
        atCamera: uniform(new THREE.Vector3(0.5, 0.3, 12)),
        glow: uniform(1.4),
      }
      const sun = {
        direction: () => new THREE.Vector3(0.3, 0.2, 0.9),
        color: () => new THREE.Color(1, 0.9, 0.8),
        sky: () => new THREE.Color(0.4, 0.5, 0.7),
        sunElevation: () => -0.838,
        nightAmbient: () => new THREE.Vector3(0.01, 0.01, 0.015),
      }
      const layers = heightFog(vec3(0.2, 0.25, 0.35), uniform(0.00015), sun, banks)
      const mat = new THREE.MeshStandardNodeMaterial({ color: 0x333333 })
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), mat)
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      Object.assign(renderer.backend, { renderer })
      renderer.hasFeature = (name: string) => hasF16 && name === 'shader-f16'
      ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const sky = new THREE.HemisphereLight()
      const fogNode = weatherFog(layers)
      ;(scene as unknown as { fogNode: unknown }).fogNode = fogNode
      scene.add(mesh, sky)
      try {
        const b = new Builder(mesh, renderer) as unknown as {
          scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown
          build(): void; vertexShader: string; fragmentShader: string
        }
        b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky]); b.fogNode = fogNode
        b.build()
        expect(shaderScopeErrors(b.vertexShader, b.fragmentShader, lang)).toEqual([])
        if (hasF16) expect(b.fragmentShader).toContain('fn bankDepthF16')
      } finally {
        scene.remove(mesh, sky)
        mat.dispose()
        mesh.geometry.dispose()
        mapTex.dispose()
      }
    })
  }
})
