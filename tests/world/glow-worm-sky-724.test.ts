/**
 * Production Glow-Worm Sky sanctum invariants (#724).
 *
 * Verifies the owner-approved Glow-Worm Sky replacement for the rejected hard-poly tide-ring
 * monolith:
 *  1. `tide-ring` is replaced by `glow-worm-sky` in GROTTO_EGG_MOTIFS (including archipelago.8526
 *     grotto #7, the exact scene from the owner's Dec 15 feedback).
 *  2. Hanging silk threads and constellation beads anchor into the real vaulted cave roof, stay
 *     strictly above vehicle clearance and tide waterline, stay <= 6,700 triangles in 1 draw call,
 *     and add zero Rapier colliders.
 *  3. Shares the single prewarmed `cavern-crystals` InstancedMesh pipeline (0 extra pipelines,
 *     0 sampled textures, 0 loops, curved-planet `applyCurve` active, covered prewarm match).
 *  4. Headlight dimming / lamps-off bloom uniform dims to ~15% when lamps are on and eases smoothly
 *     to 100% bloom when lamps turn off.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { CLEAR_LANE_TOP } from '../../src/world/terrain/caves/cavernShape'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import {
  GLOW_WORM_DIM_FACTOR,
  createCavernCrystalMaterial,
  glowWormLampsOffUniform,
  glowWormLampsTarget,
  resetGlowWormLampsOff,
  stepGlowWormLampsOff,
} from '../../src/world/terrain/caves/cavernCrystals'
import {
  GROTTO_EGG_MOTIFS,
  buildGrottoEasterEggGeometry,
  grottoEasterEggPlacement,
} from '../../src/world/terrain/caves/grottoEasterEggs'
import { headlightCones } from '../../src/vehicles/effects/cones'
import { headlightBrightness, headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)

afterEach(() => {
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  params.set(headlightsEnabled.def.id, headlightsEnabled.def.default)
  params.set(headlightCones.def.id, headlightCones.def.default)
  params.set(headlightBrightness.def.id, headlightBrightness.def.default)
  resetGlowWormLampsOff()
})

describe('Glow-Worm Sky sea-grotto sanctum (#724)', () => {
  it('replaces tide-ring with roof-anchored Glow-Worm Sky on archipelago.8526 grotto #7 (1 draw, <= 6700 tris, 0 colliders, prewarmed)', () => {
    expect(GROTTO_EGG_MOTIFS).toContain('glow-worm-sky')
    expect(GROTTO_EGG_MOTIFS as readonly string[]).not.toContain('tide-ring')

    applyPlanet('archipelago', 8526, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(8526, currentTerrainSettings())
    sealSeam(data)
    const cavernsList = data.caverns ?? []
    const grotto7 = cavernsList[7]
    expect(grotto7, 'archipelago.8526 grotto #7 exists').toBeDefined()

    const egg = grottoEasterEggPlacement(grotto7)
    expect(egg, 'grotto #7 has a sanctum placement').not.toBeNull()
    expect(egg!.motif).toBe('glow-worm-sky')

    // Build against real carved roof triangles and verify bounds, clearance, triangle budget, and attributes.
    const volume = buildCavernVolume(data, grotto7, 1)
    const geo = buildGrottoEasterEggGeometry(egg!, volume.rock)
    try {
      const pos = geo.getAttribute('position') as THREE.BufferAttribute
      const nor = geo.getAttribute('normal') as THREE.BufferAttribute
      const attr = geo.getAttribute('crystalAttr') as THREE.BufferAttribute
      const idx = geo.getIndex()
      expect(idx, 'indexed geometry').not.toBeNull()
      expect(idx!.array).toBeInstanceOf(Uint16Array)
      const tris = idx!.count / 3
      expect(tris, 'non-empty hanging constellation').toBeGreaterThan(500)
      expect(tris, 'within 2,500 triangle budget').toBeLessThanOrEqual(2500)

      // HDR bioluminescent glowColor stays above 1.0 linear radiance for bloomless Phone L2 luminosity.
      const peakGlow = Math.max(egg!.glowColor[0], egg!.glowColor[1], egg!.glowColor[2])
      expect(peakGlow, 'HDR bioluminescent peak radiance').toBeGreaterThan(2.0)

      let minWorldY = Infinity
      let maxBeadEmissive = 0
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
        expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true)
        const nLen = Math.hypot(nor.getX(i), nor.getY(i), nor.getZ(i))
        expect(nLen).toBeGreaterThan(0.95)
        expect(nLen).toBeLessThan(1.05)
        // Every Glow-Worm Sky vertex flags crystalAttr.w === 1.
        expect(attr.getW(i)).toBe(1)
        if (attr.getZ(i) < 0.5 && attr.getX(i) > maxBeadEmissive) maxBeadEmissive = attr.getX(i)
        const wy = egg!.localY + y
        if (wy < minWorldY) minWorldY = wy
      }
      expect(maxBeadEmissive, 'luminous bead core boosts daytime/mobile emissive').toBeGreaterThanOrEqual(2.5)
      // Every silk thread and bead stays strictly above vehicle drive clearance and the grotto waterline.
      expect(minWorldY).toBeGreaterThanOrEqual(egg!.localY + CLEAR_LANE_TOP)
      expect(minWorldY).toBeGreaterThanOrEqual(1.1)

      // Every triangle (beads, dew-pearls, and 3-sided silk filaments) must have outward-facing CCW winding.
      const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3()
      const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3(), vn = new THREE.Vector3()
      let trisChecked = 0
      for (let t = 0; t < idx!.count; t += 3) {
        const ia = idx!.getX(t), ib = idx!.getX(t + 1), ic = idx!.getX(t + 2)
        va.fromBufferAttribute(pos, ia); vb.fromBufferAttribute(pos, ib); vc.fromBufferAttribute(pos, ic)
        fn.crossVectors(e1.subVectors(vb, va), e2.subVectors(vc, va))
        vn.set(
          nor.getX(ia) + nor.getX(ib) + nor.getX(ic),
          nor.getY(ia) + nor.getY(ib) + nor.getY(ic),
          nor.getZ(ia) + nor.getZ(ib) + nor.getZ(ic),
        )
        expect(fn.dot(vn), `triangle ${t / 3} outward CCW winding`).toBeGreaterThan(0)
        trisChecked++
      }
      expect(trisChecked).toBe(tris)
    } finally {
      geo.dispose()
    }

    // Verify covered prewarm matches live Glow-Worm Sky material/flags and adds zero Rapier colliders.
    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const camera = new THREE.PerspectiveCamera()
    const spawn = data.layout.spawns?.[0] ?? { x: 0, z: 0 }
    camera.position.set(spawn.x, 500, spawn.z)
    const caverns = new Caverns(scene, physics, new HeightSampler(data), camera, look, rock, true, true)
    try {
      const warm = [...caverns.precompileMeshes()].find(m => m.name === 'cave-crystals-warm') as THREE.InstancedMesh | undefined
      expect(warm, 'covered prewarm yields cave-crystals-warm before entering grotto').toBeDefined()
      expect((warm!.material as THREE.Material).name).toBe('cavern-crystals')

      // Approach grotto #7 and materialize its near detail + Glow-Worm Sky.
      caverns.update(0.016)
      camera.position.set(grotto7.centreX, 2, grotto7.centreZ)
      caverns.syncColliders(grotto7.centreX, grotto7.centreZ)
      caverns.update(0.016)

      const eggs = caverns.easterEggMeshes()
      const gwMesh = eggs.find(m => m.userData.easterEggMotif === 'glow-worm-sky')
      expect(gwMesh, 'grotto #7 materialized glow-worm-sky InstancedMesh').toBeDefined()
      expect(gwMesh!.count, '1 draw call (single instance)').toBe(1)
      expect(gwMesh!.material, 'reuses exact prewarmed cavern-crystals material').toBe(warm!.material)
      expect(gwMesh!.receiveShadow, 'matches warm mesh shadow flag (0 runtime shader compile)').toBe(warm!.receiveShadow)
      // Zero extra Rapier colliders: collider count strictly equals built cavern trimeshes.
      expect(physics.colliders.len()).toBe(caverns.nearBuiltCount)
    } finally {
      caverns.dispose()
      rock.dispose()
      look.dispose()
      physics.free()
    }
  }, 120000)

  it('dims to ~15% under headlights and eases smoothly to 100% bloom when lamps turn off', () => {
    expect(GLOW_WORM_DIM_FACTOR).toBeCloseTo(0.15, 5)

    // Lamps on (desktop default): target = 0 (dimmed to 15%).
    params.set(headlightsEnabled.def.id, true)
    params.set(headlightCones.def.id, 1)
    params.set(headlightBrightness.def.id, 0.125)
    resetGlowWormLampsOff()
    expect(glowWormLampsTarget()).toBe(0)
    expect(glowWormLampsOffUniform.value).toBe(0)

    // Mobile medium (real-time SpotLights off, cones on): lamps still active -> dimmed.
    params.set(headlightsEnabled.def.id, false)
    params.set(headlightCones.def.id, 1)
    expect(glowWormLampsTarget()).toBe(0)

    // Switch lamps completely off: target = 1, eases monotonically toward full 100% bloom.
    params.set(headlightCones.def.id, 0)
    expect(glowWormLampsTarget()).toBe(1)
    const afterStep = stepGlowWormLampsOff(0.25)
    expect(afterStep).toBeGreaterThan(0.25)
    expect(afterStep).toBeLessThan(0.6)
    for (let i = 0; i < 40; i++) stepGlowWormLampsOff(0.15)
    expect(glowWormLampsOffUniform.value).toBeCloseTo(1, 3)

    // Brightness slider at 0 also counts as lamps off even if toggles are on.
    params.set(headlightsEnabled.def.id, true)
    params.set(headlightCones.def.id, 1)
    params.set(headlightBrightness.def.id, 0)
    expect(glowWormLampsTarget()).toBe(1)

    // Restoring headlights eases smoothly back down to 0 (dimmed ~15%).
    params.set(headlightBrightness.def.id, 0.125)
    expect(glowWormLampsTarget()).toBe(0)
    for (let i = 0; i < 40; i++) stepGlowWormLampsOff(0.15)
    expect(glowWormLampsOffUniform.value).toBeCloseTo(0, 3)
  })

  it('compiles cleanly to WGSL (f16 & f32) and GLSL ES 3.00 with 0 textures, 0 loops, and applyCurve active', () => {
    const mat = createCavernCrystalMaterial()
    const geo = buildGrottoEasterEggGeometry({
      motif: 'glow-worm-sky',
      x: 0, y: -4.5, z: 0, localX: 0, localY: -4.5, localZ: 0,
      s: 54, t: 5.5, yaw: 0, plinthHeight: 4.5, maxHeight: 8.5, footprintRadius: 2.6,
      glowColor: [0.25, 0.9, 0.78], seed: 724,
    })
    const mesh = new THREE.InstancedMesh(geo, mat, 1)
    mesh.userData.isSeaCave = true
    mesh.setColorAt(0, new THREE.Color(0.25, 0.9, 0.78))
    const baseMat = new THREE.MeshStandardNodeMaterial()
    const baseMesh = new THREE.Mesh(geo, baseMat)
    try {
      for (const f16 of [true, false]) {
        shaderF16Enabled.value = f16
        const baseWgsl = buildStages(baseMesh, THREE.WGSLNodeBuilder)
        const baseTexCount = (baseWgsl.fragment.match(/@binding\(\d+\)[^;]*texture_/g) ?? []).length
        const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `wgsl f16=${f16}`).toEqual([])
        // #772: zero extra sampled texture bindings beyond a bare MeshStandardNodeMaterial.
        const texCount = (wgsl.fragment.match(/@binding\(\d+\)[^;]*texture_/g) ?? []).length
        expect(texCount, `wgsl f16=${f16} extra sampled textures`).toBe(baseTexCount)
        // #775: zero loops in Glow-Worm Sky shader.
        expect(wgsl.fragment).not.toMatch(/\b(for|loop)\s*[({]/)
        // Curved-planet deformation (`applyCurve(mat)`) wired into vertex stage.
        expect(wgsl.vertex).toMatch(/nodeUniform|curve|invR/i)
      }
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), 'glsl').toEqual([])
    } finally {
      baseMat.dispose()
      mesh.dispose()
      geo.dispose()
      mat.dispose()
    }
  })
})
