/**
 * Issue #615 invariants:
 * 1. `springCavesPass` rejects sheer-cliff river heads where the cave mouth hangs in mid-air
 *    (`floorY - mouthGround > MAX_SPRING_CAVE_MOUTH_HANG` or `floorY - frontLipGround > MAX_SPRING_CAVE_FRONT_HANG`),
 *    eliminating the floating glowing cyan cliff cave on Alpine seed 7 (`(-57.4, 591.8, -231.6)`)
 *    and similar sheer-cliff overhangs across biomes while preserving valid drivable caves.
 * 2. Near-camera firefly fade and angular core cap prevent close meadow fireflies from swelling
 *    into bright moon-like discs in front of low cameras while leaving mid/far fireflies unchanged.
 * 3. `createCaveRock` compiles cleanly with zero shader scope errors after adding distance fade
 *    to `caveGlow`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float } from 'three/tsl'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import {
  MAX_SPRING_CAVE_FRONT_HANG,
  MAX_SPRING_CAVE_MOUTH_HANG,
} from '../../src/world/terrain/springCaveLayout'
import {
  FIREFLY_MAX_ANGULAR_CORE,
  FIREFLY_NEAR_FADE_END,
  FIREFLY_NEAR_FADE_START,
  fireflyMaterial,
  fireflyNearScale,
} from '../../src/world/terrain/fireflies'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  applyPlanet('volcanic', 1)
})

describe('issue #615: Alpine hillside bright disc invariants', () => {
  it('never places floating sheer-cliff spring caves across biomes and eliminates the Alpine seed 7 cliff floater', () => {
    const checks: readonly (readonly [string, number])[] = [
      ['alpine', 7],
      ['alpine', 1],
      ['alpine', 4],
      ['volcanic', 1],
      ['volcanic', 7],
      ['archipelago', 1],
      ['desert', 1],
      ['swamp', 1],
    ]
    let totalCaves = 0
    for (const [planet, seed] of checks) {
      applyPlanet(planet, seed, { nameSeed: 1 })
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const s = new HeightSampler(data)
      const caves = data.caves ?? []
      totalCaves += caves.length
      for (const c of caves) {
        const mouthGround = s.heightAt(c.x, c.z)
        const frontLipGround = s.heightAt(c.x + c.dirX * c.depthFront, c.z + c.dirZ * c.depthFront)
        expect(c.y - mouthGround, `${planet} ${seed} mouth overhang`).toBeLessThanOrEqual(MAX_SPRING_CAVE_MOUTH_HANG)
        expect(c.y - frontLipGround, `${planet} ${seed} front lip overhang`).toBeLessThanOrEqual(MAX_SPRING_CAVE_FRONT_HANG)
      }
      if (planet === 'alpine' && seed === 7) {
        // The floating cliff-face spring cave at (-57.4, 591.8, -231.6) must no longer be placed.
        const cliffFloater = caves.find((c) => Math.hypot(c.x - -57.4, c.z - -231.6) < 25)
        expect(cliffFloater).toBeUndefined()
      }
    }
    expect(totalCaves).toBeGreaterThanOrEqual(6)
  })

  it('fades and angularly caps near-lens fireflies while keeping meadow fireflies unchanged', () => {
    const core = 0.06
    expect(fireflyNearScale(0.3, core).nearFade).toBe(0)
    expect(fireflyNearScale(FIREFLY_NEAR_FADE_START, core).nearFade).toBe(0)
    const mid = fireflyNearScale(1.2, core)
    expect(mid.nearFade).toBeGreaterThan(0)
    expect(mid.nearFade).toBeLessThan(1)
    expect(mid.drawn / 1.2).toBeLessThanOrEqual(FIREFLY_MAX_ANGULAR_CORE + 1e-6)

    const meadow = fireflyNearScale(FIREFLY_NEAR_FADE_END + 4, core)
    expect(meadow.nearFade).toBe(1)
    expect(meadow.drawn).toBeCloseTo(core, 6)
  })

  it('compiles cave-rock and firefly materials cleanly in WGSL and GLSL', () => {
    applyPlanet('alpine', 7, { nameSeed: 1 })
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const geom = new THREE.BoxGeometry(1, 1, 1)
    const count = geom.getAttribute('position').count
    geom.setAttribute('cavernData', new THREE.BufferAttribute(new Float32Array(count * 4), 4))
    geom.setAttribute('caveFill', new THREE.BufferAttribute(new Float32Array(count), 1))
    geom.setAttribute('caveMouth', new THREE.BufferAttribute(new Float32Array(count), 1))
    const mesh = new THREE.Mesh(geom, rock.material)

    const flyMat = fireflyMaterial(60, float(1))
    const flyGeom = new THREE.PlaneGeometry(1, 1)
    const fCount = flyGeom.getAttribute('position').count
    flyGeom.setAttribute('aOrigin', new THREE.BufferAttribute(new Float32Array(fCount * 3), 3))
    flyGeom.setAttribute('aParam', new THREE.BufferAttribute(new Float32Array(fCount * 4), 4))
    flyGeom.setAttribute('aPlantTint', new THREE.BufferAttribute(new Float32Array(fCount * 3), 3))
    const flyMesh = new THREE.Mesh(flyGeom, flyMat)
    try {
      const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])

      const fWgsl = buildStages(flyMesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(fWgsl.vertex, fWgsl.fragment, 'wgsl')).toEqual([])
      const fGlsl = buildStages(flyMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(fGlsl.vertex, fGlsl.fragment, 'glsl')).toEqual([])
    } finally {
      geom.dispose()
      flyGeom.dispose()
      flyMat.dispose()
      rock.dispose()
      look.dispose()
    }
  })
})
