/**
 * A landlocked world's lakes colour their beds and banks by their own waterline (#762). What must
 * stay true:
 *  - A landlocked Alpine world hands the ground every inland lake and tarn, at its own surface and
 *    radius, at most INLAND_WATER_MAX. (Lake beds coloured as meadow: green patches from the
 *    arrival's descent instead of water.)
 *  - A sea world and the glacial basin hand it none, so their ground keeps the sea's waterline
 *    exactly. (Every other world's shore shading moving.)
 *  - The ground shader that reads the lakes declares the same sampled textures with lakes as without:
 *    they ride in uniforms. (#772: one more texture and the ground vanishes on a 16-texture device.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { INLAND_WATER_MAX, createTerrainMaterial, inlandWaterFor } from '../../src/world/terrain/material'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

const sierra = (revision: number) => ({ ...currentTerrainSettings(), alpineAscent: 1, alpineRelief: 4, alpineRevision: revision, landlocked: 0 })

/** The fragment shader's sampled texture declarations for a plain mesh in `material`. */
function fragmentTextures(material: T.Material): string[] {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), material)
  const scene = new T.Scene()
  scene.add(mesh)
  const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
  b.scene = scene; b.camera = new T.PerspectiveCamera(); b.lightsNode = new T.LightsNode()
  b.build()
  return [...b.fragmentShader.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1]).sort()
}

describe('inland lakebed shading (#762)', () => {
  it('hands a landlocked world\'s lakes to the ground, and no other world\'s', () => {
    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const data = generateTerrain(373048, sierra(2))
    const inland = inlandWaterFor(data, -80, 1)
    expect(inland.length).toBeGreaterThanOrEqual((data.inlandLakes ?? []).length)
    expect(inland.length).toBeLessThanOrEqual(INLAND_WATER_MAX)
    for (const l of data.inlandLakes ?? []) {
      expect(inland.some(b => b.x === l.x && b.z === l.z && b.radius === l.radius && b.surface === l.surface), `lake at (${l.x}, ${l.z})`).toBe(true)
    }
    // The pool on the central peak is included too, so its bed gets cobbles and damp rims.
    const peak = data.lava.lake!
    expect(peak, 'a pool on the central peak').toBeTruthy()
    expect(inland.some(b => b.x === peak.x && b.z === peak.z && b.surface === peak.surface), 'the pool on the central peak').toBe(true)
    expect(inlandWaterFor(generateTerrain(373048, sierra(1)), 0, 1), 'the glacial basin').toEqual([])
    applyPlanet('archipelago', 1, { nameSeed: 1, fresh: true })
    expect(inlandWaterFor(generateTerrain(1, currentTerrainSettings()), 0, 1), 'a sea world').toEqual([])
  }, 60_000)

  it('reads the lakes from uniforms, adding no sampled texture', () => {
    const look = createTerrainMaterial()
    look.setLook(2, true, false, 300, false, true, 4)
    const without = fragmentTextures(look.material)
    look.setInlandWater([{ x: 10, z: 20, radius: 85, surface: 10 }, { x: -300, z: 400, radius: 48, surface: 72 }])
    look.material.needsUpdate = true
    expect(fragmentTextures(look.material)).toEqual(without)
    look.dispose()
  }, 60_000)
})
