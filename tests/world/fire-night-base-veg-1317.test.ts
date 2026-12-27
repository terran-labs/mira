/**
 * Issue #1317: Space bases and Fire vegetation are much darker than the ground at night.
 *
 * Invariants held here:
 *  - Space base solid material shares the #715/#814 outdoor night minimum (`ownNightMinimum = true`),
 *    preserves MeshStandardNodeMaterial.prototype.setupLightingModel (for direct back-face shadow skip),
 *    and builds cleanly on both WGSL and GLSL without shader scope or varying-limit errors.
 *  - Fire vegetation (`fireSurface`) uses BarkMaterial + NightBarkLighting with sharedInput varying
 *    packing so desktop and mobile WebGPU/WebGL builds stay within the 16-input cap.
 *  - Fire's glass plants have the night its trees have: no side of one is black beside a lit tree and lit ground.
 *  - Biome night ground-bounce tints from `starlightGroundTint` normalize to unit luminance, warm
 *    terracotta on Fire (look 0) and cool/neutral on Alpine (look 2) and Glacial (look 4).
 */
import * as THREE from 'three/webgpu'
import { attribute, cameraViewMatrix, normalView, positionViewDirection, uniform, vec3 } from 'three/tsl'
import { describe, expect, it, vi } from 'vitest'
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
import { obsidianSurface } from '../../src/world/terrain/obsidianFlora/surface'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { NIGHT_SKY_DIR_Y, starlightGroundTint } from '../../src/world/sky/starlightNight'
import { luminance } from '../../src/world/sky/skyMath'
import { validateShaderMesh } from '../lib/shaderScope'
import { runShader, type Known } from '../lib/shaderSum'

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

  // Bug: a tall glass plant stood nearly black at hour 22 beside lit ground and lit trees. Worked out from the lighting's
  // own nodes: what the night adds on each side of a plant of one colour, with three's own lighting left out of both.
  it('lights the far side of a glass plant at night as it does a tree beside it, and adds nothing by day', () => {
    const kept = { ...skyAccessLight, keyDir: skyAccessLight.keyDir.clone(), groundTint: skyAccessLight.groundTint.clone() }
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
    const own = THREE.PhysicalLightingModel.prototype
    const direct = vi.spyOn(own, 'direct').mockImplementation(() => {}), indirect = vi.spyOn(own, 'indirect').mockImplementation(() => {})
    const glass = obsidianSurface(4096), tree = fireSurface(tex, false, new THREE.Vector3(0, -0.677, 0.736))
    // Fire's night as the game had it on screen on 25 December 2026: sky, bounce and key, over pi.
    const [sky, bounce, key] = [0.00416, 0.00101, 0.0419]
    skyAccessLight.keyDir.set(Math.sqrt(1 - NIGHT_SKY_DIR_Y ** 2), NIGHT_SKY_DIR_Y, 0)
    skyAccessLight.groundTint.set(...(starlightGroundTint(0) as [number, number, number]))
    const colour = [0.3, 0.12, 0.09]
    /** Added light on a face, `turn` radians round an upright stem from the night's light. */
    const added = (material: THREE.MeshStandardNodeMaterial, turn: number, night: number) => {
      Object.assign(skyAccessLight, { keyIsSky: night, night, sky, bounce, key, groundLight: sky + key * NIGHT_SKY_DIR_Y })
      glass.night.value = tree.dusk.value = night
      const known: Known = new Map<unknown, number[]>([['DiffuseColor', [...colour, 1]], ['leaf', [0]], [tree.leaf, [0]], ['BarkForm', [1]],
        [cameraViewMatrix, new THREE.Matrix4().toArray()], [normalView, [Math.cos(turn), 0, Math.sin(turn)]], [positionViewDirection, [Math.cos(turn), 0, Math.sin(turn)]]])
      const rgb = runShader(() => {
        const directDiffuse = vec3(0).toVar(), indirectDiffuse = vec3(0).toVar(), directSpecular = vec3(0).toVar()
        const reflectedLight = { directDiffuse, indirectDiffuse, directSpecular }
        const builder = { context: { reflectedLight } } as unknown as THREE.NodeBuilder
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const model = (material as any).setupLightingModel(builder)
        model.direct({ lightNode: { light: { isDirectionalLight: true } }, lightDirection: vec3(skyAccessLight.keyDir), lightColor: vec3(key * Math.PI), reflectedLight }, builder)
        model.indirect(builder)
        return directDiffuse.add(indirectDiffuse)
      }, known)
      return luminance(rgb as [number, number, number])
    }
    try {
      for (const turn of [Math.PI / 2, 2.4, Math.PI]) {
        const plant = added(glass.material, turn, 1), beside = added(tree.material, turn, 1)
        console.info(`turned ${turn.toFixed(2)} from the light: glass ${plant.toFixed(5)}, tree ${beside.toFixed(5)}`)
        expect(beside).toBeGreaterThan(0)
        expect(plant / beside, `turned ${turn}`).toBeGreaterThan(0.9)
        expect(plant / beside, `turned ${turn}`).toBeLessThan(1.1)
      }
      expect(added(glass.material, Math.PI, 0)).toBeCloseTo(0, 6)
    } finally {
      direct.mockRestore(); indirect.mockRestore()
      Object.assign(skyAccessLight, kept)
      glass.material.dispose(); tree.material.dispose(); tex.dispose()
    }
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
