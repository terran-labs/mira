import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { PortalGun } from '../../src/weapons/portal/PortalGun'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { LakeFloorScenery, type LakeBasinDescriptor } from '../../src/world/terrain/LakeFloorScenery'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { AcrossSurface, BELOW_WATER_SHIFT, trackedAcrossWater, unsortedTransparent, waterSortOf } from '../../src/world/water/acrossSurface'

describe('#736 water transparency registration for Lake floor spring bubbles and Portal Gun', () => {
  it('registers Lake floor spring bubbles as below-water, sorts them under the surface from above, and unregisters on dispose', async () => {
    await initPhysics()
    applyPlanet('alpine', 4)
    const alpine = PLANETS.find(p => p.id === 'alpine')!
    const data = generateTerrain(4, settingsForRecipe(alpine))
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = createWorld(-9.81)
    const camera = new THREE.PerspectiveCamera()

    const scenery = new LakeFloorScenery(scene, world, sampler, camera)
    const basin: LakeBasinDescriptor = {
      centre: { x: 0, z: 0 },
      radius: 42,
      waterY: sampler.heightAt(0, 0) + 6,
    }
    scenery.rebuild([basin])

    let bubbleMesh: THREE.Mesh | null = null
    scene.traverse(obj => {
      if ((obj as THREE.Mesh).isMesh && obj.name === 'Lake floor spring bubbles') bubbleMesh = obj as THREE.Mesh
    })
    expect(bubbleMesh, 'Lake floor spring bubbles mesh should exist').not.toBeNull()
    const mesh = bubbleMesh!
    mesh.visible = true

    expect(trackedAcrossWater().get(mesh)).toBe('below')
    expect(waterSortOf(mesh)).toBe('tracked')
    expect(unsortedTransparent(scene)).toEqual([])

    const sorter = new AcrossSurface()
    // Above water: 'below' tracked meshes sort beneath WATER_RENDER_ORDER (-2).
    sorter.begin(false, () => basin.waterY, basin.waterY)
    sorter.treeFixed(mesh, -1, 0)
    expect(mesh.renderOrder).toBe(2 - BELOW_WATER_SHIFT)
    expect(mesh.renderOrder).toBeLessThan(WATER_RENDER_ORDER)

    // Underwater: 'below' tracked meshes restore base renderOrder (2) to draw crisp in front of overhead water.
    sorter.begin(true, () => basin.waterY, basin.waterY)
    sorter.treeFixed(mesh, -1, 0)
    expect(mesh.renderOrder).toBe(2)

    scenery.dispose()
    expect(trackedAcrossWater().has(mesh)).toBe(false)
    world.free()
  })

  it('registers pooled and dynamic Portal Gun vortex meshes with AcrossSurface and unregisters cleanly on forgetOwner/dispose', async () => {
    await initPhysics()
    const scene = new THREE.Scene()
    const world = createWorld(-9.81)
    const camera = new THREE.PerspectiveCamera()
    const game = {
      scene,
      world,
      camera,
      time: 1,
      input: emptyInput(),
    } as unknown as Game

    const portalGun = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => undefined,
      terrain: () => ({ heightAt: () => 0 }) as never,
      wrapSize: () => 0,
      inHand: () => true,
    })

    // Local pair (uses pooled warmMeshA/warmMeshB) + remote owner pair (allocates dynamic meshes).
    expect(portalGun.placeLocalPose(0, { p: [0, 3, 0], n: [0, 0, 1], up: [0, 1, 0] })).toBe(true)
    expect(portalGun.placeLocalPose(1, { p: [14, 3, 0], n: [0, 0, 1], up: [0, 1, 0] })).toBe(true)
    portalGun.applyRemote(2, { slot: 0, p: [30, 3, 0], n: [0, 0, 1], up: [0, 1, 0] })
    portalGun.applyRemote(2, { slot: 1, p: [46, 3, 0], n: [0, 0, 1], up: [0, 1, 0] })

    const portalMeshes: THREE.Mesh[] = []
    scene.traverse(obj => {
      if ((obj as THREE.Mesh).isMesh && obj.name.startsWith('portal-')) portalMeshes.push(obj as THREE.Mesh)
    })
    expect(portalMeshes.length).toBe(4)
    for (const m of portalMeshes) {
      expect(trackedAcrossWater().get(m), `${m.name} must be tracked as 'auto'`).toBe('auto')
      expect(waterSortOf(m), `${m.name} must satisfy #736 waterSortOf`).toBe('tracked')
    }
    expect(unsortedTransparent(scene)).toEqual([])

    // Removing remote owner unregisters dynamic portal meshes cleanly.
    const remoteMeshes = portalMeshes.filter(m => m.name.startsWith('portal-2-'))
    portalGun.forgetOwner(2)
    for (const m of remoteMeshes) expect(trackedAcrossWater().has(m)).toBe(false)

    // Disposing PortalGun unregisters pooled warm meshes cleanly.
    portalGun.dispose()
    for (const m of portalMeshes) expect(trackedAcrossWater().has(m)).toBe(false)
    world.free()
  })
})
