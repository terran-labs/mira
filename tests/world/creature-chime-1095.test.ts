import { SkinnedMesh, Vector3 } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { createChime } from '../../src/world/creatures/obsidianFauna/chime'

describe('Chime', () => {
  it.each([false, true])('keeps both grips and planted soles through detail changes (mobile %s)', mobile => {
    const c = createChime(mobile)
    const { hands, legs, mouth } = c.bones
    try {
      expect(c.boneCount).toBeLessThanOrEqual(32)
      expect(Math.max(...c.triangles)).toBeLessThanOrEqual(12_000)
      const p = new Vector3()
      // A joint present only in the hierarchy cannot move the skin.
      const active = new Set()
      c.object.traverseVisible(node => {
        if (!(node instanceof SkinnedMesh)) return
        const { skinWeight, skinIndex } = node.geometry.attributes
        for (let i = 0; i < skinWeight.count; i++) for (let k = 0; k < 4; k++) {
          if (skinWeight.getComponent(i,k) > 0) active.add(node.skeleton.bones[skinIndex.getComponent(i,k)])
        }
      })
      expect(active.size).toBe(c.boneCount)
      for (const level of [0,1,2]) {
        for (const pose of ['listen','sing','blow'] as const) {
          expect(c.pose(pose, level), pose).toBeLessThan(.001)
          for (const { toes, foot } of legs) {
            expect(toes.getWorldPosition(p).y).toBeCloseTo(0, 5)
            expect(toes.localToWorld(p.set(.2, 0, 0)).y).toBeCloseTo(0, 5)
            expect(foot.localToWorld(p.set(0, c.bones.heel, 0)).y).toBeGreaterThan(0)
          }
          if (pose === 'blow') for (const { foot, s } of hands) {
            // A hand holding air is visible even from the far bank.
            mouth.worldToLocal(foot.localToWorld(p.set(0, -.117, -s * .062)))
            expect(Math.hypot(p.y, p.z)).toBeLessThan(.001)
            expect(p.x).toBeGreaterThan(0)
            expect(p.x).toBeLessThan(.92)
          }
        }
      }
      c.pose('walk', 0, .05)
      const planted = legs[1].toes.localToWorld(p.set(.2, 0, 0))
      for (let i = 1; i <= 7; i++) {
        expect(c.pose('walk', i % 3, .05 + i * .09)).toBeLessThan(.001)
        expect(legs[1].toes.localToWorld(new Vector3(.2, 0, 0)).distanceTo(planted)).toBeLessThan(.001)
      }
    } finally { c.dispose() }
  })
})
