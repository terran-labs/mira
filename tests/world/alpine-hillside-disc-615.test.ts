/**
 * Issue #615 invariants:
 * 1. Near-camera firefly fade and angular core cap prevent close meadow fireflies from swelling
 *    into bright moon-like discs in front of low cameras while leaving mid/far fireflies unchanged.
 * 2. `createCaveRock` compiles cleanly with zero shader scope errors after adding distance fade
 *    to `caveGlow`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float } from 'three/tsl'
import { applyPlanet } from '../../src/world/planets'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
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
