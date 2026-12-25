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
import { lightAtmosphericGI, lightValleyBounce, params } from '../../shared/params'
import { AO_LEAST, bakeHorizon, packHorizonRgba } from '../../src/world/terrain/cavity'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { TerminatorSkyLight } from '../../src/world/sky/terminatorNodes'
import { createWaterSurface } from '../../src/world/water/surface'
import { qualityLevel, qualityProfile } from '../../src/core/quality'

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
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
  it('defaults both new parameters strictly to OFF (0)', () => {
    expect(lightAtmosphericGI.def.default).toBe(0)
    expect(lightValleyBounce.def.default).toBe(0)
  })

  it('leaves plains, uniform slopes, and ridge crests unoccluded with zero bent tilt', () => {
    for (const land of [ground(64, () => 15), ground(64, x => x * 0.3)]) {
      const f = bakeHorizon(land)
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
    const ridge = bakeHorizon(ground(96, x => 45 * Math.exp(-(x * x) / (2 * 16 * 16))))
    expect(ridge.skyVis[middle(96)]).toBeCloseTo(1, 5)
    expect(Math.abs(ridge.bentX[middle(96)])).toBeLessThan(1e-4)
  })

  it('darkens symmetric crater floors cleanly above AO_LEAST with centered bent normal', () => {
    const crater = bakeHorizon(ground(96, (x, z) => 55 - 55 * Math.exp(-(x * x + z * z) / (2 * 26 * 26))))
    const m = middle(96)
    expect(crater.skyVis[m]).toBeLessThan(0.85)
    expect(crater.skyVis[m]).toBeGreaterThanOrEqual(AO_LEAST - 1e-6)
    expect(Math.abs(crater.bentX[m])).toBeLessThan(0.05)
    expect(Math.abs(crater.bentZ[m])).toBeLessThan(0.05)
    expect(crater.enclosure[m]).toBeGreaterThan(0.25)
  })

  it('tilts bent normal away from a tall West cliff toward the open East sky', () => {
    const cliff = bakeHorizon(ground(96, x => (x < 0 ? 50 : 0)))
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
    expect(Array.from(rgba.slice(0, 4))).toEqual([128, 128, 255, 0])
    expect((rgba[4] - 128) / 127).toBeCloseTo(0.5, 2)
    expect((rgba[5] - 128) / 127).toBeCloseTo(-0.5, 2)
    expect(rgba[6] / 255).toBeCloseTo(AO_LEAST, 2)
    expect(rgba[7] / 255).toBeCloseTo(0.6, 2)
    for (const b of rgba) { expect(b).toBeGreaterThanOrEqual(0); expect(b).toBeLessThanOrEqual(255) }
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

  it('emits zero SH/horizon nodes on ground and water when OFF, and respects texture/UBO/50k budgets when ON', () => {
    const buildGround = (giValue: number) => {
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

    const buildWater = (profile: number, giValue: number) => {
      params.set(qualityProfile.def.id, profile)
      params.set(qualityLevel.def.id, 3)
      params.set(lightAtmosphericGI.def.id, giValue)
      const water = createWaterSurface('sea')
      const scene = new T.Scene()
      const camera = new T.PerspectiveCamera()
      const hemi = new TerminatorSkyLight(0xffffff, 0x444444, 1)
      scene.add(hemi)
      const geo = new T.PlaneGeometry(4, 4, 2, 2)
      const mesh = new T.Mesh(geo, water.material)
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
        water.material.dispose()
        geo.dispose()
        hemi.dispose()
      }
    }

    const gOn = buildGround(1)
    const gOff = buildGround(0)
    const countTex = (src: string) => [...src.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].length
    const countUbo = (src: string) => (src.match(/var<uniform>/g) ?? []).length

    // Ground ON vs OFF: +1 vertex texture (horizonAtlas), +0 fragment textures (#772), +0 UBOs (#892).
    expect(countTex(gOn.vertex)).toBe(countTex(gOff.vertex) + 1)
    expect(countTex(gOn.fragment)).toBe(countTex(gOff.fragment))
    expect(countUbo(gOn.fragment)).toBe(countUbo(gOff.fragment))
    expect(gOn.fragment).toContain('shDirDeltaF16')
    expect(gOn.fragment).toContain('vClipHorizon')
    expect(gOff.fragment).not.toContain('shDirDeltaF16')
    expect(gOff.fragment).not.toContain('vClipHorizon')
    expect(gOff.vertex).not.toContain('vClipHorizon')

    // Mobile f16 sea water uses custom mobileSeaResult (no scene hemisphere light): 0 extra bytes,
    // 0 extra textures, 0 extra UBOs, and strictly <= 50,000 chars whether GI is OFF or ON.
    const mwOn = buildWater(1, 1)
    const mwOff = buildWater(1, 0)
    expect(countTex(mwOn.fragment)).toBe(countTex(mwOff.fragment))
    expect(countUbo(mwOn.fragment)).toBe(countUbo(mwOff.fragment))
    expect(mwOn.fragment.length).toBeLessThanOrEqual(50_000)
    expect(mwOn.fragment.length).toBe(mwOff.fragment.length)
    expect(mwOff.fragment).not.toContain('shDirDeltaF16')

    // Desktop PBR water uses TerminatorSkyLight: picks up SH GI when ON (+0 textures, +0 UBOs)
    // and emits zero SH nodes when OFF.
    const dwOn = buildWater(0, 1)
    const dwOff = buildWater(0, 0)
    expect(countTex(dwOn.fragment)).toBe(countTex(dwOff.fragment))
    expect(countUbo(dwOn.fragment)).toBe(countUbo(dwOff.fragment))
    expect(dwOn.fragment).toContain('shDirDeltaF16')
    expect(dwOff.fragment).not.toContain('shDirDeltaF16')
  })
})
