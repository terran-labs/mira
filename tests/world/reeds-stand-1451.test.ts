/**
 * Issue 1451, owner 27 December 2026, on the Mire: "Why do you have all the Meyer plants growing larger as
 * I drive towards them?"
 *
 * Bugs this catches, on every world: a tall kind of ground plant that grows out of the ground as the
 * player drives up (it must stand at its full height and only narrow); one whose blade or stalk does not
 * name its foot, so it slides sideways over the ground while it opens; near blades that sprout inside a
 * plant already standing; and a shader for them that no device would build.
 */
import * as THREE from 'three/webgpu'
import { float, vec2 } from 'three/tsl'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { FLORA, type LayerSpec } from '../../src/world/terrain/flora'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { GroundCover, coverHeights, grassDetailEnd, layerShapes, plantAxis, plantSize, plantTop, standing } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { unpackTrackFoot } from '../../src/world/terrain/swish'
import { validateShaderMesh } from '../lib/shaderScope'
import { runShader, sumOf } from '../lib/shaderSum'

const LOOKS = Object.keys(FLORA).map(Number)
/** Seen from a cab as it grows, in metres: the owner's complaint. The cushions below it are ground. */
const TALL = 0.3
/** Loose stones and fallen litter lie on the ground; every other kind is a plant. */
const isPlant = (spec: LayerSpec) => !spec.motes && !spec.growsOnRock

describe('tall ground plants stand at their full height while they come into reach', () => {
  // The glacial Alpine plants by the ground's own rules, so its plants are measured where they stand, below.
  it('plants nothing of 0.3 m or over on any world that shrinks with distance', () => {
    for (const look of LOOKS) {
      const heights = coverHeights(look)
      FLORA[look].layers(100).forEach((spec, i) => {
        if (isPlant(spec) && heights[i].capped > TALL) expect(spec.stands, `look ${look} layer ${i}, ${heights[i].capped.toFixed(2)} m tall`).toBeDefined()
      })
    }
  })

  // The shader's own statements, run at every half metre a plant is drawn, on every reach and end the levels give.
  it('draws a plant that stands at its full height at every distance it is drawn', () => {
    for (const stands of [2, 1, 0]) for (const reach of [29, 38.4, 70.4]) for (const share of [0.5, 0.7, 0.95]) {
      const goneAt = share * reach
      let widest = 0
      for (let d = 0.5; d < goneAt; d += 0.5) {
        const [size, come] = runShader(() => {
          const p = plantSize({ full: float(1.3), d: float(d), goneAt: float(goneAt), dReach: float(reach), invBandReach: float(5 / reach), glow: float(0.7), stands: float(stands) })
          return vec2(p.size, p.come)
        })
        expect(size, `${d} m of ${goneAt.toFixed(1)}`).toBe(1.3)
        expect(come).toBeGreaterThan(0)
        widest = Math.max(widest, come)
      }
      expect(widest).toBeGreaterThan(1.5) // wholly arrived before the driver is on it
    }
  })

  it('brings in the extra near blades of a plant that stands at their full height too', () => {
    const end = grassDetailEnd(24)
    for (let d = 0.5; d < 40; d += 0.5) {
      const [size, come] = runShader(() => {
        const p = plantSize({ full: float(1.3), d: float(d), goneAt: float(45), dReach: float(56), invBandReach: float(5 / 56), glow: float(-1), stands: float(1) })
        return vec2(p.size, p.come)
      })
      // Full height or not drawn at all: gone where the shape without them takes over, and with all of their
      // width two car lengths nearer.
      expect(size, `${d} m`).toBe(d < end ? 1.3 : 0)
      if (d < end) expect(come).toBeGreaterThan(0)
      if (d < end - 8) expect(come).toBeGreaterThan(1.5)
    }
  })

  // The shader's own line, worked out at every vertex of every shape that stands.
  it('opens every blade, arm and stalk in its final place', () => {
    const own = { flat: vec2(0, 0).toVar(), foot: vec2(0, 0).toVar(), tint: float(0).toVar(), sway: float(0).toVar(), stands: float(0).toVar() }, axis = plantAxis(own)
    for (const [look, lake] of [...LOOKS.map((look) => [look, false] as const), [2, true] as const]) FLORA[look].layers(100, lake).forEach((spec, li) => {
      if (!spec.stands) return
      for (const { geometry, far } of layerShapes(spec)) for (const g of [geometry, far ?? geometry]) {
        const pos = g.getAttribute('position'), col = g.getAttribute('color'), shape = g.getAttribute('aShape')
        const name = `look ${look} layer ${li}${g === far ? ' far' : ''}`, parts = new Map<number, { n: number; x: number; z: number }>()
        for (let i = 0; i < pos.count; i++) {
          const packed = col.itemSize > 3 ? col.getW(i) : 0, foot = unpackTrackFoot(packed), at = [pos.getX(i), pos.getZ(i)]
          const line = sumOf(axis, new Map<unknown, number[]>([[own.flat, at], [own.foot, [foot.x, foot.z]], [own.tint, [shape.getY(i)]], [own.sway, [shape.getX(i)]], [own.stands, [standing(spec.stands)]]]))
          const x = at[0] - line[0], z = at[1] - line[1], off = Math.hypot(x, z)
          // The widest things that open about one line are a flower head and a fern's leaflets. An anemone's
          // arms opened from its stalk like an umbrella, half a metre, before each had a line of its own.
          if (pos.getY(i) > 0) expect(off, `${name} vertex ${i}`).toBeLessThan(0.27)
          // A mat's blades lean every way, so what must hold still is each tip.
          if (spec.stands === 'blades' && shape.getX(i) >= 1) expect(off, `${name} tip ${i}`).toBeLessThan(0.002)
          const part = parts.get(packed) ?? { n: 0, x: 0, z: 0 }
          parts.set(packed, { n: part.n + 1, x: part.x + x, z: part.z + z })
        }
        // A part opens evenly to both sides. One narrowed to the wrong line has all of itself on one side of it.
        for (const { n, x, z } of parts.values()) expect(Math.hypot(x, z) / n, name).toBeLessThan(0.08)
      }
    })
  })
})

