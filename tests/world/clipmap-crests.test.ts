/**
 * Crests on the coarse clipmap rings (#762, clipmapCrests.ts).
 *  - The chain holds each block's true highest point, wrapping with the tile. (A peak dropped.)
 *  - Rings as fine as the grid's cell are untouched, so the ground where vehicles are is the
 *    collider's. The gap coarse rings may stand above the collider is reported per spacing.
 *  - The clipmap's ground still builds for WGSL and GLSL, with the chain read in the vertex stage
 *    only. (A frozen or blank ground.)
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { bakeCrests, crestGap } from '../../src/world/terrain/clipmapCrests'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createClipmapLattice } from '../../src/world/terrain/clipmapLattice'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

describe('clipmap crests (#762)', () => {
  applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
  const data = sharedTerrain(373048, { ...currentTerrainSettings(), alpineRevision: 1 }, { sealed: true })
  const levels = bakeCrests(data)

  it('holds every block\'s highest point', () => {
    const row = data.resolution, n = row - 1
    for (const level of levels.slice(0, 4)) {
      for (let k = 0; k < 200; k++) {
        const bx = (k * 37) % level.size, bz = (k * 91) % level.size
        let max = -Infinity
        for (let z = 0; z < level.span; z++) for (let x = 0; x < level.span; x++) {
          max = Math.max(max, data.heights[(bz * level.span + z) * row + bx * level.span + x])
        }
        expect(level.max[bz * level.size + bx]).toBe(max)
      }
    }
    expect(levels[levels.length - 1].size).toBe(1)
    expect(levels[0].size).toBe(n / 2)
  })

  it('leaves the near rings on the collider and reports the gap on coarse ones', () => {
    expect(crestGap(data, levels, data.cell)).toBe(0)
    expect(crestGap(data, levels, data.cell / 2)).toBe(0)
    const report = [8, 16, 32, 64].map(step => `${step} m: ${crestGap(data, levels, step).toFixed(1)} m`)
    console.log(`clipmap crests, Sierra 373048, worst drawn height over the collider at ring spacing ${report.join(', ')}`)
    for (const step of [8, 16, 32, 64]) expect(crestGap(data, levels, step)).toBeGreaterThan(0)
  })

  it('builds the clipmap ground for both backends with the chain in the vertex stage only', () => {
    const field = new ClipmapField()
    field.update(data)
    const look = createTerrainMaterial(field.nodes())
    look.setLook(data.settings.look, false, false, 400, false, true, data.settings.alpineRelief)
    const lattice = createClipmapLattice()
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', lattice.grid)
    g.setIndex(lattice.index)
    const mesh = new THREE.Mesh(g, look.material)
    mesh.scale.set(16, 1, 16)
    mesh.updateMatrixWorld(true)
    const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
    expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
    const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
    expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    const textures = (src: string) => (src.match(/var\s+\w+\s*:\s*texture_/g) ?? []).length
    console.log(`clipmap ground with crests: vertex binds ${textures(wgsl.vertex)} textures, fragment ${textures(wgsl.fragment)}`)
  })
})
