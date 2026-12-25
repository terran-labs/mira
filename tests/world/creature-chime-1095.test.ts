import { Matrix4, SkinnedMesh, Vector3 } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { createChime } from '../../src/world/creatures/obsidianFauna/chime'

describe('Chime', () => {
  it.each([false, true])('keeps both grips and planted soles through detail changes (mobile %s)', mobile => {
    const c = createChime(mobile)
    const { hands, legs, mouth } = c.bones
    try {
      expect(c.boneCount).toBeLessThanOrEqual(32)
      expect(Math.max(...c.triangles)).toBeLessThanOrEqual(12_000)
      const p = new Vector3()
      // Compare the actual skin at the tips. A complete skeleton can still
      // leave a foot, a hand or the end of the crest behind in a coarser mesh.
      const { tailTip, crest, head } = c.bones
      const tips = [
        tailTip.localToWorld(new Vector3(-.38,-.117,0)),
        crest.localToWorld(new Vector3(-.939,.224,0)),
        head.localToWorld(new Vector3(.439,-.06,0)),
        ...legs.map(l => l.toes.localToWorld(new Vector3(.289,.021,0))),
        ...hands.map(a => a.fingers.localToWorld(new Vector3(0,-.13,-a.s*.043))),
      ]
      for (const level of [0,1,2]) {
        c.pose('listen',level)
        const active = new Set(), gap = tips.map(() => Infinity)
        c.object.traverseVisible(node => {
          if (!(node instanceof SkinnedMesh)) return
          const at = skinPlacer(node, new Matrix4())
          const { skinWeight, skinIndex } = node.geometry.attributes
          for (let i = 0; i < skinWeight.count; i++) {
            for (let k = 0; k < 4; k++) {
              if (skinWeight.getComponent(i,k) > 0) active.add(node.skeleton.bones[skinIndex.getComponent(i,k)])
            }
            at(i,p)
            tips.forEach((tip,j) => { gap[j] = Math.min(gap[j], p.distanceTo(tip)) })
          }
        })
        expect(active.size).toBe(c.boneCount)
        // The bell has a hollow bore. Its wall sits further from the axis.
        expect(gap[1]).toBeLessThan(.083)
        expect(Math.max(...gap.filter((_,j) => j !== 1))).toBeLessThan(.04)
        for (const pose of ['listen','sing','blow'] as const) {
          expect(c.pose(pose, level), pose).toBeLessThan(.001)
          for (const { toes, foot } of legs) {
            expect(toes.getWorldPosition(p).y).toBeCloseTo(0, 5)
            expect(toes.localToWorld(p.set(.2, 0, 0)).y).toBeCloseTo(0, 5)
            expect(foot.localToWorld(p.set(0, c.bones.heel, 0)).y).toBeGreaterThan(0)
          }
        }
      }
      const feet = legs.map(l => l.toes.localToWorld(new Vector3(.21,0,0)))
      for (let i = 0; i <= 48; i++) {
        expect(c.pose('listen', i%3, i/10)).toBeLessThan(.001)
        legs.forEach((l,j) => expect(l.toes.localToWorld(p.set(.21,0,0)).distanceTo(feet[j])).toBeLessThan(.001))
      }
      // Follow the real lathe from its first touch on the melt through
      // inflation. Neither hand may leave the cold length of the pipe.
      let firstRadius = 0
      for (let i = 0; i <= 44; i++) {
        expect(c.pose('blow',i%3,i/10), 'holding the pipe').toBeLessThan(.001)
        const end = c.bulb.localToWorld(p.set(0,1.183,0))
        if (i === 0) {
          firstRadius = c.bulb.scale.x
          expect(end.y).toBeLessThanOrEqual(0)
        }
        if (i === 44) {
          expect(end.y).toBeGreaterThan(0)
          expect(c.bulb.scale.x).toBeGreaterThan(firstRadius)
        }
        for (const { foot, s } of hands) {
          mouth.worldToLocal(foot.localToWorld(p.set(0, -.117, -s*.062)))
          expect(Math.hypot(p.y,p.z)).toBeLessThan(.001)
          expect(p.x).toBeGreaterThan(0)
          expect(p.x).toBeLessThan(.92)
        }
      }
      // The glow must not jump from the breast to the bell at a level change.
      // The instrument, unlike the pipe, sounds with a closed jaw.
      const onset = [Infinity,Infinity,Infinity]
      for (let i = 0; i <= 45; i++) {
        expect(c.pose('sing',i%3,i/10)).toBeLessThan(.001)
        expect(c.bones.jaw.rotation.z).toBeCloseTo(0)
        for (let k = 0; k < 3; k++) {
          if (c.response.getComponent(k) > 0) onset[k] = Math.min(onset[k],i)
        }
      }
      expect(onset[0]).toBeLessThan(onset[1])
      expect(onset[1]).toBeLessThan(onset[2])
      expect(Number.isFinite(onset[2])).toBe(true)
      expect(c.response.length()).toBeCloseTo(0)
      // Both feet cross a ridge and a cross slope. Follow two separated
      // points on each support foot so a pivot about a planted toe fails too.
      const glass = (x: number, z: number) => .08*Math.sin(3*x+.4)+.12*x-.21*z
      const stance = legs.map(() => [new Vector3(), new Vector3()])
      for (let i = 0; i <= 96; i++) {
        const cycle = i / 48
        expect(c.pose('walk', i%3, cycle*c.bones.f.beat, glass)).toBeLessThan(.001)
        legs.forEach(({ s, toes },j) => {
          const phase = (i + (s > 0 ? 0 : 24)) % 48
          if (phase === 37) {
            toes.getWorldPosition(p)
            expect(p.y).toBeGreaterThan(glass(p.x,p.z))
          }
          if (phase > 24) return
          for (let k = 0; k < 2; k++) {
            toes.localToWorld(p.set(k ? .266 : -.11,0,0))
            expect(p.y).toBeGreaterThanOrEqual(glass(p.x,p.z)-.001)
            if (!phase || !i) stance[j][k].copy(p)
            else expect(p.distanceTo(stance[j][k])).toBeLessThan(.001)
          }
        })
      }
    } finally { c.dispose() }
  })
})
