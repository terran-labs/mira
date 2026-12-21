/**
 * Blocking invariants for #800: true procedural 3D volumetric clouds across all altitudes.
 *
 * Ensures:
 *  1. Fair-weather Alpine (rev-1 Sierra) never suppresses the 3D volumetric cloud deck via
 *     `glacialSheets` / `SIERRA_FILAMENTS` or forces the flat 2D sky dome (`fairDomeShare`) back on
 *     while volumetric clouds are active, while keeping Alpine's clean daylight palette tinting.
 *  2. Minimal/Low/Medium sky-dome clouds still work cleanly when volumetric clouds are off.
 *  3. Zero-thickness 2D `midLayer` / `cirrusLayer` spherical shells are retired in the volumetric
 *     path (`cloudVolumeStrata` and `compositeHighLayers`), compiling cleanly in WGSL f16, WGSL f32,
 *     and GLSL for both Look 1 and Look 2 with zero shader scope errors.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, uniform, vec4 } from 'three/tsl'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { cloudVolumeStrata } from '../../src/fx/post/cloudStrata'
import { compositeHighLayers } from '../../src/fx/post/clouds'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import type { Terrain } from '../../src/world/Terrain'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildWgslF16(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

describe('true 3D volumetric clouds across all altitudes (#800)', () => {
  it('keeps the 3D volumetric deck active across every altitude on fair Alpine rev-1 without 2D dome or glacialSheets takeover', () => {
    const saved = params.snapshot('all')
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera, renderer: {}, worldDrawDue: () => false }
    // Apply Alpine rev-1 (seed 290489, world.curve = 0.75, fair daylight coverage=0.15, density=0.16).
    applyPlanet('alpine', 290489, { fresh: true, source: 'preset' })
    params.set('world.curve', 0.75, 'preset')
    params.set('sky.lobbyCelestial', 0, 'preset')
    params.set('sun.timeOfDay', ALPINE_SIERRA_SETTINGS['sun.timeOfDay'], 'preset')
    const terrain = {
      size: 2048,
      heightAt: () => 20,
      data: {
        heights: new Float32Array([0, 20, 400]),
        settings: {
          kind: 2,
          alpineAscent: 1,
          alpineRelief: 4,
          alpineRevision: 1,
        },
      },
    } as unknown as Terrain

    const env = createEnvironment(game as unknown as Game, terrain)
    try {
      const dome = scene.children.find(o => o instanceof AlienSkyMesh)!
      expect(dome).toBeDefined()

      // Volumetric clouds active (High / Cinematic / Ultra): 2D dome and glacialSheets stay off at all altitudes.
      env.setVolumetricCloudsActive(true, 1)
      for (const altitude of [15, 100, 250, 374, 580, 900, 1800]) {
        camera.position.set(0, altitude, 0)
        env.update!(1, 0)
        expect(env.clouds.sky?.glacialDaylight, `glacialDaylight at Y=${altitude}`).toBeGreaterThan(0.5)
        expect(env.clouds.sky?.glacialSheets, `glacialSheets at Y=${altitude}`).toBe(0)
        expect(env.clouds.fairDomeShare, `fairDomeShare at Y=${altitude}`).toBe(0)
        expect(dome.cloudLayerVisible, `dome visible at Y=${altitude}`).toBe(false)
        expect(dome.cloudDomeBlend, `dome blend at Y=${altitude}`).toBe(0)
        expect(dome.cloudGlacialSheets.value, `sky glacialSheets uniform at Y=${altitude}`).toBe(0)
      }

      // Non-volumetric tiers (Minimal / Low / Medium): flat sky dome cleanly takes over again.
      env.setVolumetricCloudsActive(false, 0)
      camera.position.set(0, 15, 0)
      env.update!(1, 0)
      expect(dome.cloudLayerVisible).toBe(true)
      expect(dome.cloudDomeBlend).toBe(1)
      expect(dome.cloudGlacialSheets.value).toBeGreaterThan(0)
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('retires 2D midLayer/cirrusLayer/SIERRA_FILAMENTS overrides from cloudStrata and passes deck straight through compositeHighLayers', () => {
    const strataSource = readFileSync(new URL('../../src/fx/post/cloudStrata.ts', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    expect(strataSource).toContain('s.deckDensity = s.density')
    expect(strataSource).not.toContain('SIERRA_FILAMENTS')
    expect(strataSource).not.toContain('glacialSheets')
    expect(strataSource).not.toContain('filamentDepth')
    expect(strataSource).not.toContain('thinShellIntersection')
    expect(strataSource).not.toContain('shellLayer(')
    expect(strataSource).not.toContain('midLayer(')
    expect(strataSource).not.toContain('cirrusLayer(')

    const deck = vec4(0.8, 0.85, 0.9, 0.5)
    const cam = {
      projInv: uniform(new THREE.Matrix4()),
      camWorld: uniform(new THREE.Matrix4()),
      camPos: uniform(new THREE.Vector3(0, 374, 0)),
    }
    const source = {
      sunDirection: new THREE.Vector3(0.4, 0.6, 0.7).normalize(),
      sunColor: new THREE.Color(1, 0.98, 0.95),
      horizonColor: new THREE.Color(0.5, 0.7, 0.95),
      clouds: {
        coverage: 0.15,
        density: 0.16,
        atmosphere: 1,
        scale: 0.00017,
        elevation: 0.8,
        speed: 0.002,
        offset: { x: 0, y: 0 },
        worldSize: 2048,
        look: 2,
      },
    }
    expect(compositeHighLayers(deck, texture(new THREE.DepthTexture(2, 2)), cam, source)).toBe(deck)
    expect(cloudVolumeStrata(texture(new THREE.DepthTexture(2, 2)), cam, source, { scale: 1, steps: 0, lightTaps: 0 }, deck)).toBe(deck)
  })

  it('compiles cloudVolumeStrata cleanly in WGSL f16, WGSL f32, and GLSL for Look 1 and Look 2', () => {
    const depth = texture(new THREE.DepthTexture(2, 2))
    const cam = {
      projInv: uniform(new THREE.Matrix4()),
      camWorld: uniform(new THREE.Matrix4()),
      camPos: uniform(new THREE.Vector3(0, 374, 0)),
    }
    const source = {
      sunDirection: new THREE.Vector3(0.4, 0.6, 0.7).normalize(),
      sunColor: new THREE.Color(1, 0.98, 0.95),
      horizonColor: new THREE.Color(0.5, 0.7, 0.95),
      clouds: {
        coverage: 0.15,
        density: 0.16,
        atmosphere: 1,
        scale: 0.00017,
        elevation: 0.8,
        speed: 0.002,
        offset: { x: 0, y: 0 },
        worldSize: 2048,
        look: 2,
      },
    }
    const geom = new THREE.PlaneGeometry(2, 2)
    try {
      for (const look of [1, 2]) {
        const vol = cloudVolumeStrata(depth, cam, source, { scale: 0.5, steps: 24, lightTaps: 3, look })
        const node = (vol as unknown as { node: THREE.Node }).node
        const mF16 = new THREE.MeshBasicNodeMaterial()
        const mF32 = new THREE.MeshBasicNodeMaterial()
        const mGlsl = new THREE.MeshBasicNodeMaterial()
        mF16.fragmentNode = node
        mF32.fragmentNode = node
        mGlsl.fragmentNode = node
        try {
          const f16 = buildWgslF16(new THREE.Mesh(geom, mF16))
          const f32 = buildStages(new THREE.Mesh(geom, mF32), THREE.WGSLNodeBuilder)
          const glsl = buildStages(new THREE.Mesh(geom, mGlsl), THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `look ${look} wgsl f16`).toEqual([])
          expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `look ${look} wgsl f32`).toEqual([])
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `look ${look} glsl`).toEqual([])
        } finally {
          mF16.dispose()
          mF32.dispose()
          mGlsl.dispose()
          vol.dispose?.()
        }
      }
    } finally {
      geom.dispose()
    }
  })
})
