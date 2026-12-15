/**
 * Wave 2A atmosphere and lighting invariants (#508, #509, #496):
 * - #508: submerged lamps never inject underwater-boosted beams into dry-air froxels, lampShare clips
 *   at waterY, and FroxelFogNode compiles cleanly in WGSL & GLSL with unjittered lamp evaluation.
 * - #509: CloudTemporal & sampleCompositeCloud compile cleanly in WGSL & GLSL with depth-gated 3x3
 *   neighborhoods, and cloudStrata caps atmosphere > 1 on low-deck density (Mire).
 * - #496: AlienSkyMesh (skyY-anchored twilight/iceHalo/haze) & seaShieldOpenSoft compile cleanly in
 *   WGSL & GLSL, lava seas never activate water seaShield, and Obsidian fog/Rayleigh are restrained.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, pass, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { FROXEL_NO_WATER_CEIL, froxelGrid, lampShare } from '../../src/fx/post/froxelGrid'
import { beginFroxelLamps, froxelLampsNow } from '../../src/fx/post/froxelLamps'
import { FroxelFogNode } from '../../src/fx/post/froxelFog'
import { CloudTemporal } from '../../src/fx/post/cloudTemporal'
import { CloudCheckerboard } from '../../src/fx/post/cloudCheckerboard'
import { sampleCompositeCloud } from '../../src/fx/post/clouds'
import { froxelLampDryShare, writeVehicleFroxelLamps } from '../../src/vehicles/effects/cones'
import { lampPoseFor } from '../../src/vehicles/effects/lamps'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { seaShieldOpenSoft } from '../../src/world/water/seaShield'
import { skyBankFactor } from '../../src/world/weather/unifiedFog'
import { PLANET_WEATHER } from '../../src/world/weather/planetWeather'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('#508 froxel headlight stability and underwater beam clipping', () => {
  it('fades dry-air froxel lamp share smoothly to zero once submerged >= 0.35 m and skips submerged lamps', () => {
    expect(froxelLampDryShare(-1)).toBe(1)
    expect(froxelLampDryShare(0)).toBe(1)
    expect(froxelLampDryShare(0.175)).toBeCloseTo(0.5, 5)
    expect(froxelLampDryShare(0.35)).toBe(0)
    expect(froxelLampDryShare(2.5)).toBe(0)

    const root = new THREE.Object3D()
    const left = new THREE.Object3D()
    const target = new THREE.Object3D()
    left.position.set(0, 1.0, 0)
    root.add(left, target)
    root.updateMatrixWorld(true)
    const pose = lampPoseFor('buggy')
    const colour = new THREE.Color(1, 1, 1)

    // Deeply submerged vehicle: 0 lamps injected into dry-air froxels.
    beginFroxelLamps(0, 3, 5)
    writeVehicleFroxelLamps(root, [left, target], colour, 1, pose, [1.5])
    expect(froxelLampsNow().count).toBe(0)

    // Shallowly dipped lamp (0.14 m underwater): reduced dry share (never underwater-boosted) and waterY ceiling.
    beginFroxelLamps(0, 3, 5)
    writeVehicleFroxelLamps(root, [left, target], colour, 1, pose, [0.14])
    const shallow = froxelLampsNow()
    expect(shallow.count).toBe(1)
    expect(shallow.lamps[0]!.r).toBeLessThan(1)
    expect(shallow.lamps[0]!.waterY).toBeCloseTo(1.14, 5)

    // Dry-air vehicle: full brightness and sentinel no-ceiling waterY.
    beginFroxelLamps(0, 3, 5)
    writeVehicleFroxelLamps(root, [left, target], colour, 1, pose, [0])
    const dry = froxelLampsNow()
    expect(dry.count).toBe(1)
    expect(dry.lamps[0]!.r).toBeCloseTo(1, 5)
    expect(dry.lamps[0]!.waterY).toBe(FROXEL_NO_WATER_CEIL)
  })

  it('clips lampShare cleanly at waterY above the surface while leaving dry lamps unchanged', () => {
    const base = { x: 0, y: 1, z: 0, dx: 0, dy: 0.2, dz: -0.9798, reach: 30, slope: 0.3, r: 1, g: 1, b: 1 }
    const dryVal = lampShare({ ...base, waterY: FROXEL_NO_WATER_CEIL }, 0, 2.5, -5)
    expect(dryVal).toBeGreaterThan(0)
    // Submerged lamp with water surface at y = 1.5 must give strictly 0 at y = 2.5 (above water).
    expect(lampShare({ ...base, waterY: 1.5 }, 0, 2.5, -5)).toBe(0)
    expect(lampShare({ ...base, waterY: 1.5 }, 0, 1.5, -5)).toBe(0)
    // Below water surface keeps positive share.
    expect(lampShare({ ...base, waterY: 3.0 }, 0, 2.0, -5)).toBeGreaterThan(0)
  })

  for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
    it(`compiles FroxelFogNode inject and gather materials cleanly in ${lang}`, () => {
      const grid = froxelGrid(48)!
      const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 1000)
      const froxel = new FroxelFogNode(grid, camera, undefined)
      try {
        for (const mat of [froxel['injectMaterial'], froxel['gatherMaterial']]) {
          const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat)
          const { vertex, fragment } = buildStages(mesh, Builder)
          expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
        }
      } finally {
        froxel.dispose()
      }
    })
  }
})

describe('#509 cloud silhouettes and dense-atmosphere capping', () => {
  for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
    it.each(['dense', 'counted', 'packed', 'motion', 'chroma'])(`compiles CloudTemporal and sampleCompositeCloud in ${lang} with %s history`, mode => {
      const dummyTex = new THREE.DataTexture(new Uint8Array(16), 2, 2)
      const depthTex = new THREE.DepthTexture(2, 2)
      const currentNode = texture(dummyTex)
      const depthNode = texture(depthTex)
      const camNodes = {
        projInv: uniform(new THREE.Matrix4()),
        camWorld: uniform(new THREE.Matrix4()),
        camPos: uniform(new THREE.Vector3()),
        prevClipFromView: uniform(new THREE.Matrix4()),
      }
      const temporal = new CloudTemporal(currentNode, depthNode, camNodes, 0.5, {
        coverage: 0.5, density: 0.8, speed: 1, atmosphere: 1, elevation: 0.5, offset: new THREE.Vector2(), scale: 1, worldSize: 2048,
      }, {
        countSamples: mode !== 'dense', reduced: mode !== 'dense',
        checker: ['packed', 'motion', 'chroma'].includes(mode) ? new CloudCheckerboard() : undefined,
        distances: mode === 'motion' || mode === 'chroma' ? texture(dummyTex) : undefined,
        chromaClamp: mode === 'chroma',
      })
      try {
        const compMat = new THREE.NodeMaterial()
        compMat.fragmentNode = sampleCompositeCloud(currentNode, depthNode, camNodes.projInv, float(1))
        const compMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), compMat)
        const { vertex: cv, fragment: cf } = buildStages(compMesh, Builder)
        expect(shaderScopeErrors(cv, cf, lang)).toEqual([])

        // Invoke CloudTemporal.setup() via a host mesh so its fragmentNode is populated, then compile its material.
        const hostMat = new THREE.NodeMaterial()
        hostMat.fragmentNode = temporal.outputTexture
        buildStages(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), hostMat), Builder)
        void pass
        const tempMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), temporal['material'])
        const { vertex: tv, fragment: tf } = buildStages(tempMesh, Builder)
        expect(shaderScopeErrors(tv, tf, lang)).toEqual([])
      } finally {
        temporal.dispose()
        dummyTex.dispose()
        depthTex.dispose()
      }
    })
  }

  it('caps atmosphere > 1 on low-deck cloud density in cloudStrata.ts', () => {
    const strata = readFileSync(new URL('../../src/fx/post/cloudStrata.ts', import.meta.url), 'utf8')
    expect(strata).toContain('s.density = clouds.density * atmoCap * postCloudVal')
  })
})

describe('#496 curved horizon anchoring, lava sea shield guard, and Obsidian fog', () => {
  for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
    it(`compiles AlienSkyMesh and seaShieldOpenSoft cleanly in ${lang}`, () => {
      const sky = new AlienSkyMesh()
      try {
        const { vertex, fragment } = buildStages(sky, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      } finally {
        sky.geometry.dispose()
        ;(sky.material as THREE.Material).dispose()
      }

      const shieldMat = new THREE.NodeMaterial()
      shieldMat.fragmentNode = vec4(vec3(seaShieldOpenSoft(float(229), uv().y.sub(0.5))), float(1))
      const shieldMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shieldMat)
      const { vertex: sv, fragment: sf } = buildStages(shieldMesh, Builder)
      expect(shaderScopeErrors(sv, sf, lang)).toEqual([])

      const bankMat = new THREE.NodeMaterial()
      const fakeLayers = {
        openBank: {
          input: { detail: float(1), weights: vec2(0.001, 0.001) },
          depth: ({ y }: { y: any }) => float(0.5).div(y.max(1)),
          sea: float(0),
        },
      } as any
      bankMat.fragmentNode = vec4(vec3(skyBankFactor(fakeLayers, vec3(0, 20, 0), vec3(0, uv().y.sub(0.5), 1))!), float(1))
      const bankMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bankMat)
      const { vertex: bv, fragment: bf } = buildStages(bankMesh, Builder)
      expect(shaderScopeErrors(bv, bf, lang)).toEqual([])
    })
  }

  it('disables water seaShield on opaque lava seas and restrains Obsidian lavender haze/Rayleigh', () => {
    const volc = readFileSync(new URL('../../src/world/terrain/volcanics.ts', import.meta.url), 'utf8')
    expect(volc).toContain('setSeaShield(this.clip && !this.seaIsLava ? level : null)')

    const obs = PLANET_WEATHER.obsidian
    expect(Number(obs['weather.hazeDensity'])).toBeGreaterThan(0.0002)
    expect(Number(obs['weather.hazeDensity'])).toBeLessThanOrEqual(0.0011)
    expect(Number(obs['weather.aerialRayleigh'])).toBeLessThanOrEqual(0.3)
  })
})
