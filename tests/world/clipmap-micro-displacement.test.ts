import { expect, it } from 'vitest'
import { MeshBasicMaterial, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { clipmapSpacing, microDisplacement, microDisplacementScale } from '../../shared/previewParams'
import { presetCell, type QualityLevel } from '../../src/core/quality'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { MORPH_START } from '../../src/world/terrain/clipmapGrid'
import { MICRO_HEIGHT } from '../../src/world/terrain/clipmapMicro'
import type { TerrainData } from '../../src/world/terrain/generate'

it('previews relief only on the two finest graphics presets', () => {
  expect(microDisplacement.def.default).toBe(0)
  expect(microDisplacement.def.betaDefault).toBe(1)
  for (let level = 0; level < 6; level++) {
    const gain = presetCell(microDisplacementScale.def.id, level as QualityLevel)
    if (level < 4) expect(gain).toBe(0)
    else expect(gain).toBeGreaterThan(0)
  }
})

it('keeps contact surfaces and the ring transition flat while displacing nearby natural ground', () => {
  const n = 129, height = 100, size = 512
  const roads = new Float32Array(n*n).fill(64)
  for (let j = 0; j < n; j++) roads[j*n+48] = 0
  const data = { size, resolution: n, cell: 4, roadDist: roads, heights: new Float32Array(n*n).fill(height),
    volcanic: new Float32Array(n*n), settings: { look: 1 }, layout: { spawns: [{ x: 0, z: 0 }] },
    caves: [{ x: 64, z: 0, clearRadius: 16 }] } as unknown as TerrainData
  const material = new MeshBasicMaterial(), field = new ClipmapField()
  const mesh = createClipmap(data, material, field)
  const controls = [clipmapSpacing, microDisplacement, microDisplacementScale]
  const previous = controls.map(control => control.value)
  try {
    controls.forEach(control => params.set(control.def.id, 1))
    for (const x of [-64, 0, 64]) {
      mesh.updateLod(new Vector3(x, height, 0))
      expect(mesh.heightAt(x+1, 1)).toBe(height)
    }
    mesh.updateLod(new Vector3(128, height, 0))
    const offsets = Array.from({length: 80}, (_,i) => mesh.heightAt(128+i/2, 1)-height)
    expect(Math.max(...offsets.map(Math.abs))).toBeGreaterThan(0)
    for (const [i, offset] of offsets.entries()) {
      expect(Math.abs(offset)).toBeLessThanOrEqual(MICRO_HEIGHT)
      if (i/2 >= MORPH_START) expect(offset).toBe(0)
    }
    const open = mesh.heightAt(130, 1)
    expect(mesh.heightAt(130+size, 1-size)).toBeCloseTo(open, 8)
    field.sea.value = height
    expect(mesh.heightAt(130, 1)).toBe(height)
    params.set(microDisplacement.def.id, 0)
    mesh.updateLod(new Vector3(128, height, 0))
    expect(mesh.heightAt(130, 1)).toBe(height)
  } finally {
    controls.forEach((control,i) => params.set(control.def.id, previous[i]))
    mesh.dispose()
    material.dispose()
  }
})
