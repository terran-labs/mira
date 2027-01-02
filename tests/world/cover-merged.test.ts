// Every plant layer drawn in one call (src/world/terrain/groundcover.ts MergedCover). Bugs it
// catches: a plant planted but missing from the merged draw, or drawn with another plant's data
// or another shape's vertex; a hidden layer still drawn; a batch's own mesh left in the scene,
// drawing twice; the merge changing what is planted.
import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { KEPT_SWEEP_FRAMES, RETIRE_FRAMES, type RetireRenderer, clearRetired, freeRetired, retiredCounts } from '../../src/core/retire'
import { COVER_LEVELS, GroundCover, MergedCover } from '../../src/world/terrain/groundcover'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { meadow } from './meadow'
import { terrainBenchGround } from '../../shared/previewParams'

interface BatchView { shown: boolean; drawn: number; room: number; originArr: Float32Array; paramArr: Float32Array; tintArr: Float32Array; groundArr: Float32Array; fadeArr: Float32Array; mesh: THREE.Mesh }
interface LayerView { kind: string; allBatches: BatchView[]; visible: boolean }
interface MergedView { verts: Int32Array; plantAt: Int32Array; shapeAt: Int32Array }

const settings = defaultTerrainSettings()
settings.look = 1
const data = generateTerrain(7, settings)
const sampler = new HeightSampler(data)
const start = meadow(sampler)

function coverAt(merge: boolean) {
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(start.x, 0, start.z)
  const scene = new THREE.Scene()
  const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, merge)
  cover.setLevel(2)
  cover.sliceMs = Infinity
  cover.update()
  const layers = (cover as unknown as { layers: LayerView[] }).layers.filter((l) => l.kind !== 'motes')
  return { cover, scene, camera, layers, batches: layers.flatMap((l) => l.allBatches) }
}

/** Every plant a cover draws, as sorted text. */
function plantsOf(batches: BatchView[]): string[] {
  const out: string[] = []
  for (const b of batches) if (b.shown) for (let k = 0; k < b.drawn; k++) out.push(`${b.originArr[k * 3].toFixed(3)} ${b.originArr[k * 3 + 2].toFixed(3)} ${b.paramArr[k * 4 + 1].toFixed(4)}`)
  return out.sort()
}

