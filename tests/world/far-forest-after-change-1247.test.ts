// Alpine after a change of world in play (#1247): only a covered draw gave the forest its pictures, and a world
// changed in place has none, so every tree to the horizon stayed a whole tree for the rest of the visit.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

let fire: TerrainData, alpine: TerrainData, elsewhere: TerrainData

beforeAll(async () => {
  await initPhysics()
  const world = (planet: 'volcanic' | 'alpine') => {
    applyPlanet(planet, 7, { nameSeed: 0, fresh: planet === 'alpine' })
    snapSeaLevel()
    return generateTerrain(7, currentTerrainSettings())
  }
  fire = world('volcanic')
  alpine = world('alpine')
  // The same ground with every tree 3 m further along: the same kinds, none where it stood.
  const trees = alpine.trees.slice()
  for (let i = 0; i < trees.length; i += TREE_STRIDE) trees[i] += 3
  elsewhere = { ...alpine, trees }
}, 60_000)
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

/** The trees of `first`, and a renderer that only notes which target each draw goes to. */
function stand(first: TerrainData, inView: boolean) {
  let target: unknown = null
  const painted: unknown[] = []
  const renderer = {
    autoClear: true, getRenderTarget: () => target, setRenderTarget(to: unknown) { target = to }, getClearColor: (c: THREE.Color) => c.setHex(0),
    getClearAlpha: () => 1, setClearColor() {}, render() { painted.push(target) },
  } as unknown as THREE.WebGPURenderer
  const sampler = new HeightSampler(first), camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 4000)
  const trees = new Trees(new THREE.Scene(), sampler, camera, createWorld(9.81))
  trees.setRenderer(() => renderer, () => inView)
  const forest = () => (trees as unknown as { conifers?: ConiferForest }).conifers
  const pictures = () => forest()?.group.getObjectByName('Conifer impostors') as THREE.Mesh<THREE.InstancedBufferGeometry> | undefined
  return {
    trees, camera, painted, forest, pictures,
    change(to: TerrainData) { sampler.data = to; trees.rebuild() },
    /** Every picture stands where `world` has a tree. */
    standIn(world: TerrainData) {
      const places = pictures()!.geometry.getAttribute('tree'), standing = new Set<string>()
      for (let i = 0; i < world.trees.length; i += TREE_STRIDE) standing.add(`${world.trees[i]} ${world.trees[i + 2]}`)
      for (let i = 0; i < pictures()!.geometry.instanceCount; i++) if (!standing.has(`${places.getX(i)} ${places.getZ(i)}`)) return false
      return true
    },
  }
}
const SLOW = 'a slow Alpine: the forest has no pictures, so every tree to the horizon is drawn whole'

describe('the forest of a world changed in play', () => {
  it('has its pictures at once where the session has painted them, and ends its whole trees at the mesh reach', () => {
    const { trees, camera, painted, forest, pictures, change, standIn } = stand(alpine, false)
    try {
      // With no pictures in the session yet, and the world not in view, painting them waits for the cover.
      trees.rebuild()
      trees.update()
      expect(painted).toHaveLength(0)
      trees.prepareCoveredDraw()
      const entry = pictures()!.geometry.instanceCount, afterEntry = painted.length
      expect(entry).toBeGreaterThan(100)

      change(elsewhere)
      expect(pictures(), SLOW).toBeDefined()
      expect(pictures()!.geometry.instanceCount).toBe(entry)
      expect(painted, 'pictures were painted a second time').toHaveLength(afterEntry)
      expect(standIn(elsewhere), 'pictures stand where the last world had trees').toBe(true)

      // From above the middle of the forest, looking down, so that the whole tree nearest the reach is in the picture.
      const places = pictures()!.geometry.getAttribute('tree'), spot = Math.floor(entry / 2)
      camera.position.set(places.getX(spot), places.getY(spot) + 60, places.getZ(spot))
      camera.lookAt(places.getX(spot) + 60, places.getY(spot), places.getZ(spot))
      camera.updateMatrixWorld(true)
      trees.update()
      const m = new THREE.Matrix4(), at = new THREE.Vector3()
      let whole = 0, farthest = 0
      for (const mesh of forest()!.group.children as THREE.InstancedMesh[]) {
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

  it('is painted one kind a frame on the way from Fire to Alpine, and does not stay slow', () => {
    const { trees, painted, pictures, change, standIn } = stand(fire, true)
    try {
      trees.update()
      expect(painted).toHaveLength(0)
      change(alpine)
      let most = 0
      for (let frame = 0; frame < 60 && !pictures(); frame++) {
        const before = painted.length
        trees.update()
        most = Math.max(most, painted.length - before)
      }
      expect(pictures(), SLOW).toBeDefined()
      expect(standIn(alpine)).toBe(true)
      // A kind is two draws, its colour and its shape. More in one frame is a frame that stands still.
      expect(most).toBe(2)
      const done = painted.length
      for (let frame = 0; frame < 5; frame++) trees.update()
      expect(painted).toHaveLength(done)
    } finally { trees.dispose() }
  }, 60_000)

  it('starts again with the new forest when the world changes halfway, and leaves the rest to a cover that comes', () => {
    const { trees, painted, pictures, change, standIn } = stand(fire, true)
    try {
      change(alpine)
      for (let frame = 0; frame < 5; frame++) trees.update()
      expect(pictures()).toBeUndefined()
      const old = new Set(painted.splice(0))
      expect(old.size).toBeGreaterThan(0)

      change(elsewhere)
      for (let frame = 0; frame < 5; frame++) trees.update()
      expect(painted.length).toBeGreaterThan(0)
      expect(painted.filter(target => old.has(target)), "the last world's pictures were painted on").toEqual([])

      trees.prepareCoveredDraw()
      expect(pictures(), SLOW).toBeDefined()
      expect(standIn(elsewhere)).toBe(true)
      const done = painted.length
      for (let frame = 0; frame < 5; frame++) trees.update()
      expect(painted).toHaveLength(done)
    } finally { trees.dispose() }
  }, 60_000)
})
