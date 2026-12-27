import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldSeed } from '../../shared/params'
import { sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { applyWorldLink } from '../../src/world/planets'
import { isParallelRoom } from '../../src/net/parallel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { SIERRA_CROWN_HEIGHT, SIERRA_PLANT_HEIGHT, SIERRA_ROOT_DRY_HEIGHT, sierraBasinPoint, sierraHeadlandWillowHeight, sierraIsletFootprint, sierraWorldPoint } from '../../src/world/terrain/forestLayout'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { buildBedTexture } from '../../src/world/water/bed'
import { createCanopyBed } from '../../src/world/water/canopyBed'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { currentTerrainSettings, KIND_ALPINE } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { isSierra } from '../../src/world/terrain/glacialBasin'
import { alpineAscentActive, alpineValleyActive } from '../../src/world/terrain/alpineValley'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { buildSpaceCrabColonies } from '../../src/world/terrain/SpaceCrabs'
import { BEAVER_SWIM_BOB, createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { swimHome } from '../../src/world/creatures/worldFauna/speciesSmall'
import type { Game } from '../../src/core/Game'
import { qualityProfile } from '../../src/core/quality'
import { apronGeometry } from '../../src/world/terrain/volcanics'
import { createWaterSurface } from '../../src/world/water/surface'
import { validateShaderMesh } from '../lib/shaderScope'

const previous = params.snapshot('world')
afterEach(() => params.applySnapshot(previous,'preset'))

it('reflects the planted tree species without changing the underwater relief or leaving trees after a rebuild', () => {
  const size = 32
  const bed = buildBedTexture({ size, resolution: 9, heights: Float32Array.from({ length: 81 }, (_, i) => i - 40) }, 0)
  let bound = bed.texture
  const canopy = createCanopyBed(texture => { bound = texture })
  const original = new Uint16Array(bed.texture.image.data as Uint16Array)
  const trees = new Float32Array([
    -8, 2, 0, 1, SPECIES.alpineFir,
    8, 3, 0, 0.75, SPECIES.alpineKrum,
  ])
  const settings = { ...currentTerrainSettings(), treeCover: 1 }
  try {
    canopy.setBed(bed)
    canopy.setCanopy({ size, trees, settings })
    const packed = bound.image.data as Uint16Array
    expect(packed.filter((_, i) => i % 2 === 0)).toEqual(original)
    const crownAt = (column: number) => THREE.DataUtils.fromHalfFloat(packed[2 * (4 * 8 + column) + 1])
    expect(crownAt(2)).toBeCloseTo(SIERRA_CROWN_HEIGHT.fir, 1)
    expect(crownAt(6)).toBeCloseTo(SIERRA_CROWN_HEIGHT.krum * 0.75, 1)
    expect(crownAt(4)).toBe(0)
    canopy.setCanopy({ size, trees, settings: { ...settings, treeCover: 0 } })
    expect(bound).toBe(bed.texture)
    expect(bound.image.data).toEqual(original)
  } finally {
    canopy.dispose()
    bed.texture.dispose()
  }
})

it('uses glacial gravel on a treeless shore and clears it when the bed or terrain changes', () => {
  const size = 32
  const bed = buildBedTexture({ size, resolution: 9, heights: new Float32Array(81) }, 0)
  let glacial = false
  const canopy = createCanopyBed((_, active) => { glacial = active })
  const settings = { ...currentTerrainSettings(), kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 4, treeCover: 0 }
  const data = { size, trees: new Float32Array(), settings }
  try {
    canopy.setBed(bed)
    canopy.setCanopy(data)
    expect(glacial).toBe(true)
    canopy.setBed(bed)
    expect(glacial).toBe(false)
    canopy.setCanopy({ ...data, size: size * 2 })
    expect(glacial).toBe(false)
    canopy.setCanopy(data)
    canopy.setCanopy({ ...data, settings: { ...settings, alpineRelief: 3 } })
    expect(glacial).toBe(false)
  } finally {
    canopy.dispose()
    bed.texture.dispose()
  }
})

it('keeps a small reflected crown at a cell centre and leaves the gaps between plants open', () => {
  const size = 32
  const bed = buildBedTexture({ size, resolution: 9, heights: new Float32Array(81) }, 0)
  let bound = bed.texture
  const canopy = createCanopyBed(texture => { bound = texture })
  const settings = { ...currentTerrainSettings(), kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 4, treeCover: 1 }
  // The pine straddles four samples. The willow spans the wrapping edge.
  const trees = new Float32Array([-6, 1, -6, 0.75, SPECIES.alpineKrum, 14, 1, 8, 1, SPECIES.bush])
  try {
    canopy.setBed(bed)
    canopy.setCanopy({ size, trees, settings })
    const g = (x: number, z: number) => THREE.DataUtils.fromHalfFloat(
      (bound.image.data as Uint16Array)[2 * (z * 8 + x) + 1],
    )
    const sampled = (g(2, 2) + g(3, 2) + g(2, 3) + g(3, 3)) / 4
    expect(sampled).toBeCloseTo(SIERRA_CROWN_HEIGHT.krum * 0.75, 2)
    expect((g(7, 6) + g(0, 6)) / 2).toBeCloseTo(SIERRA_CROWN_HEIGHT.willow, 2)
    expect(g(4, 3)).toBe(0)
    expect(g(1, 6)).toBe(0)
    canopy.setCanopy({ size, trees, settings: { ...settings, alpineRelief: 3 } })
    expect(g(7, 6)).toBe(0)
  } finally {
    canopy.dispose()
    bed.texture.dispose()
  }
})

it('reflects taller bank willows at their drawn height without widening the crown', () => {
  const size = 64
  const bed = buildBedTexture({ size, resolution: 17, heights: new Float32Array(17 ** 2) }, 0)
  let bound = bed.texture
  const canopy = createCanopyBed(texture => { bound = texture })
  const settings = { ...currentTerrainSettings(), kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 4, treeCover: 1 }
  const x = -28, z = -16, scale = 1.25
  try {
    canopy.setBed(bed)
    canopy.setCanopy({ size, settings, trees: new Float32Array([x, 1, z, scale, SPECIES.bush]) })
    const packed = bound.image.data as Uint16Array
    const height = (column: number) => THREE.DataUtils.fromHalfFloat(packed[2 * (4 * 16 + column) + 1])
    expect(height(1)).toBeCloseTo(SIERRA_CROWN_HEIGHT.willow * sierraHeadlandWillowHeight(x, z, scale), 2)
    expect(height(0)).toBe(0)
    expect(height(2)).toBe(0)
  } finally {
    canopy.dispose()
    bed.texture.dispose()
  }
})

it.each([1, 2])('builds lake shading for graphics profile %i without affecting open ocean', profile => {
  const previousProfile = qualityProfile.value
  params.set(qualityProfile.def.id, profile)
  const lake = createWaterSurface('sea', true)
  const ocean = createWaterSurface('sea')
  const geometry = apronGeometry({size: 200, heightAt: () => -12}, 100)
  try {
    expect(lake.material.customProgramCacheKey()).not.toBe(ocean.material.customProgramCacheKey())
    expect(validateShaderMesh(new THREE.Mesh(geometry, lake.material))).toEqual([])
  } finally {
    geometry.dispose()
    lake.material.dispose()
    ocean.material.dispose()
    params.set(qualityProfile.def.id, previousProfile)
  }
})

it.each([1,373048] as const)('uses the same Sierra basin for the room link, shoreline and forest on seed %i', seed => {
  const link = sierraPlaytestURL(new URL('https://example.test/lab.html'),seed)
  expect(isParallelRoom(link.searchParams.get('room')!)).toBe(true)
  const shared = applyWorldLink(link.searchParams.get('world')!)
  expect(shared?.['terrain.alpineRelief']).toBe(4)
  expect(shared?.['world.grottos']).toBe(0)
  expect(worldSeed.value).toBe(seed)
  // This test guards the rev-1 glacial basin (sierraBasinFrame islets, fallback swim lanes, and deer clearing).
  const settings = { ...currentTerrainSettings(), alpineRevision: 1 }
  expect(settings.kind).toBe(KIND_ALPINE)
  expect(isSierra({settings})).toBe(true)
  for(const version of [undefined,0,1,2]) {
    expect(isSierra({settings:{...settings, alpineRelief:version}})).toBe(false)
  }
  const data = generateTerrain(seed,settings)
  expect(alpineAscentActive(data)).toBe(false)
  expect(alpineValleyActive(data)).toBe(false)
  // Even a full-density manual setting must leave both the scenery and its contacts out.
  for (const treatment of [1, 2, 3, 4]) {
    expect(buildGrottoLayout(data, () => 8, () => 0, () => 0, () => false, treatment, 0, 1)).toEqual([])
  }
  expect(buildSunkenLayout(data, 0)).toEqual([])
  expect(buildSpaceCrabColonies(data, 0, 1).seeds).toEqual([])
  const sampler = new HeightSampler(data)
  const boulders = plantGlacialErratics(data, sampler)
  expect(boulders.length).toBeGreaterThan(0)
  const {resolution:n,heights,layout} = data
  expect(heights.every(Number.isFinite)).toBe(true)
  expect(data.trees.length).toBeGreaterThan(0)
  // The world's basin frame (#762): the identity at revision 0, seeded lake, pad and islets from revision 1.
  // Fixed basin coordinates below are carried into the world through it.
  const frame = sierraBasinFrame(data)
  const at = (x: number, z: number) => sierraWorldPoint(x, z, frame)
  // Every islet's two krum slots still have dry, supported roots on the actual grid.
  const plantedKrum = []
  for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
    const [x, y, z, scale, species] = data.trees.subarray(i, i + TREE_STRIDE)
    if (species === SPECIES.alpineKrum && sierraIsletFootprint(x, z, frame)) plantedKrum.push({ x, y, z, scale })
  }
  expect(plantedKrum).toHaveLength(2 * frame.islets.length)
  const seatNormal = { x: 0, y: 1, z: 0 }
  for (const { x, y, z, scale } of plantedKrum) {
    expect(y).toBeCloseTo(sampler.heightAt(x, z), 3)
    expect(y).toBeGreaterThan(SIERRA_PLANT_HEIGHT)
    expect(sampler.normalAt(x, z, seatNormal).y).toBeGreaterThanOrEqual(0.80)
    const radius = Math.max(1.2, scale * 1.1)
    for (const [dx, dz] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius]]) {
      expect(sampler.heightAt(x + dx, z + dz)).toBeGreaterThan(SIERRA_ROOT_DRY_HEIGHT)
    }
  }
  for (const [x, z] of [[-12, -304], [-43, -266]]) expect(sampler.heightAt(at(x, z).x, at(x, z).z)).toBeLessThan(0)
  // The fallback swim lanes and deer clearing must stay clear even when
  // the general forest, shore planting and boulder scatter run together.
  const intrudes = (wx: number, wz: number, radius: number) => {
    const { x, z } = sierraBasinPoint(wx, wz, frame)
    return Math.hypot(x - 9, z - 3) < 4.8 + radius ||
    Math.hypot(Math.max(-15.6 - x, x - 14.6, 0), Math.max(-65 - z, z + 12, 0)) < radius
  }
  expect(boulders.filter(rock => intrudes(rock.x, rock.z, rock.radius))).toEqual([])
  for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
    const [x, , z, scale] = data.trees.subarray(i, i + TREE_STRIDE)
    if (intrudes(x, z, scale)) throw Error(`Wildlife clearance blocked at ${x}, ${z}`)
  }
  expect(sampler.heightAt(at(0, -150).x, at(0, -150).z)).toBeLessThan(0)
  expect(sampler.heightAt(layout.spawns[0].x,layout.spawns[0].z)).toBeGreaterThan(0)
  expect(layout.summitHeight).toBeGreaterThan(sampler.heightAt(0,0))
  for(let i=0;i<n;i++) {
    if(heights[i]!==heights[(n-1)*n+i] || heights[n*i]!==heights[n*i+n-1]) throw Error('Open terrain seam at sample '+i)
  }
  const scene=new THREE.Scene()
  const camera=new THREE.PerspectiveCamera()
  // Look from where a player arrives: the frame's near shore, not the world's origin, which
  // the seeded basin may stand well away from.
  camera.position.set(frame.nearShore.x,frame.nearShore.y,frame.nearShore.z)
  // The animals are placed through the same frame as the lake they live by.
  const land = (x: number, z: number) => sampler.heightAt(x,z)
  const waterY = 0.04
  const lane = swimHome(land,frame)
  const animals=createAlpineFauna({scene,camera} as Game,land,()=>waterY,true,undefined,frame)
  try {
    for (const seconds of [0,0.5,2,5]) {
      animals.update(seconds)
      const beaver = scene.getObjectByName('Swimming beaver')
      if (!lane) {
        expect(beaver).toBeUndefined()
        continue
      }
      // A deep lane must have a swimmer. Its wake stays on the water through the stroke.
      expect(beaver).toBeDefined()
      expect(beaver!.position.y).toBeGreaterThanOrEqual(waterY - BEAVER_SWIM_BOB)
      expect(beaver!.position.y).toBeLessThanOrEqual(waterY + BEAVER_SWIM_BOB)
      const wake = beaver!.getObjectByName('Water wake')
      expect(wake?.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(waterY, 6)
    }
    expect(scene.getObjectByName('Mule deer buck')?.position.y).toBeGreaterThan(0)
    scene.updateMatrixWorld(true)
    scene.traverse(o=>{ if (!o.matrixWorld.elements.every(Number.isFinite)) throw Error('Invalid pose '+o.name) })
  } finally {
    animals.dispose()
  }
  expect(scene.children.length).toBe(0)
})

it('can compile the Sierra terrain graph then return to legacy Alpine', () => {
  const surface=createTerrainMaterial()
  const geo=new THREE.PlaneGeometry(4,4)
  for (const name of ['volcanic','road','cavity']) geo.setAttribute(name,new THREE.BufferAttribute(new Float32Array(4),1))
  try {
    surface.setLook(2,false,false,230,false,true,3)
    // The lighting model can stay the same while the terrain colour graph changes.
    const sierra=surface.material.colorNode
    const mesh=new THREE.Mesh(geo,surface.material)
    expect(validateShaderMesh(mesh)).toEqual([])
    surface.setLook(2,false,false,230,false,true,4)
    const glacial = surface.material.colorNode
    expect(glacial).not.toBe(sierra)
    expect(validateShaderMesh(mesh)).toEqual([])
    surface.setLook(2,false,false,230,false,true,2)
    expect(surface.material.colorNode).not.toBe(glacial)
    expect(surface.material.colorNode).not.toBe(sierra)
    expect(validateShaderMesh(mesh)).toEqual([])
    surface.setLook(2,false,false,230,false,true,3)
    expect(surface.material.colorNode).toBe(sierra)
  } finally {
    geo.dispose()
    surface.dispose()
  }
})
