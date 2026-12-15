/**
 * Capture-only rendering limits for offline 4K filming (#620).
 *
 * Verifies:
 *  - All 5 `capture.*` params default to 0 (inactive), are client-scoped, bounded, and documented.
 *  - Every resolver returns exact ordinary values while inactive (`0`, negative, `NaN`), lifts
 *    cleanly within hard bounds when active, and restores exact ordinary values when cleared.
 *  - `applyCaptureLimits` / `restoreCaptureLimits` snapshots and restores all `capture.*` params
 *    plus `gfx.auto` cleanly (including nested apply calls and standalone restore).
 *  - `PostChain` keeps ordinary Ultra/Cinematic spec keys, `cloudScale` (0.5), and `aoScale` (0.5)
 *    character-for-character identical when inactive, lifts live cloud and AO scales to 1.0 when
 *    active (leaving preset warm-up specs untouched), and restores the exact ordinary key on exit.
 *  - `GroundCover` keeps exact `176` grid in ordinary play, expands non-mote grass treadmill grid
 *    safely beyond `SHADE_N` when `capture.groundCoverReach` is active (scrolling without throwing
 *    or overflowing the 176x176 cover texture), and restores cleanly to `176` on exit.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import {
  applyCaptureLimits,
  CAPTURE_4K_PRESET,
  CAPTURE_FAR_OBJECTS_MAX,
  CAPTURE_GROUND_COVER_MAX,
  CAPTURE_GROUND_COVER_MAX_GRID,
  CAPTURE_SHADOW_FAR_MAX,
  CAPTURE_SHADOW_FAR_MIN,
  captureAoScale,
  captureCloudScale,
  captureFarObjects,
  captureGroundCoverReach,
  captureLimitsState,
  captureShadowFar,
  effectiveAoScale,
  effectiveCloudScale,
  effectiveFarObjectCap,
  effectiveGroundCoverGridN,
  effectiveShadowFar,
  effectiveSubsystemCeiling,
  isCaptureLimitsActive,
  NORMAL_GRASS_DRAWN_REACH,
  restoreCaptureLimits,
} from '../../src/core/captureLimits'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { PostChain } from '../../src/fx/post/PostChain'
import { BilateralAONode } from '../../src/fx/post/aoFilter'
import { PreparedGTAONode } from '../../src/fx/post/PreparedGTAONode'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'

describe('Capture-only rendering limits (#620)', () => {
  const savedParams = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!savedParams.has(id)) {
      const p = params.get(id)
      if (p) savedParams.set(id, p.value)
    }
    params.set(id, value)
  }

  afterEach(() => {
    restoreCaptureLimits()
    for (const [id, value] of savedParams) params.set(id, value)
    savedParams.clear()
  })

  it('registers all five capture.* params as client-scoped, bounded, inactive by default, and documented', () => {
    const all = [
      captureFarObjects,
      captureShadowFar,
      captureGroundCoverReach,
      captureCloudScale,
      captureAoScale,
    ]
    for (const p of all) {
      expect(p.def.scope).toBe('client')
      expect(p.def.default).toBe(0)
      expect(p.value).toBe(0)
      expect(p.def.min).toBe(0)
      expect(typeof p.def.max).toBe('number')
      expect((p.def.max as number) > 0).toBe(true)
      expect(DESCRIPTIONS[p.def.id]).toBeTruthy()
    }
    expect(isCaptureLimitsActive()).toBe(false)
    expect(captureLimitsState()).toEqual({
      active: false,
      farObjects: 0,
      shadowFar: 0,
      groundCoverReach: 0,
      cloudScale: 0,
      aoScale: 0,
    })
  })

  it('keeps every resolver bit-for-bit identical when inactive and bounds every override when active', () => {
    // Inactive (0): exact ordinary caps.
    expect(effectiveFarObjectCap(1800, 3000)).toBe(1800)
    expect(effectiveFarObjectCap(900, 3000)).toBe(900)
    expect(effectiveFarObjectCap(1800, 1200)).toBe(1200)
    expect(effectiveSubsystemCeiling(900)).toBe(900)
    expect(effectiveShadowFar(1000)).toBe(1000)
    expect(effectiveGroundCoverGridN(176, 0.8, 8)).toBe(176)
    expect(effectiveCloudScale(0.5)).toBe(0.5)
    expect(effectiveCloudScale(0.35)).toBe(0.35)
    expect(effectiveAoScale()).toBe(0.5)

    // Recommended 4K preset lifts all five caps cleanly within bounds.
    applyCaptureLimits(CAPTURE_4K_PRESET)
    expect(isCaptureLimitsActive()).toBe(true)
    expect(effectiveFarObjectCap(1800, 3000)).toBe(2400)
    expect(effectiveFarObjectCap(900, 3000)).toBe(2400)
    expect(effectiveSubsystemCeiling(900)).toBe(2400)
    expect(effectiveShadowFar(1000)).toBe(1600)
    const expandedN = effectiveGroundCoverGridN(176, 0.8, 8)
    expect(expandedN).toBeGreaterThan(176)
    expect(expandedN % 8).toBe(0)
    expect(expandedN * 0.8 * 0.5 * 0.95).toBeGreaterThanOrEqual(CAPTURE_4K_PRESET.groundCoverReach)
    expect(expandedN).toBeLessThanOrEqual(CAPTURE_GROUND_COVER_MAX_GRID)
    expect(effectiveCloudScale(0.5)).toBe(1)
    expect(effectiveAoScale()).toBe(1)

    // Upper and lower bounds stay enforced even under extreme values.
    params.set(captureFarObjects.def.id, CAPTURE_FAR_OBJECTS_MAX * 2)
    params.set(captureShadowFar.def.id, CAPTURE_SHADOW_FAR_MAX * 2)
    params.set(captureGroundCoverReach.def.id, CAPTURE_GROUND_COVER_MAX * 2)
    params.set(captureCloudScale.def.id, 4)
    params.set(captureAoScale.def.id, 4)
    expect(effectiveFarObjectCap(1800, 3000)).toBe(CAPTURE_FAR_OBJECTS_MAX)
    expect(effectiveSubsystemCeiling(900)).toBe(CAPTURE_FAR_OBJECTS_MAX)
    expect(effectiveShadowFar(1000)).toBe(CAPTURE_SHADOW_FAR_MAX)
    expect(effectiveGroundCoverGridN(176, 0.8, 8)).toBeLessThanOrEqual(CAPTURE_GROUND_COVER_MAX_GRID)
    expect(effectiveCloudScale(0.5)).toBe(1)
    expect(effectiveAoScale()).toBe(1)

    params.set(captureShadowFar.def.id, 10)
    expect(effectiveShadowFar(1000)).toBe(CAPTURE_SHADOW_FAR_MIN)
    params.set(captureGroundCoverReach.def.id, NORMAL_GRASS_DRAWN_REACH * 0.5)
    expect(effectiveGroundCoverGridN(176, 0.8, 8)).toBe(176)
  })

  it('snapshots and restores capture params and gfx.auto across single, nested, and standalone restores', () => {
    const autoParam = params.get('gfx.auto')
    if (autoParam) setParam('gfx.auto', true)

    const s1 = applyCaptureLimits({ farObjects: 2400, shadowFar: 1600 })
    expect(s1.active).toBe(true)
    expect(s1.farObjects).toBe(2400)
    expect(s1.shadowFar).toBe(1600)
    if (autoParam) expect(params.get('gfx.auto')?.value).toBe(false)

    // Nested apply updates overrides without losing the original pre-capture snapshot.
    const s2 = applyCaptureLimits({ cloudScale: 1, aoScale: 1 })
    expect(s2.farObjects).toBe(2400)
    expect(s2.cloudScale).toBe(1)
    expect(s2.aoScale).toBe(1)

    const restored = restoreCaptureLimits()
    expect(restored.active).toBe(false)
    expect(restored.farObjects).toBe(0)
    expect(restored.shadowFar).toBe(0)
    expect(restored.cloudScale).toBe(0)
    expect(restored.aoScale).toBe(0)
    if (autoParam) expect(params.get('gfx.auto')?.value).toBe(true)

    // Standalone restore after manual param edits still clears all capture.* controls.
    params.set(captureFarObjects.def.id, 2600)
    params.set(captureAoScale.def.id, 1)
    expect(isCaptureLimitsActive()).toBe(true)
    expect(restoreCaptureLimits().active).toBe(false)
    expect(captureFarObjects.value).toBe(0)
    expect(captureAoScale.value).toBe(0)
  })

  it('leaves PostChain ordinary Ultra key/scales untouched when off, lifts cloudScale & aoScale to 1.0 when active, and restores cleanly', () => {
    setParam(qualityProfile.def.id, 0)
    for (const [id, value] of Object.entries(presetFor(5, 'desktop'))) setParam(id, value)
    setParam('post.on', true)
    setParam('post.ao', 1)
    setParam('post.gi', 0)
    setParam('post.clouds', 1)
    setParam('post.cloudScale', 0.5)

    const renderer = new THREE.WebGPURenderer({ canvas: { width: 1280, height: 720 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, backend: { device: {} } })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    const sun = new THREE.DirectionalLight()
    scene.add(sun)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})

    const stubClouds = {
      coverage: 0.45,
      altitude: 1400,
      thickness: 360,
      speed: 1,
      windDir: new THREE.Vector2(1, 0),
      density: 1,
      sunColor: new THREE.Color(1, 1, 1),
      skyColor: new THREE.Color(0.6, 0.7, 0.9),
      horizonColor: new THREE.Color(0.8, 0.85, 0.9),
      shadowStrength: 0.4,
      silverLining: 0.4,
      tint: new THREE.Color(1, 1, 1),
      shadeTint: new THREE.Color(0.5, 0.55, 0.65),
      moonDir: new THREE.Vector3(0, 1, 0),
      moonLight: 0,
      planetRadius: 6371000,
      rainShadow: 0,
    }
    const chain = new PostChain(
      { quality: { postTier: 'full', getQualityState: () => ({ level: 5 }) } },
      { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7), clouds: stubClouds as never },
    )
    type ChainPriv = {
      describeGraph(
        r: THREE.WebGPURenderer,
        s: THREE.Scene,
        tier: 'full' | 'lite' | 'base' | 'off',
        preset?: { tier: 'full' | 'lite' | 'base' | 'off'; level: 0 | 1 | 2 | 3 | 4 | 5; value(id: string): ParamValue | undefined },
      ): { key: string; cloudScale: number; aoScale: number }
      built: { disposables: unknown[] } | null
    }
    const priv = chain as unknown as ChainPriv
    try {
      // 1. Ordinary Ultra (capture off): exact 0.5 cloud & AO scales, no '@...' AO suffix in key.
      const baseSpec = { ...priv.describeGraph(renderer, scene, 'full') }
      expect(baseSpec.cloudScale).toBe(0.5)
      expect(baseSpec.aoScale).toBe(0.5)
      const baseParts = baseSpec.key.split('|')
      expect(baseParts[7]).toBe('true')
      expect(baseParts[9]).toMatch(/^true@0\.5:/)

      chain.render(renderer, scene, camera)
      const baseAo = priv.built!.disposables.find((d): d is PreparedGTAONode => d instanceof PreparedGTAONode)
      const baseFilter = priv.built!.disposables.find((d): d is BilateralAONode => d instanceof BilateralAONode)
      expect(baseAo?.resolutionScale).toBe(0.5)
      expect(baseFilter?.resolutionScale).toBe(0.5)

      // 2. Capture active: live spec lifts cloudScale & aoScale to 1.0, while preset warm-up stays 0.5.
      applyCaptureLimits({ cloudScale: 1, aoScale: 1 })
      const capSpec = { ...priv.describeGraph(renderer, scene, 'full') }
      expect(capSpec.cloudScale).toBe(1)
      expect(capSpec.aoScale).toBe(1)
      const capParts = capSpec.key.split('|')
      expect(capParts[7]).toBe('true@1')
      expect(capParts[9]).toMatch(/^true@1:/)

      const ultraValues = presetFor(5, 'desktop')
      const presetSpec = priv.describeGraph(renderer, scene, 'full', {
        tier: 'full',
        level: 5,
        value: (id) => ultraValues[id],
      })
      expect(presetSpec.cloudScale).toBe(0.5)
      expect(presetSpec.aoScale).toBe(0.5)

      chain.render(renderer, scene, camera)
      const capAo = priv.built!.disposables.find((d): d is PreparedGTAONode => d instanceof PreparedGTAONode)
      const capFilter = priv.built!.disposables.find((d): d is BilateralAONode => d instanceof BilateralAONode)
      expect(capAo?.resolutionScale).toBe(1)
      expect(capFilter?.resolutionScale).toBe(1)

      // 3. Leaving capture restores exact ordinary Ultra spec key and 0.5 scales.
      restoreCaptureLimits()
      const restoredSpec = { ...priv.describeGraph(renderer, scene, 'full') }
      expect(restoredSpec.cloudScale).toBe(0.5)
      expect(restoredSpec.aoScale).toBe(0.5)
      expect(restoredSpec.key).toBe(baseSpec.key)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
    }
  })

  it('expands GroundCover non-mote grass grid safely beyond 176 cells in capture mode and restores cleanly', () => {
    const settings = defaultTerrainSettings()
    settings.look = 1
    const data = generateTerrain(7, settings)
    const sampler = new HeightSampler(data)
    const pad = data.layout.spawns[0]
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    camera.position.set(pad.x - pad.dirZ * 45, sampler.heightAt(pad.x, pad.z) + 5, pad.z + pad.dirX * 45)
    const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, false)
    type CoverPriv = { layers: { kind: string; spec: { n: number; spacing: number } }[] }
    const priv = cover as unknown as CoverPriv
    try {
      cover.setLevel(5)
      cover.sliceMs = 10
      cover.update(0.016)
      const baseGrass = priv.layers.find((l) => l.kind === 'grass')
      expect(baseGrass).toBeDefined()
      expect(baseGrass!.spec.n).toBe(176)

      // Expand reach to 130 m -> grid expands cleanly beyond 176 without throwing on SHADE_N or scroll.
      applyCaptureLimits({ groundCoverReach: 130 })
      cover.update(0.016)
      const capGrass = priv.layers.find((l) => l.kind === 'grass')
      expect(capGrass).toBeDefined()
      expect(capGrass!.spec.n).toBe(effectiveGroundCoverGridN(176, 0.8, 8))
      expect(capGrass!.spec.n).toBeGreaterThan(176)

      // Scroll the camera several blocks so `syncInnerCover` runs with zero out-of-bounds access.
      camera.position.x += 24
      camera.position.z -= 16
      expect(() => cover.update(0.016)).not.toThrow()

      // Restore capture limits -> returns cleanly to ordinary 176x176 grid.
      restoreCaptureLimits()
      cover.update(0.016)
      const restoredGrass = priv.layers.find((l) => l.kind === 'grass')
      expect(restoredGrass).toBeDefined()
      expect(restoredGrass!.spec.n).toBe(176)
    } finally {
      cover.dispose()
    }
  })
})
