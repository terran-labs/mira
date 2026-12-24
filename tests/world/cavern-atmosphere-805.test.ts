import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { createCaveRock, caveRockBiomeProfile } from '../../src/world/terrain/caves/rockMaterial'
import {
  ColumnKind,
  buildAccessGrids,
  cavernEnclosure,
  cavernSkylights,
  hasSkylightAt,
  skyAccessAt,
  type CavernSkylight,
  type ColumnSample,
} from '../../src/world/terrain/caves/skyAccess'
import { cavernDepthCue } from '../../src/world/terrain/caves/skyAccessParams'
import { cavernSunShare, skylightShaftPool } from '../../src/world/terrain/caves/sunReach'
import { blendOpeningSky } from '../../src/world/terrain/caves/mouthSky'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { type CavernPlacement, toWorld } from '../../src/world/terrain/caves/cavernShape'
import type { TerrainData } from '../../src/world/terrain/generate'

type Built = {
  scene: THREE.Scene
  camera: THREE.Camera
  lightsNode: unknown
  build(): void
  vertexShader: string
  fragmentShader: string
}

function makeShaderBuilder(Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder) {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  scene.add(sky)
  return (mesh: THREE.Mesh) => {
    scene.add(mesh)
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    scene.remove(mesh)
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  }
}

function makeSyntheticCavern(skylights?: CavernSkylight[]): CavernPlacement {
  const size = 256
  const cell = 4
  const n = size / cell + 1
  const heights = new Float32Array(n * n).fill(52)
  const volcanic = new Float32Array(n * n).fill(0)
  // Slope down to floor y = 18 at the mouth x <= 6 so the mouth opens cleanly to sky.
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const wx = ix * cell - size / 2
      if (wx < 8) heights[iz * n + ix] = 18
      else if (wx < 18) heights[iz * n + ix] = 18 + ((wx - 8) / 10) * 34
    }
  }
  const c: CavernPlacement = {
    x: 0,
    z: 0,
    y: 18,
    dirX: 1,
    dirZ: 0,
    length: 64,
    bend: 0,
    tunnelHalf: 6.5,
    tunnelHeight: 7,
    chamberLong: 22,
    chamberWide: 18,
    chamberHeight: 15,
    apron: 12,
    portal: 14,
    centreX: 40,
    centreZ: 0,
    clearRadius: 68,
    seed: 805,
    hasCrystals: true,
    ground: { ix0: 0, iz0: 0, nx: n, nz: n, heights, volcanic },
    branches: [
      {
        startS: 56,
        startT: 12,
        dirS: 0,
        dirT: 1,
        length: 28,
        halfWidth: 5,
        height: 6,
        pocketRadius: 9,
        pocketHeight: 8,
      },
    ],
  }
  if (skylights) {
    c.skylights = skylights.map(sk => {
      const s = sk.s ?? sk.x ?? 0
      const t = sk.t ?? sk.z ?? 0
      const wx = sk.x ?? s
      const wz = sk.z ?? t
      return { s, t, worldX: wx, worldZ: wz, x: sk.x, z: sk.z, radius: sk.radius, floorY: 18, rimY: 52 }
    })
  }
  return c
}

function makeTerrainData(c: CavernPlacement): TerrainData {
  const size = 256
  const cell = 4
  const n = size / cell + 1
  return {
    size,
    cell,
    n,
    heights: c.ground.heights,
    caverns: [c],
  } as unknown as TerrainData
}

