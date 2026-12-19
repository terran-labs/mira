/**
 * The lakeside rock shelter (#762, caves/sierraShelter.ts), the first overhang cut into Alpine.
 *  - Revision 0 worlds are generated exactly as before. (A saved world's ground moving.)
 *  - On a revision 1 world one shelter is carved: only ever lowering the grid, never below the
 *    lake, clear of the pad, the animal homes and every tree. (A cave under the pad, a pit in the
 *    lake, a fir growing through a roof.)
 *  - Its rock and collider build at both levels. (A shelter that draws nothing or cannot be touched.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings, type TerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sierraBasinPass } from '../../src/world/terrain/sierraBasin'
import { forestPass } from '../../src/world/terrain/forest'
import { sierraBasinFrame } from '../../src/world/terrain/sierraBasinFrame'
import { homeIn, SIERRA_DEER_FAMILY } from '../../src/world/terrain/sierraFauna/species'
import { SIERRA_SMALL_GROUPS } from '../../src/world/terrain/sierraFauna/speciesSmall'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { wrapDelta } from '../../shared/wrap'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function settings(seed: number, revision: number): TerrainSettings {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  return { ...currentTerrainSettings(), alpineRevision: revision }
}

describe('the Alpine lakeside shelter (#762)', () => {
  it('leaves revision 0 worlds exactly as they were', () => {
    const s = settings(373048, 0)
    const now = generateTerrain(373048, s)
    const before = generateTerrain(373048, s, { passes: [sierraBasinPass, forestPass] })
    expect(now.caverns ?? []).toHaveLength(0)
    expect(Buffer.from(now.heights.buffer).equals(Buffer.from(before.heights.buffer))).toBe(true)
    expect(Buffer.from(now.trees.buffer).equals(Buffer.from(before.trees.buffer))).toBe(true)
  })

  const seed = 373048
  const s = settings(seed, 1)
  const data: TerrainData = generateTerrain(seed, s)
  const plain = generateTerrain(seed, s, { passes: [sierraBasinPass, forestPass] })
  const shelter = (data.caverns ?? [])[0]

  it('carves one shelter on a revision 1 world, only ever down and never into the lake', () => {
    expect(data.caverns).toHaveLength(1)
    expect(shelter.profile).toBe('karst-ledge')
    let lowered = 0
    for (let i = 0; i < data.heights.length; i++) {
      expect(data.heights[i]).toBeLessThanOrEqual(plain.heights[i])
      if (data.heights[i] < plain.heights[i]) {
        lowered++
        expect(data.heights[i], `cell ${i}`).toBeGreaterThan(0.5)
      }
    }
    expect(lowered).toBeGreaterThan(10)
  })

  it('keeps clear of the pad, the animals and every tree', () => {
    const frame = sierraBasinFrame(data)
    const d = (x: number, z: number) => Math.hypot(wrapDelta(shelter.centreX, x, data.size), wrapDelta(shelter.centreZ, z, data.size))
    expect(d(frame.pad.x, frame.pad.z)).toBeGreaterThan(frame.pad.keepOut + shelter.clearRadius)
    for (const g of [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS]) {
      const h = homeIn(frame, g)
      expect(d(h.home.x, h.home.z), `home ${g.id}`).toBeGreaterThan(h.home.radius + h.reach + shelter.clearRadius)
    }
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      expect(d(data.trees[i], data.trees[i + 2]), `tree ${i / TREE_STRIDE}`).toBeGreaterThan(shelter.clearRadius)
    }
  })

  it('builds its rock and collider at both levels', () => {
    const report: string[] = []
    for (const voxel of [2, 1] as const) {
      const v = buildCavernVolume(data, shelter, voxel)
      expect(v.rock.indices.length).toBeGreaterThan(0)
      expect(v.collider.indices.length).toBeGreaterThan(0)
      report.push(`${voxel} m: rock ${v.rock.indices.length / 3}, ground ${v.ground.indices.length / 3}, collider ${v.collider.indices.length / 3} triangles, ${v.ms.toFixed(0)} ms`)
    }
    require('node:fs').writeFileSync('/tmp/mira762-shelter/volume.txt', `shelter at (${shelter.x.toFixed(0)}, ${shelter.z.toFixed(0)}) mouth ${(shelter.tunnelHalf * 2).toFixed(0)} x ${shelter.tunnelHeight.toFixed(0)} m, depth ${shelter.length.toFixed(0)} m, portal ${shelter.portal} m\n${report.join('\n')}\n`)
  })
})

describe('cave insets share the clipmap ground program (#762)', () => {
  it('builds byte-identical shaders for a ring and an inset mesh, both precisions', async () => {
    const THREE = await import('three/webgpu')
    const { ClipmapField } = await import('../../src/world/terrain/clipmapField')
    const { createTerrainMaterial } = await import('../../src/world/terrain/material')
    const { createClipmapLattice } = await import('../../src/world/terrain/clipmapLattice')
    const { shaderF16Enabled } = await import('../../src/core/shaderF16')
    const { buildStages, shaderScopeErrors } = await import('../lib/shaderScope')
    const s = settings(373048, 1)
    const data = generateTerrain(373048, s)
    for (const f16 of [false, true]) {
      shaderF16Enabled.value = f16
      const field = new ClipmapField()
      field.update(data)
      const look = createTerrainMaterial(field.nodes())
      look.setLook(data.settings.look, false, false, 400, false, true, data.settings.alpineRelief)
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
      insetMesh.userData.clipmapInset = true
      const a = buildStages(new THREE.Mesh(ring, look.material), THREE.WGSLNodeBuilder)
      const b = buildStages(insetMesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(b.vertex, b.fragment, 'wgsl'), `f16=${f16}`).toEqual([])
      expect(b.fragment).not.toMatch(/Recursion detected/)
      expect(b.vertex === a.vertex, `f16=${f16} vertex`).toBe(true)
      expect(b.fragment === a.fragment, `f16=${f16} fragment`).toBe(true)
    }
    shaderF16Enabled.value = false
  })
})
