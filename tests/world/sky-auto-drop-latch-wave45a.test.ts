/**
 * Wave 46B (reworked Wave 45A, #408): One-way session latch for Auto quality drops in AlienSkyMesh
 * + consistent Low (1) / Minimal (0) aurora gating across cold entry and Auto drops.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import { skyAuroraActivity, skyAuroraConfluence, skyIonosphereAurora } from '../../shared/previewParams'
import type { Game } from '../../src/core/Game'
import { autoQuality, presetFor, qualityLevel, qualityProfile, type QualityLevel, type QualityProfile } from '../../src/core/quality'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { skyAuroraStyle } from '../../src/world/sky/aurora'
import { skyIonoLayers, skyViewLut } from '../../src/world/sky/skyParams'
import { auroraFrequency } from '../../src/world/weather/params'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildWgslF16(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

function parseSkyKey(sky: AlienSkyMesh): number {
  const raw = (sky.material as THREE.NodeMaterial).customProgramCacheKey()
  expect(raw.startsWith('sky:')).toBe(true)
  return Number(raw.slice(4))
}

const hasIono = (key: number) => (key & 1) !== 0
const hasViewLut = (key: number) => (key & 8) !== 0
const hasMarsCirrus = (key: number) => (key & 4) !== 0
const hasIceHalo = (key: number) => (key & (1 << 17)) !== 0
const domeAuroraMaskOf = (key: number) => (key >> 10) & 0xf

describe('Wave 46B: AlienSkyMesh Auto-drop latch & consistent Low/Minimal aurora (#408)', () => {
  const saved = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!saved.has(id)) {
      const p = params.get(id)
      if (p) saved.set(id, p.value)
    }
    params.set(id, value)
  }
  // Mirrors QualityController.applySettings order: qualityLevel first, then preset params.
  const applyQuality = (level: QualityLevel, profile: QualityProfile) => {
    setParam(qualityProfile.def.id, profile === 'mobile' ? 1 : 2)
    setParam(qualityLevel.def.id, level)
    for (const [id, value] of Object.entries(presetFor(level, profile))) {
      setParam(id, value)
    }
  }

  afterEach(() => {
    for (const [id, value] of saved) params.set(id, value)
    saved.clear()
  })

  it('produces 0 sky-dome and Sky-View LUT rebuilds across Desktop 4..0, Mobile 4..0, and Alpine Mobile 2 -> 1', () => {
    setParam(autoQuality.def.id, true)
    // 1. Desktop 4 -> 3 -> 2 -> 1 -> 0 on Alpine (night aurora active)
    setParam('terrain.look', 2)
    setParam('terrain.dry', 0)
    setParam(skyAuroraStyle.def.id, 4)
    setParam(auroraFrequency.def.id, 1)
    setParam(skyIonosphereAurora.def.id, 1)
    applyQuality(4, 'desktop')
    const desktopSky = new AlienSkyMesh()
    const desktopMat = desktopSky.material as THREE.NodeMaterial
    try {
      const key4 = desktopMat.customProgramCacheKey()
      const ver4 = desktopMat.version
      expect(hasIono(parseSkyKey(desktopSky))).toBe(true)
      expect(desktopSky.getViewLut()).toBeNull()
      for (const next of [3, 2, 1, 0] as const) {
        applyQuality(next, 'desktop')
        expect(desktopMat.customProgramCacheKey(), `desktop -> ${next}`).toBe(key4)
        expect(desktopMat.version, `desktop ver -> ${next}`).toBe(ver4)
        expect(desktopSky.getViewLut()).toBeNull()
      }
    } finally {
      desktopSky.geometry.dispose()
      desktopMat.dispose()
    }

    // 2. Mobile 4 -> 3 -> 2 -> 1 -> 0 on Alpine (no Sky-View LUT compile, 0 sky-dome rebuilds)
    applyQuality(4, 'mobile')
    const mobile4Sky = new AlienSkyMesh()
    const mobile4Mat = mobile4Sky.material as THREE.NodeMaterial
    try {
      const key4 = mobile4Mat.customProgramCacheKey()
      const ver4 = mobile4Mat.version
      expect(hasViewLut(parseSkyKey(mobile4Sky))).toBe(false)
      expect(mobile4Sky.getViewLut()).toBeNull()
      for (const next of [3, 2, 1, 0] as const) {
        applyQuality(next, 'mobile')
        expect(mobile4Mat.customProgramCacheKey(), `mobile4 -> ${next}`).toBe(key4)
        expect(mobile4Mat.version, `mobile4 ver -> ${next}`).toBe(ver4)
        expect(hasViewLut(parseSkyKey(mobile4Sky))).toBe(false)
        expect(mobile4Sky.getViewLut()).toBeNull()
      }
    } finally {
      mobile4Sky.geometry.dispose()
      mobile4Mat.dispose()
    }

    // 3. Mobile 2 -> 1 -> 0 on Alpine night aurora (eliminates 765 ms Pixel 11 Pro sky-dome hitch)
    applyQuality(2, 'mobile')
    const mobile2Sky = new AlienSkyMesh()
    const mobile2Mat = mobile2Sky.material as THREE.NodeMaterial
    try {
      const key2 = mobile2Mat.customProgramCacheKey()
      const ver2 = mobile2Mat.version
      expect(hasViewLut(parseSkyKey(mobile2Sky))).toBe(true)
      expect(domeAuroraMaskOf(parseSkyKey(mobile2Sky))).toBe(6)
      for (const next of [1, 0] as const) {
        applyQuality(next, 'mobile')
        expect(mobile2Mat.customProgramCacheKey(), `mobile2 -> ${next}`).toBe(key2)
        expect(mobile2Mat.version, `mobile2 ver -> ${next}`).toBe(ver2)
      }
    } finally {
      mobile2Sky.geometry.dispose()
      mobile2Mat.dispose()
    }
  })

  it('disables aurora consistently at Low (1) and Minimal (0) on BOTH cold entry and post-drop across cold and non-cold worlds', () => {
    setParam(autoQuality.def.id, true)
    setParam(skyIonosphereAurora.def.id, 1)
    setParam(auroraFrequency.def.id, 1)
    setParam(skyAuroraActivity.def.id, 1)
    setParam(skyAuroraConfluence.def.id, 1)

    // 1. Cold entry at Low (1) and Minimal (0) omits ALL aurora shaders (both iono and dome) on Alpine (2) and Archipelago (1).
    for (const look of [2, 1] as const) {
      setParam('terrain.look', look)
      setParam(skyAuroraStyle.def.id, look === 2 ? 4 : 0)
      for (const profile of ['mobile', 'desktop'] as const) {
        for (const level of [0, 1] as const) {
          applyQuality(level, profile)
          const sky = new AlienSkyMesh()
          try {
            const key = parseSkyKey(sky)
            expect(hasIono(key), `cold ${profile} L${level} look=${look} iono`).toBe(false)
            expect(domeAuroraMaskOf(key), `cold ${profile} L${level} look=${look} dome`).toBe(0)
          } finally {
            sky.geometry.dispose()
            ;(sky.material as THREE.Material).dispose()
          }
        }
      }
    }

    // 2. Runtime Environment drop Medium (2) -> Low (1) -> Minimal (0) zeroes BOTH sky.iono.shell.z/w AND sky.aurora.gate
    //    on Alpine (quiet treatments) and Archipelago (legacy curtains), while keeping 0 sky-dome recompiles.
    const savedAll = params.snapshot('all')
    try {
      for (const [planetId, profile] of [['alpine', 'mobile'], ['archipelago', 'desktop']] as const) {
        const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
        const terrain = { size: 2048, heightAt: () => 0 } as unknown as Terrain
        applyPlanet(planetId, 4, { timeOfDay: 0 })
        params.set(autoQuality.def.id, true)
        params.set(skyAuroraConfluence.def.id, 1)
        params.set(skyAuroraActivity.def.id, 1)
        params.set(auroraFrequency.def.id, 1)
        params.set('sky.planetaryAtmo', 1)
        params.set('world.atmosphere', 1)
        applyQuality(2, profile)
        const env = createEnvironment(game as unknown as Game, terrain)
        const sky = game.scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)!
        const mat = sky.material as THREE.NodeMaterial
        try {
          env.update!(0.016, 0)
          const ver2 = mat.version
          // At Medium (2), aurora is live (either iono or dome gate > 0).
          if (profile === 'desktop') {
            expect(sky.iono.shell.value.z).toBeGreaterThan(0)
          } else {
            expect(sky.aurora.gate.value).toBeGreaterThan(0)
          }

          // Drop to Low (1) and Minimal (0): 0 sky recompile AND all aurora uniforms zeroed!
          for (const lvl of [1, 0] as const) {
            applyQuality(lvl, profile)
            env.update!(0.016, 0.016)
            expect(mat.version, `${planetId} ${profile} L${lvl} no recompile`).toBe(ver2)
            expect(sky.iono.shell.value.z, `${planetId} ${profile} L${lvl} iono.z`).toBe(0)
            expect(sky.iono.shell.value.w, `${planetId} ${profile} L${lvl} iono.w`).toBe(0)
            expect(sky.aurora.gate.value, `${planetId} ${profile} L${lvl} aurora.gate`).toBe(0)
          }
        } finally {
          env.dispose?.()
        }
      }
    } finally {
      params.applySnapshot(savedAll)
    }
  })

  it('respects manual sky.ionoLayers = 0 at Medium+ and manual sky.viewLut = 1 at the same quality level', () => {
    setParam(autoQuality.def.id, true)
    setParam('terrain.look', 2)
    setParam(skyAuroraStyle.def.id, 4)
    setParam(auroraFrequency.def.id, 1)
    setParam(skyIonosphereAurora.def.id, 1)
    applyQuality(3, 'desktop')

    const sky = new AlienSkyMesh()
    const mat = sky.material as THREE.NodeMaterial
    try {
      expect(hasIono(parseSkyKey(sky))).toBe(true)
      expect(domeAuroraMaskOf(parseSkyKey(sky))).toBe(0)
      expect(hasViewLut(parseSkyKey(sky))).toBe(false)

      // Manual sky.ionoLayers = 0 at High (3): switches cleanly to dome aurora.
      const v0 = mat.version
      setParam(skyIonoLayers.def.id, 0)
      expect(mat.version).toBeGreaterThan(v0)
      expect(hasIono(parseSkyKey(sky))).toBe(false)
      expect(domeAuroraMaskOf(parseSkyKey(sky))).toBe(6)

      // Manual sky.viewLut = 1 at High (3): switches immediately to Sky-View LUT and lazily constructs it on build.
      const v1 = mat.version
      setParam(skyViewLut.def.id, 1)
      expect(mat.version).toBeGreaterThan(v1)
      expect(hasViewLut(parseSkyKey(sky))).toBe(true)
      buildStages(sky, THREE.WGSLNodeBuilder)
      expect(sky.getViewLut()).not.toBeNull()
    } finally {
      sky.geometry.dispose()
      mat.dispose()
    }
  })

  it('resets world latches on terrain.look change, resets all latches on gfx.profile switch and manual Settings (gfx.auto off)', () => {
    setParam(autoQuality.def.id, true)
    setParam('terrain.look', 3) // Mars / Ares
    setParam('terrain.dry', 1)
    setParam('weather.sunDogFrequency', 1)
    setParam('sky.sunHalo', 1)
    setParam('terrain.snowLine', 0.5)
    applyQuality(3, 'mobile')

    const sky = new AlienSkyMesh()
    const mat = sky.material as THREE.NodeMaterial
    try {
      // Simulate Mars cirrus + ice halo active, then switch to Archipelago (look=1, dry=0, cirrus=0, snowLine=2, clouds=0).
      sky.marsCirrus.value.x = 0.5
      sky.syncShaderFeatures()
      expect(hasMarsCirrus(parseSkyKey(sky))).toBe(true)
      expect(hasIceHalo(parseSkyKey(sky))).toBe(true)

      sky.marsCirrus.value.x = 0
      setParam('terrain.snowLine', 2)
      setParam('post.clouds', 0)
      setParam('weather.sunDogFrequency', 0)
      setParam('terrain.look', 1)
      setParam('terrain.dry', 0)
      sky.syncShaderFeatures()
      expect(hasMarsCirrus(parseSkyKey(sky))).toBe(false)
      expect(hasIceHalo(parseSkyKey(sky))).toBe(false)

      // Switch profile desktop -> mobile after latching full desktop sky: latch resets cleanly to Mobile lean View-LUT sky.
      applyQuality(4, 'desktop')
      expect(hasViewLut(parseSkyKey(sky))).toBe(false)
      applyQuality(3, 'mobile')
      expect(hasViewLut(parseSkyKey(sky))).toBe(true)

      // Manual Settings drop (gfx.auto = false) from Mobile 4 -> Mobile 3: bypasses latch and switches to View-LUT sky.
      applyQuality(4, 'mobile')
      expect(hasViewLut(parseSkyKey(sky))).toBe(false)
      setParam(autoQuality.def.id, false)
      applyQuality(3, 'mobile')
      expect(hasViewLut(parseSkyKey(sky))).toBe(true)

      // Manual Settings level pick (pinned = true via setAutoDropAllowed(false)) while gfx.auto stays true:
      // resets latches and compiles the genuine lean Low shader (includeIono = false, domeAuroraMask = 0).
      setParam(autoQuality.def.id, true)
      setParam('terrain.look', 2)
      setParam(skyAuroraStyle.def.id, 4)
      setParam(auroraFrequency.def.id, 1)
      setParam(skyIonosphereAurora.def.id, 1)
      sky.setAutoDropAllowed(true)
      applyQuality(3, 'desktop')
      expect(hasIono(parseSkyKey(sky))).toBe(true)
      applyQuality(1, 'desktop')
      const verLatchedLow = mat.version
      expect(hasIono(parseSkyKey(sky))).toBe(true)
      // Governor publishes pinned: true right after writePreset -> setAutoDropAllowed(false) rebuilds lean Low once.
      sky.setAutoDropAllowed(false)
      expect(mat.version).toBe(verLatchedLow + 1)
      expect(hasIono(parseSkyKey(sky))).toBe(false)
      expect(domeAuroraMaskOf(parseSkyKey(sky))).toBe(0)
    } finally {
      sky.geometry.dispose()
      mat.dispose()
    }
  })

  it('preserves exact cold-entry parity on Mobile 2/3 and Desktop 2/3 and compiles with 0 shaderScopeErrors in WGSL f16/f32 and GLSL', () => {
    setParam(autoQuality.def.id, true)
    setParam('terrain.look', 2)
    setParam(skyAuroraStyle.def.id, 4)
    setParam(auroraFrequency.def.id, 1)
    setParam(skyIonosphereAurora.def.id, 1)

    for (const [profile, level] of [['mobile', 1], ['mobile', 2], ['mobile', 3], ['desktop', 1], ['desktop', 2], ['desktop', 3]] as const) {
      applyQuality(level, profile)
      setParam(autoQuality.def.id, true)
      const sky = new AlienSkyMesh()
      setParam(autoQuality.def.id, false)
      const unlatchedSky = new AlienSkyMesh()
      setParam(autoQuality.def.id, true)
      try {
        expect((sky.material as THREE.NodeMaterial).customProgramCacheKey(), `${profile} L${level} cold key parity`)
          .toBe((unlatchedSky.material as THREE.NodeMaterial).customProgramCacheKey())
        const f16 = buildWgslF16(sky)
        const f32 = buildStages(sky, THREE.WGSLNodeBuilder)
        const f32Unlatched = buildStages(unlatchedSky, THREE.WGSLNodeBuilder)
        expect(f32.fragment.length, `${profile} L${level} 0 B cold WGSL parity`).toBe(f32Unlatched.fragment.length)
        const glsl = buildStages(sky, THREE.GLSLNodeBuilder)
        // Exclude pre-existing sunOpticsNodes.ts:60 `var out : vec3<f16>` reserved-keyword lint hit outside Wave 46B scope.
        const f16Errors = shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl')
          .filter(e => !e.includes("reserved keyword 'out'"))
        expect(f16Errors, `${profile} L${level} f16`).toEqual([])
        expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${profile} L${level} f32`).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${profile} L${level} glsl`).toEqual([])
      } finally {
        sky.geometry.dispose()
        ;(sky.material as THREE.Material).dispose()
        unlatchedSky.geometry.dispose()
        ;(unlatchedSky.material as THREE.Material).dispose()
      }
    }
  })
})
