import { createHash } from 'node:crypto'
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildStages } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

function enter(planet: 'archipelago' | 'swamp' | 'volcanic') {
  applyPlanet(planet, 1)
  snapSeaLevel()
  return sharedTerrain(1, currentTerrainSettings(), { size: 1024, resolution: 129 })
}

// Compare the actual motion, colour and painted pixels, independent of material UUIDs.
function fish(scene: THREE.Scene, life: SeabedLife) {
  const schools: [string, number][] = []
  const materials = new Map<THREE.Material, THREE.Mesh>()
  scene.traverseVisible(mesh => {
    if (!(mesh instanceof THREE.Mesh) || mesh.name !== 'seabed-fish') return
    schools.push([mesh.userData.reefKind ?? 'plain', mesh.geometry.instanceCount])
    materials.set(mesh.material, mesh)
  })
  expect(life.fishCount).toBeGreaterThan(0)
  expect(materials.size).toBe(1)
  const [mesh] = materials.values()
  const material = mesh.material as THREE.MeshStandardNodeMaterial
  const paint: string[] = []
  material.colorNode!.traverse(node => {
    if ('value' in node && node.value instanceof THREE.DataTexture) {
      const pixels = node.value.image.data!
      paint.push(createHash('sha256').update(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)).digest('hex'))
    }
  })
  const { vertex, fragment } = buildStages(new THREE.Mesh(mesh.geometry, material), THREE.WGSLNodeBuilder)
  return { count: life.fishCount, schools, paint, motion: vertex, colour: fragment }
}

afterEach(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it.each([
  ['archipelago', ['swamp', 'archipelago']],
  ['volcanic', ['archipelago']],
] as const)('replants the same fish as a direct entry after leaving %s', (start, destinations) => {
  const scene = new THREE.Scene(), sampler = new HeightSampler(enter(start))
  const life = new SeabedLife(scene, sampler)
  try {
    for (const next of destinations) {
      sampler.data = enter(next)
      life.rebuild()
      const directScene = new THREE.Scene()
      const direct = new SeabedLife(directScene, new HeightSampler(sampler.data))
      try {
        const expected = fish(directScene, direct)
        expect(expected.paint.length > 0).toBe(next === 'archipelago')
        expect(fish(scene, life)).toEqual(expected)
      } finally { direct.dispose() }
    }
  } finally { life.dispose() }
})
