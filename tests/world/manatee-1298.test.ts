import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { drain } from '../../src/core/sliced'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { FAMILY_BONES, lengths, manateeBody, manateeSkeleton } from '../../src/world/creatures/mireFauna/manateeBody'

function rig(mobile: boolean) {
  const top = new T.Group(), far = new T.Group(), batch = new FaunaBatch()
  const animals = lengths.map((_, i) => manateeSkeleton(i))
  const material = new T.MeshStandardMaterial()
  top.add(far, ...animals.map(m => m.root))
  batch.standIn(top, material, material, false, FAMILY_BONES)
  for (const m of animals) drain(manateeBody(batch, far, m, mobile))
  batch.build(top, material, material, false)
  const meshes = top.children.filter((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh)
  function show(level: number) {
    far.userData.level = 2
    far.visible = level === 2
    for (const m of animals) m.root.userData.level = level
    batch.sync()
    top.updateMatrixWorld(true)
    return meshes.filter(m => m.visible)
  }
  return { animals, batch, show, dispose() { batch.dispose(); material.dispose() } }
}

it.each([true, false])('keeps four distinct bodies, paddle tips and flippers when changing detail, phone %s', mobile => {
  const family = rig(mobile)
  try {
    const p = new T.Vector3()
    family.animals.forEach(({root}, i) => { root.position.z = i * 5 })
    for (const level of [0, 1, 2]) {
      const boxes = lengths.map(() => new T.Box3())
      const visible = family.show(level)
      expect(visible.length).toBe(level === 2 ? 1 : 4)
      for (const mesh of visible) {
        expect(mesh.skeleton.bones.length).toBeLessThanOrEqual(32)
        const at = skinPlacer(mesh, new T.Matrix4())
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          at(i, p)
          boxes[Math.round(p.z / 5)].expandByPoint(p)
        }
      }
      boxes.forEach((box, i) => {
        const size = box.getSize(p)
        expect(Math.abs(size.x - lengths[i])).toBeLessThan(.08)
        expect(size.z / lengths[i]).toBeGreaterThan(.335)
        expect(size.y / lengths[i]).toBeGreaterThan(.29)
      })
    }
    console.info('Mire family', { mobile, triangles: family.batch.triangles, bones: FAMILY_BONES })
  } finally { family.dispose() }
})
