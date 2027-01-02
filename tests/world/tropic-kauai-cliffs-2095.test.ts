/**
 * #2095: Tropic cliffs & ground — eliminate jagged black cliff fissures, upgrade procedural
 * Kauai fluted volcanic basalt / seepage / emerald moss / jungle loam shader, and verify the
 * 8-layer Kauai Tropic KTX2 PBR terrain pack budgets and WGSL compilation.
 */
import { readFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { flashSwitches } from '../../src/core/flashSwitches'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { GROUND_SAMPLED_TEXTURES, GROUND_TEXTURES_BESIDE_CASCADES, LIVE_ONLY_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { bedMove, dipSlope, type BedBreakStyle } from '../../src/world/terrain/bedBreakup'
import { GEOLOGY_STYLES, geologyStyle } from '../../src/world/terrain/cliffGeology'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial, type GroundNode } from '../../src/world/terrain/material'
import { terrainPbrRocks } from '../../src/world/terrain/pbrTerrainPacks'
import { TERRAIN_PBR_PACKS, terrainPbrPackFor } from '../../src/world/terrain/pbrTerrainPackRegistry'
import { LOOK_ARCHIPELAGO } from '../../src/world/terrain/routeSurface'
import { TROPIC_KAUAI, tropicKauaiFieldsCpu } from '../../src/world/terrain/tropicGround'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { realHoleState, surfaceField } from '../../src/world/terrain/caves/realHoles'
import { createEnvironment } from '../../src/world/Environment'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'
// @ts-expect-error Plain Node asset gate shared with release checks.
import { inspectTerrainKtx2 } from '../../tools/check-shipped-assets.mjs'
// @ts-expect-error Plain Node build-size gate shared with release checks.
import { LIMITS } from '../../tools/build-size-check.mjs'

const saved = params.snapshot('all')
const savedPbrSwitch = flashSwitches.pbrRocks0
afterAll(() => {
  params.applySnapshot(saved)
  flashSwitches.pbrRocks0 = savedPbrSwitch
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: 16 } } } })
})

const tropicStyle = (): BedBreakStyle => {
  const rock = GEOLOGY_STYLES[LOOK_ARCHIPELAGO]
  return { slope: dipSlope(rock.dip), throwMetres: rock.throw, joints: rock.joints, seed: LOOK_ARCHIPELAGO * 7.31 + 1.7, block: rock.block }
}

