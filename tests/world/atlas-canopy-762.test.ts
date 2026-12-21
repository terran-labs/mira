// #762 atlas channel B: road distance in whole 1/16 m steps plus the forest canopy as its fraction
// (clipmapField.ts layout table, canopyCover.ts). What must stay true: the decode returns road
// distance to 1/32 m and canopy to 1e-3 on any cell; a treeless world carries no canopy, so it
// changes only by the road quantisation; on a forested world, Sierra or not, groves carry canopy
// and open meadow does not.
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { applyWorldLink } from '../../src/world/planets'
import { sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { bakeCanopyCover, packRoadCanopy, unpackRoadCanopy } from '../../src/world/terrain/canopyCover'
import { ClipmapField, packClipmap } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { hasMountainLakeWater } from '../../src/world/terrain/worldTraits'

describe('atlas road and canopy channel (#762)', () => {
  it('decodes road distance to 1/32 m and canopy to 1e-3 on random cells', () => {
    let s = 12345
    const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32)
    for (let i = 0; i < 5000; i++) {
      const road = rnd() * 64, canopy = rnd()
      const back = unpackRoadCanopy(Math.fround(packRoadCanopy(road, canopy)))
      expect(Math.abs(back.road - road)).toBeLessThanOrEqual(1 / 32)
      expect(Math.abs(back.canopy - canopy)).toBeLessThanOrEqual(1e-3)
    }
    // Out-of-range and non-finite inputs stay inside the channel's layout.
    expect(unpackRoadCanopy(packRoadCanopy(Infinity, 2)).road).toBe(64)
    expect(unpackRoadCanopy(packRoadCanopy(-3, -1))).toEqual({ road: 0, canopy: 0 })
  })

  it('carries no canopy on a treeless world', () => {
    applyPlanet('volcanic', 7, { source: 'preset' })
    const generated = generateTerrain(7, currentTerrainSettings(), { size: 1024 })
    const data = { ...generated, trees: new Float32Array(0) }
    expect(bakeCanopyCover(data)).toBeNull()
    const rgba = packClipmap(data)
    for (let k = 2; k < rgba.length; k += 4) expect(rgba[k] - Math.floor(rgba[k])).toBe(0)
  })

  it('puts canopy under the trees of a world that is not the Sierra (#762, core)', () => {
    applyPlanet('volcanic', 7, { source: 'preset' })
    const generated = generateTerrain(7, currentTerrainSettings(), { size: 1024 })
    expect(hasMountainLakeWater(generated)).toBe(false)
    // Three conifers at unit scale on an otherwise bare world: canopy under each, none far away.
    const trees = new Float32Array(3 * TREE_STRIDE)
    ;[[0, 0], [100, -60], [-220, 140]].forEach(([x, z], i) => {
      trees.set([x, 0, z, 1, SPECIES.conifer], i * TREE_STRIDE)
    })
    const data = { ...generated, trees }
    const canopy = bakeCanopyCover(data)!
    expect(canopy).not.toBeNull()
    const n = data.resolution - 1, half = data.size / 2
    const at = (x: number, z: number) => canopy[Math.floor((z + half) / data.cell) * n + Math.floor((x + half) / data.cell)]
    for (const [x, z] of [[0, 0], [100, -60], [-220, 140]]) expect(at(x, z), `under the tree at ${x}, ${z}`).toBeGreaterThan(0)
    expect(at(300, 300)).toBe(0)
  })

  it('puts canopy under Sierra groves and none on open ground', () => {
    applyWorldLink(sierraPlaytestURL(new URL('https://example.test/lab.html'), 1).searchParams.get('world')!)
    const data = generateTerrain(1, { ...currentTerrainSettings(), alpineRevision: 1 })
    const canopy = bakeCanopyCover(data)!
    expect(canopy).not.toBeNull()
    const n = data.resolution - 1, half = data.size / 2
    const at = (x: number, z: number) => canopy[Math.floor((z + half) / data.cell) * n + Math.floor((x + half) / data.cell)]
    let under = 0, firs = 0
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      if (data.trees[i + 4] !== SPECIES.alpineFir) continue
      firs++
      if (at(data.trees[i], data.trees[i + 2]) > 0.1) under++
    }
    expect(firs).toBeGreaterThan(20)
    // A lone small fir leaves only a faint ring (about 0.13 after the blur); a misplaced or
    // transposed bake would put almost no fir on canopy at all.
    expect(under / firs).toBeGreaterThan(0.8)
    let open = 0
    for (const v of canopy) if (v === 0) open++
    expect(open / canopy.length).toBeGreaterThan(0.5)
    expect(canopy.every(v => v >= 0 && v <= 1)).toBe(true)
  })
})

describe('canopy bake cache (#762)', () => {
  it('bakes once per world and returns the same field on a repack', () => {
    applyWorldLink(sierraPlaytestURL(new URL('https://example.test/lab.html'), 373048).searchParams.get('world')!)
    const data = generateTerrain(373048, { ...currentTerrainSettings(), alpineRevision: 1 })
    const first = bakeCanopyCover(data)
    // A repack (the cavity light toggled in play) must not rebake: the same array comes back.
    expect(bakeCanopyCover(data)).toBe(first)
    packClipmap(data, false)
    expect(bakeCanopyCover(data)).toBe(first)
    // A different world (its own tree array) bakes its own.
    const other = { ...data, trees: new Float32Array(data.trees) }
    expect(bakeCanopyCover(other)).not.toBe(first)
  })
})

describe('core forest-floor canopy shading (#762)', () => {
  it('wires clipmap canopy occlusion into non-Sierra terrain shaders without extra sampled textures', () => {
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = () => false
    ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    for (const look of [0, 3, 1] as const) {
      const field = new ClipmapField()
      const ground = createTerrainMaterial(field.nodes())
      ground.setLook(look, look === 0, look === 0, 1e6)
      const geo = new T.PlaneGeometry(4, 4, 2, 2)
      const n = geo.getAttribute('position').count
      geo.setAttribute('insetFrame', new T.BufferAttribute(new Float32Array(n * 4), 4))
      const mesh = new T.Mesh(geo, ground.material)
      scene.add(mesh)
      try {
        const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
        b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([])
        b.build()
        expect(b.fragmentShader, `look ${look} fragment reads vClipCanopy`).toContain('vClipCanopy')
      } finally {
        scene.remove(mesh)
        ground.dispose(); field.dispose(); geo.dispose()
      }
    }
  })
})
