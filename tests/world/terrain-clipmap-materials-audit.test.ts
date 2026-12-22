import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { TERRAIN_LOD_RADII } from '../../shared/terrainLod'
import { AlpineIceGround } from '../../src/world/terrain/alpineIce'
import { bakeCavity, sampleCavity, unpackCavity } from '../../src/world/terrain/cavity'
import { bedCoord, geologyRoughness, geologyShade, geologyStyle, ribExposure } from '../../src/world/terrain/cliffGeology'
import { refineCliffs } from '../../src/world/terrain/cliffSubdivision'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { ClipmapCutover, ringHole, snapRing } from '../../src/world/terrain/clipmapGrid'
import { generateTerrain } from '../../src/world/terrain/generate'
import { isleMask, peaksHeight, placePeaks, wrapDelta } from '../../src/world/terrain/landforms'
import { createTerrainMaterial, RoadField } from '../../src/world/terrain/material'
import { smoothstep } from '../../src/world/terrain/noise'
import { sealSeam } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_VOLCANIC } from '../../src/world/terrain/settings'
import { wetColour, wetRoughness } from '../../src/world/terrain/surfaceLook'
import { bedShare, PuddleField, puddleFalloff, rootPower, seatDrop } from '../../src/world/terrain/vegBlend'

