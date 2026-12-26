/**
 * Issue #1317: Space bases and Fire vegetation are much darker than the ground at night.
 *
 * Invariants held here:
 *  - Space base solid material shares the #715/#814 outdoor night minimum (`ownNightMinimum = true`),
 *    preserves MeshStandardNodeMaterial.prototype.setupLightingModel (for direct back-face shadow skip),
 *    and builds cleanly on both WGSL and GLSL without shader scope or varying-limit errors.
 *  - Fire vegetation (`fireSurface`) uses BarkMaterial + NightBarkLighting with sharedInput varying
 *    packing so desktop and mobile WebGPU/WebGL builds stay within the 16-input cap.
 *  - Biome night ground-bounce tints from `starlightGroundTint` normalize to unit luminance, warm
 *    terracotta on Fire (look 0) and cool/neutral on Alpine (look 2) and Glacial (look 4).
 */
import * as THREE from 'three/webgpu'
import { attribute, uniform } from 'three/tsl'
import { describe, expect, it } from 'vitest'
import { createSpaceBaseSolidMaterial } from '../../src/world/architecture/biosphereFx'
import { SPACE_BASE_NIGHT_BOUNCE } from '../../src/world/architecture/spaceBaseNightFloor'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildMergedSolidBuffer, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { BarkMaterial, NightBarkLighting } from '../../src/world/terrain/barkGround'
import { FIRE_FLORA_NIGHT_BOUNCE, fireSurface } from '../../src/world/terrain/fireFlora/surface'
import { fireImpostorMaterial } from '../../src/world/terrain/fireFlora/fireImpostor'
import { impostorGeometry, type ImpostorAtlas } from '../../src/world/terrain/conifers/coniferImpostor'
import { lodDitherKeep } from '../../src/world/lod/lodFadeNode'
import { lodLevelMesh } from '../../src/world/lod/lodInstances'
import { grow } from '../../src/world/terrain/fireFlora/plants'
import { starlightGroundTint } from '../../src/world/sky/starlightNight'
import { luminance } from '../../src/world/sky/skyMath'
import { validateShaderMesh } from '../lib/shaderScope'

describe('Fire night lighting harmony for space bases and Fire vegetation (#1317)', () => {
  it('gives Space Base solid material the shared outdoor night floor while keeping standard direct lighting', () => {
    const clock = uniform(0)
    const glow = uniform(1)
    const night = uniform(1)
    const mat = createSpaceBaseSolidMaterial(clock, glow, night)
    expect(mat.userData.ownNightMinimum).toBe(true)
    expect(mat.setupLightingModel).toBe(THREE.MeshStandardNodeMaterial.prototype.setupLightingModel)
    expect(SPACE_BASE_NIGHT_BOUNCE).toBeGreaterThan(0)
    expect(SPACE_BASE_NIGHT_BOUNCE).toBeLessThanOrEqual(1)

    const plan = generateWorldSpaceBase('shard-crown', 0, 402744)
    const built = buildSpaceBaseGeometry(plan, 2, false)
    const geo = buildMergedSolidBuffer(built)
    const mesh = new THREE.Mesh(geo, mat)
    expect(validateShaderMesh(mesh)).toEqual([])
    geo.dispose()
    mat.dispose()
  })

  it('upgrades Fire vegetation to BarkMaterial + NightBarkLighting within the WebGPU varying budget', () => {
    const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1)
    expect(FIRE_FLORA_NIGHT_BOUNCE).toBeGreaterThan(0)
    expect(FIRE_FLORA_NIGHT_BOUNCE).toBeLessThanOrEqual(1)
    for (const mobile of [false, true]) {
      const { material } = fireSurface(tex, mobile, new THREE.Vector3(0, -0.677, 0.736))
      expect(material).toBeInstanceOf(BarkMaterial)
      expect(material.setupLightingModel()).toBeInstanceOf(NightBarkLighting)
      const geo = grow('araucaria', 1, 802)
      const mesh = new THREE.InstancedMesh(geo, material, 1)
      mesh.setMatrixAt(0, new THREE.Matrix4())
      mesh.setColorAt(0, new THREE.Color(1, 1, 1))
      expect(validateShaderMesh(mesh), mobile ? 'mobile' : 'desktop').toEqual([])
      geo.dispose()
      material.dispose()
    }
    tex.dispose()
  })

  it('keeps biome night ground-bounce tints warm on Fire and cool on Alpine/Glacial at unit luminance', () => {
    const norm = (look: number) => {
      const t = starlightGroundTint(look)
      const l = luminance(t as [number, number, number])
      return [t[0] / l, t[1] / l, t[2] / l] as [number, number, number]
    }
    const fire = norm(0), alpine = norm(2), glacial = norm(4)
    for (const [name, c] of [['fire', fire], ['alpine', alpine], ['glacial', glacial]] as const) {
      expect(luminance(c), name).toBeCloseTo(1, 6)
    }
    // Fire ground bounce is warm (red > blue); Alpine and Glacial stay cool (blue > red).
    expect(fire[0]).toBeGreaterThan(fire[2] * 1.5)
    expect(alpine[2]).toBeGreaterThan(alpine[0])
    expect(glacial[2]).toBeGreaterThan(glacial[0])
  })

  it('keeps distant Fire impostors on a single indirect night-floor fill matching near meshes', () => {
    const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1)
    const baked = {
      color: tex,
      normal: tex,
      variants: [{ radius: 1, halfWidth: 1, centerY: 1, col: 0, row: 0 }],
      cols: 1,
      rows: 1,
      frame: 48,
    } as unknown as ImpostorAtlas
    const uniforms = { near: { value: 0 }, band: { value: 1 }, worldSize: { value: 0 }, far: { value: 900 } }
    for (const mobile of [false, true]) {
      const { material: nearMat, flatLight } = fireSurface(tex, mobile, new THREE.Vector3(0, -0.677, 0.736))
      const farGeo = lodLevelMesh(impostorGeometry(1), nearMat, 1, 'far', { tinted: false }).mesh.geometry
      const keep = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
      const farMat = fireImpostorMaterial(baked, uniforms, mobile ? 2 : 3, keep, flatLight, {
        bounce: FIRE_FLORA_NIGHT_BOUNCE,
        leafFill: 0.8,
      })
      // Single night-floor path via holdPlantAtNight in model.indirect (same foliage flag as near
      // meshes, never ownNightMinimum or a second unconditional emissive floor on top).
      expect(farMat.userData.foliage).toBe(true)
      expect(farMat.userData.ownNightMinimum).toBeFalsy()
      expect(farMat.setupLightingModel).not.toBe(THREE.MeshStandardNodeMaterial.prototype.setupLightingModel)
      const mesh = new THREE.Mesh(farGeo, farMat)
      expect(validateShaderMesh(mesh), mobile ? 'mobile' : 'desktop').toEqual([])
      farGeo.dispose()
      farMat.dispose()
      nearMat.dispose()
    }
    tex.dispose()
  })
})
