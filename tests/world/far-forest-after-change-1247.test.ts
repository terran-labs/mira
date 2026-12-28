// Alpine after a change of world in play (#1247): only a covered draw gave the forest its pictures, and a world
// changed in place has none, so every tree to the horizon stayed a whole tree for the rest of the visit.
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { CONIFER_HANDOVER_BAND, CONIFER_VARIANTS, type ConiferForest, coniferMidReach } from '../../src/world/terrain/conifers/coniferForest'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Trees } from '../../src/world/terrain/trees'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

/** The same ground with every tree 3 m further along: the same kinds, none where it stood. */
function moved(world: TerrainData): TerrainData {
  const trees = world.trees.slice()
  for (let i = 0; i < trees.length; i += TREE_STRIDE) trees[i] += 3
  return { ...world, trees }
}

it('gives the forest of a world changed in play its pictures, and ends its whole trees at the mesh reach', async () => {
  await initPhysics()
  applyPlanet('alpine', 7, { nameSeed: 0, fresh: true })
  snapSeaLevel()
  const first = generateTerrain(7, currentTerrainSettings()), second = moved(first)
  const sampler = new HeightSampler(first), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 4000)
  let painted = 0
  const renderer = {
    autoClear: true, getRenderTarget: () => null, setRenderTarget() {}, getClearColor: (c: THREE.Color) => c.setHex(0), getClearAlpha: () => 1,
    setClearColor() {}, render() { painted++ },
  } as unknown as THREE.WebGPURenderer
  const trees = new Trees(scene, sampler, camera, createWorld(9.81))
  try {
    trees.setRenderer(() => renderer)
    const forest = () => (trees as unknown as { conifers: ConiferForest }).conifers
    const pictures = () => forest().group.getObjectByName('Conifer impostors') as THREE.Mesh<THREE.InstancedBufferGeometry> | undefined

    // With no pictures in the session yet there is nothing to reuse, and painting them waits for the cover.
    trees.rebuild()
    trees.update()
    expect(painted).toBe(0)
    trees.prepareCoveredDraw()
    expect(painted).toBeGreaterThan(0)
    const entry = pictures()!.geometry.instanceCount, afterEntry = painted
    expect(entry).toBeGreaterThan(100)

    sampler.data = second
    trees.rebuild()
    const places = pictures()?.geometry.getAttribute('tree')
    expect(places, 'the new forest has no pictures: every tree to the horizon is drawn whole').toBeDefined()
    expect(pictures()!.geometry.instanceCount).toBe(entry)
    expect(painted, 'pictures were painted in view').toBe(afterEntry)
    const standing = new Set<string>()
    for (let i = 0; i < second.trees.length; i += TREE_STRIDE) standing.add(`${second.trees[i]} ${second.trees[i + 2]}`)
    for (let i = 0; i < entry; i++) if (!standing.has(`${places!.getX(i)} ${places!.getZ(i)}`)) expect.fail(`picture ${i} stands where the last world had a tree`)

    // From above the middle of the forest, looking down, so that the whole tree nearest the reach is in the picture.
    const spot = Math.floor(entry / 2)
    camera.position.set(places!.getX(spot), places!.getY(spot) + 60, places!.getZ(spot))
    camera.lookAt(places!.getX(spot) + 60, places!.getY(spot), places!.getZ(spot))
    camera.updateMatrixWorld(true)
    trees.update()
    const m = new THREE.Matrix4(), at = new THREE.Vector3()
    let whole = 0, farthest = 0
    for (const mesh of forest().group.children as THREE.InstancedMesh[]) {
      const variant = /^Conifer (\d+) base$/.exec(mesh.name)
      if (!variant || CONIFER_VARIANTS[Number(variant[1])].meshOnly) continue
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m)
        if (m.elements[5] === 0) continue
        whole++
        farthest = Math.max(farthest, at.setFromMatrixPosition(m).distanceTo(camera.position))
      }
    }
    expect(whole).toBeGreaterThan(0)
    expect(farthest).toBeLessThan(coniferMidReach.value + CONIFER_HANDOVER_BAND + 1)
  } finally { trees.dispose() }
}, 60_000)
