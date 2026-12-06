import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { LOD_NEAR, cliffSubdiv, createTerrainMeshes, terrainLodError } from '../../src/world/terrain/mesh'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

function blankTerrain(resolution: number, cell = 4): TerrainData {
  const size = (resolution - 1) * cell
  const len = resolution * resolution
  return {
    resolution,
    size,
    cell,
    heights: new Float32Array(len),
    volcanic: new Float32Array(len),
    roadDist: new Float32Array(len).fill(999),
    roads: [],
  } as unknown as TerrainData
}

afterEach(() => {
  params.set(cliffSubdiv.def.id, cliffSubdiv.def.default)
  params.set(terrainLodError.def.id, terrainLodError.def.default)
  applyPlanet('volcanic', 1)
})

describe('terrain error-metric LOD and steep diagonal flip (#133)', () => {
  it('subdivides near cliffs, seals chunk and tile edges, and preserves road contact and coarse LODs', () => {
    const data = blankTerrain(129)
    for (let z = 0; z < 129; z++) for (let x = 0; x < 129; x++) {
      const i = z * 129 + x
      data.heights[i] = (z % 4) * 8 + (x % 4) ** 2
      if (z % 32 < 4) data.roadDist[i] = 0
    }
    const material = new THREE.MeshBasicMaterial()
    params.set(cliffSubdiv.def.id, 0)
    const meshes = createTerrainMeshes(data, material)
    try {
      const levels = meshes.group.children as THREE.Mesh[]
      const original = levels.map(m => m.geometry)
      params.set(cliffSubdiv.def.id, 1)
      meshes.setLodDistances(5000, 6000)
      meshes.updateLod(new THREE.Vector3())
      const sampler = new HeightSampler(data)
      for (let i = 0; i < levels.length; i++) {
        if (i % 3) expect(levels[i].geometry).toBe(original[i])
        else expect(levels[i].geometry.index!.count).toBeGreaterThan(original[i].index!.count)
      }
      for (const x of [-256, 0, 256]) {
        for (const z of [-250.5, -206, 0.25, 31.75]) {
          expect(meshes.heightAt(x+0.000001,z)).toBeCloseTo(meshes.heightAt(x-0.000001,z), 4)
          expect(meshes.heightAt(x,z)).toBeCloseTo(sampler.heightAt(x,z), 5)
        }
      }
      for (const x of [-249.2, 28.5, 130.9]) {
        for (const z of [1.1, 6.9, 11.25]) {
          expect(meshes.heightAt(x,z)).toBeCloseTo(sampler.heightAt(x,z), 6)
        }
      }
      meshes.group.updateMatrixWorld(true)
      // Sample the uploaded triangle topology independently of the mesh height query.
      const near = levels.filter((_, i) => i % 3 === 0)
      const down = new THREE.Vector3(0, -1, 0)
      for (const [x,z] of [[-3.7,-41.2], [-0.1,-39.3], [0.1,-39.3], [3.7,1.1], [33,14.25]]) {
        const ray = new THREE.Raycaster(new THREE.Vector3(x, 100, z), down)
        const hit = ray.intersectObjects(near, false)[0]
        expect(hit).toBeDefined()
        expect(hit.point.y).toBeCloseTo(meshes.heightAt(x,z), 5)
      }
      params.set(cliffSubdiv.def.id, 0)
      meshes.updateLod(new THREE.Vector3())
      levels.forEach((m,i) => expect(m.geometry).toBe(original[i]))
    } finally {
      meshes.dispose()
      material.dispose()
    }
  })
  it('keeps high-error steep chunks at full detail longer while coarsening flat roadless chunks earlier', () => {
    const data = blankTerrain(257, 4) // 1024 m tile -> 4 x 4 chunks of 64 cells (256 m) each
    const n = data.resolution
    const half = data.size / 2
    for (let iz = 0; iz < n; iz++) {
      const wz = -half + iz * data.cell
      for (let ix = 0; ix < n; ix++) {
        const wx = -half + ix * data.cell
        const i = iz * n + ix
        // Chunk (cx=0, cz=0) in [-512, -256]^2 stays completely flat (err1 = 0).
        // Chunk (cx=3, cz=3) in [+256, +512]^2 carries a narrow sharp ridge inside (384, 384).
        if (wx >= 280 && wx <= 488 && wz >= 280 && wz <= 488) {
          const ridgeDist = Math.abs((wx - 388) + (wz - 384))
          data.heights[i] = Math.max(0, 28 - ridgeDist * 1.4)
        } else {
          data.heights[i] = 10
        }
      }
    }

    const material = new THREE.MeshBasicMaterial()
    const meshes = createTerrainMeshes(data, material)
    try {
      // Equidistant from (-512,-256)^2 and (+256,+512)^2: box distance = hypot(256, 256) ~ 362 m > LOD_NEAR (250).
      meshes.updateLod(new THREE.Vector3(0, 10, 0))
      const flatChunk = meshes.group.children[0] // chunk (0, 0), level 0 at index 0
      const steepChunk = meshes.group.children[(3 * 4 + 3) * 3] // chunk (3, 3), level 0
      const flatLvl1 = meshes.group.children[1]
      expect(flatChunk.visible).toBe(false)
      expect(flatLvl1.visible).toBe(true)
      expect(steepChunk.visible).toBe(true)

      // Closer to the flat chunk (d ~ 181 m < LOD_NEAR): flat roadless chunk still coarsens early to save triangles.
      meshes.updateLod(new THREE.Vector3(-128, 10, -128))
      expect(flatChunk.visible).toBe(false)
      expect(flatLvl1.visible).toBe(true)

      // Setting terrain.lodError = 0 restores pure distance-only LOD thresholds.
      params.set(terrainLodError.def.id, 0)
      meshes.updateLod(new THREE.Vector3(0, 10, 0))
      expect(flatChunk.visible).toBe(false)
      expect(steepChunk.visible).toBe(false)
      meshes.updateLod(new THREE.Vector3(-128, 10, -128))
      expect(flatChunk.visible).toBe(true)

      // Low-quality distance scale still keeps steep detail relatively higher than flat without errors.
      params.set(terrainLodError.def.id, 1)
      meshes.setLodDistances(LOD_NEAR * 0.25, 420)
      meshes.updateLod(new THREE.Vector3(190, 10, 190)) // distance ~ hypot(66, 66) ~ 93 m > 62.5 m
      expect(steepChunk.visible).toBe(true)
    } finally {
      meshes.dispose()
      material.dispose()
    }
  })

  it('flips diagonals only on non-road steep cliffs and preserves exact rendered heightAt and Rapier parity on roads and slopes', () => {
    const data = blankTerrain(65, 4) // 256 m tile -> single 64 x 64 chunk
    const n = data.resolution
    const half = data.size / 2
    for (let iz = 0; iz < n; iz++) {
      const z = -half + iz * data.cell
      for (let ix = 0; ix < n; ix++) {
        const x = -half + ix * data.cell
        const i = iz * n + ix
        if (x < 0 && z < 0) {
          // NW quadrant: steep NW-SE escarpment (contour along x - z = const -> |h00 - h11| << |h10 - h01|).
          const d = x - z
          const clamped = Math.max(-8, Math.min(8, d))
          data.heights[i] = ((clamped + 8) / 16) * 36
          // Mark a sub-strip inside this steep cliff as close to a road to test road protection.
          if (z >= -88 && z <= -72) {
            data.roadDist[i] = 4
          }
        } else if (x > 20 && z > 20) {
          // SE quadrant: drivable gentle diagonal slope (h00=h11, steepness well under ~42 deg).
          const d = x - z
          const clamped = Math.max(-16, Math.min(16, d))
          data.heights[i] = ((clamped + 16) / 32) * 8
        }
      }
    }

    const sampler = new HeightSampler(data)
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    const meshes = createTerrainMeshes(data, material)
    try {
      meshes.updateLod(new THREE.Vector3(0, 20, 0))
      meshes.group.updateMatrixWorld(true)
      const visible = meshes.group.children.filter((o) => o.visible)

      // 1. Raycast vs renderHeightAt agreement across flipped cliff cells, gentle slopes, and road cells.
      let flippedCount = 0
      for (const z of [-44, -42, -40, -80, 44, 60]) {
        for (const x of [-44, -42, -40, 44, 60]) {
          const sx = x + 0.5
          const sz = z + 0.5
          const ray = new THREE.Raycaster(new THREE.Vector3(sx, 200, sz), new THREE.Vector3(0, -1, 0))
          const hit = ray.intersectObjects(visible, false)[0]
          expect(hit).toBeDefined()
          expect(meshes.heightAt(sx, sz)).toBeCloseTo(hit.point.y, 4)
        }
      }

      // Check cliff rim cells clear of roads actually flipped along the escarpment crest (x - z = 8).
      for (let cellX = -56; cellX <= -24; cellX += 4) {
        const cx = cellX + 2
        const cz = cellX - 6
        if (Math.abs(meshes.heightAt(cx, cz) - sampler.heightAt(cx, cz)) > 0.1) flippedCount++
      }
      expect(flippedCount).toBeGreaterThan(2)

      // 2. Road-protected strip and gentle SE slope MUST match HeightSampler (Rapier) bit-for-bit.
      for (let z = -88; z <= -76; z += 4) {
        for (let x = -96; x <= -68; x += 4) {
          const cx = x + 2
          const cz = z + 2
          expect(meshes.heightAt(cx, cz)).toBeCloseTo(sampler.heightAt(cx, cz), 5)
        }
      }
      for (let z = 32; z <= 80; z += 4) {
        for (let x = 32; x <= 80; x += 4) {
          const cx = x + 2
          const cz = z + 2
          expect(meshes.heightAt(cx, cz)).toBeCloseTo(sampler.heightAt(cx, cz), 5)
        }
      }
    } finally {
      meshes.dispose()
      material.dispose()
    }
  })

  it('preserves physics parity along real world roads and updates chunks cleanly without altering terrainChecksum', () => {
    applyPlanet('alpine', 4)
    const d = sharedTerrain(4, currentTerrainSettings())
    const beforeSum = terrainChecksum(d)
    const sampler = new HeightSampler(d)
    const material = new THREE.MeshBasicMaterial()
    const meshes = createTerrainMeshes(d, material)
    try {
      const roadMaxDist = ROAD_FLAT_HALF + ROAD_SHOULDER
      meshes.updateLod(new THREE.Vector3(0, 120, 0))
      for (const road of d.roads) {
        for (let i = 0; i < road.points.length; i += 6) {
          const p = road.points[i]
          const chunk = meshes.group.children.find((o) => o.visible)
          expect(chunk).toBeDefined()
          // Within full-detail zone near (0,0), render height matches Rapier HeightSampler on roads.
          if (Math.hypot(p.x, p.z) < 120) {
            expect(meshes.heightAt(p.x + 1.5, p.z + 1.5)).toBeCloseTo(sampler.heightAt(p.x + 1.5, p.z + 1.5), 4)
          }
          expect(roadMaxDist).toBeGreaterThan(0)
        }
      }
      let steps = 0
      for (const _ of meshes.updateSteps(d)) steps++
      expect(steps).toBe(64)
      expect(terrainChecksum(d)).toBe(beforeSum)
    } finally {
      meshes.dispose()
      material.dispose()
    }
  })
})
