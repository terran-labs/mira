/**
 * The conifer forest no longer sorts every tree in reach on each camera move (issue 865).
 *
 * The bug this catches: a cheaper selection that draws a different picture. A tree given a
 * different instance slot than before shows as a tree jumping to another tree's place under
 * temporal anti-aliasing, and a different detail radius switches sprays on and off.
 *
 * So the old selection (`referenceSort`) and the new one run side by side over the same forest
 * and the same camera path, and every instance buffer, draw count and the detail radius must be
 * identical after every step.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { CONIFER_VARIANTS, ConiferForest, coniferVariants, flatCards, type ConiferView, type PlantedConifer } from '../../src/world/terrain/conifers/coniferForest'

const SIZE = 2048

/** A small deterministic generator, so both forests and the path are the same every run. */
function stream(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function plant(count: number): PlantedConifer[] {
  const r = stream(865)
  const trees: PlantedConifer[] = []
  for (let i = 0; i < count; i++) {
    // Groves, so many trees share a cell and some stand at exactly the same distance.
    const grove = i % 40
    const gx = (stream(grove + 1)() - 0.5) * SIZE, gz = (stream(grove + 99)() - 0.5) * SIZE
    const twin = i % 17 === 0 && i > 0
    trees.push(twin ? { ...trees[i - 1], yaw: r() * 6 } : {
      x: gx + (r() - 0.5) * 260, y: r() * 30, z: gz + (r() - 0.5) * 260,
      yaw: r() * 6, girth: 0.7 + r() * 0.8, height: 0.7 + r() * 0.9, tint: 0.8 + r() * 0.2,
      variant: Math.floor(r() * CONIFER_VARIANTS.length),
    })
  }
  return trees
}

type Inside = {
  hero: THREE.InstancedMesh[]; mid: THREE.InstancedMesh[]; detailNear: number
}
const meshes = (f: ConiferForest) => {
  const p = f as unknown as Inside
  return [...p.hero, ...p.mid]
}

/** Drive both selections along one path; returns the sorting each did in total. */
function drive(view: ConiferView, steps: number) {
  const trees = plant(3000)
  const material = new THREE.MeshStandardNodeMaterial()
  const next = new ConiferForest(trees, SIZE, material, false)
  const old = new ConiferForest(trees, SIZE, material, false)
  old.referenceSort = true
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 4000)
  const frustum = new THREE.Frustum()
  const projection = new THREE.Matrix4()
  const r = stream(7)
  const zero = () => ({ sorts: 0, sorted: 0, written: 0, uploads: 0 })
  const total = { old: zero(), next: zero(), hero: 0, drawn: 0, wrapped: 0 }
  let heading = 0
  camera.position.set(0, 12, 0)
  for (let step = 0; step < steps; step++) {
    // A drive with turns, two jumps across the map and a run across the world seam.
    heading += (r() - 0.5) * 0.25
    if (step === 60 || step === 130) camera.position.set((r() - 0.5) * SIZE, 12, (r() - 0.5) * SIZE)
    // The seam run starts close to the edge of the world and drives straight over it.
    if (step === 150) { camera.position.set(SIZE / 2 - 60, 12, 40); heading = Math.PI / 2 }
    if (step > 150) heading = Math.PI / 2 + (r() - 0.5) * 0.05
    const pace = step > 150 ? 9 : 1.2
    camera.position.x += Math.sin(heading) * pace
    camera.position.z += Math.cos(heading) * pace
    camera.rotation.set(0, heading + Math.PI, 0)
    camera.updateMatrixWorld()
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(projection)
    // Without a frustum every tenth step, as on a camera with no projection yet.
    const cull = step % 10 === 9 ? null : frustum
    old.update(camera, cull, view)
    next.update(camera, cull, view)
    for (const key of ['sorts', 'sorted', 'written', 'uploads'] as const) {
      total.old[key] += old.work[key]
      total.next[key] += next.work[key]
    }
    if (Math.abs(camera.position.x) > SIZE / 2) total.wrapped++

    const a = meshes(old), b = meshes(next)
    expect(b.length).toBe(a.length)
    for (let m = 0; m < a.length; m++) {
      const at = `step ${step}, ${a[m].name}`
      expect(b[m].count, at).toBe(a[m].count)
      expect(b[m].visible, at).toBe(a[m].visible)
      expect(b[m].instanceMatrix.array, at).toEqual(a[m].instanceMatrix.array)
      expect(b[m].instanceColor?.array, at).toEqual(a[m].instanceColor?.array)
    }
    expect((next as unknown as Inside).detailNear, `step ${step}`).toBe((old as unknown as Inside).detailNear)
    expect(next.stats, `step ${step}`).toEqual(old.stats)
    total.hero += next.stats.hero
    total.drawn += next.stats.mid
  }
  old.dispose()
  next.dispose()
  return total
}

