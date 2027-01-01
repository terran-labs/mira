import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { MeshBasicMaterial, Vector3 } from 'three/webgpu'
import { float, positionWorld } from 'three/tsl'
import { params } from '../../shared/params'
import { clipmapSpacing, microDisplacement, microDisplacementScale } from '../../shared/previewParams'
import { presetCell, type QualityLevel } from '../../src/core/quality'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { MORPH_START } from '../../src/world/terrain/clipmapGrid'
import { MICRO_HEIGHT } from '../../src/world/terrain/clipmapMicro'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { caveRockGeometry, createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import type { TerrainData } from '../../src/world/terrain/generate'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

it('previews relief only on the two finest graphics presets', () => {
  expect(microDisplacement.def.default).toBe(1)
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

it('compile-time omits vertex micro-displacement when microGain is 0 and latches on Ultra activation', () => {
  const field = new ClipmapField()
  const look = createTerrainMaterial(field.nodes())
  const geo = new THREE.PlaneGeometry(4, 4, 2, 2)
  const mesh = new THREE.Mesh(geo, look.material)
  try {
    expect(field.hasMicro()).toBe(false)
    expect(look.material.customProgramCacheKey()).not.toContain(':micro')
    const offWgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
    expect(shaderScopeErrors(offWgsl.vertex, offWgsl.fragment, 'wgsl'), 'Clipmap micro=0 WGSL').toEqual([])
    const offGlsl = buildStages(mesh, THREE.GLSLNodeBuilder)
    expect(shaderScopeErrors(offGlsl.vertex, offGlsl.fragment, 'glsl'), 'Clipmap micro=0 GLSL').toEqual([])

    const versionBefore = look.material.version
    field.setMicroGain(1)
    expect(field.hasMicro()).toBe(true)
    expect(look.material.customProgramCacheKey()).toContain(':micro')
    expect(look.material.version).toBeGreaterThan(versionBefore)

    const onWgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
    expect(shaderScopeErrors(onWgsl.vertex, onWgsl.fragment, 'wgsl'), 'Clipmap micro=1 WGSL').toEqual([])
    expect(onWgsl.vertex.length).toBeGreaterThan(offWgsl.vertex.length)

    // One-way latch: dropping gain back to 0 does not rebuild the shader.
    const versionAfterOn = look.material.version
    field.setMicroGain(0)
    expect(field.hasMicro()).toBe(true)
    expect(look.material.version).toBe(versionAfterOn)
  } finally {
    geo.dispose()
    look.dispose()
    field.atlas.dispose()
  }
})

it('compile-time omits snow noise from groundColourPair on snowless planets and rebuilds when snow turns on', () => {
  const look = createTerrainMaterial()
  look.setLook(0, false, false, 1e6) // Archipelago / snowless
  const rock = createCaveRock(look)
  const geo = caveRockGeometry('test-cave', {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    volcanic: new Float32Array([0, 0, 0]),
    skin: new Float32Array([1, 0.5, 0]),
    light: new Float32Array([1, 1, 1]),
    glow: new Float32Array([0, 0, 0]),
    indices: new Uint32Array([0, 1, 2]),
  })
  const mesh = new THREE.Mesh(geo, rock.material)
  try {
    expect(look.hasSnow).toBe(false)
    expect(look.groundBiomeKey).toBe('')
    expect(rock.material.customProgramCacheKey()).toBe('cave-rock')
    const dryWgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
    expect(shaderScopeErrors(dryWgsl.vertex, dryWgsl.fragment, 'wgsl'), 'Cave dry WGSL').toEqual([])
    const dryGlsl = buildStages(mesh, THREE.GLSLNodeBuilder)
    expect(shaderScopeErrors(dryGlsl.vertex, dryGlsl.fragment, 'glsl'), 'Cave dry GLSL').toEqual([])

    // Both use bare ground. A cached dry cave must still acquire its ice and lose it on return.
    const dryKey = rock.material.customProgramCacheKey(), dryVersion = rock.material.version
    look.setLook(4, false, false, 1e6)
    expect(rock.material.customProgramCacheKey()).not.toBe(dryKey)
    expect(rock.material.version).toBeGreaterThan(dryVersion)
    const iceVersion = rock.material.version
    look.setLook(0, false, false, 1e6)
    expect(rock.material.customProgramCacheKey()).toBe(dryKey)
    expect(rock.material.version).toBeGreaterThan(iceVersion)

    const versionBefore = rock.material.version
    look.setLook(2, false, false, 80) // LOOK_ALPINE (2) / snowy
    expect(look.hasSnow).toBe(true)
    expect(look.groundBiomeKey).toBe('-snow-alpine')
    expect(rock.material.customProgramCacheKey()).toBe('cave-rock-snow-alpine')
    expect(rock.material.version).toBeGreaterThan(versionBefore)

    const snowWgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
    expect(shaderScopeErrors(snowWgsl.vertex, snowWgsl.fragment, 'wgsl'), 'Cave snow+alpine WGSL').toEqual([])
    expect(snowWgsl.fragment.length).toBeGreaterThan(dryWgsl.fragment.length)

    const versionAlpine = rock.material.version
    look.setLook(1, true, true, 1e6) // Volcanic / lava, no snow or alpine
    expect(look.hasSnow).toBe(false)
    expect(look.groundBiomeKey).toBe('-lava')
    expect(rock.material.customProgramCacheKey()).toBe('cave-rock-lava')
    expect(rock.material.version).toBeGreaterThan(versionAlpine)
    const lavaWgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
    expect(shaderScopeErrors(lavaWgsl.vertex, lavaWgsl.fragment, 'wgsl'), 'Cave lava WGSL').toEqual([])
  } finally {
    geo.dispose()
    rock.dispose()
    look.dispose()
  }
})

it('keeps snow, alpine, and lava branches intact in persistent groundColour and groundSurface helpers across world switches', () => {
  const archLook = createTerrainMaterial()
  archLook.setLook(0, false, false, 1e6) // Archipelago (snow=false, alpine=false, lava=false)
  const allLook = createTerrainMaterial()
  allLook.setLook(2, true, true, 80) // Alpine + snow + lava
  const box = new THREE.BoxGeometry(1, 1, 1)
  const makeColourMesh = (l: ReturnType<typeof createTerrainMaterial>) => {
    const m = new THREE.MeshStandardNodeMaterial()
    m.colorNode = l.groundColour(positionWorld, float(1), float(0.5))
    return new THREE.Mesh(box, m)
  }
  const makeSurfaceMesh = (l: ReturnType<typeof createTerrainMaterial>) => {
    const m = new THREE.MeshStandardNodeMaterial()
    const s = l.groundSurface(positionWorld, float(1), float(0.5))
    m.colorNode = s.col
    m.roughnessNode = s.roughness
    return new THREE.Mesh(box, m)
  }
  const archCol = makeColourMesh(archLook), allCol = makeColourMesh(allLook)
  const archSurf = makeSurfaceMesh(archLook), allSurf = makeSurfaceMesh(allLook)
  try {
    const c1 = buildStages(archCol, THREE.WGSLNodeBuilder)
    const c2 = buildStages(allCol, THREE.WGSLNodeBuilder)
    const s1 = buildStages(archSurf, THREE.WGSLNodeBuilder)
    const s2 = buildStages(allSurf, THREE.WGSLNodeBuilder)
    expect(c1.fragment).toBe(c2.fragment)
    expect(s1.fragment).toBe(s2.fragment)
    expect(shaderScopeErrors(c1.vertex, c1.fragment, 'wgsl'), 'groundColour WGSL').toEqual([])
    expect(shaderScopeErrors(s1.vertex, s1.fragment, 'wgsl'), 'groundSurface WGSL').toEqual([])

    // groundBedColour omits cliff/strata/basalt/alpine/snow/lava while preserving level soil + shore blend.
    const bedMat = new THREE.MeshStandardNodeMaterial()
    bedMat.colorNode = archLook.groundBedColour(positionWorld)
    const bedMesh = new THREE.Mesh(box, bedMat)
    try {
      const bedWgsl = buildStages(bedMesh, THREE.WGSLNodeBuilder)
      const bedGlsl = buildStages(bedMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(bedWgsl.vertex, bedWgsl.fragment, 'wgsl'), 'groundBedColour WGSL').toEqual([])
      expect(shaderScopeErrors(bedGlsl.vertex, bedGlsl.fragment, 'glsl'), 'groundBedColour GLSL').toEqual([])
      expect(bedWgsl.fragment.length).toBeLessThan(c1.fragment.length - 1_500)
    } finally {
      bedMat.dispose()
    }
  } finally {
    box.dispose()
    for (const m of [archCol, allCol, archSurf, allSurf]) (m.material as THREE.Material).dispose()
    archLook.dispose()
    allLook.dispose()
  }
})
