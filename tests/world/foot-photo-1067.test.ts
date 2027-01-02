/**
 * The grain of the Mire's photographed moss on the broad feet that stand in it (#1067): the shader has to be one a
 * browser takes, and one the photographs' arrival does not build again.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { ClipmapField, GroundReader } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { lobeSurface } from '../../src/world/terrain/mireFlora/lobeSurface'
import { surface as mireSurface } from '../../src/world/terrain/mireFlora/surface'
import { terrainPbrPackNode } from '../../src/world/terrain/pbrTerrainPacks'
import { setFootGround } from '../../src/world/terrain/vegBlend'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

/** The ground's shared noise held still, so its graph can be worked out. */
vi.mock('../../src/core/shaderF16', async (load) => {
  const real = await load<typeof import('../../src/core/shaderF16')>()
  const { float: number } = await import('three/tsl')
  return { ...real, useShaderF16: () => false, fastNoise3: () => number(0) }
})

const ground = createTerrainMaterial()
afterAll(() => { ground.dispose() })

describe('the moss going on over a Ripple Pad\'s foot (#1067)', () => {
  /** The pixel shader of the Mire's broad plants. */
  function lobe(Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder, lang: 'wgsl' | 'glsl'): string {
    const atlas = new THREE.DataTexture(new Uint8Array([90, 80, 128, 255]), 1, 1), reader = new GroundReader()
    reader.follow(new ClipmapField())
    setFootGround({ reader, look: ground })
    const geometry = new THREE.CylinderGeometry(0.4, 0.5, 6, 6, 2), n = geometry.getAttribute('position').count
    for (const [name, size] of Object.entries({ tissue: 4, pigment: 3, veinCentre: 1, lodFade: 1 })) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size).fill(0.4), size))
    const material = lobeSurface(atlas, mireSurface(atlas, false)), mesh = new THREE.InstancedMesh(geometry, material, 1)
    try {
      const { vertex, fragment } = buildStages(mesh, Builder, [], [])
      expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      return fragment
    } finally { setFootGround(null); reader.dispose(); geometry.dispose(); material.dispose() }
  }

  // Bug: a browser refuses a shader that takes a derivative inside a branch, and every Ripple Pad is gone.
  it('takes its derivatives before it asks whether a pixel is foot', () => {
    for (const [Builder, lang, derivative] of [[THREE.WGSLNodeBuilder, 'wgsl', 'dpdx('], [THREE.GLSLNodeBuilder, 'glsl', 'dFdx(']] as const) {
      const text = lobe(Builder, lang), branch = text.indexOf('footGrain = '), taken = text.slice(0, branch).lastIndexOf(derivative)
      expect(branch, lang).toBeGreaterThan(0)
      expect(taken, lang).toBeGreaterThan(0)
      expect(text.slice(taken, branch).match(/\bif \(/g)?.length, `${lang}: only the question itself may stand between them`).toBe(1)
    }
  })

  // Bug: the photographs arrive seconds after the plants, and a shader built again for them freezes the game.
  it('builds nothing when the photographs arrive', () => {
    const node = terrainPbrPackNode('mire'), before = node.value, waiting = lobe(THREE.WGSLNodeBuilder, 'wgsl')
    const file = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 8 * 4).fill(130), 4, 4, 8)
    // Filtered as the real file is (pbrTerrainPackLoad.ts): another filter would be another shader.
    file.minFilter = THREE.LinearMipmapLinearFilter; file.magFilter = THREE.LinearFilter
    node.value = file
    try { expect(evened(lobe(THREE.WGSLNodeBuilder, 'wgsl'))).toBe(evened(waiting)) }
    finally { node.value = before; file.dispose() }
  })
})

/** three counts its unnamed functions through a whole session: give them their order in this text instead. */
function evened(text: string): string {
  const seen = new Map<string, number>()
  return text.replace(/\bfn\d+\b/g, (name) => { if (!seen.has(name)) seen.set(name, seen.size); return `fn_${seen.get(name)}` })
}
