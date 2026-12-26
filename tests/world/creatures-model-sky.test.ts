import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import type { BirdPose } from '../../src/world/creatures/skyFauna/birds/types'
import { raven } from '../../src/world/creatures/skyFauna/birds/raven'
import { redTailedHawk } from '../../src/world/creatures/skyFauna/birds/redTailedHawk'
import { peregrine } from '../../src/world/creatures/skyFauna/birds/peregrine'
import { goldenEagle } from '../../src/world/creatures/skyFauna/birds/goldenEagle'

const soar: BirdPose = {
  spread: 1, flex: 0, tuck: 0, flap: 0, dihedral: 0, tail: 1, tailTwist: 0, tailPitch: 0,
  headYaw: 0, headPitch: 0, legs: 0, grip: 0, level: 1, stride: 0, beak: 0,
}
const perch = { ...soar, spread: 0, tail: 0, legs: 1, grip: 1, level: 0 }
const poses = [
  soar, perch, { ...soar, spread: 0, tail: 0 },
  { ...soar, tuck: 1, tail: 0 }, { ...soar, spread: .25, flex: 1, tuck: 1, tail: 0 },
  { ...soar, flex: 1, headPitch: -.5, headYaw: -1, flap: -1, tailPitch: -.6, tailTwist: -.7 },
  { ...soar, flap: 1, headPitch: .5, headYaw: 1, beak: 1, tailPitch: .6, tailTwist: .7, dihedral: .25 },
  { ...perch, grip: 0, stride: Math.PI / 2, beak: .6 },
  { ...soar, spread: .72, flex: .55, tuck: .11, legs: .53, level: .62, dihedral: .1 },
]

