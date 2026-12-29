/**
 * Issue 822, owner 23 December 2026, on Alpine: "Did your new alpine vegetation systems break the thing
 * that bends grass over when we drive across it? I'm not seeing any blades of these grasses bend down."
 *
 * Bug this catches: a plant wider than the track map can resolve, read once at its middle, so the
 * blades right under a tyre stand because their plant is centred outside the track. Every blade must
 * read the map within one map cell of where it grows, at the largest size its world plants it, on
 * every world and every shape. The bound is the map's cell, not today's plants.
 */
import * as THREE from 'three/webgpu'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { ANEMONE_FEET, FLORA, anemone } from '../../src/world/terrain/flora'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { GroundCover, coverHeights, layerShapes, plantTop } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SWISH_CELL, packTrackFoot, unpackTrackFoot } from '../../src/world/terrain/swish'

const TREE_LINE = 510
const worlds = Object.keys(FLORA).map(Number).flatMap((look) => [false, true].map((lake) => ({ look, lake })))
  .filter(({ look, lake }) => FLORA[look].layers(TREE_LINE, lake).length > 0 && (!lake || look === 2))

/** The largest a layer plants a shape: its own rule's tallest plant, and never less than the shape as drawn. */
function largest(look: number, lake: boolean, layer: number, top: number): number {
  return Math.max(1, (lake ? 0 : coverHeights(look, TREE_LINE)[layer]?.capped ?? 0) / top)
}
const same = (a: THREE.BufferGeometry, b: THREE.BufferGeometry) =>
  a.getAttribute('position').count === b.getAttribute('position').count
  && a.getAttribute('position').array.every((v, i) => v === b.getAttribute('position').array[i])

describe('every ground cover shape bends by the track under its own blades', () => {
  // Arms that join a stalk above the ground: read apart, they would come off it at a track's edge.
  const oneStalk = anemone()
  it('reads the anemone at its stalk, whichever arm it is', () => {
    const col = oneStalk.getAttribute('color')
    for (let i = 0; i < col.count; i++) { const foot = unpackTrackFoot(col.getW(i)); expect(Math.hypot(foot.x, foot.z)).toBeLessThan(ANEMONE_FEET + 0.002) }
    expect(ANEMONE_FEET).toBeLessThan(SWISH_CELL / 10)
  })
  it.each(worlds)('look $look, freshwater $lake', ({ look, lake }) => {
    let blades = 0
    FLORA[look].layers(TREE_LINE, lake).forEach((spec, li) => {
      if (spec.motes) return
      layerShapes(spec).forEach((shape, si) => {
        for (const g of [shape.geometry, shape.far]) {
          if (!g) continue
          const name = `look ${look} layer ${li} shape ${si}${g === shape.far ? ' far' : ''}`
          const pos = g.getAttribute('position'), col = g.getAttribute('color'), sway = g.getAttribute('aShape')
          const packed = (i: number) => (col.itemSize > 3 ? col.getW(i) : 0)
          const size = largest(look, lake, li, plantTop(g))
          let away = 0, highest = 0, swayed = 0
          for (let i = 0; i < pos.count; i += 3) {
            // One triangle, one reading: a blade bends as one piece.
            expect([packed(i + 1), packed(i + 2)], name).toEqual([packed(i), packed(i)])
            const foot = unpackTrackFoot(packed(i))
            let x = 0, z = 0
            for (let k = i; k < i + 3; k++) {
              x += pos.getX(k) / 3; z += pos.getZ(k) / 3
              highest = Math.max(highest, pos.getY(k)); swayed = Math.max(swayed, sway.getX(k))
            }
            away = Math.max(away, Math.hypot(x - foot.x, z - foot.z) * size)
          }
          // Something stands above the ground for a wheel or a wash to push.
          expect(highest, name).toBeGreaterThan(0)
          // What never sways is a stone or fallen litter: one rigid thing, read once.
          if (swayed === 0 || same(g, oneStalk)) continue
          expect(away, `${name}, at ${size.toFixed(2)} times its size`).toBeLessThanOrEqual(SWISH_CELL)
          blades++
        }
      })
    })
    expect(blades).toBeGreaterThan(0)
  })

  it('packs a reading place and gives it back', () => {
    for (const x of [-1.9, -0.48, 0, 0.001, 0.7]) for (const z of [-1.9, -0.001, 0, 0.33, 1.9]) {
      const at = unpackTrackFoot(Math.fround(packTrackFoot(x, z)))
      expect(at.x).toBeCloseTo(x, 3); expect(at.z).toBeCloseTo(z, 3)
    }
  })
})

// The reading place must reach the vertex stage of both ways the cover is drawn, or every plant is
// back to one reading at its middle.
describe('the cover shader reads the track at the blade', () => {
  type Built = { camera: THREE.Camera; scene: THREE.Scene; build(): void; vertexShader: string }
  let data: TerrainData
  beforeAll(() => {
    applyPlanet('alpine', 894493, { fresh: true, nameSeed: 1 })
    data = generateTerrain(894493, { ...currentTerrainSettings(), alpineRevision: 2 })
  })
  afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))
  it.each([['WGSL, merged', THREE.WGSLNodeBuilder, true], ['WGSL, one draw a shape', THREE.WGSLNodeBuilder, false], ['GLSL', THREE.GLSLNodeBuilder, false]] as const)('%s', (_name, NodeBuilder, merge) => {
    const camera = new THREE.PerspectiveCamera(), start = data.layout.spawns[0]
    camera.position.set(start.x + 40, 0, start.z)
    const cover = new GroundCover(new THREE.Scene(), new HeightSampler(data), camera, () => 1, null, undefined, merge)
    try {
      cover.setLevel(3)
      cover.update(1 / 60)
      const layers = (cover as unknown as { layers: { kind: string; allBatches: { mesh: THREE.Mesh }[] }[] }).layers
      const mesh = merge ? cover.mergedDraw!.mesh : layers.find((l) => l.kind === 'grass')!.allBatches[0].mesh
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      renderer.hasFeature = () => false
      const builder = new NodeBuilder(mesh, renderer) as unknown as Built
      builder.camera = camera; builder.scene = new THREE.Scene()
      builder.build()
      // unpackTrackFoot's row size appears nowhere else in the cover.
      expect(builder.vertexShader).toMatch(/4096/)
    } finally {
      cover.dispose()
    }
  })
})