type Drawn = { kind: string; spec: LayerSpec; allBatches: { shape: THREE.BufferGeometry; drawn: number; paramArr: Float32Array; mesh: THREE.Mesh }[] }

describe.each([['swamp', 562949], ['alpine', 894493], ['volcanic', 7]] as const)('the plants that stand on %s', (planet, seed) => {
  let data: TerrainData
  beforeAll(() => {
    applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
    data = generateTerrain(seed, currentTerrainSettings())
  })
  afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))
  it.each([['merged', true], ['one draw a shape', false]] as const)('have a shader that builds, %s', (_name, merge) => {
    const camera = new THREE.PerspectiveCamera(), start = data.layout.spawns[0]
    camera.position.set(start.x, 0, start.z)
    const cover = new GroundCover(new THREE.Scene(), new HeightSampler(data), camera, () => 1, null, undefined, merge)
    try {
      cover.setLevel(2)
      cover.sliceMs = Infinity
      cover.update(1 / 60)
      const layers = (cover as unknown as { layers: Drawn[] }).layers.filter((l) => l.kind !== 'motes')
      // What is planted here, at the size it is planted: nothing that tall may shrink.
      for (const [i, { spec, allBatches }] of layers.entries()) for (const b of allBatches) for (let k = 0; k < b.drawn; k++) {
        const tall = b.paramArr[k * 4 + 1] * plantTop(b.shape)
        if (isPlant(spec) && tall > TALL) { expect(spec.stands, `layer ${i}, ${tall.toFixed(2)} m tall`).toBeDefined(); break }
      }
      const meshes = merge ? [cover.mergedDraw!.mesh] : layers.map((l) => l.allBatches[0].mesh)
      for (const mesh of meshes) expect(validateShaderMesh(mesh, { backends: merge ? ['wgsl'] : ['wgsl', 'glsl'] })).toEqual([])
    } finally { cover.dispose() }
  })
})
