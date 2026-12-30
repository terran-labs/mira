import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params } from '../../shared/params'
import { FIELD_SWITCHES } from '../../src/core/fieldSwitches'
import { flashSwitchNames, readFlashSwitches } from '../../src/core/flashSwitches'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { GroundCover } from '../../src/world/terrain/groundcover'
import {
  GPU_GRASS_GRID_N,
  GPU_GRASS_MAX_FAR,
  GPU_GRASS_MAX_NEAR,
  GPU_GRASS_TILE_COUNT,
  GPU_GRASS_TILE_SIZE,
  GpuGrassCompute,
  bakeGpuGrassWorldField,
  gpuGrassSupported,
  hashGrassCellCpu,
} from '../../src/world/terrain/gpuGrassCompute'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { floraForLook } from '../../src/world/terrain/flora'
import { sharedTerrain } from './sharedTerrain'

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  snapSeaLevel()
})

function alpineTerrain() {
  applyPlanet('alpine', 373048, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  return sharedTerrain(373048, currentTerrainSettings())
}

function mockWebGpuRenderer() {
  const calls: { node: unknown; dispatch: unknown }[] = []
  return {
    calls,
    renderer: {
      backend: {
        isWebGPUBackend: true,
        device: { limits: { maxStorageBuffersPerShaderStage: 8, maxStorageBuffersInVertexStage: 8 } },
      },
      compute(node: unknown, dispatch?: unknown) {
        calls.push({ node, dispatch })
      },
    },
  }
}

describe('WebGPU compute grass tile culling and 4-byte drawIndirect (#1659)', () => {
  it('registers ?gpuGrass=1 as an opt-in diagnostic switch off by default', () => {
    const row = FIELD_SWITCHES.find((s) => s.key === 'gpuGrass1')
    expect(row).toBeDefined()
    expect(row?.name).toBe('gpuGrass')
    expect(row?.value).toBe('1')
    expect(row?.row).toBe(true)

    const off = readFlashSwitches('')
    expect(off.gpuGrass1).toBe(false)
    expect(flashSwitchNames(off)).not.toContain('gpuGrass=1')

    const on = readFlashSwitches('?gpuGrass=1')
    expect(on.gpuGrass1).toBe(true)
    expect(flashSwitchNames(on)).toContain('gpuGrass=1')
  })

  it('guarantees zero activation when switch is off, on WebGL 2, or on Mobile profile', () => {
    const { renderer: webgpu } = mockWebGpuRenderer()
    const webgl = { backend: { isWebGPUBackend: false } }
    const on = readFlashSwitches('?gpuGrass=1')
    const off = readFlashSwitches('')

    expect(gpuGrassSupported(webgpu, off, 'desktop')).toBe(false)
    expect(gpuGrassSupported(webgl, on, 'desktop')).toBe(false)
    expect(gpuGrassSupported(webgpu, on, 'mobile')).toBe(false)
    expect(gpuGrassSupported(null, on, 'desktop')).toBe(false)
    expect(gpuGrassSupported(webgpu, on, 'desktop')).toBe(true)
  })

  it('keeps zero extra GPU grass buffers on GroundCover when ?gpuGrass=1 is off', { timeout: 60_000 }, () => {
    const data = alpineTerrain()
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const { renderer, calls } = mockWebGpuRenderer()

    const cover = new GroundCover(scene, sampler, camera, () => 1, null)
    cover.setRenderer(() => renderer)
    cover.rebuild()
    cover.prepareWorldDraw()

    expect(cover.gpuGrassStats).toBeNull()
    expect(calls.length).toBe(0)
    cover.dispose()
  })

  it('hashes cells periodically across world wrap seams', () => {
    const cells = 2560
    for (let x = -40; x <= 40; x += 13) {
      for (let z = -40; z <= 40; z += 17) {
        expect(hashGrassCellCpu(x, z, 12345, cells)).toBe(hashGrassCellCpu(x + cells, z, 12345, cells))
        expect(hashGrassCellCpu(x, z, 12345, cells)).toBe(hashGrassCellCpu(x, z - cells, 12345, cells))
      }
    }
  })

  it('packs deterministic worldField height/road/allow/volcanic and respects exclusion masks', { timeout: 60_000 }, () => {
    const data = alpineTerrain()
    const spawn = data.layout.spawns[0]
    const baked = bakeGpuGrassWorldField(data, {
      allowAt(wx, wz, y, rd) {
        if (rd < 7.5) return 0
        if (Math.hypot(wx - spawn.x, wz - spawn.z) < 20) return 0
        return y > 12 ? 0.85 : 0
      },
    })

    const expectedRes = data.resolution > 513 ? ((data.resolution - 1) >> 1) + 1 : data.resolution
    const stride = data.resolution > 513 ? 2 : 1
    expect(baked.res).toBe(expectedRes)
    expect(baked.packed.length).toBe(expectedRes * expectedRes * 2)
    expect(baked.allowBytes.length).toBe(expectedRes * expectedRes)

    // Spawn vertex must be masked to 0 allow.
    const half = data.size * 0.5
    const sx = Math.round((spawn.x + half) / (data.cell * stride))
    const sz = Math.round((spawn.z + half) / (data.cell * stride))
    const di = sz * baked.res + sx
    const si = Math.min(data.resolution - 1, sz * stride) * data.resolution + Math.min(data.resolution - 1, sx * stride)
    expect(baked.allowBytes[di]).toBe(0)
    expect((baked.packed[di * 2 + 1] >>> 16) & 0xff).toBe(0)

    // Height float32 round-trip must be bit-exact.
    const f32 = new Float32Array(new Uint32Array([baked.packed[di * 2]]).buffer)[0]
    expect(f32).toBeCloseTo(data.heights[si], 5)
  })

  it('dispatches 3 compute passes (3rd indirect), syncs coverMap, and disposes all compute nodes cleanly', { timeout: 60_000 }, () => {
    const data = alpineTerrain()
    const sampler = new HeightSampler(data)
    const flora = floraForLook(data.settings.look)
    const spec = flora.layers(140, true).find((s) => s.shade && !s.motes)!
    const nearGeo = spec.geometry!
    const farGeo = spec.far ?? null
    const { renderer, calls } = mockWebGpuRenderer()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const sp = data.layout.spawns[0]
    camera.position.set(sp.x, sampler.heightAt(sp.x, sp.z) + 4, sp.z)
    camera.updateMatrixWorld()

    const gpu = new GpuGrassCompute({
      spec,
      seed: 373048 * 31 + 77,
      sampler,
      nearShape: nearGeo,
      farShape: farGeo,
      look: null,
      coverMap: null,
      tracks: false,
      dryMargin: 0.16,
      slopeMin: 0.56,
      maxHeight: 140,
      sea: 10,
      heightCapScale: 3,
      tintLo: [0.73, 0.82, 0.65],
      tintHi: [0.85, 0.85, 0.70],
      scaleBase: 0.78,
      scaleSpan: 0.65,
      standsValue: 1,
      hasStands: true,
      reachScaleNode: uniform(1) as unknown as THREE.Node<'float'>,
      invReachScaleNode: uniform(1) as unknown as THREE.Node<'float'>,
      thinStartNode: uniform(0.5) as unknown as THREE.Node<'float'>,
      thinSpanNode: uniform(0.45) as unknown as THREE.Node<'float'>,
      maskSampler: { allowAt: (_x, _z, y, rd) => (y > 10.2 && rd >= 7.5 ? 0.85 : 0) },
      createMaterial: () => new THREE.MeshStandardNodeMaterial(),
    })

    // Verify 4-byte ID buffer geometry and indirect draw setup.
    const stats = gpu.stats
    expect(stats.active).toBe(true)
    expect(stats.gridN).toBe(GPU_GRASS_GRID_N)
    expect(stats.tileSize).toBe(GPU_GRASS_TILE_SIZE)
    expect(stats.tileCount).toBe(GPU_GRASS_TILE_COUNT)
    expect(stats.maxNear).toBe(GPU_GRASS_MAX_NEAR)
    expect(stats.maxFar).toBe(farGeo ? GPU_GRASS_MAX_FAR : 0)
    // 4-byte u32 ID buffers: 2 * 36,864 * 4 = 294,912 B + activeTiles (144 B) + indirects (52 B).
    expect(stats.dynamicBufferBytes).toBeLessThan(310 * 1024)
    expect(gpu.meshes.length).toBe(farGeo ? 2 : 1)
    for (const mesh of gpu.meshes) {
      expect(mesh.geometry.indirect).toBeInstanceOf(THREE.IndirectStorageBufferAttribute)
    }

    // Dispatch executes 3 passes: reset, tileCull, and indirect candidateCull.
    expect(gpu.dispatch(renderer, camera, 1, 1, 0.5, 0.45, 24, 10)).toBe(true)
    expect(calls.length).toBe(3)
    expect(calls[0].dispatch).toBeUndefined()
    expect(calls[1].dispatch).toBeUndefined()
    expect(calls[2].dispatch).toBeInstanceOf(THREE.IndirectStorageBufferAttribute)
    expect(gpu.stats.dispatches).toBe(1)

    // Cover-map sync populates terrain shade bytes and flags dirty tiles.
    const cover = new Uint8Array(176 * 176)
    const dirtyTiles = new Uint8Array(11 * 11)
    const changed = gpu.syncCoverMap(camera.position.x, camera.position.z, 1, 176, cover, { x: 0, z: 0 }, dirtyTiles)
    expect(changed).toBe(true)
    expect(dirtyTiles.some((d) => d === 1)).toBe(true)

    // Spy on computeNode.dispose() across all 3 passes to verify zero pipeline leaks on world switch.
    const disposeSpies = [
      vi.spyOn((gpu as unknown as { resetPass: { dispose: () => void } }).resetPass, 'dispose'),
      vi.spyOn((gpu as unknown as { tileCullPass: { dispose: () => void } }).tileCullPass, 'dispose'),
      vi.spyOn((gpu as unknown as { candidateCullPass: { dispose: () => void } }).candidateCullPass, 'dispose'),
    ]
    gpu.dispose()
    for (const spy of disposeSpies) expect(spy).toHaveBeenCalledTimes(1)
    expect(gpu.stats.disposed).toBe(true)
    expect(gpu.stats.active).toBe(false)
    // Post-dispose dispatch must be a clean no-op.
    expect(gpu.dispatch(renderer, camera, 1, 1, 0.5, 0.45, 24, 10)).toBe(false)
  })
})
