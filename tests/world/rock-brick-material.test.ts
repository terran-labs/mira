/**
 * The rock bricks' ground material (#762, rock/brickLook.ts) builds for both backends: a brick mesh
 * shaded by the clipmap's ground graph fed by its own geometry. A material that fails to build
 * draws nothing, which is what a Darkroom frame showed before this test existed.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { brickTerrainNodes } from '../../src/world/terrain/rock/brickLook'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { shaderF16Enabled } from '../../src/core/shaderF16'

describe('rock brick ground material (#762)', () => {
  it('builds WGSL and GLSL from a brick mesh on an Alpine Sierra world', () => {
    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const data = sharedTerrain(373048, { ...currentTerrainSettings(), alpineRevision: 1 }, { sealed: true })
    const field = new ClipmapField()
    field.update(data)
    const look = createTerrainMaterial(brickTerrainNodes(field))
    look.setLook(data.settings.look, false, false, 400, false, true, data.settings.alpineRelief)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 10, 0, 1, 10, 0, 0, 11, 0]), 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3))
    g.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(3), 1))
    g.setAttribute('road', new THREE.BufferAttribute(new Float32Array(3).fill(64), 1))
    const mesh = new THREE.Mesh(g, look.material)
    // Both precisions: the f16 ground graph is a separate set of WGSL functions (a recursion there
    // broke the terrain's pipeline in the game while f32 built cleanly).
    for (const f16 of [true, false]) {
      shaderF16Enabled.value = f16
      look.material.needsUpdate = true
      const stages = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(stages.fragment, `f16=${f16}`).not.toMatch(/Recursion detected/)
      expect(shaderScopeErrors(stages.vertex, stages.fragment, 'wgsl'), `f16=${f16}`).toEqual([])
      // The clipmap's own ground, built beside the bricks' from the same field, must be unharmed.
      const ground = createTerrainMaterial(field.nodes())
      ground.setLook(data.settings.look, false, false, 400, false, true, data.settings.alpineRelief)
      const clip = buildStages(new THREE.Mesh(g, ground.material), THREE.WGSLNodeBuilder)
      expect(clip.fragment, `clipmap f16=${f16}`).not.toMatch(/Recursion detected/)
    }
    shaderF16Enabled.value = false
    const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
    expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
    const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
    expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    const samplers = (wgsl.fragment.match(/var\s+\w+\s*:\s*texture_/g) ?? []).length
    console.log(`brick ground material: fragment binds ${samplers} textures; vertex reads the atlas: ${/vBrickAoCavity/.test(wgsl.vertex)}`)
  })
})