describe('Terrain clipmap, materials, landforms, cavity, and noise edge guards', () => {
  it('ClipmapCutover clamps out-of-range and NaN radii to valid TERRAIN_LOD_RADII entries', () => {
    const cutover = new ClipmapCutover()
    cutover.settle(Number.NaN, Number.NaN)
    expect(TERRAIN_LOD_RADII).toContain(cutover.radius)
    expect(Number.isFinite(cutover.start) && Number.isFinite(cutover.end)).toBe(true)

    cutover.settle(9999, 1)
    expect(cutover.radius).toBe(TERRAIN_LOD_RADII[TERRAIN_LOD_RADII.length - 1])
    cutover.approach(99999, Number.NaN, () => 100)
    expect(TERRAIN_LOD_RADII).toContain(cutover.radius)
    expect(Number.isFinite(cutover.start) && Number.isFinite(cutover.end)).toBe(true)

    cutover.settle(1, 1)
    expect(cutover.radius).toBe(TERRAIN_LOD_RADII[0])
    cutover.approach(-50, 1, () => Number.NaN)
    expect(TERRAIN_LOD_RADII).toContain(cutover.radius)

    expect(snapRing(Number.NaN, 4)).toBe(0)
    expect(snapRing(10, 0)).toBe(0)
    expect(ringHole(Number.NaN, 4)).toBe(0)
    expect(ringHole(10, -2)).toBe(0)
  })

  it('createClipmap and ClipmapField ignore non-finite camera/coords and guard microGain', () => {
    const data = generateTerrain(3, { ...defaultTerrainSettings(), kind: KIND_VOLCANIC }, { size: 512, resolution: 129 })
    sealSeam(data)
    const field = new ClipmapField()
    field.setMicroGain(Number.NaN)
    expect(field.microGain.value).toBe(0)
    field.setMicroGain(-5)
    expect(field.microGain.value).toBe(0)

    const mat = new THREE.MeshBasicMaterial()
    const clip = createClipmap(data, mat, field)
    try {
      clip.updateLod(new THREE.Vector3(24, 30, -16))
      const savedEyeX = field.eye.value.x
      const savedEyeZ = field.eye.value.y

      // Non-finite camera must not throw or poison field.eye.
      clip.updateLod(new THREE.Vector3(Number.NaN, 10, Number.POSITIVE_INFINITY))
      expect(field.eye.value.x).toBe(savedEyeX)
      expect(field.eye.value.y).toBe(savedEyeZ)
      expect(clip.heightAt(Number.NaN, Number.NaN)).toBe(0)
      const half = data.size * 0.5
      expect(clip.heightAt(-half, 0)).toBeCloseTo(clip.heightAt(half, 0), 3)
    } finally {
      clip.dispose()
      mat.dispose()
    }
  })

  it('guards non-finite inputs in RoadField, TerrainMaterial setters, PuddleField, and vegBlend helpers', () => {
    const rf = new RoadField()
    rf.setRoads([], 1024)
    rf.update(Number.NaN, Number.POSITIVE_INFINITY)
    expect(Number.isFinite(rf.distAt(0, 0))).toBe(true)

    const terrainMat = createTerrainMaterial(undefined, rf)
    terrainMat.setSea(12)
    terrainMat.setSea(Number.NaN)
    terrainMat.setLake(Number.NaN, 0, 10, 5)
    terrainMat.setSun(new THREE.Vector3(0, 1, 0), 1)
    terrainMat.setSun(new THREE.Vector3(0, 0, 0), 1)
    terrainMat.setSun(new THREE.Vector3(Number.NaN, 1, 0), Number.NaN)
    terrainMat.dispose()
    rf.dispose()

    const pf = new PuddleField()
    pf.begin(10, 20)
    pf.begin(Number.NaN, Number.POSITIVE_INFINITY)
    expect(pf.centreX).toBe(10)
    expect(pf.centreZ).toBe(20)
    pf.splat(Number.NaN, 0, 1, 0.8)
    // core === radius previously divided by zero in lutScale.
    pf.splatFootprint(10, 20, 2, 0.8, 2)
    pf.splatFootprint(10, 20, 0, 0.8, 0)
    pf.end()
    expect(pf.valueAt(10, 20)).toBeGreaterThanOrEqual(0)
    expect(pf.valueAt(10, 20)).toBeLessThanOrEqual(1)
    pf.setDepth(Number.NaN)
    pf.dispose()

    expect(Number.isFinite(rootPower(Number.NaN))).toBe(true)
    expect(Number.isFinite(seatDrop(1, 1, 0, Number.NaN, 0, 0.1))).toBe(true)
    expect(Number.isFinite(puddleFalloff(1, 0))).toBe(true)
    expect(Number.isFinite(bedShare(0.5, 0))).toBe(true)
  })

  it('guards division-by-zero normals in refineCliffs, NaN triangles in AlpineIceGround, and NaN math in noise, cavity, landforms, geology, and surfaceLook', () => {
    // smoothstep zero span and NaN
    expect(smoothstep(5, 5, 4)).toBe(0)
    expect(smoothstep(5, 5, 5)).toBe(1)
    expect(smoothstep(0, 1, Number.NaN)).toBe(0)

    // cavity
    const data = generateTerrain(5, defaultTerrainSettings(), { size: 512, resolution: 129 })
    const cav = bakeCavity(data)
    expect(sampleCavity(cav, 512, 4, Number.NaN, 0)).toBe(0)
    expect(sampleCavity(cav, 0, 4, 0, 0)).toBe(0)
    expect(unpackCavity(Number.NaN)).toEqual({ volcanic: 0, ao: 1, cavity: 0 })

    // landforms
    expect(wrapDelta(10, 5, 0)).toBe(5)
    expect(isleMask([{ x: 0, z: 0, radius: 50, seed: 1 }], Number.NaN, 0, 512, 0, 0.1)).toBe(Infinity)
    expect(peaksHeight([{ x: 0, z: 0, radius: 50, height: 40, type: 'cone', seed: 1 }], Number.NaN, 0, 512, 0.5, true)).toBe(0)
    const peaks = placePeaks(1, 2, 1024, 0, 80, {
      centre: 50,
      centreZ: 0,
      pads: [{ x: 0, z: 0 }], // zero-length pad vector must not divide by zero
      maskAt: () => 0.2,
    })
    expect(Array.isArray(peaks)).toBe(true)

    // cliffGeology & surfaceLook
    const st = geologyStyle(1)
    expect(Number.isFinite(bedCoord(Number.NaN, 0, 0, 0, 0, 2))).toBe(true)
    expect(Number.isFinite(bedCoord(0, 0, 0, 0, 0, Number.NaN))).toBe(true)
    expect(Number.isFinite(geologyShade(Number.NaN, 0.1, 0.2, st, 1))).toBe(true)
    expect(Number.isFinite(geologyRoughness(Number.NaN, 0.1, 0.2, 0, 0))).toBe(true)
    expect(Number.isFinite(ribExposure(Number.NaN, 0.8, st))).toBe(true)
    expect(Number.isFinite(wetColour(Number.NaN, 0.5))).toBe(true)
    expect(Number.isFinite(wetRoughness(Number.NaN, 0.5, 0))).toBe(true)

    // AlpineIceGround ignores triangles with NaN vertices
    const iceGround = new AlpineIceGround()
    const badGeo = new THREE.BufferGeometry()
    badGeo.setAttribute('position', new THREE.Float32BufferAttribute([
      0, Number.NaN, 0,
      4, 10, 0,
      0, 10, 4,
    ], 3))
    iceGround.add(badGeo)
    expect(iceGround.empty).toBe(true)
    badGeo.dispose()

    // refineCliffs handles opposing normals summing to zero without producing NaN normals
    const base = new THREE.BufferGeometry()
    const cells = 2, v = cells + 1
    const pos = new Float32Array(v * v * 3)
    const norm = new Float32Array(v * v * 3)
    const volc = new Float32Array(v * v)
    const road = new Float32Array(v * v).fill(64)
    for (let z = 0; z < v; z++) for (let x = 0; x < v; x++) {
      const i = z * v + x
      pos[i * 3] = x * 4 - 256
      pos[i * 3 + 1] = x * 20 // steep cliff (> 42 deg)
      pos[i * 3 + 2] = z * 4 - 256
      // Alternating opposing normals so adjacent pairs sum to (0, 0, 0)
      const sign = (x + z) % 2 === 0 ? 1 : -1
      norm[i * 3] = sign
      norm[i * 3 + 1] = 0
      norm[i * 3 + 2] = 0
    }
    const idx: number[] = []
    for (let z = 0; z < cells; z++) for (let x = 0; x < cells; x++) {
      const a = z * v + x, b = a + 1, c = a + v, d = c + 1
      idx.push(a, c, b, b, c, d)
    }
    base.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    base.setAttribute('normal', new THREE.BufferAttribute(norm, 3))
    base.setAttribute('volcanic', new THREE.BufferAttribute(volc, 1))
    base.setAttribute('road', new THREE.BufferAttribute(road, 1))
    base.setIndex(idx)
    const detail = refineCliffs(base, data, 0, 0, cells, 12, 0.74)
    expect(detail).toBeDefined()
    const outNorm = detail!.geometry.getAttribute('normal').array as Float32Array
    expect(outNorm.every(Number.isFinite)).toBe(true)
    detail!.geometry.dispose()
    base.dispose()
  })
})
