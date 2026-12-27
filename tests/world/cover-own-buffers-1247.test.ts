// The ground was bare after a change of world (#1247): the plants were planted, but three gave the new meadow
// the shader graph it had built for the last one, and with it the last meadow's plant buffers. Asked of three's
// own renderer, because nothing on our side of it was wrong.
import * as THREE from 'three/webgpu'
import { beforeEach, describe, expect, it } from 'vitest'
import { RETIRE_FRAMES, type RetireRenderer, clearRetired, freeRetired, retiredCounts } from '../../src/core/retire'
import { generateTerrain } from '../../src/world/terrain/generate'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { standInRenderer } from '../helpers/standInGpu'
import { meadow } from './meadow'

const settings = defaultTerrainSettings()
settings.look = 1
const first = generateTerrain(7, settings), second = generateTerrain(8, settings)

/** Where most grows beside a pad of each world. */
const places = new Map([first, second].map(data => [data, meadow(new HeightSampler(data))]))

async function planted() {
  const gpu = await standInRenderer()
  const sampler = new HeightSampler(first)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, true)
  cover.setLevel(2)
  cover.sliceMs = Infinity
  /** Stand in the meadow of the world the sampler holds and draw one frame, as the game does. */
  const frame = () => {
    const at = places.get(sampler.data)!
    camera.position.set(at.x, 0, at.z)
    camera.updateMatrixWorld()
    cover.update()
    gpu.renderer.render(scene, camera)
    freeRetired(gpu.renderer as unknown as RetireRenderer)
  }
  const mesh = () => cover.mergedDraw!.mesh
  /** What this meadow holds: its plants, its shapes and its two tables of rows. */
  const own = () => {
    const m = cover.mergedDraw as unknown as Record<'plants' | 'shapes' | 'rows' | 'reachRows', unknown>
    return { storage: new Set([m.plants, m.shapes]), arrays: [m.rows, m.reachRows] }
  }
  const readsItsOwn = () => {
    expect(mesh().visible).toBe(true)
    const read = gpu.reads(mesh())
    expect(read.storage, "the meadow on screen reads another meadow's plants").toEqual(own().storage)
    for (const rows of own().arrays) expect(read.arrays.has(rows), "the meadow on screen reads another meadow's rows").toBe(true)
  }
  return { gpu, sampler, cover, frame, mesh, readsItsOwn }
}

describe('a meadow draws its own plants', () => {
  beforeEach(() => { clearRetired() })

  it('after a change of world to another seed', async () => {
    const { sampler, cover, frame, mesh, readsItsOwn } = await planted()
    try {
      frame()
      readsItsOwn()
      const old = mesh()
      sampler.data = second
      cover.rebuild()
      frame()
      expect(mesh()).not.toBe(old)
      readsItsOwn()
    } finally { cover.dispose() }
  })

  it('after a replanting in place', async () => {
    const { cover, frame, readsItsOwn } = await planted()
    try {
      frame()
      cover.rebuild()
      frame()
      readsItsOwn()
    } finally { cover.dispose() }
  })

  // The two things a name of its own could cost: the shader compiled again (#1133), and every
  // old meadow kept for the life of the page because nothing else will ever use its graph.
  it('with no shader compiled again and no old meadow left behind', async () => {
    const { gpu, cover, frame, mesh, readsItsOwn } = await planted()
    try {
      frame()
      const compiled = { ...gpu.compiled }, graphs = gpu.graphs()
      let freed = 0
      for (let i = 0; i < 4; i++) {
        mesh().addEventListener('dispose', () => { freed++ })
        cover.rebuild()
        for (let f = 0; f < RETIRE_FRAMES; f++) frame()
        readsItsOwn()
      }
      expect(gpu.compiled).toEqual(compiled)
      expect(freed).toBe(4)
      expect(retiredCounts()).toEqual({ pending: 0, kept: 0 })
      expect(gpu.graphs()).toBe(graphs)
    } finally { cover.dispose() }
  })
})
