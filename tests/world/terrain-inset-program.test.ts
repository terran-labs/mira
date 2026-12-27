/**
 * Meshes drawn as clipmap insets share the clipmap's one ground program (#762, clipmapField.ts
 * `clipmapInset`): a cave's hill surface, its outer rock, and the far terrain's RTIN chunks. Each is a
 * terrain-sized program the phone would otherwise compile in its veil.
 *  - A ring and an inset build byte-identical vertex and pixel WGSL, in f32 and f16. (A second
 *    terrain program to compile, or a recursion that blanks the ground.)
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import * as dunes from '../../src/world/terrain/duneRelief'
import * as THREE from 'three/webgpu'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createClipmapLattice } from '../../src/world/terrain/clipmapLattice'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterAll(() => { shaderF16Enabled.value = false; applyPlanet('volcanic', 1, { nameSeed: 0 }) })

describe('clipmap insets share the ground program (#762)', () => {
  for (const [planet, seed] of [['alpine', 373048], ['volcanic', 1], ['desert', 558900]] as const) {
    it(`builds byte-identical shaders for a ring and an inset mesh on ${planet}, both precisions`, () => {
      applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
      const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 1 })
      for (const f16 of [false, true]) {
        shaderF16Enabled.value = f16
        const field = new ClipmapField()
        field.update(data)
        const look = createTerrainMaterial(field.nodes())
        look.setLook(data.settings.look, false, false, 400, false, planet === 'alpine', data.settings.alpineRelief)
        const lattice = createClipmapLattice()
        const ring = new THREE.BufferGeometry()
        ring.setAttribute('position', lattice.grid)
        ring.setAttribute('insetFrame', new THREE.BufferAttribute(new Float32Array(lattice.grid.count * 4), 4))
        ring.setIndex(lattice.index)
        const inset = new THREE.BufferGeometry()
        inset.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 80, 0, 1, 80, 0, 0, 81, 0]), 3))
        inset.setAttribute('insetFrame', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]), 4))
        inset.setIndex([0, 1, 2])
        const insetMesh = new THREE.Mesh(inset, look.material)
        insetMesh.userData.clipmapInset = 2
        const a = buildStages(new THREE.Mesh(ring, look.material), THREE.WGSLNodeBuilder)
        const b = buildStages(insetMesh, THREE.WGSLNodeBuilder)
        if (planet === 'desert') {
          const plain = vi.spyOn(dunes, 'duneRelief').mockReturnValue(null!)
          const baseline = createTerrainMaterial(field.nodes())
          try {
            baseline.setLook(data.settings.look, false, false, 400, false, false, data.settings.alpineRelief)
            const old = buildStages(new THREE.Mesh(ring, baseline.material), THREE.WGSLNodeBuilder)
            const reads = (code: string) => (code.match(/texture(?:Sample|Load)/g) ?? []).length
            console.info('Desert ground', f16 ? 'f16' : 'f32', 'characters', old.fragment.length, a.fragment.length,
              'texture reads', reads(old.fragment), reads(a.fragment))
            expect(reads(a.fragment)).toBe(reads(old.fragment))
            expect(a.fragment).not.toBe(old.fragment)
          } finally {
            plain.mockRestore()
            baseline.dispose()
          }
        }
        expect(shaderScopeErrors(b.vertex, b.fragment, 'wgsl'), `f16=${f16}`).toEqual([])
        expect(b.fragment).not.toMatch(/Recursion detected/)
        expect(b.vertex === a.vertex, `f16=${f16} vertex`).toBe(true)
        expect(b.fragment === a.fragment, `f16=${f16} fragment`).toBe(true)
        look.dispose()
        field.dispose()
        ring.dispose()
        inset.dispose()
      }
    })
  }
})
