/**
 * Issue #1237: diving in an older Alpine lake, the pondweed on the bed was one flat bright green from
 * tip to foot, and each clump stood on a white block where it met the stones. The bed around it had
 * darkened two metres down; the plants had not, as if no water lay over them.
 *
 * Two causes, each held here:
 *  - The clumps were tinted about three times brighter than any submerged leaf, with no shade for
 *    depth, while the lake bed steps down and turns greener with depth (lakeShade.ts).
 *  - A plant's foot fades into the bed's colour (terrain.vegBlend), and that colour came from the
 *    generic seabed: soil with the pale shore strand, not the Sierra lake's dark silt. Pale feet.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { applyPlanet } from '../../src/world/planets'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LAKE_DEEP_SHADE, LAKE_DEEP_TO, LAKE_SILT, lakeDeepShade } from '../../src/world/terrain/lakeShade'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SEAGRASS_ROOT_COLOUR, SEAGRASS_TIP_COLOUR, SeabedLife, buildSeabedLifeLayout, pondweedTint } from '../../src/world/terrain/SeabedLife'
import { LOOK_ALPINE, currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { sharedTerrain } from '../world/sharedTerrain'

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  applyPlanet('volcanic', 1)
})

const SEED = 373048
/** Green leaves reflect at most about a fifth of the light in any band; a submerged one less. */
const LEAF_MOST = 0.2
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** A fresh Alpine world at `revision`: 0 and 1 are the older lakes saved worlds and old links keep. */
function alpineWorld(revision: number) {
  applyPlanet('alpine', SEED)
  for (const [k, v] of Object.entries(ALPINE_SIERRA_SETTINGS)) params.set(k, v)
  params.set('terrain.alpineRevision', revision)
  if (revision < 2) {
    params.set('terrain.alpineGeomorph', 0)
    params.set('terrain.alpineRiverBanks', 0)
  }
  return sharedTerrain(SEED, currentTerrainSettings())
}

/** The water surface over a clump: the glacial lake at 0 on the older worlds, its own lake on revision 2. */
function surfaceOver(data: ReturnType<typeof alpineWorld>, x: number, z: number): number {
  return data.settings.alpineRevision === 2 ? lavaSurfaceAt(data.lava, x, z, -80) : 0
}

describe('#1237 pondweed under Alpine lakes takes the water\'s light', () => {
  for (const revision of [0, 1, 2]) {
    it(`Alpine ${SEED} revision ${revision}: no brighter than a real leaf, green, and darker deeper down`, () => {
      const data = alpineWorld(revision)
      const grass = buildSeabedLifeLayout(data, 0, 1, false, false).grass
      // The lake keeps its weed, or the test proves nothing.
      expect(grass.length).toBeGreaterThan(30)
      const shallow: number[] = [], deep: number[] = []
      for (const g of grass) {
        const tip = SEAGRASS_TIP_COLOUR.map((c, i) => c * [g.r, g.g, g.b][i])
        expect(Math.max(...tip), `clump at ${g.x.toFixed(1)}, ${g.z.toFixed(1)}`).toBeLessThanOrEqual(LEAF_MOST)
        expect(g.g).toBeGreaterThan(g.r)
        expect(g.g).toBeGreaterThan(g.b)
        const middle = surfaceOver(data, g.x, g.z) - g.y - 0.5 * g.scale
        if (middle < 0.3) shallow.push(g.g)
        else if (middle > LAKE_DEEP_TO) deep.push(g.g)
      }
      // Where the lake has both, its deep weed is the darker on the whole.
      if (shallow.length > 20 && deep.length > 20) {
        const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length
        expect(mean(deep)).toBeLessThan(mean(shallow) * 0.85)
      }
    })
  }

  it('never brightens a clump with depth, and shades a deep one as the bed is shaded', () => {
    for (const bright of [0, 0.5, 1]) for (const shift of [0, 0.5, 1]) for (const height of [0.4, 1.2, 2.3]) {
      let last = pondweedTint(bright, shift, 0, height)
      for (let depth = 0.1; depth <= 12; depth += 0.1) {
        const now = pondweedTint(bright, shift, depth, height)
        expect(now.r).toBeLessThanOrEqual(last.r + 1e-12)
        expect(now.g).toBeLessThanOrEqual(last.g + 1e-12)
        expect(now.b).toBeLessThanOrEqual(last.b + 1e-12)
        last = now
      }
      const top = pondweedTint(bright, shift, 0, height)
      const low = pondweedTint(bright, shift, LAKE_DEEP_TO + height, height)
      expect(low.g / top.g).toBeCloseTo(LAKE_DEEP_SHADE[1], 6)
    }
  })

  it('roots every clump about as dark as the lake bed it stands in', () => {
    // The bed's mean tone at the clump's foot: the silt the stones fade to, darkened with depth.
    // Before #1237 a root reflected four to five times what the bed beside it did.
    const mean = new THREE.Color(LAKE_SILT.mean)
    for (const revision of [0, 1, 2]) {
      const data = alpineWorld(revision)
      for (const g of buildSeabedLifeLayout(data, 0, 1, false, false).grass) {
        const depth = surfaceOver(data, g.x, g.z) - g.y
        const [sr, sg, sb] = lakeDeepShade(depth)
        const bed = luma(mean.r * sr, mean.g * sg, mean.b * sb)
        const root = luma(SEAGRASS_ROOT_COLOUR[0] * g.r, SEAGRASS_ROOT_COLOUR[1] * g.g, SEAGRASS_ROOT_COLOUR[2] * g.b)
        expect(root, `revision ${revision} clump ${depth.toFixed(2)} m down`).toBeLessThanOrEqual(bed * 2)
      }
    }
  })

  it('builds the seabed plant shader on a Sierra lake in WGSL and GLSL, with no texture of its own', () => {
    const data = alpineWorld(1)
    const look = createTerrainMaterial()
    look.setLook(LOOK_ALPINE, false, false, 400, false, true, 4)
    const scene = new THREE.Scene()
    const life = new SeabedLife(scene, new HeightSampler(data), undefined, undefined, look)
    try {
      let mesh: THREE.Mesh | undefined
      scene.traverse(o => { if (!mesh && o.name === 'seabed-grass') mesh = o as THREE.Mesh })
      expect(mesh).toBeTruthy()
      const wgsl = buildStages(mesh!, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      // The lake bed at the plants' feet is computed, not sampled (AGENTS.md: generate it). The one
      // lookup the shader holds is three's own lighting table, read by roughness and view angle.
      const samples = [...wgsl.fragment.matchAll(/textureSample\w*\(\s*\w+\s*,\s*\w+\s*,\s*([^\n]*)/g)].map(m => m[1])
      expect(samples.length).toBeLessThanOrEqual(1)
      for (const coords of samples) {
        // Three r188 can bind the lookup coordinates to a WGSL let before sampling.
        const name = /^(\w+)\s*[,)]/.exec(coords)?.[1]
        const expression = name
          ? wgsl.fragment.match(new RegExp('\\blet\\s+' + name + '\\s*=\\s*([^;]+);'))?.[1]
          : coords
        expect(expression).toMatch(/^vec2<f32>\(\s*Roughness\b/)
      }
      const glsl = buildStages(mesh!, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      life.dispose()
      look.dispose()
    }
  })
})
