import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { skyAuroraActivity, skyAuroraConfluence } from '../../shared/previewParams'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { skyAurora, skyMeteors } from '../../src/world/sky/skyParams'
import { auroraFrequency } from '../../src/world/weather/params'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { archDraftIntensityAt } from '../../src/world/terrain/archLayout'
import { WorldAudio } from '../../src/audio/WorldAudio'

function makeAudioStubs() {
  const targets: { kind: string; prop: string; value: number }[] = []
  const stops: string[] = []
  const disconnects: string[] = []

  const param = (kind: string, prop: string, initial = 0) => ({
    value: initial,
    setValueAtTime: (v: number) => { targets.push({ kind, prop, value: v }) },
    setTargetAtTime: (v: number) => { targets.push({ kind, prop, value: v }) },
  })
  const chainConnect = (next: unknown) => next

  const ctx = {
    currentTime: 10,
    createBufferSource: () => ({
      buffer: null as unknown,
      loop: false,
      playbackRate: param('source', 'rate', 1),
      connect: chainConnect,
      disconnect: () => { disconnects.push('source') },
      start: () => {},
      stop: () => { stops.push('source') },
    }),
    createBiquadFilter: () => ({
      type: 'bandpass',
      frequency: param('filter', 'frequency', 400),
      Q: param('filter', 'Q', 1),
      connect: chainConnect,
      disconnect: () => { disconnects.push('filter') },
    }),
    createGain: () => ({
      gain: param('gain', 'gain', 0),
      connect: chainConnect,
      disconnect: () => { disconnects.push('gain') },
    }),
    createOscillator: () => ({
      type: 'sine',
      frequency: param('osc', 'frequency', 110),
      detune: param('osc', 'detune', 0),
      connect: chainConnect,
      disconnect: () => { disconnects.push('osc') },
      start: () => {},
      stop: () => { stops.push('osc') },
    }),
  }

  const dest = { connect: chainConnect, disconnect: () => {} }
  const noise = { sampleRate: 44100, length: 44100, duration: 1 }
  return { ctx, dest, noise, targets, stops, disconnects }
}

