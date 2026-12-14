/**
 * Issue #694 Part A: Abundant bubbling deep-sea hydrothermal vents with procedural rising bubble
 * plumes, glowing throat embers, giant tube-worm clusters, and orbiting vent creatures.
 * Strictly open-ocean gated (#689), zero baked assets, WGSL f16/f32 + GLSL clean.
 */
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import { CHIMNEY_PIPES, placeThermalVents, THERMAL_VENT_CAPACITY } from '../../src/world/terrain/thermalVents'
import { buildVentEcosystemLayout, VentFauna } from '../../src/world/terrain/ventFauna'
import { countVertexBuffers, shaderScopeErrors, validateShaderMesh, WEBGPU_MAX_VERTEX_BUFFERS } from '../lib/shaderScope'
import { sharedTerrain } from '../world/sharedTerrain'

/** Build WGSL stages with `shader-f16` enabled (mobile Apple/Adreno half-float path). */
function buildWgslF16Stages(mesh: T.Mesh): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sky = new T.HemisphereLight()
  const hadParent = mesh.parent
  if (hadParent) hadParent.remove(mesh)
  scene.add(mesh, sky)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: T.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    if (hadParent) hadParent.add(mesh)
  }
}

describe('Hydrothermal vents, rising bubble plumes, and vent-dwelling creatures (#694)', () => {
  afterEach(() => {
    params.set(qualityProfile.def.id, qualityProfile.def.default)
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  })

  it('places abundant open-ocean hydrothermal vent fields on Archipelago and Alpine while staying strictly out of inland lakes and spring caverns (#689)', () => {
    for (const [planet, seed] of [['archipelago', 7], ['alpine', 7], ['alpine', 373048]] as const) {
      applyPlanet(planet, seed)
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sea = 0
      const layout = buildSeabedLifeLayout(data, sea, 1, false, true)
      expect(layout.vents.length, `${planet} seed ${seed} should have vents`).toBeGreaterThan(0)
      if (planet === 'archipelago') {
        expect(layout.vents.length).toBeGreaterThan(18)
        expect(layout.vents.length).toBeLessThanOrEqual(THERMAL_VENT_CAPACITY)
      }
      for (const v of layout.vents) {
        expect(v.y + v.height).toBeLessThan(sea - 1.0)
        if (data.lava) expect(lavaSurfaceAt(data.lava, v.x, v.z, sea)).toBeLessThanOrEqual(sea)
        if (data.caves?.length) expect(springCavePoolSurfaceAt(data.caves, v.x, v.z, sea)).toBeLessThanOrEqual(sea)
      }
    }
  })

  it('never spawns vents or vent fauna in synthetic inland pools, dry worlds, or frozen seas', () => {
    applyPlanet('archipelago', 7)
    snapSeaLevel()
    const base = sharedTerrain(7, currentTerrainSettings())
    const sea = 0

    // Dry / frozen seas yield zero vents
    expect(buildSeabedLifeLayout(base, sea, 1, true, true).vents).toEqual([])
    expect(buildSeabedLifeLayout(base, sea, 0, false, true).vents).toEqual([])

    // Patch a wide synthetic inland pool over the first vent site
    const normal = buildSeabedLifeLayout(base, sea, 1, false, true)
    expect(normal.vents.length).toBeGreaterThan(0)
    const target = normal.vents[0]
    const patched: TerrainData = {
      ...base,
      lava: {
        ...base.lava,
        pools: [...base.lava.pools, { x: target.x, z: target.z, radius: 60, surface: sea + 3 }],
      },
    }
    const sampler = new HeightSampler(patched)
    const occ = new SceneryOccupancy(patched.size)
    const vents = placeThermalVents(patched, sampler, sea, occ)
    for (const v of vents) {
      expect(Math.hypot(wrapDelta(v.x, target.x, patched.size), wrapDelta(v.z, target.z, patched.size))).toBeGreaterThanOrEqual(60)
    }
  })

  it('populates embers, rising bubbles, tube worms, and orbiting vent creatures strictly below sea level', () => {
    applyPlanet('archipelago', 7)
    snapSeaLevel()
    const data = sharedTerrain(7, currentTerrainSettings())
    const sea = 0
    const sampler = new HeightSampler(data)
    const seabed = buildSeabedLifeLayout(data, sea, 1, false, true)
    expect(seabed.vents.length).toBeGreaterThan(0)
    const first = seabed.vents[0]

    const desktop = buildVentEcosystemLayout(seabed.vents, { x: first.x, y: first.y + 3, z: first.z }, sampler, sea, false)
    const mobile = buildVentEcosystemLayout(seabed.vents, { x: first.x, y: first.y + 3, z: first.z }, sampler, sea, true)

    expect(desktop.embers.length).toBeGreaterThanOrEqual(CHIMNEY_PIPES.length)
    expect(desktop.bubbles.length).toBeGreaterThanOrEqual(24)
    expect(desktop.worms.length).toBeGreaterThanOrEqual(12)
    expect(desktop.creatures.length).toBeGreaterThanOrEqual(10)
    // Mobile scales down cleanly to protect 60 FPS
    expect(mobile.bubbles.length).toBeLessThanOrEqual(desktop.bubbles.length)
    expect(mobile.worms.length).toBeLessThanOrEqual(desktop.worms.length)
    expect(mobile.creatures.length).toBeLessThanOrEqual(desktop.creatures.length)

    for (const b of desktop.bubbles) {
      expect(Number.isFinite(b.x + b.y + b.z + b.riseHeight + b.radius)).toBe(true)
      expect(b.y + b.riseHeight).toBeLessThan(sea)
      expect(b.radius).toBeGreaterThan(0)
    }
    for (const w of desktop.worms) {
      expect(Number.isFinite(w.x + w.y + w.z + w.height)).toBe(true)
      expect(w.y + w.height).toBeLessThan(sea)
    }
    for (const c of desktop.creatures) {
      expect(Number.isFinite(c.cx + c.cy + c.cz + c.radius + c.bobAmp)).toBe(true)
      expect(c.cy + c.bobAmp).toBeLessThan(sea)
    }
  })

  it('compiles all 4 procedural VentFauna materials cleanly in WGSL f32, WGSL f16, and GLSL with <= 8 vertex buffers and proper mobile shadow gating', () => {
    // Desktop profile: lit meshes receiveShadow = true
    params.set(qualityProfile.def.id, 2)
    const sceneD = new T.Scene()
    const faunaD = new VentFauna(sceneD)
    try {
      expect(faunaD.wormMesh.receiveShadow).toBe(true)
      expect(faunaD.creatureMesh.receiveShadow).toBe(true)
      expect(faunaD.emberMesh.receiveShadow).toBe(false)
      expect(faunaD.bubbleMesh.receiveShadow).toBe(false)

      for (const mesh of [faunaD.emberMesh, faunaD.bubbleMesh, faunaD.wormMesh, faunaD.creatureMesh]) {
        const vb = countVertexBuffers(mesh)
        expect(vb.count, `${mesh.name} vertex buffers (${vb.names.join(', ')})`).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
        expect(validateShaderMesh(mesh), `${mesh.name} WGSL f32 + GLSL`).toEqual([])
        const f16 = buildWgslF16Stages(mesh)
        expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${mesh.name} WGSL f16`).toEqual([])
      }
    } finally {
      faunaD.dispose()
    }

    // Mobile profile: all meshes receiveShadow = false
    params.set(qualityProfile.def.id, 1)
    const sceneM = new T.Scene()
    const faunaM = new VentFauna(sceneM)
    try {
      for (const mesh of [faunaM.emberMesh, faunaM.bubbleMesh, faunaM.wormMesh, faunaM.creatureMesh]) {
        expect(mesh.receiveShadow, `mobile ${mesh.name}`).toBe(false)
      }
    } finally {
      faunaM.dispose()
    }
  })

  it('toggles visibility cleanly with enabled flag and camera altitude above sea', () => {
    applyPlanet('archipelago', 7)
    snapSeaLevel()
    const data = sharedTerrain(7, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const seabed = buildSeabedLifeLayout(data, 0, 1, false, true)
    const v = seabed.vents[0]
    const scene = new T.Scene()
    const fauna = new VentFauna(scene)
    try {
      fauna.update(seabed.vents, { x: v.x, y: v.y + 4, z: v.z }, sampler, 0, true)
      expect(fauna.emberMesh.visible).toBe(true)
      expect(fauna.bubbleMesh.visible).toBe(true)
      expect(fauna.wormMesh.visible).toBe(true)
      expect(fauna.creatureMesh.visible).toBe(true)
      expect(fauna.counts.bubbles).toBeGreaterThan(0)
      expect(fauna.counts.worms).toBeGreaterThan(0)
      expect(fauna.counts.creatures).toBeGreaterThan(0)

      // High above sea: hides cleanly
      fauna.update(seabed.vents, { x: v.x, y: 60, z: v.z }, sampler, 0, true)
      expect(fauna.bubbleMesh.visible).toBe(false)
      expect(fauna.creatureMesh.visible).toBe(false)

      // Disabled: hides cleanly even underwater
      fauna.update(seabed.vents, { x: v.x, y: v.y + 4, z: v.z }, sampler, 0, false)
      expect(fauna.emberMesh.visible).toBe(false)
      expect(fauna.wormMesh.visible).toBe(false)
    } finally {
      fauna.dispose()
    }
  })
})