describe('merged ground cover draw', () => {
  it('pairs the two shapes at the same root and starts only late cells on a new clock', () => {
    const { cover, camera, batches } = coverAt(true)
    const cells = () => {
      const byRoot = new Map<string, { born: number; split: number }[]>()
      for (const b of batches) for (let i = 0; i < b.drawn; i++) {
        const key = b.originArr.subarray(i * 3, i * 3 + 3).join(',')
        const row = byRoot.get(key) ?? []
        row.push({ born: Math.abs(b.fadeArr[i * 2]), split: b.fadeArr[i * 2 + 1] })
        byRoot.set(key, row)
      }
      return byRoot
    }
    try {
      const initial = cells()
      const pairs = [...initial.values()].filter(row => row.some(x => x.split !== 0))
      expect(pairs.length).toBeGreaterThan(0)
      for (const row of pairs) {
        expect(row).toHaveLength(2)
        expect(row[0].split).toBe(-row[1].split)
        expect(row[0].born).toBe(row[1].born)
      }
      cover.sliceMs = 0
      cover.setBudget(COVER_LEVELS[2])
      cover.update()
      expect(cells().size).toBeGreaterThan(0)
      cover.sliceMs = Infinity
      cover.update()
      const first = cells()
      camera.position.x += 20
      cover.update()
      let late = 0, retained = 0
      for (const [root, row] of cells()) {
        const prior = first.get(root)
        if (prior) {
          retained++
          expect(row[0].born).toBe(prior[0].born)
        } else if (row[0].born > initial.values().next().value![0].born) late++
      }
      expect(retained).toBeGreaterThan(0)
      expect(late).toBeGreaterThan(0)
    } finally { cover.dispose() }
  })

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

  // #943: a level change made the grass again with a new material, so its shader was built in view
  // and every plant was planted in one frame.
  it('changes level with the mesh and material it has, a little each frame, and ends as a fresh start would', () => {
    const { cover, camera } = coverAt(true)
    try {
      const mesh = cover.mergedDraw!.mesh, material = mesh.material
      const batches = () => (cover as unknown as { layers: LayerView[] }).layers.filter((l) => l.kind !== 'motes').flatMap((l) => l.allBatches)
      for (const level of [2, 1, 3, 0, 5]) {
        cover.sliceMs = 0
        cover.setBudget(COVER_LEVELS[level])
        cover.update()
        expect(cover.mergedDraw!.mesh).toBe(mesh)
        expect(mesh.material).toBe(material)
        expect(mesh.parent!.visible).toBe(level > 0)
        if (level === 0) continue
        expect(cover.stats().settled).toBe(false) // not all of it in the frame of the change
        cover.sliceMs = Infinity
        cover.update()
        expect(cover.stats().settled).toBe(true)
        const fresh = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, undefined, true)
        try {
          fresh.sliceMs = Infinity
          fresh.update()
          const layers = (fresh as unknown as { layers: LayerView[] }).layers.filter((l) => l.kind !== 'motes')
          expect(plantsOf(batches())).toEqual(plantsOf(layers.flatMap((l) => l.allBatches)))
        } finally { fresh.dispose() }
      }
    } finally { cover.dispose() }
  })

  // On a planet with mushroom grottos each brush stroke in Build mode lays them out afresh, partway through
  // the ground's rebuild. The cover answered at once with a new material, whose program was built in view, and
  // the end of the rebuild planted everything a second time (#542).
  it('waits for the ground when the grottos move, and keeps its mesh and material', () => {
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(start.x, 0, start.z)
    let footprints = new SceneryOccupancy(data.size), rebuilding = false
    const cover = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, () => footprints, true)
    try {
      cover.replantComing = () => rebuilding
      cover.sliceMs = Infinity
      cover.update()
      const { mesh } = cover.mergedDraw!, { material } = mesh
      const planted = () => (cover as unknown as { layers: LayerView[] }).layers
      const before = planted()
      rebuilding = true
      footprints = new SceneryOccupancy(data.size)
      cover.update()
      expect(planted()).toBe(before)
      cover.rebuild(true)
      rebuilding = false
      const after = planted()
      expect(after).not.toBe(before)
      cover.update()
      expect(planted()).toBe(after)
      // Laid out afresh with the ground left alone, as when a player changes how many there are: replanted at once.
      footprints = new SceneryOccupancy(data.size)
      cover.update()
      expect(planted()).not.toBe(after)
      expect(cover.mergedDraw!.mesh).toBe(mesh)
      expect(mesh.material).toBe(material)
      expect(cover.mergedDraw!.mesh.parent).not.toBeNull()
    } finally { cover.dispose() }
  })
  // #820: the shelf ground setting made the grass again with a new material, so its shader was built in view.
  it('follows the shelf ground setting with the mesh and material it has, and ends as a fresh start would', () => {
    const { x, z } = start, y = sampler.heightAt(x, z)
    const path = new Float32Array([x - 30, z, y, 8, x, z, y, 8, x + 30, z, y, 8])
    const onLedge = new HeightSampler({ ...data, goatLedges: [{ x, z, y, length: 60, width: 16, approachWidth: 0, path, approachStart: 3 }] })
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(x, 0, z)
    const make = () => {
      const cover = new GroundCover(new THREE.Scene(), onLedge, camera, () => 1, null, undefined, true)
      cover.setLevel(2)
      cover.sliceMs = Infinity
      cover.update()
      return cover
    }
    const plants = (cover: GroundCover) => plantsOf((cover as unknown as { layers: LayerView[] }).layers.filter((l) => l.kind !== 'motes').flatMap((l) => l.allBatches))
    const was = terrainBenchGround.value, cover = make()
    try {
      const mesh = cover.mergedDraw!.mesh, material = mesh.material, painted = plants(cover)
      for (const value of [0.95, 0, 1]) {
        terrainBenchGround.value = value
        cover.update()
        expect(cover.mergedDraw!.mesh).toBe(mesh)
        expect(mesh.material).toBe(material)
        const fresh = make()
        try { expect(plants(cover)).toEqual(plants(fresh)) } finally { fresh.dispose() }
        if (value === 0) expect(plants(cover)).not.toEqual(painted)
      }
    } finally { terrainBenchGround.value = was; cover.dispose() }
  })

  // Behind the Applying cover it is all planted there: spread out, it thickened in view once the
  // cover had lifted.
  it('plants a level the player chose in one update, behind its cover', () => {
    const { cover } = coverAt(true)
    try {
      cover.sliceMs = 0
      for (const level of [1, 3]) {
        cover.setBudget(COVER_LEVELS[level])
        cover.prepareClimb(true)
        cover.update()
        expect(cover.stats().settled).toBe(true)
      }
    } finally { cover.dispose() }
  })

  // A crossing takes up the next world's settings before its ground is there. The cover was then planted whole in the
  // driver's own frame, on the ground that was going, and once more in one frame when the new ground was in (#993).
  it('leaves a world that is being rebuilt alone, and is then planted a piece at a time to the same plants', () => {
    const once = coverAt(true)
    let rebuilding = true
    const cover = new GroundCover(new THREE.Scene(), sampler, once.camera, () => 1, null, undefined, true, undefined, undefined, () => rebuilding)
    try {
      const batches = () => (cover as unknown as { layers: LayerView[] }).layers.filter((l) => l.kind !== 'motes').flatMap((l) => l.allBatches)
      const group = cover.mergedDraw!.mesh.parent!
      cover.update()
      expect(plantsOf(batches())).toEqual([])
      expect(group.visible).toBe(false)
      cover.rebuild()
      cover.sliceMs = 0
      let pieces = 0
      for (const _ of cover.slowSteps()) pieces++
      expect(pieces).toBeGreaterThan(1)
      expect(cover.stats().settled).toBe(true)
      rebuilding = false
      cover.sliceMs = Infinity
      cover.update()
      expect(group.visible).toBe(true)
      expect(plantsOf(batches())).toEqual(plantsOf(once.batches))
    } finally { cover.dispose(); once.cover.dispose() }
  })

  // The camera jumps to the spawn pad behind the entry cover. Layers still empty at the covered draw
  // grew in during play, and the first to need a shader had it built in view (#1045).
  it('draws every plant in a covered draw after the camera has jumped', () => {
    const jumped = coverAt(false), fresh = coverAt(false)
    try {
      const drawn = (c: typeof fresh) => c.batches.map((b) => b.mesh.visible ? b.drawn : 0)
      const there = drawn(fresh)
      jumped.camera.position.x += 300
      jumped.cover.update()
      jumped.camera.position.x -= 300
      jumped.cover.sliceMs = 0
      jumped.cover.update()
      expect(drawn(jumped)).not.toEqual(there)
      jumped.cover.prepareCoveredDraw()
      expect(drawn(jumped)).toEqual(there)
      expect(jumped.cover.sliceMs).toBe(0)
    } finally { jumped.cover.dispose(); fresh.cover.dispose() }
  })

  // A kind of plant with none in reach of the spawn pad was never drawn behind the cover, so the
  // first one the player drove up to had its shader built in view (#1045).
  it('draws every kind of plant in a covered draw, including those that do not grow there', () => {
    const { cover, camera, scene } = coverAt(false)
    try {
      const all = (cover as unknown as { layers: LayerView[] }).layers.flatMap((l) => l.allBatches)
      const absent = () => all.filter((b) => b.drawn === 0)
      const seen = () => all.map((b) => b.mesh.visible)
      // The nearest place to there where some kinds grow and others do not.
      for (let step = 0; step < 80; step++) {
        const turn = step * 2.4, away = 30 * Math.sqrt(step)
        camera.position.set(start.x + Math.cos(turn) * away, 0, start.z + Math.sin(turn) * away)
        cover.update()
        if (absent().length > 0 && absent().length < all.length) break
      }
      expect(absent().length, 'no place found where a kind of plant is missing').toBeGreaterThan(0)
      expect(absent().length).toBeLessThan(all.length)
      const there = seen()
      cover.prepareCoveredDraw()
      // What Game draws: the meshes on show, and these, which it shows for the draw and hides again.
      const shown = new Set(all.map((b) => b.mesh).filter((mesh) => mesh.visible))
      for (const mesh of cover.precompileMeshes()) {
        expect(mesh.parent).toBe(scene.getObjectByName('groundcover'))
        shown.add(mesh)
      }
      const undrawn = all.filter(({ mesh }) => !shown.has(mesh) || !((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount > 0))
      expect(undrawn.length, 'kinds of plant whose shader would first be needed in view').toBe(0)
      // The plant drawn for an absent kind has no size, counts as none, and is not left on show.
      for (const b of absent()) expect(b.paramArr[1]).toBe(0)
      expect(absent().length).toBeGreaterThan(0)
      expect(seen()).toEqual(there)
      cover.update()
      expect(seen()).toEqual(there)
    } finally { cover.dispose() }
  })

  it('shows the merged mesh for a covered draw even where nothing grows', () => {
    const { cover, layers, batches } = coverAt(true)
    try {
      for (const layer of layers) layer.visible = false
      cover.update()
      expect(cover.mergedDraw!.mesh.visible).toBe(false)
      const shown = [...cover.precompileMeshes()]
      expect(shown).toContain(cover.mergedDraw!.mesh)
      for (const b of batches) expect(shown).not.toContain(b.mesh)
    } finally { cover.dispose() }
  })

  it('holds every batch plant, sorted, and finds each drawn vertex its plant and shape vertex', () => {
    const { cover, batches } = coverAt(true)
    try {
      const m = cover.mergedDraw!, v = m as unknown as MergedView
      const rowsOf = (P: ArrayLike<number>, n: number) => Array.from({ length: n }, (_, k) => Array.from({ length: 16 }, (_, j) => P[k * 16 + j]).join(',')).sort()
      batches.forEach((b, i) => {
        const n = b.shown ? b.drawn : 0, P = m.plantsOf(i)
        expect(P.length).toBe(n * 16)
        const want = Array.from({ length: n }, (_, k) => [
          ...b.originArr.subarray(k * 3, k * 3 + 3), b.fadeArr[k * 2], ...b.paramArr.subarray(k * 4, k * 4 + 4),
          ...b.tintArr.subarray(k * 3, k * 3 + 3), b.fadeArr[k * 2 + 1], ...b.groundArr.subarray(k * 4, k * 4 + 4)].join(',')).sort()
        expect(rowsOf(P, n)).toEqual(want)
      })
      // Every drawn vertex lands on a plant of its row's batch and a vertex of that batch's shape.
      const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 2000)
      camera.position.set(start.x, 20, start.z)
      camera.lookAt(camera.position.x + 1, 18, camera.position.z)
      m.layOutFor(camera)
      expect(m.drawnVertices).toBeGreaterThan(0)
      for (let at = 0; at < m.drawnVertices; at += 37) {
        const L = m.locate(at)
        const i = batches.findIndex((_, j) => L.plant >= v.plantAt[j] && L.plant < v.plantAt[j] + (batches[j].shown ? batches[j].drawn : 0))
        expect(i).toBeGreaterThanOrEqual(0)
        expect(L.vertex).toBeGreaterThanOrEqual(v.shapeAt[i])
        expect(L.vertex).toBeLessThan(v.shapeAt[i] + v.verts[i])
      }
    } finally { cover.dispose() }
  })

  it('leaves out only plants the shader would not draw, for any camera pose', () => {
    const { cover, batches } = coverAt(true)
    try {
      const m = cover.mergedDraw!, v = m as unknown as MergedView
      const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 2000)
      let seed = 11
      const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
      let kept = 0, held = 0
      for (let pose = 0; pose < 60; pose++) {
        // Round where the cover was planted, at any height, heading, pitch and a little roll.
        camera.position.set(start.x + (rand() - 0.5) * 40, (rand() - 0.2) * 60, start.z + (rand() - 0.5) * 40)
        camera.rotation.set((rand() - 0.6) * 2.6, rand() * Math.PI * 2, (rand() - 0.5) * 0.4, 'YXZ')
        m.layOutFor(camera)
        const view = camera.matrixWorldInverse.elements
        // The plants drawn: every vertex run's plants.
        const drawnPlant = new Set<number>()
        for (let at = 0; at < m.drawnVertices;) {
          const L = m.locate(at)
          drawnPlant.add(L.plant)
          const i = batches.findIndex((_, j) => L.plant >= v.plantAt[j] && L.plant < v.plantAt[j] + batches[j].drawn)
          at += v.verts[i]
        }
        batches.forEach((b, i) => {
          if (!b.shown) return
          const P = m.plantsOf(i)
          for (let k = 0; k < b.drawn; k++) {
            const x = P[k * 16], y = P[k * 16 + 1], z = P[k * 16 + 2]
            const vx = view[0] * x + view[4] * y + view[8] * z + view[12]
            const vz = view[2] * x + view[6] * y + view[10] * z + view[14]
            // The shader's own test (coverMaterialFrom sizeDist): a plant failing it draws nothing.
            if (!(vz <= 2.5 && Math.abs(vx) <= Math.max(-vz, 0) * 1.85 + 5)) continue
            held++
            if (drawnPlant.has(v.plantAt[i] + k)) kept++
          }
        })
      }
      expect(held).toBeGreaterThan(1000)
      expect(kept).toBe(held)
    } finally { cover.dispose() }
  })

  it('culls sectors exactly as the per-call trigonometry did, for any camera pose', () => {
    // The test as it stood before its edge angles were tabled: the same corners, visited in
    // the old order, every cosine and sine worked out on each call.
    const SECTORS = 32, KEYS = SECTORS + 1, NEAR_DISC = 8, SECTOR_HALF_COS = Math.cos(Math.PI / SECTORS), CULL_SLACK = 0.5
    interface Culling { keyLow: Float32Array | Float64Array; keyHigh: Float32Array | Float64Array; centre: ArrayLike<number>; farR: ArrayLike<number>; sectorHidden(i: number, s: number, view: ArrayLike<number>): boolean }
    const reference = (m: Culling, i: number, s: number, view: ArrayLike<number>): boolean => {
      const kl = i * KEYS + 1 + s
      const lo = m.keyLow[kl], hi = m.keyHigh[kl]
      if (!(lo <= hi)) return true
      const cx = m.centre[i * 2], cz = m.centre[i * 2 + 1]
      const a0 = s * (2 * Math.PI / SECTORS) - Math.PI, a1 = a0 + 2 * Math.PI / SECTORS
      const rIn = NEAR_DISC, rOut = Math.max(NEAR_DISC, m.farR[i]) / SECTOR_HALF_COS + 0.01
      let xMin = Infinity, xMax = -Infinity, zMin = Infinity, right = true, left = true
      for (let c = 0; c < 8; c++) {
        const a = c & 1 ? a1 : a0, r = c & 2 ? rOut : rIn, y = c & 4 ? hi : lo
        const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r
        const vx = view[0] * x + view[4] * y + view[8] * z + view[12]
        const vz = view[2] * x + view[6] * y + view[10] * z + view[14]
        if (vx < xMin) xMin = vx
        if (vx > xMax) xMax = vx
        if (vz < zMin) zMin = vz
        const edge = Math.max(5, 5 - 1.85 * vz) + CULL_SLACK
        if (!(vx > edge)) right = false
        if (!(-vx > edge)) left = false
      }
      if (right || left || zMin > 2.5 + CULL_SLACK) return true
      const nearX = xMin <= 0 && xMax >= 0 ? 0 : Math.min(Math.abs(xMin), Math.abs(xMax))
      return nearX > 5 + 1.85 * Math.max(-zMin, 0) + CULL_SLACK
    }
    const { cover, batches } = coverAt(true)
    try {
      const m = cover.mergedDraw! as unknown as Culling
      const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 2000)
      let seed = 29
      const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
      let hidden = 0, shown = 0
      for (let pose = 0; pose < 200; pose++) {
        camera.position.set(start.x + (rand() - 0.5) * 120, (rand() - 0.2) * 80, start.z + (rand() - 0.5) * 120)
        camera.rotation.set((rand() - 0.6) * 2.6, rand() * Math.PI * 2, (rand() - 0.5) * 0.4, 'YXZ')
        camera.updateMatrixWorld()
        const view = camera.matrixWorldInverse.elements
        for (let i = 0; i < batches.length; i++) {
          for (let s = 0; s < SECTORS; s++) {
            const want = reference(m, i, s, view)
            expect(m.sectorHidden(i, s, view)).toBe(want)
            if (want) hidden++; else shown++
          }
        }
      }
      // Both answers were exercised, many times over.
      expect(hidden).toBeGreaterThan(1000)
      expect(shown).toBeGreaterThan(1000)
    } finally { cover.dispose() }
  })

  it('keeps its mesh and material through a brush stroke, and draws the new plants (#542)', () => {
    const shaped = coverAt(true), fresh = coverAt(true)
    try {
      const m = shaped.cover.mergedDraw!, material = m.mesh.material
      shaped.cover.rebuild(true)
      shaped.cover.update()
      expect(shaped.cover.mergedDraw, 'no program is built in play').toBe(m)
      expect(m.mesh.material).toBe(material)
      expect(m.mesh.parent).not.toBeNull()
      const f = fresh.cover.mergedDraw!
      fresh.batches.forEach((_, i) => expect(m.plantsOf(i)).toEqual(f.plantsOf(i)))
      expect((m as unknown as { shapes: THREE.StorageBufferAttribute }).shapes.array).toEqual((f as unknown as { shapes: THREE.StorageBufferAttribute }).shapes.array)
      // Another world starts again.
      shaped.cover.rebuild()
      expect(shaped.cover.mergedDraw).not.toBe(m)
    } finally { shaped.cover.dispose(); fresh.cover.dispose() }
  })

  it('leaves a hidden layer out of the draw, and draws it again when shown', () => {
    const { cover, layers, batches } = coverAt(true)
    try {
      const m = cover.mergedDraw!
      const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 2000)
      camera.position.set(start.x, 10, start.z)
      camera.lookAt(camera.position.x, 0, camera.position.z + 1)
      m.layOutFor(camera)
      const before = m.drawnVertices
      const hidden = layers.find((l) => l.allBatches.some((b) => b.drawn > 0))!
      const rows = new Set(hidden.allBatches.map((b) => batches.indexOf(b)))
      hidden.visible = false
      cover.update()
      m.layOutFor(camera)
      expect(m.drawnVertices).toBeLessThan(before)
      const view2 = m as unknown as MergedView
      const batchOf = (plant: number) => batches.findIndex((b, j) => plant >= view2.plantAt[j] && plant < view2.plantAt[j] + b.room)
      for (let v = 0; v < m.drawnVertices; v += 97) expect(rows.has(batchOf(m.locate(v).plant))).toBe(false)
      hidden.visible = true
      cover.update()
      m.layOutFor(camera)
      expect(m.drawnVertices).toBe(before)
    } finally { cover.dispose() }
  })

  it('updates only dirty 16x16 coverTex tiles and streams bit-identical mipmaps on WebGPU', () => {
    const { cover, camera } = coverAt(false)
    try {
      const priv = cover as unknown as {
        coverTex: THREE.DataTexture
        coverMips: { data: Uint8Array; width: number; height: number }[]
      }
      const mips = priv.coverMips
      const gpuMips = mips.map((m) => new Uint8Array(m.width * m.height))
      let uploadedBytes = 0
      const fakeTex = { id: 'cover-tex' }
      const renderer = {
        backend: {
          isWebGPUBackend: true,
          has: (t: unknown) => t === priv.coverTex,
          get: (t: unknown) => (t === priv.coverTex ? { texture: fakeTex } : undefined),
          device: {
            queue: {
              writeTexture(
                dest: { texture: unknown; mipLevel: number; origin: { x: number; y: number; z: number } },
                data: ArrayBufferView,
                layout: { offset: number; bytesPerRow: number },
                size: { width: number; height: number },
              ) {
                expect(dest.texture).toBe(fakeTex)
                const dst = gpuMips[dest.mipLevel]
                const mw = mips[dest.mipLevel].width
                const src = new Uint8Array(data.buffer, data.byteOffset + layout.offset)
                for (let r = 0; r < size.height; r++) {
                  const sOff = r * layout.bytesPerRow
                  const dOff = (dest.origin.y + r) * mw + dest.origin.x
                  dst.set(src.subarray(sOff, sOff + size.width), dOff)
                }
                uploadedBytes += size.width * size.height
              },
            },
          },
        },
      }
      const assertExactMips = () => {
        // Verify CPU mip chain matches full reference downsample bit-for-bit, and GPU mirror equals CPU.
        const ref: Uint8Array[] = [new Uint8Array(mips[0].data)]
        for (let level = 1; level < mips.length; level++) {
          const prev = mips[level - 1], cur = mips[level]
          const src = ref[level - 1], dst = new Uint8Array(cur.width * cur.height)
          for (let y = 0; y < cur.height; y++) {
            const y0 = y << 1, y1 = y0 + 1 < prev.height ? y0 + 1 : y0
            for (let x = 0; x < cur.width; x++) {
              const x0 = x << 1, x1 = x0 + 1 < prev.width ? x0 + 1 : x0
              dst[y * cur.width + x] = (src[y0 * prev.width + x0] + src[y0 * prev.width + x1] + src[y1 * prev.width + x0] + src[y1 * prev.width + x1] + 2) >> 2
            }
          }
          ref.push(dst)
          expect(cur.data).toEqual(dst)
        }
        for (let level = 0; level < mips.length; level++) expect(gpuMips[level]).toEqual(mips[level].data)
      }
      // Initial full upload simulated through Three, then enable WebGPU sub-rect streaming.
      for (let level = 0; level < mips.length; level++) gpuMips[level].set(mips[level].data)
      cover.uploadCover(renderer)
      assertExactMips()

      uploadedBytes = 0
      const vBefore = priv.coverTex.version
      const cx0 = camera.position.x, cz0 = camera.position.z
      for (let step = 1; step <= 6; step++) {
        camera.position.set(cx0 + step * 5, 10, cz0 + step * 4)
        cover.update()
        cover.uploadCover(renderer)
        assertExactMips()
      }
      // Version never bumped (no Three full-chain re-upload) and streamed bytes are smaller than 6 full 41 KB chains.
      expect(priv.coverTex.version).toBe(vBefore)
      expect(uploadedBytes).toBeLessThan(6 * 41000)

      // Rebuild clears and repopulates cleanly through full GPU flush.
      cover.rebuild()
      cover.update()
      cover.uploadCover(renderer)
      assertExactMips()
    } finally { cover.dispose() }
  })

  // #1133: GroundCover.disposeLayers() retired the old merged mesh and then immediately called
  // merged.dispose(), which disposed the merged material synchronously. Three's onMaterialDispose
  // freed the render object and its pipeline before the replacement meadow could draw and reuse it.
  it('holds the merged grass material until retire() frees the old mesh, then disposes every retired material (#1133)', () => {
    clearRetired()
    const { cover } = coverAt(true)
    try {
      const oldMesh = cover.mergedDraw!.mesh
      const oldMaterial = oldMesh.material as THREE.Material
      let meshDisposed = 0
      let matDisposed = 0
      oldMesh.addEventListener('dispose', () => { meshDisposed++ })
      oldMaterial.addEventListener('dispose', () => { matDisposed++ })

      // Simulate Three holding a RenderObject whose pipeline currently has only oldMesh as a user.
      const pipeline = { usedTimes: 1 }
      const ro = { object: oldMesh }
      const renderObjects = new Set([ro])
      const pipelines = new Map([[ro, { pipeline }]])
      const renderer: RetireRenderer = {
        _objects: { _renderObjects: renderObjects },
        _pipelines: { has: (o: object) => pipelines.has(o as typeof ro), get: (o: object) => pipelines.get(o as typeof ro)! },
      }

      cover.rebuild()
      expect(cover.mergedDraw!.mesh).not.toBe(oldMesh)
      expect(oldMesh.parent).toBeNull()
      // Neither the retired mesh nor its material may be disposed before the replacement has drawn.
      expect(meshDisposed, 'retired merged mesh disposed synchronously on rebuild').toBe(0)
      expect(matDisposed, 'retired merged material disposed synchronously on rebuild').toBe(0)

      // While oldMesh is still the sole user of its pipeline, retire() keeps both mesh and material alive.
      for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired(renderer)
      expect(retiredCounts().kept).toBe(1)
      expect(meshDisposed).toBe(0)
      expect(matDisposed).toBe(0)

      // Once the replacement merged mesh draws and takes a reference to the shared pipeline,
      // retire() frees the old mesh and its material on the next sweep.
      pipeline.usedTimes = 2
      for (let i = 0; i < KEPT_SWEEP_FRAMES; i++) freeRetired(renderer)
      expect(meshDisposed).toBe(1)
      expect(matDisposed).toBe(1)
      expect(retiredCounts()).toEqual({ pending: 0, kept: 0 })

      // Over several consecutive replantings with no exclusive pipeline holder, every retired
      // mesh and material is freed after RETIRE_FRAMES with zero leaks.
      let freedMats = 0
      for (let step = 0; step < 5; step++) {
        const prevMat = cover.mergedDraw!.mesh.material as THREE.Material
        prevMat.addEventListener('dispose', () => { freedMats++ })
        cover.rebuild()
        expect(freedMats).toBe(step)
        for (let f = 0; f < RETIRE_FRAMES; f++) freeRetired({})
        expect(freedMats).toBe(step + 1)
      }
      expect(retiredCounts()).toEqual({ pending: 0, kept: 0 })

      // Full GroundCover teardown disposes the live merged material immediately.
      const finalMat = cover.mergedDraw!.mesh.material as THREE.Material
      let finalDisposed = 0
      finalMat.addEventListener('dispose', () => { finalDisposed++ })
      cover.dispose()
      expect(finalDisposed).toBe(1)
    } finally {
      cover.dispose()
      clearRetired()
    }
  })
})
