/**
 * Issue #722: Prewarm all 4 hydrothermal vent fauna meshes (`vent-embers`, `vent-bubbles`,
 * `vent-tubeworms`, `vent-creatures`) under the entry cover on worlds with thermal vents so
 * diving to a vent compiles zero shaders or pipelines in play, while skipping worlds without
 * thermal vents and cleaning up cleanly on rebuild/dispose.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { thermalVents } from '../../shared/previewParams'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { PLANETS } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
import { defaultTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { isGlacialBasin } from '../../src/world/terrain/glacialBasin'
import { waterSeaFrozen } from '../../src/world/water/params'
import { validateShaderMesh } from '../lib/shaderScope'

const VENT_FAUNA_NAMES = ['vent-embers', 'vent-bubbles', 'vent-tubeworms', 'vent-creatures'] as const

beforeAll(async () => {
  await initPhysics()
})

const prevSeaKind = worldSeaKind.value
const prevThermalVents = thermalVents.value
const prevQualityProfile = qualityProfile.value
const prevSeaFrozen = waterSeaFrozen.value

afterEach(() => {
  params.set(worldSeaKind.def.id, prevSeaKind)
  params.set(thermalVents.def.id, prevThermalVents)
  params.set(qualityProfile.def.id, prevQualityProfile)
  params.set(waterSeaFrozen.def.id, prevSeaFrozen)
})

function presetData(presetId: 'archipelago' | 'volcanic' | 'alpine', seed = 4, extra: Partial<ReturnType<typeof defaultTerrainSettings>> = {}) {
  const preset = PLANETS.find(p => p.id === presetId)!
  const base = defaultTerrainSettings()
  const v = preset.values as Record<string, number>
  const data = generateTerrain(seed, {
    ...base,
    kind: v['terrain.kind'] ?? base.kind,
    look: v['terrain.look'] ?? base.look,
    dry: v['terrain.dry'] ?? base.dry,
    landShare: v['terrain.landShare'] ?? base.landShare,
    volcanoHeight: v['terrain.volcanoHeight'] ?? base.volcanoHeight,
    massifStyle: v['terrain.massifStyle'] ?? base.massifStyle,
    alpineAscent: v['terrain.alpineAscent'] ?? base.alpineAscent,
    alpineRelief: v['terrain.alpineRelief'] ?? base.alpineRelief,
    ...extra,
  })
  return { data, seaKind: v['world.seaKind'] ?? 1 }
}

function sceneVentMeshCount(scene: THREE.Scene): number {
  let count = 0
  scene.traverse(o => {
    if ((VENT_FAUNA_NAMES as readonly string[]).includes(o.name)) count++
  })
  return count
}

describe('Hydrothermal vent fauna covered prewarm (#722)', () => {
  it('yields all 4 vent fauna meshes on ocean worlds with thermal vents (deferred and built) with drawable warm-up instances and synced shadow state', () => {
    const { data, seaKind } = presetData('archipelago', 4)
    params.set(worldSeaKind.def.id, seaKind)
    params.set(thermalVents.def.id, 1)
    params.set(qualityProfile.def.id, 0) // desktop

    const worldA = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const worldB = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const sceneA = new THREE.Scene()
    const sceneB = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.5, 500)
    cam.position.set(0, 12, 0)
    const sampler = new HeightSampler(data)

    const deferred = new SeabedLife(sceneA, sampler, cam, worldA, null, true)
    const eager = new SeabedLife(sceneB, sampler, cam, worldB, null, false)
    try {
      expect(eager.sites.length).toBeGreaterThan(0)
      // Entry cannot assume an unbuilt vent field is empty. Once placed,
      // check the nearest copy of every vent, including a saved position.
      expect(deferred.farGroups()).toHaveLength(0)
      const [vents] = eager.farGroups()
      const { x, y, z } = eager.sites[0]
      const across = { x: x + data.size, y, z }
      expect(vents.unseenFrom([across])).toBe(false)
      expect(vents.from([across])).toBeCloseTo(0)
      const original = eager.sites
      eager.sites = [original[0]]
      const distant = { x: x + data.size / 2, y, z }
      expect(vents.unseenFrom([distant])).toBe(true)
      expect(vents.unseenFrom([distant, across])).toBe(false)
      let ready!: () => void
      const deferredMeshes = vents.leave((_, done) => { ready = done; return () => {} })
      expect(deferredMeshes.map(mesh => mesh.name).sort()).toEqual([...VENT_FAUNA_NAMES].sort())
      expect(vents.mayDraw(distant)).toBe(false)
      ready()
      expect(vents.mayDraw(across)).toBe(true)
      eager.sites = original
      for (const seabed of [deferred, eager]) {
        const meshes = [...seabed.precompileMeshes()]
        const byName = new Map(meshes.map(m => [m.name, m]))
        for (const name of VENT_FAUNA_NAMES) {
          const mesh = byName.get(name)
          expect(mesh, `${name} should be yielded by precompileMeshes()`).toBeDefined()
          expect(mesh!.parent).not.toBeNull()
          expect(mesh!.visible).toBe(false)
          const geom = mesh!.geometry as THREE.InstancedBufferGeometry
          expect(geom.instanceCount, `${name} must have >= 1 instance so covered precompile draws it`).toBeGreaterThanOrEqual(1)
          expect(validateShaderMesh(mesh!), name).toEqual([])
        }
        expect(byName.get('vent-tubeworms')!.receiveShadow).toBe(true)
        expect(byName.get('vent-creatures')!.receiveShadow).toBe(true)
      }

      // Switching quality profile to mobile updates shadow flags for precompileQualityMeshes() too.
      params.set(qualityProfile.def.id, 1) // mobile
      const qualityMeshes = new Map([...eager.precompileQualityMeshes()].map(m => [m.name, m]))
      expect(qualityMeshes.get('vent-tubeworms')!.receiveShadow).toBe(false)
      expect(qualityMeshes.get('vent-creatures')!.receiveShadow).toBe(false)
    } finally {
      deferred.dispose()
      eager.dispose()
      worldA.free()
      worldB.free()
    }
  })

  it('omits all 4 vent fauna meshes on worlds without thermal vents (dry/lava, frozen seas, glacial-basin Alpine, or thermalVents = 0)', () => {
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.5, 500)
    cam.position.set(0, 12, 0)

    const cases: Array<{ label: string; setup: () => { data: ReturnType<typeof generateTerrain> } }> = [
      {
        label: 'volcanic (lava sea)',
        setup: () => {
          const { data, seaKind } = presetData('volcanic', 4)
          params.set(worldSeaKind.def.id, seaKind)
          params.set(thermalVents.def.id, 1)
          params.set(waterSeaFrozen.def.id, false)
          return { data }
        },
      },
      {
        label: 'archipelago with thermalVents = 0',
        setup: () => {
          const { data, seaKind } = presetData('archipelago', 4)
          params.set(worldSeaKind.def.id, seaKind)
          params.set(thermalVents.def.id, 0)
          params.set(waterSeaFrozen.def.id, false)
          return { data }
        },
      },
      {
        label: 'archipelago with frozen sea',
        setup: () => {
          const { data, seaKind } = presetData('archipelago', 4)
          params.set(worldSeaKind.def.id, seaKind)
          params.set(thermalVents.def.id, 1)
          params.set(waterSeaFrozen.def.id, true)
          return { data }
        },
      },
      {
        label: 'glacial-basin Alpine (freshwater Sierra lake)',
        setup: () => {
          const { data, seaKind } = presetData('alpine', 7, { alpineAscent: 1, alpineRelief: 4 })
          expect(isGlacialBasin(data)).toBe(true)
          params.set(worldSeaKind.def.id, seaKind)
          params.set(thermalVents.def.id, 1)
          params.set(waterSeaFrozen.def.id, false)
          return { data }
        },
      },
    ]

    for (const c of cases) {
      const { data } = c.setup()
      const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
      const scene = new THREE.Scene()
      const sampler = new HeightSampler(data)
      const deferred = new SeabedLife(scene, sampler, cam, world, null, true)
      try {
        const deferredNames = [...deferred.precompileMeshes()].map(m => m.name)
        for (const name of VENT_FAUNA_NAMES) {
          expect(deferredNames, `${c.label} deferred`).not.toContain(name)
        }
        deferred.rebuild()
        const builtNames = [...deferred.precompileMeshes()].map(m => m.name)
        for (const name of VENT_FAUNA_NAMES) {
          expect(builtNames, `${c.label} built`).not.toContain(name)
        }
      } finally {
        deferred.dispose()
        world.free()
      }
    }
  })

  it('leaves zero duplicate or stale vent fauna meshes across rebuild() and dispose()', () => {
    const { data, seaKind } = presetData('archipelago', 4)
    params.set(worldSeaKind.def.id, seaKind)
    params.set(thermalVents.def.id, 1)

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.5, 500)
    cam.position.set(0, 12, 0)
    const sampler = new HeightSampler(data)

    const seabed = new SeabedLife(scene, sampler, cam, world, null, true)
    try {
      expect([...seabed.precompileMeshes()].filter(m => (VENT_FAUNA_NAMES as readonly string[]).includes(m.name)).length).toBe(4)
      expect(sceneVentMeshCount(scene)).toBe(4)

      seabed.rebuild()
      expect(sceneVentMeshCount(scene)).toBe(4)
      seabed.rebuild()
      expect(sceneVentMeshCount(scene)).toBe(4)

      // Rebuild into a ventless state keeps zero extra meshes and hides all 4.
      params.set(waterSeaFrozen.def.id, true)
      seabed.rebuild()
      expect(sceneVentMeshCount(scene)).toBe(4)
      expect([...seabed.precompileMeshes()].filter(m => (VENT_FAUNA_NAMES as readonly string[]).includes(m.name)).length).toBe(0)
    } finally {
      seabed.dispose()
      world.free()
    }
    expect(sceneVentMeshCount(scene)).toBe(0)
  })
})
