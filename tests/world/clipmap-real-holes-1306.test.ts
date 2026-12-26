import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { clipmapSpacing, terrainCaves, terrainClipmap } from '../../shared/previewParams'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { BASELINE_SAMPLED_TEXTURES, LIVE_ONLY_TEXTURES } from '../../src/core/textureBudget'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { applyRealHoleOpenings, setRealHoleTrial } from '../../src/world/terrain/caves/realHoles'
import { insetHoleCells, insetSinkLevels } from '../../src/world/terrain/terrainInsets'
import { rtinDrawn, rtinOn } from '../../src/world/terrain/rtin/rtinParams'
import { createClipmapLattice } from '../../src/world/terrain/clipmapLattice'
import { ringHole } from '../../src/world/terrain/clipmapGrid'
import { buildStages } from '../lib/shaderScope'

const saved = params.snapshot('all'), ready = rtinDrawn.ready, half = shaderF16Enabled.value
afterEach(() => {
  setRealHoleTrial(null)
  rtinDrawn.ready = ready
  shaderF16Enabled.value = half
  params.applySnapshot(saved)
})

// Use the production material wiring, including the decision that used to install the mask.
function terrainFor(data: TerrainData) {
  const look = createTerrainMaterial()
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    data, look, detail: 1, syncFireHistory() {},
    groundReader: { follow() {} },
  }) as ProceduralTerrain
  const meshes = terrain['makeMeshes']()
  const clip = terrain['clip']!
  return { meshes, clip, dispose() { meshes.dispose(); clip.look.dispose(); look.dispose() } }
}

describe('opaque terrain at real openings (#1306)', () => {
  for (const [profile, level] of [[1, 3], [2, 5]] as const) {
    it('keeps both backend shaders opaque within budget on ' + (profile === 1 ? 'phone High f16' : 'desktop Ultra'), () => {
      applyPlanet('ice', 526290, { nameSeed: 1, fresh: true })
      params.set(qualityProfile.def.id, profile)
      params.set(qualityLevel.def.id, level)
      for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
      shaderF16Enabled.value = profile === 1
      params.set(terrainClipmap.def.id, 1)
      const data = generateTerrain(526290, { ...currentTerrainSettings(), caves: 1 })
      expect(applyRealHoleOpenings(data)).toBeTruthy()
      const { meshes, clip, dispose } = terrainFor(data)
      try {
        const ring = meshes.group.children[0] as T.Mesh
        expect(clip.look.material.maskNode).toBeNull()
        expect(clip.look.material.transparent).toBe(false)
        const { fragment } = buildStages(ring, T.WGSLNodeBuilder)
        expect(fragment).not.toMatch(/\bdiscard\b/)
        expect(buildStages(ring, T.GLSLNodeBuilder).fragment).not.toMatch(/\bdiscard\b/)
        const textures = fragment.match(/var\s+\w+\s*:\s*texture_/g) ?? []
        const samplers = fragment.match(/var\s+\w+\s*:\s*sampler/g) ?? []
        expect(textures.length + LIVE_ONLY_TEXTURES).toBeLessThanOrEqual(BASELINE_SAMPLED_TEXTURES)
        expect(samplers.length).toBeLessThanOrEqual(16)
      } finally { dispose() }
    })
  }

  for (const [planet, seed] of [['ice', 526290], ['swamp', 944053]] as const) {
    it('leaves exactly the uncovered terrain around ' + (planet === 'ice' ? 'the Yeti fire and mouth' : 'stacked tunnels'), () => {
      applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
      params.set(terrainCaves.def.id, 1)
      params.set(terrainClipmap.def.id, 1)
      params.set(rtinOn.def.id, 1)
      rtinDrawn.ready = true
      if (planet === 'swamp') setRealHoleTrial({ caverns: [2], crossing: true })
      const data = generateTerrain(seed, currentTerrainSettings())
      const state = applyRealHoleOpenings(data)!
      const cave = planet === 'ice' ? data.caverns!.find(c => c.through && Math.abs(c.x + 534) < 4)!
        : data.caverns![state.caverns[1]]
      expect(cave.realHole).toBe(true)
      const cells = insetHoleCells(data)!, n = data.resolution - 1
      const lattice = createClipmapLattice()
      const { meshes, dispose } = terrainFor(data)
      try {
        const eyes = [[cave.x, cave.z], [cave.centreX, cave.centreZ], [cave.x + data.size, cave.z - data.size]]
        if (planet === 'ice') eyes.unshift([-580.4972, -209.4775])
        const levels = insetSinkLevels(data, cells)!
        for (const [spacing, far] of [[2, true], [1, true], [4, false], [4, true]] as const) for (const [x, z] of eyes) {
          rtinDrawn.ready = far
          params.set(clipmapSpacing.def.id, spacing)
          const eye = new T.Vector3(x, cave.y + 2, z)
          meshes.updateLod(eye)
          let removed = 0
          for (const [i, obj] of meshes.group.children.entries()) {
            if (!obj.visible) continue
            const { geometry, scale, position } = obj as T.Mesh
            if (scale.x > data.cell) continue
            const trim = i ? ringHole(x, scale.x) + 2 * ringHole(z, scale.x) : 4
            const range = lattice.rings.get(meshes.group.userData.radius)![trim]
            const index = geometry.index!, version = index.version
            // Compare every triangle with the intact ring. Ownership at the centre of
            // each small quad decides both triangles, even through a wrapped image.
            const cell = (p: number, u: number) => (Math.floor((p + (u + 0.5) * scale.x + data.size / 2) / data.cell) % n + n) % n
            let cursor = geometry.drawRange.start
            for (let j = range.start; j < range.start + range.count; j += 6) {
              const a = lattice.index.getX(j)
              const ix = cell(position.x, lattice.grid.getX(a)), iz = cell(position.z, lattice.grid.getZ(a))
              // Before RTIN is ready a native cell can morph. A nonzero sink at the
              // parent's centre proves the entire parent is covered, including its rim.
              const covered = far ? cells[iz * n + ix] : levels[(iz | 1) * n + (ix | 1)]
              if (covered) { removed++; continue }
              for (let k = 0; k < 6; k++) {
                if (index.getX(cursor++) !== lattice.index.getX(j + k)) throw Error('gap or curtain at ' + [ix, iz])
              }
            }
            expect(cursor - geometry.drawRange.start).toBe(geometry.drawRange.count)
            meshes.updateLod(eye)
            expect(geometry.index).toBe(index)
            expect(index.version).toBe(version)
          }
          expect(removed).toBeGreaterThan(0)
        }
      } finally { dispose() }
    })
  }
})
