import { afterAll, beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { MarsRocks, plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { DEFAULT_OUTCROP_RECIPES, plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { BOULDER_LOD, SHORE_FULL_RADIUS, ShoreBoulders } from '../../src/world/terrain/ShoreBoulders'
import { ConiferForest } from '../../src/world/terrain/conifers/coniferForest'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'

beforeAll(initPhysics)
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

// Read the actual draw buffer. Reconstructing the recipe's transform in this
// test would miss a renderer that seats or tilts an instance differently.
function instanceAt(group: THREE.Object3D, x: number, z: number, contact = true) {
  group.updateMatrixWorld(true)
  const matrix = new THREE.Matrix4()
  let dip = 0
  let geometry: THREE.BufferGeometry | undefined
  group.traverseVisible(mesh => {
    if (geometry || !(mesh instanceof THREE.InstancedMesh)) return
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix)
      matrix.premultiply(mesh.matrixWorld)
      if (Math.hypot(matrix.elements[12] - x, matrix.elements[14] - z) < 0.001) {
        geometry = mesh.geometry
        dip = mesh.geometry.getAttribute('cliffDip')?.getX(i) ?? 0
        if (contact) expect(mesh.geometry.getAttribute('cliffTile')?.getZ(i) ?? 0).toBe(0)
        expect(mesh.frustumCulled).toBe(false)
        return
      }
    }
  })
  if (!geometry) throw new Error(`No visible rock at ${x}, ${z}`)
  return { geometry, matrix, dip }
}

function surfaceError(collider: RAPIER.Collider, draw: ReturnType<typeof instanceAt>) {
  expect(collider.shapeType()).toBe(RAPIER.ShapeType.TriMesh)
  const pos = draw.geometry.getAttribute('position')
  const index = draw.geometry.index!
  const indices = collider.indices()!
  expect(indices.length).toBe(index.count)
  const point = new THREE.Vector3(), corner = new THREE.Vector3()
  let worst = 0
  // Check the actual Rapier surface at vertices and inside triangles, where
  // a hull can bridge a hollow even when its rim vertices agree.
  for (let i = 0; i < index.count; i += 3 * Math.max(1, Math.floor(index.count / 96))) {
    point.setScalar(0)
    for (let j = 0; j < 3; j++) {
      corner.fromBufferAttribute(pos, index.getX(i + j)).applyMatrix4(draw.matrix)
      if (draw.dip) corner.y += draw.dip * draw.geometry.getAttribute('cliffCavity').getY(index.getX(i + j))
      point.addScaledVector(corner, 1 / 3)
      worst = Math.max(worst, corner.distanceTo(collider.projectPoint(corner, false)!.point))
    }
    worst = Math.max(worst, point.distanceTo(collider.projectPoint(point, false)!.point))
  }
  return worst
}

it.each([4, 373048])('matches the visible surface of every solid Alpine rock on seed %i', seed => {
  const previous = qualityProfile.value
  const streamed = seed === 4
  params.set(qualityProfile.def.id, streamed ? 1 : 2)
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const world = createWorld(9.81)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const rocks = new MarsRocks(scene, world, sampler, camera, streamed)
  const cliffs = new TerrainOutcroppings(scene, world, sampler, camera, DEFAULT_OUTCROP_RECIPES, streamed)
  try {
    const erratics = plantGlacialErratics(data, sampler)
    const shore = plantShoreBoulders(data, sampler, erratics)
    const outcrops = composeBands(sampler, plantAlpineOutcroppings(data, sampler))
    // The talus the cliffs actually built: planted, then cleared of stones buried in a cliff (#821).
    const talus = cliffs.talusStones
    const check = (system: MarsRocks | TerrainOutcroppings, items: readonly { x: number; y: number; z: number; solid: boolean }[]) => {
      let worst = 0
      const solids = items.filter(it => it.solid)
      expect(solids.length).toBeGreaterThan(0)
      for (const { x, y, z } of solids) {
        camera.position.set(x, y, z)
        // Long enough for a stone seen from afar a moment ago to finish both hand-overs.
        const settle = () => { for (let k = 0; k < 5; k++) system.update(1) }
        if (system === rocks) settle()
        else {
          camera.updateMatrixWorld()
          updateCurve(camera.position, data.size)
          cliffs.refreshVisibility()
          settle()
        }
        system.syncColliders(x, z)
        const matches: RAPIER.Collider[] = []
        world.forEachCollider(c => {
          const at = c.translation()
          if (Math.hypot(at.x - x, at.z - z) < 0.001) matches.push(c)
        })
        expect(matches).toHaveLength(1)
        worst = Math.max(worst, surfaceError(matches[0], instanceAt(scene, x, z)))
      }
      expect(worst).toBeLessThanOrEqual(0.0001)
      return { count: solids.length, worst }
    }
    const result = { shore: check(rocks, shore), erratics: check(rocks, erratics), outcrops: check(cliffs, outcrops), talus: check(cliffs, talus) }
    console.log('Contact error in metres', seed, JSON.stringify(result))

    // A later archetype must not disappear because distant cliff faces were
    // planted first. Aim a phone camera at every solid after compaction.
    if (streamed) {
      camera.aspect = 390 / 844
      camera.updateProjectionMatrix()
      for (const it of outcrops) {
        if (!it.solid) continue
        camera.position.set(it.x, it.topY + 3, it.z + it.radius + 6)
        camera.lookAt(it.x, it.y, it.z)
        camera.updateMatrixWorld()
        updateCurve(camera.position, data.size)
        cliffs.refreshVisibility()
        expect(cliffs.stats.visibleTriangles).toBeLessThanOrEqual(13_800)
        instanceAt(cliffs.group, it.x, it.z, false)
      }
    }
  } finally {
    rocks.dispose()
    cliffs.dispose()
    world.free()
    params.set(qualityProfile.def.id, previous)
  }
}, 60_000)

it('keeps a closed cliff shell at every viewing distance', () => {
  for (let lod = 0; lod < 4; lod++) {
    const shell = buildButtress(lod)
    const index = shell.index!
    const open = new Set<string>()
    for (let i = 0; i < index.count; i++) {
      const a = index.getX(i), b = index.getX(i % 3 === 2 ? i - 2 : i + 1)
      if (!open.delete(b + ':' + a)) open.add(a + ':' + b)
    }
    expect(open.size).toBe(0)
    shell.dispose()
  }
})

it('keeps a solid stone on the same mesh as the camera bobs across its detail boundary', () => {
  const parent = new THREE.Group()
  const shore = new ShoreBoulders(parent)
  try {
    const radius = 2
    shore.rebuild([{ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, radius,
      sx: 2, sy: 1, sz: 2, form: 0, kind: 0, rank: 0, solid: true }], 2048)
    const edge = radius + BOULDER_LOD.reaches()[0] * radius / SHORE_FULL_RADIUS
    shore.update({ x: edge - 0.6, y: 0, z: 0 })
    const near = instanceAt(parent, 0, 0).geometry
    // Move far enough to force compaction on both sides of the threshold.
    shore.update({ x: edge + 0.6, y: 0, z: 0 }, 1)
    expect(instanceAt(parent, 0, 0).geometry).toBe(near)
  } finally {
    shore.dispose()
  }
})

it('keeps a tall tree visible until its trunk reaches the end of the mesh fade', () => {
  const material = new THREE.MeshStandardNodeMaterial()
  const camera = new THREE.PerspectiveCamera()
  const forest = new ConiferForest([{ x: 0, y: 0, z: 0, yaw: 0, girth: 1, height: 2, tint: 1, variant: 0 }], 2048, material)
  try {
    const view = { heroCount: 1, heroReach: 10, midReach: 30, far: 40, band: 10, shadowReach: 0, shadows: false }
    camera.position.set(0, 0, 1)
    forest.update(camera, null, view)
    expect(forest.stats.mid).toBe(1)
    expect(forest.stats.hero).toBe(1)
    camera.position.z = view.far - 0.01
    forest.update(camera, null, view)
    expect(forest.stats.mid).toBe(1)
    expect(forest.stats.hero).toBe(0)
  } finally {
    forest.dispose()
    material.dispose()
  }
})
