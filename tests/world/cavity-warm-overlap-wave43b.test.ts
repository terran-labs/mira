/**
 * Wave 43B boot CPU overlap (#151):
 * - Opt-in `deferCavity` on `createClipmap` / `ClipmapField.update` defers `bakeCavity(data)`
 *   out of synchronous world boot and patches `rgba[4 * i + 1]` in-place during `warmCavity()`
 *   (called from `ProceduralTerrain`'s `lodSystem.warmCpuDuringBatch()`).
 * - Preserves synchronous default, exact DataTexture + Float32Array buffer identity, bit-for-bit
 *   identical atlas bytes, byte-identical shaders, and safe cancellation/fallback paths.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCavityAO } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField, packClipmap } from '../../src/world/terrain/clipmapField'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { shaderScopeErrors } from '../lib/shaderScope'

type BuiltShader = {
  scene: THREE.Scene
  camera: THREE.Camera
  lightsNode: THREE.LightsNode
  build(): void
  vertexShader: string
  fragmentShader: string
}

function buildClipmapShader(
  field: ClipmapField,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16 = false,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (f: string) => f16 && f === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const look = createTerrainMaterial(field.nodes())
  const geom = new THREE.PlaneGeometry(16, 16)
  const mesh = new THREE.Mesh(geom, look.material)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as BuiltShader
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh, sky)
    geom.dispose()
    look.dispose()
  }
}

function expectBitIdenticalFloat32(actual: Float32Array, expected: Float32Array): void {
  expect(actual.length).toBe(expected.length)
  const a = new Uint32Array(actual.buffer, actual.byteOffset, actual.length)
  const b = new Uint32Array(expected.buffer, expected.byteOffset, expected.length)
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      throw new Error(`atlas bit mismatch at float index ${i} (cell ${i >> 2}, ch ${i & 3}): got ${actual[i]} (0x${a[i].toString(16)}), expected ${expected[i]} (0x${b[i].toString(16)})`)
    }
  }
}

describe('Wave 43B deferred terrain cavity bake & in-place atlas patch (#151)', () => {
  const saved = params.snapshot('all')

  afterEach(() => {
    params.applySnapshot(saved)
    params.set(terrainCavityAO.def.id, terrainCavityAO.def.default)
  })

  it('builds synchronously by default and patches deferred atlas bit-for-bit in-place on Archipelago and Volcanic', async () => {
    params.set(terrainCavityAO.def.id, 1)
    for (const planet of ['archipelago', 'volcanic'] as const) {
      applyPlanet(planet, 4, { source: 'preset' })
      const data = generateTerrain(4, currentTerrainSettings())
      const expectedPlain = packClipmap(data, false)
      const expectedBaked = packClipmap(data, true)

      const eagerField = new ClipmapField()
      const deferField = new ClipmapField()
      const matA = new THREE.MeshBasicMaterial()
      const matB = new THREE.MeshBasicMaterial()
      const eagerMeshes = createClipmap(data, matA, eagerField)
      const deferMeshes = createClipmap(data, matB, deferField, undefined, { deferCavity: true })
      try {
        // Default createClipmap builds cavity synchronously.
        expect(eagerField.cavityPending).toBe(false)
        expect(eagerField.cavity.value).toBe(1)
        expectBitIdenticalFloat32(eagerField.atlas.image.data as Float32Array, expectedBaked)

        // Deferred createClipmap skips bakeCavity during boot and leaves cavity uniform 0.
        expect(deferField.cavityPending).toBe(true)
        expect(deferField.cavity.value).toBe(0)
        const atlasTexBefore = deferField.atlas
        const atlasBufBefore = deferField.atlas.image.data as Float32Array
        const versionBefore = deferField.atlas.version
        expectBitIdenticalFloat32(atlasBufBefore, expectedPlain)

        // Covered updateLod ticks keep cavity deferred while terrain.cavityAO stays on.
        deferMeshes.updateLod(new THREE.Vector3(10, 20, 30))
        expect(deferField.cavityPending).toBe(true)
        expect(deferField.cavity.value).toBe(0)

        // Compiled clipmap shaders are byte-identical while deferred across WGSL f16, WGSL f32, and GLSL.
        if (planet === 'archipelago') {
          for (const [Builder, f16, lang] of [
            [THREE.WGSLNodeBuilder, true, 'wgsl'],
            [THREE.WGSLNodeBuilder, false, 'wgsl'],
            [THREE.GLSLNodeBuilder, false, 'glsl'],
          ] as const) {
            const a = buildClipmapShader(eagerField, Builder, f16)
            const b = buildClipmapShader(deferField, Builder, f16)
            expect(b.vertex).toBe(a.vertex)
            expect(b.fragment).toBe(a.fragment)
            expect(shaderScopeErrors(b.vertex, b.fragment, lang)).toEqual([])
          }
        }

        // warmCavity() yields once, bakes cavity, and patches the exact same buffer and DataTexture in place.
        const labels: string[] = []
        await deferField.warmCavity(async label => { labels.push(label) })
        expect(labels).toEqual(['Baking terrain cavity'])
        expect(deferField.cavityPending).toBe(false)
        expect(deferField.cavity.value).toBe(1)
        expect(deferField.atlas).toBe(atlasTexBefore)
        expect(deferField.atlas.image.data).toBe(atlasBufBefore)
        expect(deferField.atlas.version).toBeGreaterThan(versionBefore)
        expectBitIdenticalFloat32(deferField.atlas.image.data as Float32Array, expectedBaked)

        // Second warmCavity call is a no-op.
        const labelsAfter: string[] = []
        await deferField.warmCavity(async label => { labelsAfter.push(label) })
        expect(labelsAfter).toEqual([])
      } finally {
        eagerMeshes.dispose()
        deferMeshes.dispose()
        matA.dispose()
        matB.dispose()
      }
    }
  }, 60_000)

  it('cancels pending cavity on setCavity(false), update(newData) preemption, and dispose(), and flushes via ensureCavityBuilt()', async () => {
    params.set(terrainCavityAO.def.id, 1)
    applyPlanet('alpine', 4, { source: 'preset' })
    const dataA = generateTerrain(4, currentTerrainSettings())
    const dataB = generateTerrain(5, currentTerrainSettings())
    const plainA = packClipmap(dataA, false)
    const bakedA = packClipmap(dataA, true)
    const bakedB = packClipmap(dataB, true)

    // 1. setCavity(false) before warmCavity cancels without repacking and turns warmCavity into a no-op.
    {
      const field = new ClipmapField()
      const mat = new THREE.MeshBasicMaterial()
      const meshes = createClipmap(dataA, mat, field, undefined, { deferCavity: true })
      try {
        const bufBefore = field.atlas.image.data
        const verBefore = field.atlas.version
        field.setCavity(false)
        expect(field.cavityPending).toBe(false)
        expect(field.cavity.value).toBe(0)
        expect(field.atlas.image.data).toBe(bufBefore)
        expect(field.atlas.version).toBe(verBefore)
        let yielded = false
        await field.warmCavity(async () => { yielded = true })
        expect(yielded).toBe(false)
        expectBitIdenticalFloat32(field.atlas.image.data as Float32Array, plainA)
      } finally {
        meshes.dispose()
        mat.dispose()
      }
    }

    // 2. Toggling terrain.cavityAO off mid-yield cancels warmCavity cleanly.
    {
      const field = new ClipmapField()
      const mat = new THREE.MeshBasicMaterial()
      const meshes = createClipmap(dataA, mat, field, undefined, { deferCavity: true })
      try {
        await field.warmCavity(async () => {
          params.set(terrainCavityAO.def.id, 0)
          meshes.updateLod(new THREE.Vector3())
        })
        expect(field.cavityPending).toBe(false)
        expect(field.cavity.value).toBe(0)
        expectBitIdenticalFloat32(field.atlas.image.data as Float32Array, plainA)
      } finally {
        params.set(terrainCavityAO.def.id, 1)
        meshes.dispose()
        mat.dispose()
      }
    }

    // 3. update(dataB) mid-yield preempts warmCavity and synchronously packs dataB with cavity intact.
    {
      const field = new ClipmapField()
      const mat = new THREE.MeshBasicMaterial()
      const meshes = createClipmap(dataA, mat, field, undefined, { deferCavity: true })
      try {
        await field.warmCavity(async () => {
          meshes.update(dataB)
        })
        expect(field.cavityPending).toBe(false)
        expect(field.cavity.value).toBe(1)
        expectBitIdenticalFloat32(field.atlas.image.data as Float32Array, bakedB)
      } finally {
        meshes.dispose()
        mat.dispose()
      }
    }

    // 4. ensureCavityBuilt() flushes synchronously in-place when warmCavity was skipped.
    {
      const field = new ClipmapField()
      const mat = new THREE.MeshBasicMaterial()
      const meshes = createClipmap(dataA, mat, field, undefined, { deferCavity: true })
      try {
        const bufBefore = field.atlas.image.data
        field.ensureCavityBuilt()
        expect(field.cavityPending).toBe(false)
        expect(field.cavity.value).toBe(1)
        expect(field.atlas.image.data).toBe(bufBefore)
        expectBitIdenticalFloat32(field.atlas.image.data as Float32Array, bakedA)
      } finally {
        meshes.dispose()
        mat.dispose()
      }
    }

    // 5. dispose() mid-yield cancels cleanly without touching the disposed atlas.
    {
      const field = new ClipmapField()
      const mat = new THREE.MeshBasicMaterial()
      const meshes = createClipmap(dataA, mat, field, undefined, { deferCavity: true })
      await field.warmCavity(async () => {
        meshes.dispose()
      })
      expect(field.cavityPending).toBe(false)
      expect(field.cavity.value).toBe(0)
      mat.dispose()
    }
  }, 60_000)

  it('does not mark cavityPending when terrain.cavityAO is off at boot', () => {
    params.set(terrainCavityAO.def.id, 0)
    applyPlanet('archipelago', 4, { source: 'preset' })
    const data = generateTerrain(4, currentTerrainSettings())
    const field = new ClipmapField()
    const mat = new THREE.MeshBasicMaterial()
    const meshes = createClipmap(data, mat, field, undefined, { deferCavity: true })
    try {
      expect(field.cavityPending).toBe(false)
      expect(field.cavity.value).toBe(0)
    } finally {
      meshes.dispose()
      mat.dispose()
    }
  })
})
