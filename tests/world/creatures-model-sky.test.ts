import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import type { BirdPose } from '../../src/world/creatures/skyFauna/birds/types'
import { raven } from '../../src/world/creatures/skyFauna/birds/raven'
import { redTailedHawk } from '../../src/world/creatures/skyFauna/birds/redTailedHawk'
import { peregrine } from '../../src/world/creatures/skyFauna/birds/peregrine'
import { goldenEagle } from '../../src/world/creatures/skyFauna/birds/goldenEagle'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { slotsOf } from './skinSlots'

function checkFold(mesh: T.SkinnedMesh, span: number) {
  const { position, normal, skinIndex, skinWeight } = mesh.geometry.attributes
  const { bones, boneInverses } = mesh.skeleton
  const wing = bones.map(b => ['Scapulars', 'Secondaries', 'Primaries', 'Finger fan'].includes(b.name))
  const points = Array.from({ length: position.count }, (_, i) => new T.Vector3().fromBufferAttribute(position, i))
  // In the armpit the breast can have the larger share.
  const onWing = points.map((_, i) => [0,1,2,3].some(k =>
    skinWeight.getComponent(i,k) > 0 && wing[skinIndex.getComponent(i,k)]))
  const normals = points.map(() => new T.Vector3())
  const ids = new Map<string, number>(), seams: number[][] = []
  const id = points.map((p, i) => {
    const key = p.toArray().map(x => Math.round(x * 1e6)).join(',')
    const prior = ids.get(key)
    if (prior === undefined) { ids.set(key, i); return i }
    seams.push([prior, i])
    return prior
  })
  const faces: number[][] = [], edges = new Set<number>()
  const shoulders = new Set<number>(), bends = new Set<number>()
  const index = mesh.geometry.index!.array
  for (let i = 0; i < index.length; i += 3) {
    const tri = [index[i], index[i+1], index[i+2]]
    if (!tri.some(i => onWing[i])) continue
    faces.push(tri)
    for (let k = 0; k < 3; k++) {
      const a = tri[k], b = tri[(k+1)%3]
      if (onWing[a] && skinWeight.getY(a) > 0) bends.add(Math.sign(points[a].z))
      if (onWing[a] && !onWing[b]) shoulders.add(Math.sign(points[a].z))
      if (!onWing[a] && !onWing[b]) continue
      // A closed skin uses each edge exactly once in each direction.
      const edge = id[a] * points.length + id[b]
      if (edges.has(edge)) throw Error(mesh.name + ' repeated wing edge ' + [a,b])
      edges.add(edge)
    }
  }
  expect(bends.size, mesh.name + ' bends both wings').toBe(2)
  expect(shoulders.size, mesh.name + ' joins both wings to the trunk').toBe(2)
  for (const edge of edges) {
    const a = Math.floor(edge / points.length), b = edge % points.length
    if (!edges.has(b * points.length + a)) throw Error(mesh.name + ' open wing edge ' + [a,b])
  }

  const v = new T.Vector3(), face = new T.Vector3()
  const transforms = bones.map(() => new T.Matrix3())
  return (phase: string) => {
    const placed = skinPlacer(mesh, new T.Matrix4())
    bones.forEach((b,i) => transforms[i].setFromMatrix4(new T.Matrix4().multiplyMatrices(b.matrixWorld, boneInverses[i])))
    for (let i = 0; i < points.length; i++) {
      placed(i, points[i])
      normals[i].set(0,0,0)
      for (let j = 0; j < 4; j++) {
        const w = skinWeight.getComponent(i,j)
        if (w) normals[i].addScaledVector(v.fromBufferAttribute(normal,i).applyMatrix3(transforms[skinIndex.getComponent(i,j)]), w)
      }
    }
    for (const [i,j] of seams) {
      if (points[i].distanceTo(points[j]) > 1e-5) throw Error(mesh.name + ' split seam at ' + phase)
    }
    // A face large enough to cover a pixel at a 300 px wingspan must
    // never face away from the entire patch it grows on.
    for (const [a,b,c] of faces) {
      face.subVectors(points[b],points[a]).cross(v.subVectors(points[c],points[a]))
      if (face.length() > 2*(span/300)**2 && face.dot(normals[a]) < 0 && face.dot(normals[b]) < 0 && face.dot(normals[c]) < 0) {
        throw Error(mesh.name + ' reversed wing at ' + phase + ', vertices ' + [a,b,c])
      }
    }
  }
}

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
        const bends = make === goldenEagle
        expect(meshes).toHaveLength(bends ? 3 : 4)
        const bones = meshes[0].skeleton.bones
        expect(bones.length).toBeLessThanOrEqual(bends ? 24 : 17)
        const bound = new Set<number>()
        for (const mesh of meshes) {
          const { position, color, normal, uv } = mesh.geometry.attributes
          for (const attr of [position, color, normal, uv]) expect(attr.array.every(Number.isFinite)).toBe(true)
          expect(mesh.geometry.index!.count).toBeGreaterThan(position.count)
          const n = new T.Vector3()
          for (let i = 0; i < position.count; i++) {
            if (n.fromBufferAttribute(normal, i).lengthSq() < .98) throw Error('Missing smooth normal')
            for (const k of slotsOf(mesh, i, bends)) bound.add(k)
          }
        }
        expect(bound.size).toBe(bones.length)
        // A caller without a direction cue keeps the same pose as a held wing.
        const held = { ...soar, flap: .7, flex: .15 }
        bird.pose(held, 2)
        top.updateMatrixWorld(true)
        const still = bones.map(b => b.matrixWorld.clone())
        bird.pose({ ...held, strokeSpeed: 0 }, 2)
        top.updateMatrixWorld(true)
        expect(bones.every((b,i) => b.matrixWorld.equals(still[i]))).toBe(true)
        if (bends) {
          const folds = meshes.map(mesh => checkFold(mesh, bird.span))
          // The shoulder rolls through most of its turn just as the feet
          // settle. Sample that last turn with both flat and raised wings.
          for (const dihedral of [0, .1]) for (let step = 0; step <= 80; step++) {
            const f = step/80
            bird.pose({ ...soar, dihedral, spread: 1-f, level: 1-f, legs: f, grip: f, tail: 1-f }, 2)
            top.updateMatrixWorld(true)
            for (const check of folds) check('fold ' + f)
          }
          // A clear fold can still pinch under the breast at the bottom
          // of the power stroke. Exercise both directions at full effort.
          for (let step = 0; step < 80; step++) {
            const phase = 2 * Math.PI * step/80
            bird.pose({ ...soar, flex: .15, flap: Math.sin(phase), strokeSpeed: Math.cos(phase) }, 2)
            top.updateMatrixWorld(true)
            for (const check of folds) check('stroke ' + step/80)
          }
        }
        const v = new T.Vector3()
        for (const pose of poses) {
          bird.pose(pose, 2)
          top.updateMatrixWorld(true)
          for (const tier of [0, 1, 2]) {
            const box = new T.Box3()
            const crown = new T.Box3(), hands = new T.Box3(), trunk = new T.Box3(), shins = new T.Box3(), tail = new T.Box3()
            const shut = pose.spread === 0 || pose.tuck === 1
            for (const mesh of bends ? [meshes[tier]] : meshes.slice(tier ? tier + 1 : 0, tier + 2)) {
              const pos = mesh.geometry.attributes.position
              for (let i = 0; i < pos.count; i++) {
                v.fromBufferAttribute(pos, i)
                mesh.applyBoneTransform(i, v)
                if (!Number.isFinite(v.x + v.y + v.z)) throw Error('Invalid posed vertex')
                box.expandByPoint(v)
                const part = bones[mesh.geometry.attributes.skinIndex.getX(i)].name
                if (part === 'Crown and cheeks') crown.expandByPoint(v)
                const hand = bends ? (part === 'Primaries' || part === 'Finger fan' ||
                  (shut && (part === 'Scapulars' || part === 'Secondaries'))) : part === (shut ? 'Folded wings' : 'Primaries')
                if (hand) hands.expandByPoint(v)
                if (part === 'Mantle and breast') trunk.expandByPoint(v)
                if (part === 'Feathered hock') shins.expandByPoint(v)
                if (part === (bends ? 'Tail fan' : 'Tail feathers')) tail.expandByPoint(v)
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
        if (!bends) {
          // A patch of sky used to open at the wrist as the wing folded.
          // Check both joints on each side. The raven also split at the elbow.
          const joints = bones.flatMap((b, i) => {
            if (b.name !== 'Primaries' && b.name !== 'Secondaries') return []
            return [[i, bones.findIndex(inner => inner.parent === b.parent!.parent)]]
          })
          expect(joints).toHaveLength(4)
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
              for (const [outer, inner] of joints) {
                if (!bounds[outer].isEmpty()) expect(bounds[outer].intersectsBox(bounds[inner])).toBe(true)
              }
            }
          }
        }
        for (const [tier, limit] of (bends ? [5958, 1582, 250] : [6000, 1600, 260]).entries()) {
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
