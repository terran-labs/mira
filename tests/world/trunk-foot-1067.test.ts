/**
 * Trunks and plant bases rooted in the ground (#1067, `terrain.vegFootHeight`). The owner, 24 December
 * 2026: "I don't love it when the bark of glowing trees fails to match the terrain they are planted in."
 * Each test names the fault a player would see if it failed. None pins a tuned number.
 */
import * as THREE from 'three/webgpu'
import { attribute, float } from 'three/tsl'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fireSurface } from '../../src/world/terrain/fireFlora/surface'
import { desertSurface } from '../../src/world/terrain/biomeFlora/biomeFloraMaterial'
import { ClipmapField, GroundReader } from '../../src/world/terrain/clipmapField'
import { coniferLeafShare, coniferMaterial } from '../../src/world/terrain/conifers/coniferMaterial'
import { SPECIES } from '../../src/world/terrain/forest'
import { createTerrainMaterial, type FootLayers, type TerrainMaterial } from '../../src/world/terrain/material'
import { createGlacialFloraMaterial } from '../../src/world/terrain/glacialFlora/glacialMaterial'
import { surface as mireSurface } from '../../src/world/terrain/mireFlora/surface'
import { bloomSurface } from '../../src/world/terrain/starBloom/bloomSurface'
import { treeShape } from '../../src/world/terrain/trees'
import { createTropicLandMaterial } from '../../src/world/terrain/tropicFlora/tropicMaterial'
import { footShare, rootInGround, setFootGround } from '../../src/world/terrain/vegBlend'
import { pixelInputs } from '../lib/pixelInputs'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const atlas = () => new THREE.DataTexture(new Uint8Array([90, 80, 128, 255]), 1, 1)

/** One plant drawn as every plant is: an instanced mesh with a tint of its own. */
function planted(material: THREE.MeshStandardNodeMaterial, instanced: Record<string, number> = {}): THREE.InstancedMesh {
  const geometry = new THREE.CylinderGeometry(0.4, 0.5, 6, 6, 2).translate(0, 3, 0)
  const n = geometry.getAttribute('position').count
  const add = (name: string, size: number) => geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size).fill(0.4), size))
  add('color', 3); add('leaf', 1); add('sap', 3); add('botanics', 2); add('warmth', 1); add('tissue', 4); add('pigment', 3); add('glow', 3)
  add('openPosition', 3); add('openNormal', 3); add('motion', 4); add('vein', 3); add('bloomLight', 3)
  for (const [name, size] of Object.entries(instanced)) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(size), size))
  const mesh = new THREE.InstancedMesh(geometry, material, 1)
  mesh.setMatrixAt(0, new THREE.Matrix4())
  mesh.setColorAt(0, new THREE.Color(0.7, 0.8, 0.9))
  return mesh
}

const TARGETS = [
  { name: 'WGSL', lang: 'wgsl', Builder: THREE.WGSLNodeBuilder, features: [] },
  { name: 'WGSL f16', lang: 'wgsl', Builder: THREE.WGSLNodeBuilder, features: ['shader-f16'] },
  { name: 'GLSL', lang: 'glsl', Builder: THREE.GLSLNodeBuilder, features: [] },
] as const

