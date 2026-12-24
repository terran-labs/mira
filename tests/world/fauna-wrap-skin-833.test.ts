/**
 * Issue 833. What a player would see as a bug: an animal seen across the edge of the map is missing,
 * with only its shade on the grass, because its coat is drawn one whole world away from it. Or the other
 * way round: one with no shade, which seems to hover on a phone, where an animal casts no other shadow.
 */
import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { createWorldFauna } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

afterEach(() => setDayClock(() => Date.now() / 1000))

/** The middle of a skin as the vertex shader places it: the bones, then the mesh's own world matrix. */
function drawnMiddle(mesh: THREE.SkinnedMesh): THREE.Vector3 {
  const count = mesh.geometry.attributes.position.count, step = Math.max(1, count >> 7)
  const sum = new THREE.Vector3(), v = new THREE.Vector3()
  let n = 0
  for (let i = 0; i < count; i += step, n++) {
    v.fromBufferAttribute(mesh.geometry.attributes.position as THREE.BufferAttribute, i)
    sum.add(mesh.applyBoneTransform(i, v).applyMatrix4(mesh.matrixWorld))
  }
  return sum.divideScalar(n)
}

it('draws every animal where it stands, on this side of the map edge and across it', () => {
  applyPlanet('alpine', 894493, { nameSeed: 1, fresh: true })
  const data = generateTerrain(894493, currentTerrainSettings()), sampler = new HeightSampler(data)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  setDayClock(() => 1_800_000_000)
  const fauna = createWorldFauna({ data, game: { scene, camera, isPaused: false } as unknown as Game, sampler, liquidHeightAt: () => -80 })!
  try {
    const animals = (scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[])
      .filter(mesh => mesh.name !== 'Wildlife warm-up')
      .map(mesh => {
        let root: THREE.Object3D = mesh.skeleton.bones[0]
        while (root.parent !== mesh.parent) root = root.parent!
        return { mesh, root }
      })
    expect(new Set(animals.map(a => a.root)).size, 'more than the three deer').toBeGreaterThan(3)
    const home = scene.getObjectByName('Mule deer doe')!.getWorldPosition(new THREE.Vector3())
    const at = new THREE.Vector3(), shades = scene.getObjectsByProperty('name', 'Animal ground shade') as THREE.InstancedMesh[]
    const laid = new THREE.Matrix4(), middle = new THREE.Vector3()
    let seconds = 0
    for (const [tx, tz] of [[0, 0], [1, 0], [0, -1], [-1, 1]]) {
      camera.position.set(home.x + tx * data.size, home.y + 5, home.z + tz * data.size)
      fauna.update(seconds += .1)
      scene.updateMatrixWorld()
      const patches: THREE.Vector3[] = []
      for (const shade of shades) if (shade.visible) for (let i = 0; i < shade.count; i++) {
        shade.getMatrixAt(i, laid)
        if (laid.determinant() !== 0) patches.push(middle.setFromMatrixPosition(laid).clone())
      }
      let shaded = 0
      for (const root of new Set(animals.map(a => a.root))) {
        if (!root.visible || !root.parent!.visible || root.userData.afloat) continue
        shaded++
        root.getWorldPosition(at)
        expect(patches.some(p => p.distanceTo(at) < .6), `${root.name}, ${tx},${tz} tiles over: its shade under it`).toBe(true)
      }
      expect(shaded, `animals on their feet, ${tx},${tz} tiles over`).toBeGreaterThan(2)
      // An animal out of sight keeps its bones as they were until it is shown again (#1019). Show them all: the
      // ones that were hidden while the herd moved across the edge must come with it.
      for (const { root } of animals) root.visible = true
      scene.updateMatrixWorld()
      let drawn = 0
      for (const { mesh, root } of animals) {
        // One too far off to be drawn waits, hidden, wherever it was last: a band of goats lives a long way from the deer.
        let shown = true
        for (let part: THREE.Object3D | null = root; part; part = part.parent) shown &&= part.visible
        if (!shown) continue
        drawn++
        const where = `${mesh.name}, ${tx},${tz} tiles over`
        root.getWorldPosition(at)
        expect(Math.hypot(at.x - camera.position.x, at.z - camera.position.z), `${where}: stands on the camera's side`).toBeLessThan(data.size / 2)
        // No animal here is three metres long.
        expect(drawnMiddle(mesh).distanceTo(at), `${where}: coat on its body`).toBeLessThan(3)
      }
      expect(drawn, `animals drawn, ${tx},${tz} tiles over`).toBeGreaterThan(3)
    }
  } finally { fauna.dispose() }
})