describe('sky auroras, meteors, and world audio voices', () => {
  it('exposes bounded sky.aurora and sky.meteors parameters per planet recipe', () => {
    try {
      expect(skyAurora.def.id).toBe('sky.aurora')
      expect(skyAurora.def.default).toBe(0.75)
      expect(skyMeteors.def.id).toBe('sky.meteors')
      expect(skyMeteors.def.default).toBe(1)

      const moon = PLANETS.find((p) => p.id === 'moon')
      const ice = PLANETS.find((p) => p.id === 'ice')
      expect(moon?.values['sky.aurora']).toBe(0)
      // Airless Moon has no atmosphere to ablate meteors (#808).
      expect(Number(moon?.values['sky.meteors'])).toBe(0)
      expect(Number(ice?.values['sky.aurora'])).toBeGreaterThan(1)
      expect(Number(ice?.values['sky.meteors'])).toBeGreaterThan(1)

      for (const planet of PLANETS) {
        applyPlanet(planet.id, 1)
        expect(Number.isFinite(skyAurora.value), planet.id).toBe(true)
        expect(skyAurora.value, planet.id).toBeGreaterThanOrEqual(0)
        expect(Number.isFinite(skyMeteors.value), planet.id).toBe(true)
        expect(skyMeteors.value, planet.id).toBeGreaterThanOrEqual(0)
      }
    } finally {
      skyAurora.value = skyAurora.def.default
      skyMeteors.value = skyMeteors.def.default
    }
  })

  it('constructs AlienSkyMesh with aurora and meteor uniforms wired into TSL colorNode', () => {
    const sky = new AlienSkyMesh()
    try {
      expect(Number.isFinite(sky.auroraStrength.value)).toBe(true)
      expect(Number.isFinite(sky.meteorStrength.value)).toBe(true)
      expect(sky.auroraColorA.value.isVector3).toBe(true)
      expect(sky.auroraColorB.value.isVector3).toBe(true)

      sky.auroraStrength.value = 1.4
      sky.meteorStrength.value = 1.6
      sky.auroraColorA.value.set(0.2, 0.9, 0.6)
      sky.auroraColorB.value.set(0.3, 0.4, 1.0)

      expect(sky.auroraStrength.value).toBeCloseTo(1.4, 6)
      expect(sky.meteorStrength.value).toBeCloseTo(1.6, 6)
      const mat = sky.material as { colorNode?: unknown }
      expect(mat.colorNode).toBeDefined()
    } finally {
      sky.geometry.dispose()
      if (Array.isArray(sky.material)) sky.material.forEach((m) => m.dispose())
      else sky.material.dispose()
    }
  })

  it('keeps archDraftIntensityAt bounded in [0, 1] and drives WorldAudio mix safely', () => {
    applyPlanet('alpine', 2)
    const base = generateTerrain(2, currentTerrainSettings())
    const arch = {
      x: 100, y: 14, z: 100, yaw: 0.6, halfSpan: 11, archHeight: 13,
      pierRadius: 3, crownThick: 2.5, footLeftY: 14, footRightY: 14,
      roadSpanning: false, ice: false, seed: 2,
    }
    const data = { ...base, arches: [arch] }
    const sinY = Math.sin(arch.yaw)
    const cosY = Math.cos(arch.yaw)
    const y = arch.y + Math.min(2, arch.archHeight * 0.25)
    const clamped = archDraftIntensityAt(data, arch.x, y, arch.z, sinY * 60, cosY * 60, 5)
    expect(clamped).toBeGreaterThan(0)
    expect(clamped).toBeLessThanOrEqual(1)

    const { ctx, dest, noise, targets, stops, disconnects } = makeAudioStubs()
    const audio = new WorldAudio(ctx as never, dest as never, noise as never)
    audio.update(0.8, true, { waterfall: 0.9, archDraft: 0.85 })
    expect(targets.length).toBeGreaterThan(0)
    for (const t of targets) {
      expect(Number.isFinite(t.value)).toBe(true)
    }
    const maxGain = Math.max(...targets.filter((t) => t.prop === 'gain').map((t) => t.value))
    expect(maxGain).toBeGreaterThan(0)

    targets.length = 0
    audio.update(0.8, false, { waterfall: 1, archDraft: 1 })
    const mutedGain = Math.max(...targets.filter((t) => t.prop === 'gain').map((t) => t.value))
    expect(mutedGain).toBe(0)

    audio.dispose()
    expect(stops.length).toBeGreaterThan(0)
    expect(disconnects.length).toBeGreaterThan(0)
  })

  it('keeps Mobile Medium (2) and High (3) on one lean sky pipeline and prunes aurora when auroraFrequency <= 0 (#151)', () => {
    const prevProfile = qualityProfile.value
    const prevLevel = qualityLevel.value
    const prevFreq = auroraFrequency.value
    const prevAct = skyAuroraActivity.value
    const prevConf = skyAuroraConfluence.value
    try {
      params.set(qualityProfile.def.id, 1) // mobile
      params.set(qualityLevel.def.id, 3) // High
      params.set(skyAuroraActivity.def.id, -1)
      params.set(skyAuroraConfluence.def.id, 0)
      params.set(auroraFrequency.def.id, auroraFrequency.def.default)
      const sky = new AlienSkyMesh()
      const mat = sky.material as THREE.NodeMaterial
      try {
        const highKey = mat.customProgramCacheKey()
        const highWithAurora = buildStages(sky, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(highWithAurora.vertex, highWithAurora.fragment, 'wgsl'), 'mobile high sky').toEqual([])

        // Dropping from Mobile High (3) -> Mobile Medium (2) keeps exact same sky shader key (0 recompile).
        const vHigh = mat.version
        params.set(qualityLevel.def.id, 2)
        expect(mat.customProgramCacheKey()).toBe(highKey)
        expect(mat.version).toBe(vHigh)

        // Setting auroraFrequency to 0 (with confluence off) prunes dome aurora and shrinks WGSL cleanly, rebuilding when turned back on.
        params.set(auroraFrequency.def.id, 0)
        expect(mat.version).toBeGreaterThan(vHigh)
        const noAurora = buildStages(sky, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(noAurora.vertex, noAurora.fragment, 'wgsl'), 'mobile sky no-aurora').toEqual([])
        expect(noAurora.fragment.length).toBeLessThan(highWithAurora.fragment.length)

        const vNoAurora = mat.version
        params.set(auroraFrequency.def.id, auroraFrequency.def.default)
        expect(mat.version).toBeGreaterThan(vNoAurora)
        expect(mat.customProgramCacheKey()).toBe(highKey)
      } finally {
        sky.geometry.dispose()
        mat.dispose()
      }
    } finally {
      params.set(qualityProfile.def.id, prevProfile)
      params.set(qualityLevel.def.id, prevLevel)
      params.set(auroraFrequency.def.id, prevFreq)
      params.set(skyAuroraActivity.def.id, prevAct)
      params.set(skyAuroraConfluence.def.id, prevConf)
    }
  })

  it('activates aurora compilation when sky.auroraConfluence turns on even on a zero-frequency world (#151)', () => {
    const prevProfile = qualityProfile.value
    const prevLevel = qualityLevel.value
    const prevFreq = auroraFrequency.value
    const prevAct = skyAuroraActivity.value
    const prevConf = skyAuroraConfluence.value
    try {
      params.set(qualityProfile.def.id, 1) // mobile
      params.set(qualityLevel.def.id, 3) // High
      params.set(auroraFrequency.def.id, 0)
      params.set(skyAuroraActivity.def.id, 0)
      params.set(skyAuroraConfluence.def.id, 0)
      const sky = new AlienSkyMesh()
      const mat = sky.material as THREE.NodeMaterial
      try {
        const vOff = mat.version
        const keyOff = mat.customProgramCacheKey()
        const stageOff = buildStages(sky, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(stageOff.vertex, stageOff.fragment, 'wgsl'), 'confluence off').toEqual([])

        // Enabling sky.auroraConfluence must rebuild the sky tier and compile aurora in.
        params.set(skyAuroraConfluence.def.id, 1)
        expect(mat.version).toBeGreaterThan(vOff)
        expect(mat.customProgramCacheKey()).not.toBe(keyOff)
        const stageOn = buildStages(sky, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(stageOn.vertex, stageOn.fragment, 'wgsl'), 'confluence on').toEqual([])
        expect(stageOn.fragment.length).toBeGreaterThan(stageOff.fragment.length)

        // Turning sky.auroraConfluence back off returns to the pruned no-aurora tier.
        const vOn = mat.version
        params.set(skyAuroraConfluence.def.id, 0)
        expect(mat.version).toBeGreaterThan(vOn)
        expect(mat.customProgramCacheKey()).toBe(keyOff)
      } finally {
        sky.geometry.dispose()
        mat.dispose()
      }
    } finally {
      params.set(qualityProfile.def.id, prevProfile)
      params.set(qualityLevel.def.id, prevLevel)
      params.set(auroraFrequency.def.id, prevFreq)
      params.set(skyAuroraActivity.def.id, prevAct)
      params.set(skyAuroraConfluence.def.id, prevConf)
    }
  })
})
