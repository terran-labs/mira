import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import type { BirdPose } from '../../src/world/creatures/skyFauna/birds/types'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { blueFootedBooby } from '../../src/world/creatures/tropicBirds/blueFootedBooby'
import { displayLength } from '../../src/world/creatures/tropicBirds/boobyFeet'
import { whiteTern } from '../../src/world/creatures/tropicBirds/whiteTern'
import { slotsOf } from './skinSlots'

const soar: BirdPose = {
  spread: 1, flex: 0, tuck: 0, flap: 0, dihedral: 0, tail: 1, tailTwist: 0, tailPitch: 0,
  headYaw: 0, headPitch: 0, legs: 0, grip: 0, level: 1, stride: 0, beak: 0,
}
/** Match the two copies of each texture seam and shoulder rim in the
 * bind pose. A rim must stay welded when the wrist comes all the way in. */
function checkFold(mesh: T.SkinnedMesh, span: number) {
  const { position, normal, skinIndex, skinWeight } = mesh.geometry.attributes
  const { bones, boneInverses } = mesh.skeleton
  const wing = bones.map(b => ['Scapulars', 'Secondaries', 'Primaries'].includes(b.name))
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
  return (fold: number) => {
    const placed = skinPlacer(mesh, new T.Matrix4())
    bones.forEach((b,i) => transforms[i].setFromMatrix4(new T.Matrix4().multiplyMatrices(b.matrixWorld, boneInverses[i])))
    for (let i = 0; i < points.length; i++) {
      placed(i, points[i])
      const { x, y, z } = points[i]
      if (!Number.isFinite(x+y+z)) throw Error(mesh.name + ' invalid point at fold ' + fold)
      normals[i].set(0,0,0)
      for (let j = 0; j < 4; j++) {
        const w = skinWeight.getComponent(i,j)
        if (w) normals[i].addScaledVector(v.fromBufferAttribute(normal,i).applyMatrix3(transforms[skinIndex.getComponent(i,j)]), w)
      }
    }
    for (const [i,j] of seams) {
      if (points[i].distanceTo(points[j]) > 1e-5) throw Error(mesh.name + ' split seam at fold ' + fold)
    }
    // A face large enough to cover a pixel at a 300 px wingspan must
    // never face away from the entire patch it grows on.
    for (const [a,b,c] of faces) {
      face.subVectors(points[b],points[a]).cross(v.subVectors(points[c],points[a]))
      if (face.length() > 2*(span/300)**2 && face.dot(normals[a]) < 0 && face.dot(normals[b]) < 0 && face.dot(normals[c]) < 0) {
        throw Error(mesh.name + ' reversed wing at fold ' + fold + ', vertices ' + [a,b,c])
      }
    }
  }
}

// Near, middle, far. Only the close view pays for individually moving
// toes, the layered iris and the full rows of overlapping feathers.
const tropicBudgets = {
  booby: { desktop: [9900, 1600, 320], phone: [4500, 1400, 320] },
  tern: { desktop: [7300, 1300, 260], phone: [3500, 1100, 260] },
}

for (const name of ['booby', 'tern'] as const) for (const profile of ['desktop', 'phone'] as const) {
  it(name + ' keeps both shoulders closed and stays within the ' + profile + ' budget', () => {
    const mobile = profile === 'phone', palette = materials(mobile), batch = new FaunaBatch()
    const top = new T.Group(), root = new T.Group()
    root.name = name
    top.add(root)
    const ctx = { mobile, palette, batch, random: randomStream(373048) }
    const bird = name === 'booby' ? blueFootedBooby(ctx, root) : whiteTern(ctx, root)
    batch.build(top, palette.fur, palette.polished, false)
    try {
      const meshes = top.children.filter((o): o is T.SkinnedMesh => o instanceof T.SkinnedMesh && o.name.startsWith(name + ','))
      const coats = meshes.filter(m => m.material === palette.fur)
      expect(coats).toHaveLength(3)
      const bones = coats[0].skeleton.bones
      for (const [tier, budget] of tropicBudgets[name][profile].entries()) {
        expect(batch.triangles[tier]).toBeLessThanOrEqual(budget)
      }
      for (const mesh of meshes) {
        const { position, normal, color } = mesh.geometry.attributes
        for (const attr of [position, normal, color]) expect(attr.array.every(Number.isFinite)).toBe(true)
        for (let i = 0; i < position.count; i++) slotsOf(mesh, i, true)
      }
      const folds = coats.map(mesh => checkFold(mesh, bird.span))
      const check = (f: number) => {
        top.updateMatrixWorld(true)
        for (const fold of folds) fold(f)
      }
      if ('strideLength' in bird) {
        const feet = bones.filter(b => b.name === 'Heel')
        expect(feet).toHaveLength(2)
        bird.pose({}, 0)
        const feetAtRest = feet.map(b => b.getWorldPosition(new T.Vector3()))
        const point = new T.Vector3()
        // The free foot can lift, but the other foot cannot slide with the body.
        for (let i = 0; i <= 90; i++) {
          const f = i/90, display = displayLength*f
          bird.pose({ display }, display)
          check(f)
          const travel = feet.map((b,j) => b.getWorldPosition(point).distanceTo(feetAtRest[j]))
          expect(Math.min(...travel)).toBeLessThan(.001)
        }
      } else {
        for (let i = 0; i <= 80; i++) {
          const f = i/80
          bird.pose({ ...soar, spread: 1-f, level: 1-f, legs: f, grip: f, tail: 1-f }, 2)
          check(f)
          bird.pose({ ...soar, tuck: f }, 2)
          check(f)
        }
        // A full tuck must override a request to spread, right out to the fork.
        const tucked = bones.map(b => b.matrixWorld.clone())
        bird.pose({ ...soar, spread: 0, tail: 0 }, 2)
        top.updateMatrixWorld(true)
        for (const [i,b] of bones.entries()) expect(b.matrixWorld.equals(tucked[i]), b.name).toBe(true)
      }
    } finally {
      batch.dispose()
      palette.dispose()
    }
  })
}
