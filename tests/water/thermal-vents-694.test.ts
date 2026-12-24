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
import { CHIMNEY_PIPES, Chimneys, placeThermalVents, THERMAL_VENT_CAPACITY, type ThermalVent } from '../../src/world/terrain/thermalVents'
import { buildVentEcosystemLayout, VENT_ENTER_DIST_DESKTOP, VENT_HYSTERESIS, VentFauna, ventSeed } from '../../src/world/terrain/ventFauna'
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

  it('keeps every ember, bubble, tube worm, and orbiting creature bit-identical while circling a companion vent cluster (#704)', () => {
    applyPlanet('alpine', 373048)
    snapSeaLevel()
    const data = sharedTerrain(373048, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const seabed = buildSeabedLifeLayout(data, 0, 1, false, true)
    expect(seabed.vents.length).toBeGreaterThanOrEqual(2)

    // Pick a real companion vent pair (or synthesize a 3-vent cluster on the real seabed near the first vent).
    let cluster: ThermalVent[] = []
    for (let i = 0; i < seabed.vents.length && cluster.length < 2; i++) {
      for (let j = i + 1; j < seabed.vents.length; j++) {
        const a = seabed.vents[i], b = seabed.vents[j]
        const d = Math.hypot(wrapDelta(a.x, b.x, data.size), wrapDelta(a.z, b.z, data.size))
        if (d > 6 && d < 28) {
          cluster = [a, b]
          break
        }
      }
    }
    if (cluster.length < 2) {
      const a = seabed.vents[0]
      const bx = a.x + 15, bz = a.z + 4
      cluster = [a, { x: bx, y: sampler.heightAt(bx, bz), z: bz, height: 2.9 }]
    }
    const dxAB = wrapDelta(cluster[0].x, cluster[1].x, data.size)
    const dzAB = wrapDelta(cluster[0].z, cluster[1].z, data.size)
    const cx = cluster[0].x + dxAB * 0.5
    const cz = cluster[0].z + dzAB * 0.5
    const cy = Math.max(cluster[0].y, cluster[1].y) + 4

    const scene = new T.Scene()
    const fauna = new VentFauna(scene)
    try {
      const baseline = buildVentEcosystemLayout(cluster, { x: cx + 18, y: cy, z: cz }, sampler, 0, false)
      expect(baseline.activeIndices).toEqual([0, 1])
      expect(baseline.embers.length).toBeGreaterThanOrEqual(CHIMNEY_PIPES.length * 2)
      expect(baseline.bubbles.length).toBeGreaterThanOrEqual(40)
      expect(baseline.worms.length).toBeGreaterThanOrEqual(20)
      expect(baseline.creatures.length).toBeGreaterThanOrEqual(16)

      fauna.update(cluster, { x: cx + 18, y: cy, z: cz }, sampler, 0, true)
      expect(fauna.uploadCount).toBe(1)
      const snapBuffer = (mesh: T.Mesh, attr: string) =>
        Array.from((mesh.geometry.getAttribute(attr) as T.BufferAttribute).array as Float32Array)
      const baseCritCenter = snapBuffer(fauna.creatureMesh, 'aCritCenter')
      const baseCritOrbit = snapBuffer(fauna.creatureMesh, 'aCritOrbit')
      const baseCritTint = snapBuffer(fauna.creatureMesh, 'aCritTint')
      const baseWormPose = snapBuffer(fauna.wormMesh, 'aWormPose')
      const baseBubbleParam = snapBuffer(fauna.bubbleMesh, 'aBubbleParam')
      const baseEmberPhase = snapBuffer(fauna.emberMesh, 'aEmberPhase')

      let sawACloser = false
      let sawBCloser = false
      for (let step = 0; step < 12; step++) {
        const ang = (step / 12) * Math.PI * 2
        const eye = { x: cx + Math.cos(ang) * 18, y: cy, z: cz + Math.sin(ang) * 18 }
        const dA = Math.hypot(wrapDelta(eye.x, cluster[0].x, data.size), wrapDelta(eye.z, cluster[0].z, data.size))
        const dB = Math.hypot(wrapDelta(eye.x, cluster[1].x, data.size), wrapDelta(eye.z, cluster[1].z, data.size))
        if (dA < dB - 2) sawACloser = true
        if (dB < dA - 2) sawBCloser = true

        // Pure layout must stay bit-identical regardless of which companion vent is closer.
        const cur = buildVentEcosystemLayout(cluster, eye, sampler, 0, false)
        expect(cur).toEqual(baseline)

        // Runtime VentFauna must skip redundant uploads and preserve every GPU attribute bit-for-bit.
        fauna.update(cluster, eye, sampler, 0, true)
        expect(fauna.uploadCount).toBe(1)
      }
      expect(sawACloser && sawBCloser).toBe(true)
      expect(snapBuffer(fauna.creatureMesh, 'aCritCenter')).toEqual(baseCritCenter)
      expect(snapBuffer(fauna.creatureMesh, 'aCritOrbit')).toEqual(baseCritOrbit)
      expect(snapBuffer(fauna.creatureMesh, 'aCritTint')).toEqual(baseCritTint)
      expect(snapBuffer(fauna.wormMesh, 'aWormPose')).toEqual(baseWormPose)
      expect(snapBuffer(fauna.bubbleMesh, 'aBubbleParam')).toEqual(baseBubbleParam)
      expect(snapBuffer(fauna.emberMesh, 'aEmberPhase')).toEqual(baseEmberPhase)
    } finally {
      fauna.dispose()
    }
  })

  it('preserves nearby vent fauna parameters when a distant vent enters or exits and enforces hysteresis (#704)', () => {
    applyPlanet('alpine', 373048)
    snapSeaLevel()
    const data = sharedTerrain(373048, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const seabed = buildSeabedLifeLayout(data, 0, 1, false, true)
    const a = seabed.vents[0]
    // Put a distant vent (index 0 in sites, so dropping it shifts ALL remaining indices!) to prove
    // that even when earlier indices enter/leave, nearby vent fauna keep bit-identical parameters.
    const farX = a.x - 146
    const farZ = a.z
    const farVent: ThermalVent = { x: farX, y: Math.min(a.y, -24), z: farZ, height: 2.6 }
    const nearVentB: ThermalVent = { x: a.x + 14, y: Math.min(a.y, -24), z: a.z + 5, height: 3.1 }
    const sites: ThermalVent[] = [farVent, a, nearVentB]
    const eyeY = a.y + 4

    const scene = new T.Scene()
    const fauna = new VentFauna(scene)
    try {
      // At a.x, farVent is 146 m away (< 150 m enter distance): all 3 vents active.
      fauna.update(sites, { x: a.x, y: eyeY, z: a.z }, sampler, 0, true)
      expect(fauna.counts.vents).toBe(3)
      expect(fauna.uploadCount).toBe(1)

      const seedA = ventSeed(a)
      const seedB = ventSeed(nearVentB)
      const layoutWithFar = buildVentEcosystemLayout(sites, { x: a.x, y: eyeY, z: a.z }, sampler, 0, false)
      const nearCreaturesBefore = layoutWithFar.creatures.filter(c => c.ventSeed === seedA || c.ventSeed === seedB)
      const nearBubblesBefore = layoutWithFar.bubbles.filter(b => b.ventSeed === seedA || b.ventSeed === seedB)
      const nearWormsBefore = layoutWithFar.worms.filter(w => w.ventSeed === seedA || w.ventSeed === seedB)
      expect(nearCreaturesBefore.length).toBeGreaterThan(0)

      // Move 8 m east: farVent is now 154 m away (> 150 m enter, < 162 m hysteresis exit) -> stays active, 0 re-upload!
      fauna.update(sites, { x: a.x + 8, y: eyeY, z: a.z }, sampler, 0, true)
      expect(fauna.counts.vents).toBe(3)
      expect(fauna.uploadCount).toBe(1)

      // Move 22 m east: farVent is now 168 m away (> 150 + VENT_HYSTERESIS) -> drops cleanly; remaining vents stay bit-identical!
      const farEye = { x: a.x + (VENT_ENTER_DIST_DESKTOP + VENT_HYSTERESIS - 146) + 6, y: eyeY, z: a.z }
      fauna.update(sites, farEye, sampler, 0, true)
      expect(fauna.counts.vents).toBe(2)
      expect(fauna.uploadCount).toBe(2)

      const layoutWithoutFar = buildVentEcosystemLayout(sites, farEye, sampler, 0, false)
      const nearCreaturesAfter = layoutWithoutFar.creatures.filter(c => c.ventSeed === seedA || c.ventSeed === seedB)
      const nearBubblesAfter = layoutWithoutFar.bubbles.filter(b => b.ventSeed === seedA || b.ventSeed === seedB)
      const nearWormsAfter = layoutWithoutFar.worms.filter(w => w.ventSeed === seedA || w.ventSeed === seedB)
      expect(nearCreaturesAfter).toEqual(nearCreaturesBefore)
      expect(nearBubblesAfter).toEqual(nearBubblesBefore)
      expect(nearWormsAfter).toEqual(nearWormsBefore)

      // Confirm uploaded GPU creature buffers match the exact bit-identical post-exit parameters.
      const critOrb = (fauna.creatureMesh.geometry.getAttribute('aCritOrbit') as T.BufferAttribute).array as Float32Array
      const critTint = (fauna.creatureMesh.geometry.getAttribute('aCritTint') as T.BufferAttribute).array as Float32Array
      for (let i = 0; i < nearCreaturesAfter.length; i++) {
        expect(critOrb[i * 4 + 1]).toBeCloseTo(nearCreaturesBefore[i].speed, 5)
        expect(critOrb[i * 4 + 2]).toBeCloseTo(nearCreaturesBefore[i].phase, 5)
        expect(critTint[i * 4]).toBeCloseTo(nearCreaturesBefore[i].r, 5)
        expect(critTint[i * 4 + 3]).toBe(nearCreaturesBefore[i].figureEight)
      }
    } finally {
      fauna.dispose()
    }
  })

  it('keeps Chimneys GPU matrices stable while orbiting a vent cluster and enforces hysteresis (#704)', () => {
    applyPlanet('alpine', 373048)
    snapSeaLevel()
    const data = sharedTerrain(373048, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const seabed = buildSeabedLifeLayout(data, 0, 1, false, true)
    const a = seabed.vents[0]
    const b: ThermalVent = { x: a.x + 14, y: a.y, z: a.z - 6, height: 2.8 }
    const cluster: ThermalVent[] = [a, b]
    const scene = new T.Scene()
    const stone = new T.MeshStandardNodeMaterial()
    const chimneys = new Chimneys(scene, stone)
    try {
      chimneys.update(cluster, { x: a.x + 16, z: a.z }, sampler, true)
      expect(chimneys.mesh.visible).toBe(true)
      expect(chimneys.uploadCount).toBe(1)
      // Orbit around the pair (> 3 m steps): zero redundant matrix re-uploads.
      for (let k = 1; k <= 8; k++) {
        const ang = (k / 8) * Math.PI * 2
        chimneys.update(cluster, { x: a.x + Math.cos(ang) * 16, z: a.z + Math.sin(ang) * 16 }, sampler, true)
      }
      expect(chimneys.uploadCount).toBe(1)

      // Move to 186 m from a (and ~200 m from b): a stays active via 180..196 m hysteresis.
      chimneys.update(cluster, { x: a.x - 186, z: a.z }, sampler, true)
      expect(chimneys.mesh.visible).toBe(true)
      // Move to 210 m from both: hides cleanly.
      chimneys.update(cluster, { x: a.x - 210, z: a.z }, sampler, true)
      expect(chimneys.mesh.visible).toBe(false)
    } finally {
      chimneys.dispose()
      stone.dispose()
    }
  })
})