describe('trunks rooted in the ground (#1067)', () => {
  let look: TerrainMaterial
  const reader = new GroundReader(), field = new ClipmapField()
  beforeAll(() => {
    look = createTerrainMaterial()
    reader.follow(field)
    setFootGround({ reader, look })
  })
  afterAll(() => { setFootGround(null); reader.dispose(); look.dispose() })

  // Bug: a line round the trunk where it meets the ground, or a trunk that never gets its bark back.
  it('is exactly the ground at the foot, its own bark at the reach, and never turns back between', () => {
    expect(footShare(0, 1.2)).toBe(0)
    expect(footShare(-0.3, 1.2)).toBe(0)
    expect(footShare(1.2, 1.2)).toBe(1)
    let last = 0
    for (let h = 0; h <= 1.2; h += 0.05) { const own = footShare(h, 1.2); expect(own).toBeGreaterThanOrEqual(last); last = own }
  })

  // Bug: the first pictures. A Glacial trunk three metres wide had its own blue back 20 cm up, a hard line on grey ground.
  it('leaves the ground gently: a hand up a trunk is still nearly all ground', () => {
    expect(footShare(0.05 * 1.2, 1.2) / 0.05).toBeLessThan(0.5)
    expect(1 - footShare(0.95 * 1.2, 1.2)).toBeLessThan(0.05)
  })

  // Bug: a brown sock on every tree, on ice, red sand and glass alike.
  it('paints no soil of its own on a trunk', () => {
    const geometry = treeShape(SPECIES.conifer)
    const colour = geometry.getAttribute('color'), position = geometry.getAttribute('position')
    // The trunk's rings come first, twelve points each, from under the ground upward.
    for (let i = 0; i < 12; i++) {
      expect(position.getY(i)).toBeLessThan(position.getY(i + 48))
      for (let c = 0; c < 3; c++) expect(colour.getComponent(i, c)).toBeCloseTo(colour.getComponent(i + 48, c), 5)
    }
  })

  const layerSets: Record<string, FootLayers> = {
    trees: { alpine: true, badlands: true, shore: true }, glacial: { glacial: true }, fire: { fire: true }, shore: { shore: true },
  }
  const plants: Record<string, { make: () => THREE.MeshStandardNodeMaterial; instanced?: Record<string, number>; glows?: boolean }> = {
    ...Object.fromEntries(Object.entries(layerSets).map(([name, layers]) => [`plain bark on ${name}`, {
      make: () => { const m = new THREE.MeshStandardNodeMaterial({ vertexColors: true }); rootInGround(m, { layers }); return m },
    }])),
    conifer: { make: () => {
      const m = coniferMaterial(atlas(), { fade: true })
      rootInGround(m, { layers: layerSets.trees, wood: float(1).sub(coniferLeafShare(m)) })
      return m
    } },
    desert: { make: () => desertSurface(atlas(), false).mat, glows: true },
    tropic: { make: () => createTropicLandMaterial(atlas(), false), glows: true },
    fire: { make: () => {
      const { material } = fireSurface(atlas(), false, new THREE.Vector3(0, 1, 0))
      rootInGround(material, { layers: layerSets.fire })
      return material
    }, glows: true },
    mire: { make: () => mireSurface(atlas()).material, glows: true },
    glacial: { make: () => {
      const { material } = createGlacialFloraMaterial(atlas())
      rootInGround(material, { layers: layerSets.glacial, wood: float(1).sub(attribute('tissue', 'vec4').z.max(0)) })
      return material
    }, glows: true },
    'star bloom': { make: () => bloomSurface(atlas()).material, instanced: { bloomPose: 4 }, glows: true },
  }
  for (const [name, plant] of Object.entries(plants)) for (const target of TARGETS) {
    it(`${name}: builds for ${target.name}, reads the ground in the vertex stage and tints it by nothing`, () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      const mesh = planted(plant.make(), plant.instanced)
      try {
        const { vertex, fragment } = buildStages(mesh, target.Builder as typeof THREE.WGSLNodeBuilder, target.features)
        expect(said.mock.calls.map((c) => String(c[0])).filter((m) => /TSL|THREE|Renderer/.test(m))).toEqual([])
        expect(shaderScopeErrors(vertex, fragment, target.lang)).toEqual([])
        // Bug: the plant does not draw at all. These calls are not allowed in a vertex shader.
        expect(vertex).not.toMatch(/\b(?:dpdx|dpdy|fwidth|dFdx|dFdy|textureSample|textureSampleBias|textureSampleGrad|textureGrad)\s*\(/)
        expect(vertex).toMatch(/vFootGround\s*=/)
        // Bug: a foot in the ground's own colour but lit like a wall, so the join shows as a step of light.
        expect(fragment).toMatch(/vFootStand\s*\.zw/)
        // Bug: the ground at the foot is multiplied by the plant's own tint, and reads as ground squared (#728).
        const writes = [...fragment.matchAll(/\bDiffuseColor\s*=\s*[^;]+;/g)].map((m) => m[0])
        const tinted = writes.findIndex((w) => /vInstanceColor/.test(w)), rooted = writes.findIndex((w) => /footOwn/.test(w))
        expect(tinted).toBeGreaterThanOrEqual(0)
        expect(rooted).toBeGreaterThan(tinted)
        expect(writes[rooted]).not.toMatch(/vInstanceColor/)
        // Bug: a trunk that glows where it meets dark ground.
        if (plant.glows) expect(fragment).toMatch(/EmissiveColor\s*=\s*[^;]*footOwn/)
      } finally {
        said.mockRestore()
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
      }
    })
  }

  // Bug: a browser refuses a pixel shader with one input too many and never draws the plant. Desktop Alpine lost every
  // conifer branch ("17 inputs exceeds the maximum (16)"), and several of these plants have none to spare.
  const counts: string[] = []
  afterAll(() => console.info(`pixel inputs, foot and all: ${counts.join(', ')}`))
  for (const [name, plant] of Object.entries(plants)) for (const backend of ['webgpu', 'webgl2'] as const) {
    it(`${name}: takes no more pixel inputs than ${backend} allows, under the game's own shadows, fog and motion`, () => {
      const mesh = planted(plant.make(), plant.instanced)
      try {
        const { used, limit, names } = pixelInputs(mesh, backend)
        counts.push(`${name} ${backend} ${used} of ${limit}`)
        expect(names.some((n) => /vFootGround/.test(n))).toBe(true)
        expect(used, names.join(' ')).toBeLessThanOrEqual(limit)
      } finally { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose() }
    })
  }

  // Bug: a fir's foot stood bright meadow green on the dark needle litter under its own crown.
  it('asks how much crown stands over the ground, so a foot in a wood is as dark as the forest floor', () => {
    const asked = new Set<PropertyKey>()
    const watched = { on: reader.on, read: (xz: unknown) => new Proxy(reader.read(xz), { get: (r, k) => { asked.add(k); return Reflect.get(r, k) } }) }
    setFootGround({ reader: watched as unknown as GroundReader, look })
    const material = coniferMaterial(atlas(), { fade: true })
    rootInGround(material, { layers: layerSets.trees })
    const mesh = planted(material)
    try { buildStages(mesh, THREE.WGSLNodeBuilder); expect([...asked]).toContain('canopy') }
    finally { setFootGround({ reader, look }); mesh.geometry.dispose(); material.dispose() }
  })

  // Bug: at night the ground keeps a least light and the foot did not: a black stump on pale ground.
  it('gives the foot of bark that has no light of its own the ground\'s least light at night', () => {
    const luminance = (rooted: boolean) => {
      const material = new THREE.MeshStandardNodeMaterial({ vertexColors: true })
      if (rooted) rootInGround(material, { layers: {} })
      const mesh = planted(material), { fragment } = buildStages(mesh, THREE.WGSLNodeBuilder)
      mesh.geometry.dispose(); material.dispose()
      return /0\.7152/.test(fragment)
    }
    expect(luminance(false)).toBe(false)
    expect(luminance(true)).toBe(true)
  })

  // Bug: a lab or a preview with no terrain draws plants black, or not at all.
  it('leaves a plant alone where there is no terrain to stand in', () => {
    setFootGround(null)
    const material = new THREE.MeshStandardNodeMaterial({ vertexColors: true })
    rootInGround(material, { layers: {} })
    const mesh = planted(material)
    try { expect(buildStages(mesh, THREE.WGSLNodeBuilder).vertex).not.toMatch(/vFootGround/) }
    finally { setFootGround({ reader, look }); mesh.geometry.dispose(); material.dispose() }
  })
})