describe('conifer selection without the per-frame sort (#865)', () => {
  it.each([
    ['desktop reaches', { heroReach: 90, heroCount: 14, midReach: 420, band: 20, far: 1600 }],
    ['phone reaches', { heroReach: 40, heroCount: 6, midReach: 60, band: 20, far: 1200 }],
    ['no detail trees wanted', { heroReach: 0, heroCount: 0, midReach: 300, band: 20, far: 1600 }],
  ] as [string, ConiferView][])('draws exactly what the full sort drew: %s', (_name, view) => {
    const total = drive(view, 220)
    // The saved work, as counts: fewer trees pass through a sort than before.
    console.log(`#865 ${_name}: before ${total.old.sorts} sorts of ${total.old.sorted} trees, after ${total.next.sorts} sorts of ${total.next.sorted} trees, over 220 updates drawing ${total.drawn} trees, ${total.hero} in full detail`)
    // The comparison is of real forests: trees were drawn, entered in groups, and gained detail.
    expect(total.drawn).toBeGreaterThan(2000)
    expect(total.next.sorts).toBeGreaterThan(0)
    if (view.heroCount > 0) expect(total.hero).toBeGreaterThan(0)
    expect(total.old.sorts).toBe(220)
    expect(total.next.sorted).toBeLessThan(total.old.sorted)
    console.log(`#865 ${_name}: matrices written before ${total.old.written}, after ${total.next.written}; mesh buffers sent before ${total.old.uploads}, after ${total.next.uploads}`)
    // The path really crossed the seam, where kept trees must be rewritten.
    expect(total.wrapped).toBeGreaterThan(10)
    expect(total.next.written).toBeLessThan(total.old.written)
    expect(total.next.uploads).toBeLessThanOrEqual(total.old.uploads)
  })
})

describe('the crown that casts (#1007)', () => {
  // The bug: cards that share vertices would be joined into one great sheet, and the tree would throw a slab of shadow.
  // A redwood, its log and its stump cast the mesh they are drawn in, so nothing is flattened for them.
  const flattened = coniferVariants(false).map((v, i) => ({ ...v, ...CONIFER_VARIANTS[i] })).filter(v => !v.upright && !v.meshOnly)
  it.each(flattened.map(v => [v.form, v.base] as const))('%s keeps its outline with fewer triangles', (_form, crown) => {
    const flat = flatCards(crown), at = crown.getAttribute('position'), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    /** Ground covered from straight above, every triangle counted, and the bounds of what is drawn. */
    const measure = (index: ArrayLike<number>) => {
      const box = new THREE.Box3()
      let area = 0
      for (let i = 0; i < index.length; i += 3) {
        for (const [k, v] of [a, b, c].entries()) box.expandByPoint(v.fromBufferAttribute(at, index[i + k]))
        area += Math.abs(b.sub(a).cross(c.sub(a)).y) / 2
      }
      return { box, area }
    }
    const index = flat.index!.array, was = measure(crown.index!.array), now = measure(index)
    expect(index.length).toBeLessThan(crown.index!.array.length)
    expect(Math.max(...index)).toBeLessThan(at.count)
    expect(was.box.containsBox(now.box)).toBe(true)
    expect(now.area / was.area).toBeGreaterThan(0.75)
    expect(now.area / was.area).toBeLessThan(1.1)
  })
})
