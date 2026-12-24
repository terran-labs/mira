import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { bigfootSpecies, createBigfoot } from '../../src/world/creatures/bigfoot'

describe('Alpine tree line', () => {
  it('keeps walking through the glance and lands on the same pose when scrubbed', () => {
    for (const study of [0, 1, 2] as const) {
      const model = createBigfoot({ study })
      try {
        const species = bigfootSpecies(study)
        const head = model.root.getObjectByName('Skull')!
        const facing = () => new THREE.Vector3(1, 0, 0).transformDirection(head.matrixWorld)
        const pose = (t: number) => {
          model.update(t)
          model.object.updateMatrixWorld(true)
          return facing()
        }
        const before = pose(6.5), z = model.root.position.z
        const turned = pose(8.5)
        expect(model.root.position.z - z).toBeCloseTo(2 * species.walk.speed)
        expect(before.dot(turned)).toBeLessThan(.7)
        pose(.3)
        expect(pose(8.5).distanceTo(turned)).toBeLessThan(1e-5)
        expect(species.fast.speed).toBe(species.walk.speed)
      } finally { model.dispose() }
    }
  })

  it('shows the same walker at all distances within the family budget', () => {
    for (const mobile of [false, true]) {
      const model = createBigfoot({ mobile })
      try {
        for (const level of [0, 1, 2] as const) {
          model.setLevel(level)
          const shown = model.object.children.filter(m => m instanceof THREE.SkinnedMesh && m.visible)
          expect(shown.length).toBeGreaterThan(0)
          expect(model.triangles[level]).toBeLessThanOrEqual([mobile ? 9000 : 24000, 3000, 1300][level])
        }
      } finally { model.dispose() }
    }
  })
})