for (const [name, make] of Object.entries({ raven, goldenEagle, peregrine, redTailedHawk })) {
  describe(name, () => {
    it('holds the silhouette, grip and detail budgets through articulated poses', () => {
      const batch = new FaunaBatch()
      const palette = materials(false)
      const top = new T.Group(), root = new T.Group()
      root.name = name
      top.add(root)
      const bird = make({ batch, mobile: false, random: randomStream(373048), palette }, root)
      batch.build(top, palette.fur, palette.polished, true)
      try {
        const meshes = top.children.filter((o): o is T.SkinnedMesh => o instanceof T.SkinnedMesh && o.name.startsWith(name))
        const counts = batch.triangles
        const vertices = meshes.map(m => m.geometry.attributes.position.count)
        console.log(name, 'triangles', counts, 'vertices by draw', vertices)
        expect(bird.perch.y).toBeLessThan(0)
        expect(meshes).toHaveLength(4)
        const bones = meshes[0].skeleton.bones
        // Sixteen parts and the folded wings, one part for both sides.
        expect(bones.length).toBeLessThanOrEqual(17)
        const bound = new Set<number>()
        for (const mesh of meshes) {
          const { position, color, normal, uv, skinIndex, skinWeight } = mesh.geometry.attributes
          for (const attr of [position, color, normal, uv]) expect(attr.array.every(Number.isFinite)).toBe(true)
          expect(mesh.geometry.index!.count).toBeGreaterThan(position.count)
          const n = new T.Vector3()
          for (let i = 0; i < position.count; i++) {
            if (!bones[skinIndex.getX(i)] || skinWeight.getX(i) !== 1) throw Error('Unbound vertex')
            if (n.fromBufferAttribute(normal, i).lengthSq() < .98) throw Error('Missing smooth normal')
            bound.add(skinIndex.getX(i))
          }
        }
        expect(bound.size).toBe(bones.length)
        const v = new T.Vector3()
        for (const pose of poses) {
          bird.pose(pose, 2)
          top.updateMatrixWorld(true)
          for (const tier of [0, 1, 2]) {
            const box = new T.Box3()
            const crown = new T.Box3(), hands = new T.Box3(), trunk = new T.Box3(), shins = new T.Box3(), tail = new T.Box3()
            // A shut wing is its folded form: the open sheets have shrunk into it by then.
            const shut = pose.spread === 0 || pose.tuck === 1
            for (const mesh of meshes.slice(tier ? tier + 1 : 0, tier + 2)) {
              const pos = mesh.geometry.attributes.position
              for (let i = 0; i < pos.count; i++) {
                v.fromBufferAttribute(pos, i)
                mesh.applyBoneTransform(i, v)
                if (!Number.isFinite(v.x + v.y + v.z)) throw Error('Invalid posed vertex')
                box.expandByPoint(v)
                const part = bones[mesh.geometry.attributes.skinIndex.getX(i)].name
                if (part === 'Crown and cheeks') crown.expandByPoint(v)
                if (part === (shut ? 'Folded wings' : 'Primaries')) hands.expandByPoint(v)
                if (part === 'Mantle and breast') trunk.expandByPoint(v)
                if (part === 'Feathered hock') shins.expandByPoint(v)
                if (part === 'Tail feathers') tail.expandByPoint(v)
              }
            }
            const size = box.getSize(v).divideScalar(bird.length)
            if (pose === soar) expect(Math.abs(size.z * bird.length / bird.span - 1)).toBeLessThan(.05)
            if (pose.spread === 0 || pose.tuck === 1) {
              const label = name + ' tier ' + tier + (pose.level === 0 ? ' perched' : ' tucked')
              expect(size.x, label).toBeLessThanOrEqual(1)
              expect(size.z, label).toBeLessThanOrEqual(.45)
              expect(hands.min.x, label).toBeLessThan(trunk.min.x)
              if (pose.level === 0) {
                // The crown rises above the trunk even when the hooked bill points down.
                expect(crown.getCenter(new T.Vector3()).y, label).toBeGreaterThan(trunk.max.y)
                // A hanging wing makes a second tail below the fan.
                expect(hands.min.y, label).toBeGreaterThan(tail.min.y - .02 * bird.length)
                expect(shins.min.y, label).toBeLessThan(trunk.min.y)
                expect(Math.abs(shins.min.y - bird.perch.y), label).toBeLessThan(.04 * bird.length)
              } else {
                expect(size.y, label).toBeLessThanOrEqual(.4)
                expect(hands.max.x, label).toBeGreaterThan(0)
                expect(hands.min.x, label).toBeLessThan(-.35 * bird.length)
              }
            }
          }
        }
        // The wrist used to open a patch of sky between the primaries
        // and secondaries as they folded. Check each side separately.
        const wrists = bones.filter(b => b.name === 'Primaries')
        expect(wrists).toHaveLength(2)
        for (const spread of [.35, .25, .15, .08]) {
          bird.pose({ ...perch, spread, flap: .78 * spread, level: .32 * spread }, 2)
          top.updateMatrixWorld(true)
          for (const mesh of meshes) {
            const { position, skinIndex } = mesh.geometry.attributes
            const bounds = bones.map(() => new T.Box3())
            for (let i = 0; i < position.count; i++) {
              v.fromBufferAttribute(position, i)
              bounds[skinIndex.getX(i)].expandByPoint(mesh.applyBoneTransform(i, v))
            }
            for (const hand of wrists) {
              const elbow = hand.parent!.parent
              const arm = bones.findIndex(b => b.name === 'Secondaries' && b.parent === elbow)
              const tips = bounds[bones.indexOf(hand)]
              if (!tips.isEmpty()) expect(tips.intersectsBox(bounds[arm])).toBe(true)
            }
          }
        }
        for (const [tier, limit] of [6000, 1600, 260].entries()) {
          expect(counts[tier]).toBeGreaterThan(0)
          expect(counts[tier]).toBeLessThanOrEqual(limit)
        }
      } finally {
        batch.dispose()
        palette.dispose()
      }
    })
  })
}