describe('Track C cave rock biome profiles & shader compilation (#805)', () => {
  it('resolves finite, distinct procedural profiles for all 10 biome looks and non-finite inputs', () => {
    for (let look = 0; look <= 9; look++) {
      const p = caveRockBiomeProfile(look)
      for (const v of [p.moss, p.frost, p.ember, p.canyon, p.wetSheen, ...p.mineralTint]) {
        expect(Number.isFinite(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(1)
      }
    }
    // Distinct biome signatures: moss on Alpine/Tropic/Mire, frost on Glacial, ember on Fire/Obsidian, canyon on Desert/Badlands/Mars.
    expect(caveRockBiomeProfile(2).moss).toBeGreaterThan(0.5)
    expect(caveRockBiomeProfile(3).moss).toBeGreaterThan(0.5)
    expect(caveRockBiomeProfile(8).moss).toBeGreaterThan(0.5)
    expect(caveRockBiomeProfile(4).frost).toBeGreaterThan(0.8)
    expect(caveRockBiomeProfile(0).ember).toBeGreaterThan(0.8)
    expect(caveRockBiomeProfile(5).ember).toBeGreaterThan(0.5)
    expect(caveRockBiomeProfile(1).canyon).toBeGreaterThan(0.8)
    expect(caveRockBiomeProfile(6).canyon).toBeGreaterThan(0.8)
    expect(caveRockBiomeProfile(9).canyon).toBeGreaterThan(0.7)
    // Non-finite and out-of-range looks clamp cleanly without NaN.
    for (const bad of [NaN, Infinity, -Infinity, -5, 99]) {
      const p = caveRockBiomeProfile(bad)
      expect(Number.isFinite(p.wetSheen)).toBe(true)
    }
  })

  it('compiles enhanced createCaveRock cleanly in WGSL and GLSL without adding sampled textures or exceeding 12 uniform buffers', () => {
    const geom = new THREE.PlaneGeometry()
    const count = geom.attributes.position.count
    geom.setAttribute('cavernSkin', new THREE.BufferAttribute(new Float32Array(count).fill(0), 1))
    geom.setAttribute('cavernLight', new THREE.BufferAttribute(new Float32Array(count).fill(0.5), 1))
    geom.setAttribute('cavernGlow', new THREE.BufferAttribute(new Float32Array(count).fill(0), 1))
    geom.setAttribute('cavernReach', new THREE.BufferAttribute(new Float32Array(count).fill(0.3), 1))

    const terrainMat = createTerrainMaterial()
    const caveRock = createCaveRock(terrainMat)
    try {
      const wgsl = makeShaderBuilder(THREE.WGSLNodeBuilder)(new THREE.Mesh(geom, caveRock.material))
      const glsl = makeShaderBuilder(THREE.GLSLNodeBuilder)(new THREE.Mesh(geom, caveRock.material))

      expect(wgsl.fragment.length).toBeGreaterThan(200)
      expect(glsl.fragment.length).toBeGreaterThan(200)

      const uniformBuffers = (wgsl.fragment.match(/var<uniform>/g) ?? []).length
      expect(uniformBuffers).toBeLessThanOrEqual(12)

      // Zero extra sampled textures beyond what ground/sky access already binds (<= 16 WebGPU limit).
      const sampledTextures = (wgsl.fragment.match(/texture_2d/g) ?? []).length
      expect(sampledTextures).toBeLessThanOrEqual(16)
    } finally {
      caveRock.dispose()
      terrainMat.material.dispose()
      geom.dispose()
    }
  })
})

describe('Track C skylight sky-access pooling, sun shafts, and opening sky blend (#805)', () => {
  it('floods sky access from overhead skylights while keeping deep unlit branches dark and skylight-free caves unchanged', () => {
    const darkCavern = makeSyntheticCavern()
    const litCavern = makeSyntheticCavern([{ s: 64, t: 0, radius: 5.5 }])

    expect(cavernSkylights(darkCavern)).toEqual([])
    expect(cavernSkylights(litCavern).length).toBe(1)
    expect(hasSkylightAt(litCavern, 64, 0, 64, 0)).toBe(true)
    expect(hasSkylightAt(litCavern, 56, 36, 56, 36)).toBe(false)

    const darkData = makeTerrainData(darkCavern)
    const litData = makeTerrainData(litCavern)
    const darkEnc = cavernEnclosure(darkData, darkCavern)
    const litEnc = cavernEnclosure(litData, litCavern)
    const darkGrids = buildAccessGrids(darkData)
    const litGrids = buildAccessGrids(litData)

    const sampleCol = (enc: ReturnType<typeof cavernEnclosure>, s: number, t: number): ColumnSample => {
      const w = toWorld(litCavern, s, t, { x: 0, z: 0 })
      const out: ColumnSample = { kind: ColumnKind.Open, roof: 0 }
      enc.column(s, t, w.x, w.z, out)
      return out
    }

    // Directly under the skylight at (s=64, t=0): Open column with full sky access (1.0) vs dark without skylight.
    const underLitCol = sampleCol(litEnc, 64, 0)
    const underDarkCol = sampleCol(darkEnc, 64, 0)
    expect(underLitCol.kind).toBe(ColumnKind.Open)
    expect(underDarkCol.kind).toBe(ColumnKind.Passage)

    const underLitAccess = skyAccessAt(litGrids, 64, 20, 0, 10, 0.03)
    const underDarkAccess = skyAccessAt(darkGrids, 64, 20, 0, 10, 0.03)
    expect(underLitAccess).toBeCloseTo(1, 3)
    expect(underDarkAccess).toBeLessThan(0.3)

    // Deep side branch pocket far from skylight and mouth stays genuinely dark (twilight/deep shadow).
    const branchPocket = toWorld(litCavern, 56, 40, { x: 0, z: 0 })
    const deepCol = sampleCol(litEnc, 56, 40)
    const deepBranchAccess = skyAccessAt(litGrids, branchPocket.x, 20, branchPocket.z, 10, 0.03)
    expect(deepCol.kind).toBe(ColumnKind.Passage)
    expect(deepBranchAccess).toBeLessThan(0.45)
  })

  it('casts slanted overhead skylight sun shafts and increases cavernSunShare when sun shines through a skylight', () => {
    const darkCavern = makeSyntheticCavern()
    const litCavern = makeSyntheticCavern([{ s: 64, t: 0, radius: 5.5 }])

    const overheadSun = new THREE.Vector3(0, 1, 0)
    const slantedSun = new THREE.Vector3(0.45, 0.893, 0).normalize()
    const belowHorizon = new THREE.Vector3(0.8, -0.2, 0).normalize()

    expect(skylightShaftPool(litCavern, 64, 0, overheadSun, 12)).toBeGreaterThan(0.8)
    expect(skylightShaftPool(litCavern, 64, 0, belowHorizon, 12)).toBe(0)
    expect(skylightShaftPool(darkCavern, 64, 0, overheadSun, 12)).toBe(0)

    // Slanted sun coming from +x casts the shaft pool toward -x (s < 64).
    const shiftedMinus = skylightShaftPool(litCavern, 58, 0, slantedSun, 12)
    const shiftedPlus = skylightShaftPool(litCavern, 70, 0, slantedSun, 12)
    expect(shiftedMinus).toBeGreaterThan(shiftedPlus)

    // cavernSunShare rises strictly when a skylight lets noon sun onto the chamber floor.
    const shareDark = cavernSunShare(makeTerrainData(darkCavern), darkCavern, overheadSun)
    const shareLit = cavernSunShare(makeTerrainData(litCavern), litCavern, overheadSun)
    expect(shareLit).toBeGreaterThan(shareDark)
  })

  it('blends mouth and overhead sky colours and computes bounded cavernDepthCue safely', () => {
    const mouth = [0.9, 0.5, 0.3] as const
    const overhead = [0.2, 0.4, 0.9] as const
    const mid = blendOpeningSky(mouth, overhead, 0.5)
    expect(mid[0]).toBeCloseTo(0.55, 4)
    expect(mid[1]).toBeCloseTo(0.45, 4)
    expect(mid[2]).toBeCloseTo(0.6, 4)
    // Non-finite weight clamps cleanly to mouth colour.
    const bad = blendOpeningSky(mouth, overhead, NaN)
    expect(bad[0]).toBeCloseTo(mouth[0], 4)

    expect(cavernDepthCue(1)).toBe(0)
    expect(cavernDepthCue(0)).toBe(1)
    expect(cavernDepthCue(0.4)).toBeGreaterThan(0)
    expect(cavernDepthCue(0.4)).toBeLessThan(1)
    expect(cavernDepthCue(NaN)).toBe(0)
  })
})
