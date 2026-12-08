// Every plant layer drawn in one call (src/world/terrain/groundcover.ts MergedCover). Bugs it
// catches: a plant planted but missing from the merged draw, or drawn with another plant's data
// or another shape's vertex; a hidden layer still drawn; a batch's own mesh left in the scene,
// drawing twice; the merge changing what is planted.
import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { GroundCover, MergedCover } from '../../src/world/terrain/groundcover'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'

interface BatchView { shown: boolean; drawn: number; originArr: Float32Array; paramArr: Float32Array; tintArr: Float32Array; groundArr: Float32Array; mesh: THREE.Mesh }
interface LayerView { kind: string; allBatches: BatchView[]; visible: boolean }
interface MergedView { verts: Int32Array; plantAt: Int32Array; shapeAt: Int32Array }

const settings = defaultTerrainSettings()
settings.look = 1
const data = generateTerrain(7, settings)
const sampler = new HeightSampler(data)
const pad = data.layout.spawns[0]

function coverAt(merge: boolean) {
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(pad.x - pad.dirZ * 45, 0, pad.z + pad.dirX * 45)
  const scene = new THREE.Scene()
  const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, merge)
  cover.setLevel(2)
  cover.sliceMs = Infinity
  cover.update()
  const layers = (cover as unknown as { layers: LayerView[] }).layers.filter((l) => l.kind !== 'motes')
  return { cover, scene, layers, batches: layers.flatMap((l) => l.allBatches) }
}

/** Every plant a cover draws, as sorted text. */
function plantsOf(batches: BatchView[]): string[] {
  const out: string[] = []
  for (const b of batches) if (b.shown) for (let k = 0; k < b.drawn; k++) out.push(`${b.originArr[k * 3].toFixed(3)} ${b.originArr[k * 3 + 2].toFixed(3)} ${b.paramArr[k * 4 + 1].toFixed(4)}`)
  return out.sort()
}

describe('merged ground cover draw', () => {
  it('plants exactly what the per-shape draws plant, and draws it in one mesh', () => {
    const plain = coverAt(false), merged = coverAt(true)
    try {
      expect(plain.cover.mergedDraw).toBeNull()
      const m = merged.cover.mergedDraw!
      expect(m).toBeInstanceOf(MergedCover)
      expect(plantsOf(merged.batches)).toEqual(plantsOf(plain.batches))
      expect(plantsOf(merged.batches).length).toBeGreaterThan(500)
      // One mesh draws the plants; no batch's own mesh is in the scene.
      const group = merged.scene.getObjectByName('groundcover')!
      expect(group.children.filter((c) => c.name !== 'fireflies')).toEqual([m.mesh])
      for (const b of merged.batches) expect(b.mesh.parent).toBeNull()
      expect(m.mesh.visible).toBe(true)
    } finally { plain.cover.dispose(); merged.cover.dispose() }
  })

  it('holds every batch plant for plant and finds each vertex its plant and shape vertex', () => {
    const { cover, batches } = coverAt(true)
    try {
      const m = cover.mergedDraw!, v = m as unknown as MergedView
      let first = 0
      batches.forEach((b, i) => {
        const n = b.shown ? b.drawn : 0, P = m.plantsOf(i)
        expect(P.length).toBe(n * 16)
        for (let k = 0; k < n; k++) {
          const o = k * 16
          expect([P[o], P[o + 1], P[o + 2]]).toEqual(Array.from(b.originArr.subarray(k * 3, k * 3 + 3)))
          expect(Array.from(P.subarray(o + 4, o + 8))).toEqual(Array.from(b.paramArr.subarray(k * 4, k * 4 + 4)))
          expect(Array.from(P.subarray(o + 8, o + 11))).toEqual(Array.from(b.tintArr.subarray(k * 3, k * 3 + 3)))
          expect(Array.from(P.subarray(o + 12, o + 16))).toEqual(Array.from(b.groundArr.subarray(k * 4, k * 4 + 4)))
        }
        const verts = v.verts[i]
        for (let k = 0; k < n; k++) for (const j of [0, verts >> 1, verts - 1]) {
          expect(m.locate(first + k * verts + j)).toEqual({ row: i, plant: v.plantAt[i] + k, vertex: v.shapeAt[i] + j })
        }
        first += n * verts
      })
      expect(m.drawnVertices).toBe(first)
    } finally { cover.dispose() }
  })

  it('leaves a hidden layer out of the draw, and draws it again when shown', () => {
    const { cover, layers, batches } = coverAt(true)
    try {
      const m = cover.mergedDraw!, before = m.drawnVertices
      const hidden = layers.find((l) => l.allBatches.some((b) => b.drawn > 0))!
      const rows = new Set(hidden.allBatches.map((b) => batches.indexOf(b)))
      hidden.visible = false
      cover.update()
      expect(m.drawnVertices).toBeLessThan(before)
      for (let v = 0; v < m.drawnVertices; v += 97) expect(rows.has(m.locate(v).row)).toBe(false)
      hidden.visible = true
      cover.update()
      expect(m.drawnVertices).toBe(before)
    } finally { cover.dispose() }
  })
})