describe('Tropic cliff fissures & Kauai basalt / moss (#2095)', () => {
  it('produces zero jagged fault-crack fissures anywhere on Tropic cliffs, including the Seed 585700 frustum', () => {
    const rock = geologyStyle(LOOK_ARCHIPELAGO)
    expect(rock.throw).toBe(0)
    const style = tropicStyle()

    // Sweep the exact owner screenshot cliff frustum around Camera (-68.4, 7.5, -834.0) -> Player (-73.0, 5.8, -828.7)
    // and general Tropic cliffs across heights and facing angles.
    const normals: readonly (readonly [number, number, number])[] = [
      [0.85, 0.25, 0.46],
      [-0.72, 0.30, 0.62],
      [0.15, 0.22, -0.96],
    ]
    let maxCrack = 0
    for (const n of normals) {
      for (let y = 4; y <= 64; y += 6) {
        for (let x = -160; x <= -20; x += 2.5) {
          for (let z = -880; z <= -740; z += 4) {
            const { shift, crack } = bedMove(x, z, style, y, 0.04, n, 1)
            expect(Number.isFinite(shift)).toBe(true)
            expect(Number.isFinite(crack)).toBe(true)
            if (crack > maxCrack) maxCrack = crack
          }
        }
      }
    }
    expect(maxCrack).toBe(0)
  })

  it('keeps Seed 585700 Tropic hillside cave roofs intact without stray exterior roof holes', () => {
    applyPlanet('archipelago', 585700, { source: 'preset', resetWorld: true })
    const data = generateTerrain(585700, currentTerrainSettings())
    const holes = realHoleState(data)
    const caverns = data.caverns ?? []
    expect(caverns.length).toBeGreaterThan(0)

    // Verify no cavern's roof above its deep covered interior breaches the exterior hill surface
    // unless an explicit skylight chimney is placed there.
    for (const c of caverns) {
      if (!c.realHole) continue
      const midS = c.portal + Math.max(8, (c.length - c.portal) * 0.5)
      if (midS >= c.length - 4) continue
      const wx = c.centreX + c.dirX * midS
      const wz = c.centreZ + c.dirZ * midS
      const nearSkylight = (c.skylights ?? []).some(sk => Math.hypot(midS - sk.s, sk.t) < sk.radius * 2 + 6)
      if (nearSkylight) continue
      const f = surfaceField(data, c, wx, wz, 0)
      expect(f, `Seed 585700 cavern roof at s=${midS.toFixed(1)} must stay solid`).toBeGreaterThanOrEqual(-0.02)
    }
    if (holes) {
      expect(holes.caverns.length).toBeGreaterThan(0)
    }
  })

  it('keeps Kauai procedural basalt fluting, seepage, moss, and loam finite, smooth, and bounded off beaches and roads', () => {
    for (const [x, y, z, ny, cliff, aboveSea, big, mid, fine, paved] of [
      [-85, 22, -812, 0.25, 1, 22, 0.3, -0.2, 0.1, 0],
      [-73, 5.8, -828.7, 0.92, 0.05, 5.8, -0.4, 0.5, -0.3, 0],
      [120, 0.5, 40, 0.95, 0, 0.5, 0.1, 0.1, 0.1, 0],
      [-50, 18, -800, 0.4, 0.85, 18, 0.2, 0.3, 0.4, 1],
      [Number.NaN, 10, 0, 0.5, 0.5, 10, 0, 0, 0, 0],
    ] as const) {
      const f = tropicKauaiFieldsCpu(x, y, z, ny, cliff, aboveSea, big, mid, fine, paved)
      for (const v of [f.fluteHeight, f.rib, f.seepage, f.moss, f.loam]) expect(Number.isFinite(v)).toBe(true)
      expect(f.rib).toBeGreaterThanOrEqual(0); expect(f.rib).toBeLessThanOrEqual(1)
      expect(f.seepage).toBeGreaterThanOrEqual(0); expect(f.seepage).toBeLessThanOrEqual(1)
      expect(f.moss).toBeGreaterThanOrEqual(0); expect(f.moss).toBeLessThanOrEqual(1)
      expect(f.loam).toBeGreaterThanOrEqual(0); expect(f.loam).toBeLessThanOrEqual(1)
    }

    // Beach below inlandLo gets zero moss and zero jungle loam.
    const beach = tropicKauaiFieldsCpu(10, 0.8, 20, 0.4, 0.9, 0.8, 0.2, 0.3, 0.2, 0)
    expect(beach.moss).toBe(0)
    expect(beach.loam).toBe(0)

    // Paved roads get zero fluting, seepage, moss, and loam.
    const road = tropicKauaiFieldsCpu(-80, 20, -810, 0.3, 1, 20, 0.2, 0.2, 0.2, 1)
    expect(road.fluteHeight).toBe(0)
    expect(road.seepage).toBe(0)
    expect(road.moss).toBe(0)
    expect(road.loam).toBe(0)

    // Smooth non-stepping vertical fluting along a cliff face.
    let last = tropicKauaiFieldsCpu(-100, 25, -800, 0.25, 1, 25, 0.2, 0.1, 0, 0, 30, 0.04).fluteHeight
    let worstStep = 0
    for (let dx = 0.05; dx <= 25; dx += 0.05) {
      const now = tropicKauaiFieldsCpu(-100 + dx, 25, -800, 0.25, 1, 25, 0.2, 0.1, 0, 0, 30, 0.04).fluteHeight
      worstStep = Math.max(worstStep, Math.abs(now - last))
      last = now
    }
    expect(worstStep).toBeLessThan(0.08)
    expect(TROPIC_KAUAI.seepRoughness).toBeLessThan(TROPIC_KAUAI.basaltRoughness)
    expect(TROPIC_KAUAI.mossRoughness).toBeGreaterThan(TROPIC_KAUAI.basaltRoughness)
  })

  it('ships valid 8-layer Kauai Tropic KTX2 packs strictly within mobile and desktop byte budgets', () => {
    expect(terrainPbrPackFor({ look: LOOK_ARCHIPELAGO, ascent: false, relief: 0 })).toBe('tropic')
    expect(TERRAIN_PBR_PACKS.tropic.layers).toEqual([
      'kauai-fluted-basalt',
      'moss-draped-basalt',
      'wet-volcanic-cobbles',
      'tropical-jungle-loam-turf',
    ])
    const mobileBuf = readFileSync(new URL('../../src/assets/terrain/tropic-512.ktx2', import.meta.url))
    const desktopBuf = readFileSync(new URL('../../src/assets/terrain/tropic-1k.ktx2', import.meta.url))
    expect(inspectTerrainKtx2(mobileBuf)).toEqual([])
    expect(inspectTerrainKtx2(desktopBuf)).toEqual([])
    expect(mobileBuf.length).toBeLessThanOrEqual(LIMITS.maxTerrainKtx2MobileBytes)
    expect(desktopBuf.length).toBeLessThanOrEqual(LIMITS.maxTerrainKtx2DesktopBytes)
  })

  it('compiles clean WGSL for Tropic in both KTX2 PBR and ?pbrRocks=0 fallback within #772 budgets', () => {
    noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: GROUND_SAMPLED_TEXTURES } } } }, false, 'desktop')
    const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
    const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)

    for (const [prof, level] of [[1, 2], [2, 4]] as [1 | 2, QualityLevel][]) {
      params.set(qualityProfile.def.id, prof)
      params.set(qualityLevel.def.id, level)
      for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
      for (const pbr of [0, 1] as const) {
        params.set(terrainPbrRocks.def.id, pbr)
        flashSwitches.pbrRocks0 = pbr === 0
        const scene = new T.Scene(), camera = new T.PerspectiveCamera()
        const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
        const field = new ClipmapField()
        field.setMicroGain(level >= 4 ? 1 : 0)
        const ground = createTerrainMaterial(field.nodes())
        const geo = new T.PlaneGeometry(4, 4, 2, 2)
        try {
          ground.setLook(LOOK_ARCHIPELAGO, false, false, 20000)
          ground.setRoads([], 2048, [{ x: 0, z: 0 }])
          ground.setCoverShade(coverShade)
          const n = geo.getAttribute('position').count
          geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
          geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
          const mesh = new T.Mesh(geo, ground.material)
          const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
          Object.assign(renderer, { _bindings: undefined })
          Object.assign(renderer.backend, { renderer })
          renderer.hasFeature = () => false
          ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => prof === 2
          renderer.shadowMap.enabled = true
          mesh.receiveShadow = true
          scene.add(mesh)
          const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
          const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
            scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; vertexShader: string; fragmentShader: string
          }
          b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
          b.build()
          expect(shaderScopeErrors(b.vertexShader, b.fragmentShader, 'wgsl'), `prof=${prof} level=${level} pbr=${pbr}`).toEqual([])
          const texs = [...b.fragmentShader.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
          const arrays = texs.filter(t => t.includes('texture_2d_array')).length
          const beside = texs.filter(x => !x.startsWith('texture_depth')).length + LIVE_ONLY_TEXTURES
          expect(arrays).toBe(pbr)
          expect(beside).toBeLessThanOrEqual(GROUND_TEXTURES_BESIDE_CASCADES)
        } finally {
          ground.dispose()
          geo.dispose()
          env.dispose?.()
        }
      }
    }
    coverage.dispose()
  })
})
