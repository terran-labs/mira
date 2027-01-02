/**
 * Issue 1451, owner 27 December 2026, on the Mire: "Why do you have all the Meyer plants growing larger as
 * I drive towards them?"
 *
 * Bugs this catches, on every world: a visible plant or stone that grows as the player drives up,
 * a stone that opens like a blade, a plant whose blade or stalk does not
 * name its foot, so it slides sideways over the ground while it opens; near blades that sprout inside a
 * plant already standing; and a shader for them that no device would build.
 */
import * as THREE from 'three/webgpu'
import { float, vec2 } from 'three/tsl'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { presetCell } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { FLORA, type LayerSpec } from '../../src/world/terrain/flora'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { GroundCover, coverHeights, grassDetailEnd, layerShapes, narrows, plantAxis, plantCoverage, plantSize, plantTop, standing } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { unpackTrackFoot } from '../../src/world/terrain/swish'
import { validateShaderMesh } from '../lib/shaderScope'
import { runShader, sumOf } from '../lib/shaderSum'

const LOOKS = Object.keys(FLORA).map(Number)
// Screen height at the nearest end of the arrival band, with the default 80 degree orbit lens.
// Count the whole mesh even where the ground hides its foot.
function checkGrowth(spec: LayerSpec, height: number, lake: boolean, name: string) {
  if (spec.motes) return
  for (const [profile, level, pixels] of [['mobile', 2, 717 * 0.9], ['desktop', 3, 900]] as const) {
    const reach = spec.n * spec.spacing * 0.5 * Number(presetCell('cover.reach', level, profile))
    const end = lake ? Number(presetCell('cover.lakeThin', level, profile)) : 0.5
    const dots = height * pixels / (2 * reach * (end - 0.2) * Math.tan(40 * Math.PI / 180))
    if (!spec.stands) expect(dots, `${name} on ${profile}`).toBeLessThanOrEqual(6)
  }
}

describe('visible ground cover keeps its height while it comes into reach', () => {
  it('keeps the inner 60% of every plant solid, even at the shortest phone reach', () => {
    // All shapes in a layer share the reach distribution. Exercise both ends of it.
    const ends = new Set<number>()
    for (const look of LOOKS) for (const lake of look === 2 ? [false, true] : [false]) {
      for (const spec of FLORA[look].layers(510, lake)) {
        if (spec.motes || spec.stands === 'stone') continue
        for (const profile of ['mobile', 'desktop'] as const) for (const level of [0, 1, 2, 3, 4, 5] as const) {
          const reach = spec.n * spec.spacing * 0.5 * Number(presetCell('cover.reach', level, profile))
          if (!reach) continue
          const thin = lake ? Math.min(0.9, Math.max(0.5, Number(presetCell('cover.lakeThin', level, profile)))) : 0.5
          ends.add(reach * thin)
          ends.add(reach * 0.95)
        }
      }
    }
    expect(ends.size).toBeGreaterThan(0)
    for (const end of ends) {
      const [solid, gone] = runShader(() => vec2(plantCoverage(float(end), float(end * 0.6)), plantCoverage(float(end), float(end))))
      expect(solid, `reach ${end} m`).toBeCloseTo(1, 6)
      expect(gone).toBe(0)
    }
  })

  // The glacial Alpine plants by the ground's own rules, so its plants are measured where they stand, below.
  it('never shrinks a layer taller than six dots on either screen', () => {
    for (const look of LOOKS) {
      const heights = coverHeights(look)
      FLORA[look].layers(100).forEach((spec, i) => {
        checkGrowth(spec, heights[i].capped, false, `look ${look} layer ${i}`)
      })
    }
  })

  it('keeps every stone at full height and width throughout its arrival, even away from the spawn pad', () => {
    for (const look of LOOKS) for (const lake of look === 2 ? [false, true] : [false]) {
      for (const spec of FLORA[look].layers(100, lake)) {
        if (!spec.growsOnRock || spec.forestFloor === 'litter') continue
        const mode = float(standing(spec.stands))
        for (const d of [39.99, 38, 35, 32, 30]) {
          const [size, opens] = runShader(() => {
            const p = plantSize({ full: float(1.3), d: float(d), goneAt: float(40), dReach: float(50), invBandReach: float(0.1), glow: float(0), stands: mode })
            return vec2(p.size, narrows(p.come, mode))
          })
          expect([size, opens], `look ${look}, lake ${lake} at ${d} m`).toEqual([1.3, 0])
        }
      }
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
      if (!spec.stands || spec.stands === 'stone') return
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
      for (const [i, { spec, allBatches }] of layers.entries()) for (const b of allBatches) {
        let scale = 0
        for (let k = 0; k < b.drawn; k++) scale = Math.max(scale, b.paramArr[k * 4 + 1])
        checkGrowth(spec, scale * plantTop(b.shape), planet === 'alpine', `layer ${i}`)
      }
      const meshes = merge ? [cover.mergedDraw!.mesh] : layers.map((l) => l.allBatches[0].mesh)
      for (const mesh of meshes) expect(validateShaderMesh(mesh, { backends: merge ? ['wgsl'] : ['wgsl', 'glsl'] })).toEqual([])
    } finally { cover.dispose() }
  })
})
