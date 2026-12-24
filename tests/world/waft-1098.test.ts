import { describe, expect, it } from 'vitest'
import { SkinnedMesh, Vector3 } from 'three/webgpu'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { createWaftStudy } from '../../src/world/creatures/waft'

describe('the Waft on the stand', () => {
  it('keeps the same body and working hands as detail changes and releases the mantle', () => {
    let expected: number[] | undefined
    for (const detail of ['near', 'phone', 'middle', 'far'] as const) {
      const study = createWaftStudy(51, detail)
      const mesh = study.root.getObjectByName('Waft heart and sleeves') as SkinnedMesh
      const mantle = study.root.getObjectByName('Waft folded mantle') as SkinnedMesh
      try {
        expect(trackedAcrossWater().has(mantle)).toBe(true)
        for (const m of [mesh, mantle]) {
          const a = m.geometry.attributes
          for (let i = 0; i < a.position.count; i++) {
            let sum = 0
            for (let k = 0; k < 4; k++) {
              const index = a.skinIndex.getComponent(i, k)
              if (!m.skeleton.bones[index]) throw Error('Missing joint at ' + i)
              sum += a.skinWeight.getComponent(i, k)
            }
            if (!(Math.abs(sum - 1) < .00001)) throw Error('Detached skin at ' + i)
          }
        }
        const point = new Vector3()
        function read(t: number) {
          study.update(t)
          study.root.updateMatrixWorld(true)
          const joints = mesh.skeleton.bones.flatMap(b => b.matrixWorld.toArray())
          for (const m of [mesh, mantle]) {
            const a = m.geometry.attributes.position
            for (let i = 0; i < a.count; i++) {
              m.applyBoneTransform(i, point.fromBufferAttribute(a, i)).applyMatrix4(m.matrixWorld)
              if (!Number.isFinite(point.lengthSq()) || point.y < 0) throw Error('Broken pose at ' + t)
            }
          }
          return joints
        }
        const tending = read(12)
        if (expected) expect(tending).toEqual(expected)
        expected = tending
        expect(read(23)).not.toEqual(tending)
        expect(read(12)).toEqual(tending)
      } finally { study.dispose() }
      expect(trackedAcrossWater().has(mantle)).toBe(false)
    }
  })
})
