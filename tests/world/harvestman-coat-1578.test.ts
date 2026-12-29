import { expect, it } from 'vitest'
import { Box3, Vector3 } from 'three/webgpu'
import { lantern } from '../../src/dev/theLab/harvestman/lantern'

it('keeps one moving skin on the same feet, in the same pose, at each detail level', () => {
  const model = lantern()
  const [pose, level] = model.choices()
  const v = new Vector3(), foot = new Vector3()
  const cast = model.study.limbs.flatMap(l => [l.upper, l.lower, l.foot])
  const records: number[][] = []
  const sizes: number[][] = []
  let miss = 0
  try {
    for (const {value} of level.options) {
      level.set(value)
      const mesh = model.skin
      const { geometry, skeleton } = mesh
      expect(skeleton.bones.length).toBeLessThanOrEqual(32)
      expect(skeleton.bones.length).toBe(cast.length + 1)
      expect(cast.every((bone,i) => bone === skeleton.bones[i + 1])).toBe(true)
      const idx = geometry.getAttribute('skinIndex'), w = geometry.getAttribute('skinWeight')
      const tips = cast.filter(b => model.study.limbs.some(l => l.foot === b)).map(b => skeleton.bones.indexOf(b))
      const contact = new Map<number, number>()
      let bad = 0
      for (let j = 0; j < idx.count; j++) {
        if (idx.getX(j) >= skeleton.bones.length || idx.getY(j) >= skeleton.bones.length ||
            Math.abs(w.getX(j) + w.getY(j) - 1) > 1e-6) bad++
        if (tips.includes(idx.getX(j))) contact.set(idx.getX(j), j)
      }
      expect(bad).toBe(0)
      expect(contact.size).toBe(model.study.limbs.length)
      const frames: number[] = []
      for (const [action, times] of [['standing',[0]], ['face',[0]], ['crossing',[0,5.88,8.57,9.9,12.58,model.end]]] as const) {
        pose.set(action)
        for (const t of times) {
          model.at(t)
          model.object.updateMatrixWorld(true)
          const box = new Box3()
          for (let j = 0; j < idx.count; j++) box.expandByPoint(mesh.getVertexPosition(j, v).applyMatrix4(mesh.matrixWorld))
          expect(box.getSize(v).toArray().every(n => Number.isFinite(n) && n > 0)).toBe(true)
          for (const [bone,j] of contact) {
            mesh.getVertexPosition(j, v).applyMatrix4(mesh.matrixWorld)
            foot.setFromMatrixPosition(skeleton.bones[bone].matrixWorld)
            miss = Math.max(miss, v.distanceTo(foot))
          }
          if (action === 'standing') sizes.push(box.getSize(v).toArray())
          for (const b of skeleton.bones) frames.push(...b.matrixWorld.elements)
        }
      }
      records.push(frames)
      console.log('COAT', JSON.stringify({value, bones:skeleton.bones.length, triangles:geometry.index!.count/3,
        vertices:idx.count, extent:sizes.at(-1), miss}))
    }
    expect(records[1]).toEqual(records[0])
    expect(records[2]).toEqual(records[0])
    for (const size of sizes.slice(1)) expect(size.every((n,i) => Math.abs(n - sizes[0][i]) < .01)).toBe(true)
    expect(miss).toBeLessThan(1e-5)
  } finally {
    model.dispose()
  }
})
