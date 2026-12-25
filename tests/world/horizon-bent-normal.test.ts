/**
 * 8-direction heightfield horizon sky visibility & bent-normal valley bounce
 * (src/world/terrain/cavity.ts, src/world/terrain/clipmapField.ts).
 *
 * Verifies:
 *  - Flat plains, uniform slopes, and ridge crests keep skyVis = 1 and bentXZ = (0, 0).
 *  - Symmetric craters darken skyVis (>= AO_LEAST), keep bentXZ near 0, and raise valley enclosure.
 *  - An asymmetric cliff wall tilts bentXZ strongly toward the open sky quadrant.
 *  - packHorizonRgba encodes neutral values cleanly and clamps non-finite inputs.
 *  - ClipmapField horizonAtlas stays strictly in the vertex stage (0 new fragment textures, #772).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { lightAtmosphericGI, params } from '../../shared/params'
import { AO_LEAST, bakeCavity, packHorizonRgba } from '../../src/world/terrain/cavity'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { TerminatorSkyLight } from '../../src/world/sky/terminatorNodes'

afterEach(() => {
  params.set(lightAtmosphericGI.def.id, lightAtmosphericGI.def.default)
})

function ground(n: number, at: (x: number, z: number) => number) {
  const resolution = n + 1, cell = 4, heights = new Float32Array(resolution * resolution)
  for (let z = 0; z < resolution; z++) {
    for (let x = 0; x < resolution; x++) {
      heights[z * resolution + x] = at((x % n - n / 2) * cell, (z % n - n / 2) * cell)
    }
  }
  return { resolution, cell, heights }
}

const middle = (n: number) => (n / 2) * n + n / 2

describe('8-direction horizon sky visibility & bent normal', () => {
  it('leaves plains, uniform slopes, and ridge crests unoccluded with zero bent tilt', () => {
    for (const land of [ground(64, () => 15), ground(64, x => x * 0.3)]) {
      const f = bakeCavity(land)
      for (let z = 20; z < 44; z++) {
        for (let x = 20; x < 44; x++) {
          const i = z * 64 + x
          expect(f.skyVis[i]).toBeCloseTo(1, 5)
          expect(Math.abs(f.bentX[i])).toBeLessThan(1e-4)
          expect(Math.abs(f.bentZ[i])).toBeLessThan(1e-4)
          expect(f.enclosure[i]).toBeLessThan(1e-4)
        }
      }
    }
    const ridge = bakeCavity(ground(96, x => 45 * Math.exp(-(x * x) / (2 * 16 * 16))))
    expect(ridge.skyVis[middle(96)]).toBeCloseTo(1, 5)
    expect(Math.abs(ridge.bentX[middle(96)])).toBeLessThan(1e-4)
  })

  it('darkens symmetric crater floors cleanly above AO_LEAST with centered bent normal', () => {
    const crater = bakeCavity(ground(96, (x, z) => 55 - 55 * Math.exp(-(x * x + z * z) / (2 * 26 * 26))))
    const m = middle(96)
    expect(crater.skyVis[m]).toBeLessThan(0.85)
    expect(crater.skyVis[m]).toBeGreaterThanOrEqual(AO_LEAST - 1e-6)
    expect(Math.abs(crater.bentX[m])).toBeLessThan(0.05)
    expect(Math.abs(crater.bentZ[m])).toBeLessThan(0.05)
    expect(crater.enclosure[m]).toBeGreaterThan(0.25)
  })

  it('tilts bent normal away from a tall West cliff toward the open East sky', () => {
    // Tall plateau for x < 0, open valley floor for x >= 0.
    const cliff = bakeCavity(ground(96, x => (x < 0 ? 50 : 0)))
    // Sample just East of the cliff foot (x = +8 m => index 50, z = 48).
    const idx = 48 * 96 + 50
    expect(cliff.skyVis[idx]).toBeLessThan(0.92)
    expect(cliff.bentX[idx]).toBeGreaterThan(0.18)
    expect(Math.abs(cliff.bentZ[idx])).toBeLessThan(0.05)
    expect(cliff.enclosure[idx]).toBeGreaterThan(0.15)
  })

  it('packs neutral and wild horizon values safely into RGBA8', () => {
    const rgba = packHorizonRgba({
      n: 2,
      skyVis: new Float32Array([1, AO_LEAST, NaN, 2]),
      bentX: new Float32Array([0, 0.5, Infinity, -2]),
      bentZ: new Float32Array([0, -0.5, -Infinity, 2]),
      enclosure: new Float32Array([0, 0.6, NaN, 3]),
    })
    // Cell 0 is exact neutral [128, 128, 255, 0].
    expect(Array.from(rgba.slice(0, 4))).toEqual([128, 128, 255, 0])
    // Cell 1 decodes back close to (0.5, -0.5, AO_LEAST, 0.6).
    expect((rgba[4] - 128) / 127).toBeCloseTo(0.5, 2)
    expect((rgba[5] - 128) / 127).toBeCloseTo(-0.5, 2)
    expect(rgba[6] / 255).toBeCloseTo(AO_LEAST, 2)
    expect(rgba[7] / 255).toBeCloseTo(0.6, 2)
    // Wild cells stay finite in 0..255.
    for (const b of rgba) { expect(b).toBeGreaterThanOrEqual(0); expect(b).toBeLessThanOrEqual(255) }
    // When weather.lightMap already owns wide-sky occlusion (omitSkyVis = true), channel B stays 255
    // so sky visibility is never double-darkened while bentXZ and enclosure remain intact.
    const noDouble = packHorizonRgba({
      n: 2,
      skyVis: new Float32Array([0.5, AO_LEAST, 0.4, 0.6]),
      bentX: new Float32Array([0, 0.5, -0.5, 0]),
      bentZ: new Float32Array([0, -0.5, 0.5, 0]),
      enclosure: new Float32Array([0, 0.6, 0.8, 0.2]),
    }, true)
    expect([noDouble[2], noDouble[6], noDouble[10], noDouble[14]]).toEqual([255, 255, 255, 255])
    expect((noDouble[4] - 128) / 127).toBeCloseTo(0.5, 2)
    expect(noDouble[7] / 255).toBeCloseTo(0.6, 2)
  })

  it('binds horizonAtlas strictly in the vertex stage when ON and emits zero SH/horizon nodes when OFF', () => {
    const buildShaders = (giValue: number) => {
      params.set(lightAtmosphericGI.def.id, giValue)
      const field = new ClipmapField()
      const groundMat = createTerrainMaterial(field.nodes())
      const scene = new T.Scene()
      const camera = new T.PerspectiveCamera()
      const hemi = new TerminatorSkyLight(0xffffff, 0x444444, 1)
      scene.add(hemi)
      const geo = new T.PlaneGeometry(4, 4, 2, 2)
      const mesh = new T.Mesh(geo, groundMat.material)
      scene.add(mesh)
      const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      Object.assign(renderer.backend, { renderer })
      renderer.hasFeature = () => true
      ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
      try {
        const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
          scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; vertexShader: string; fragmentShader: string
        }
        b.scene = scene
        b.camera = camera
        b.lightsNode = new T.LightsNode().setLights([hemi])
        b.build()
        return { vertex: b.vertexShader, fragment: b.fragmentShader }
      } finally {
        scene.remove(mesh, hemi)
        groundMat.dispose()
        field.dispose()
        geo.dispose()
        hemi.dispose()
      }
    }

    const on = buildShaders(1)
    const off = buildShaders(0)
    const vertOn = [...on.vertex.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)]
    const fragOn = [...on.fragment.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)]
    const vertOff = [...off.vertex.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)]
    const fragOff = [...off.fragment.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)]

    // ON path: vertex binds atlas + horizonAtlas; fragment binds ZERO extra textures vs OFF.
    expect(vertOn.length).toBe(vertOff.length + 1)
    expect(fragOn.length).toBe(fragOff.length)
    expect(on.fragment).toContain('shDirDeltaF16')
    expect(on.fragment).toContain('vClipHorizon')

    // OFF path: emits today's exact shipped shader with zero SH or horizon nodes.
    expect(off.fragment).not.toContain('shDirDeltaF16')
    expect(off.fragment).not.toContain('vClipHorizon')
    expect(off.vertex).not.toContain('vClipHorizon')
  })
})
