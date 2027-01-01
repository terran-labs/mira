/**
 * Dense fir woods on Mobile Medium (#1193):
 * Alpine 894493's densest fir wood ran at 15.1 to 15.2 ms GPU on Pixel 11 Pro Medium (day and
 * night, over the 14.0 ms allowance) because mobile drew full desktop base firs, stacked 5k-tri
 * hero detail layers right in front of the camera, padded shadow-caster bounds by 26 m so every
 * mesh tree rasterised into both CSM cascades, and ran 10 CSM shadow taps per pixel across
 * hundreds of distant impostor quads even with landShadow and cloudShadows off.
 *
 * These invariants hold the mobile cost reductions while keeping Desktop High/Ultra full quality.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js'
import { CONIFER_VARIANTS, growVariant } from '../../src/world/terrain/conifers/coniferVariants'
import {
  ConiferForest,
  coniferHandoverBand,
  coniferImpostorsReceiveShadow,
  coniferShadowReach,
  type PlantedConifer,
} from '../../src/world/terrain/conifers/coniferForest'
import { BARK_RELIEF, coniferMaterial } from '../../src/world/terrain/conifers/coniferMaterial'
import { impostorGeometry, impostorMaterial, type ImpostorAtlas } from '../../src/world/terrain/conifers/coniferImpostor'
import { presetCell } from '../../src/core/quality'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import '../../src/world/terrain/conifers/rawGeometry'

const dummyAtlas = () => {
  const tex = new THREE.DataTexture(new Uint8Array([90, 120, 80, 255]), 1, 1)
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  return tex
}

function buildShadowedWgsl(mesh: THREE.Mesh): string {
  const sun = new THREE.DirectionalLight(0xffffff, 1)
  sun.castShadow = true
  sun.shadow.mapSize.set(512, 512)
  ;(sun.shadow as unknown as { shadowNode: unknown }).shadowNode = new CSMShadowNode(sun, { cascades: 2, maxFar: 1000 })
  const hemi = new THREE.HemisphereLight(0x88aaff, 0x334422, 0.5)
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.shadowMap.enabled = true
  renderer.hasFeature = (name: string) => name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  scene.add(mesh, sun, hemi)
  const builder = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
    scene: THREE.Scene
    camera: THREE.Camera
    lightsNode: THREE.LightsNode
    getUniformBufferLimit(): number
    build(): void
    fragmentShader: string
  }
  builder.getUniformBufferLimit = () => 65536
  builder.scene = scene
  builder.camera = camera
  builder.lightsNode = new THREE.LightsNode().setLights([sun, hemi])
  builder.build()
  return builder.fragmentShader
}

describe('dense fir Mobile Medium optimisations (#1193)', () => {
  it('grows leaner mobile base fir/hemlock crowns while keeping desktop base crowns full', () => {
    for (let i = 0; i < 5; i++) {
      const def = CONIFER_VARIANTS[i]
      const mobile = growVariant(def, false)
      const desktop = growVariant(def, true)
      const mobileTris = (mobile.base.index?.count ?? 0) / 3
      const desktopTris = (desktop.base.index?.count ?? 0) / 3
      // Mobile base drops interwhorl boughs and doubles-down side cards to single flat quads.
      expect(mobileTris, `${def.form}[${i}] mobile < desktop`).toBeLessThan(desktopTris * 0.7)
      // Desktop keeps the full layered base geometry intact.
      expect(desktopTris, `${def.form}[${i}] desktop base intact`).toBeGreaterThan(3000)
    }
  })

  it('skips foreground hero detail layers on Mobile Medium while preserving Mobile High and Desktop', () => {
    expect(presetCell('trees.coniferHeroCount', 2, 'mobile')).toBe(0)
    expect(presetCell('trees.coniferHeroReach', 2, 'mobile')).toBe(0)
    expect(Number(presetCell('trees.coniferHeroCount', 3, 'mobile'))).toBeGreaterThan(0)
    expect(Number(presetCell('trees.coniferHeroCount', 2, 'desktop'))).toBeGreaterThan(0)
    expect(Number(presetCell('trees.coniferHeroCount', 3, 'desktop'))).toBeGreaterThan(0)
  })

  it('bounds conifer shadow casters tightly and disables unused CSM reception on Mobile Medium impostors', () => {
    const mobMid = Number(presetCell('trees.coniferMidReach', 2, 'mobile'))
    const mobShadow = coniferShadowReach(true, 1, mobMid)
    const dskShadow = coniferShadowReach(false, 1, Number(presetCell('trees.coniferMidReach', 2, 'desktop')))
    expect(mobShadow).toBeGreaterThan(0)
    expect(mobShadow).toBeLessThanOrEqual(30)
    expect(mobShadow).toBeLessThan(dskShadow)
    expect(coniferImpostorsReceiveShadow(true, mobShadow, mobMid, false, false)).toBe(false)
    expect(coniferImpostorsReceiveShadow(true, mobShadow, mobMid, true, false)).toBe(true)
    expect(coniferImpostorsReceiveShadow(false, dskShadow, mobMid, false, false)).toBe(true)

    // A row of firs from 10 m to 44 m ahead of the camera: trees whose bounding cylinder lies
    // beyond shadowReach (28 m) must not be submitted as shadow casters.
    const trees: PlantedConifer[] = []
    for (let d = 10; d <= 44; d += 4) {
      trees.push({ x: 0, y: 0, z: -d, yaw: 0, girth: 1.1, height: 1.1, tint: 1, variant: 0 })
    }
    const forest = new ConiferForest(trees, 2048, new THREE.MeshStandardNodeMaterial(), false)
    ;(forest as unknown as { impostor: THREE.Mesh }).impostor = new THREE.Mesh()
    const cam = new THREE.PerspectiveCamera(60, 0.5, 0.5, 2000)
    cam.position.set(0, 3, 0)
    cam.lookAt(0, 3, -50)
    cam.updateMatrixWorld()
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
    )
    forest.update(cam, frustum, {
      heroReach: 0, heroCount: 0, midReach: mobMid,
      band: coniferHandoverBand(true, mobMid), shadowReach: mobShadow,
      shadows: true, far: 1200, impostorShadows: false,
    })
    expect(forest.stats.mid).toBeGreaterThan(0)
    expect(forest.stats.midShadow).toBeGreaterThan(0)
    expect(forest.stats.midShadow).toBeLessThan(forest.stats.mid + forest.stats.midShadow)
    expect(((forest as unknown as { impostor: THREE.Mesh }).impostor).receiveShadow).toBe(false)
    forest.dispose()
  })

  it('compiles lean mobile coniferMaterial without positionView derivatives or duplicate dither', () => {
    const tex = dummyAtlas()
    const geo = new THREE.PlaneGeometry(1, 1)
    const count = geo.getAttribute('position').count
    geo.setAttribute('leaf', new THREE.BufferAttribute(new Float32Array(count).fill(1), 1))
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3))

    const mobileMat = coniferMaterial(tex, { fade: true, relief: 0 })
    const desktopMat = coniferMaterial(tex, { fade: true, relief: BARK_RELIEF })
    expect(mobileMat.alphaToCoverage).toBe(false)
    expect(desktopMat.alphaToCoverage).toBe(true)

    const mobMesh = new THREE.InstancedMesh(geo, mobileMat, 2)
    const dskMesh = new THREE.InstancedMesh(geo, desktopMat, 2)
    const mobStages = buildStages(mobMesh, THREE.WGSLNodeBuilder, [], ['shader-f16'])
    const dskStages = buildStages(dskMesh, THREE.WGSLNodeBuilder, [], ['shader-f16'])
    expect(shaderScopeErrors(mobStages.vertex, mobStages.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(dskStages.vertex, dskStages.fragment, 'wgsl')).toEqual([])

    // Mobile sprayOpacity drops dFdx/dFdy(positionView), deduplicates ditherThreshold, and omits fwidth.
    expect(mobStages.fragment).not.toMatch(/dpd[xy]\(\s*v_positionView\s*\)/)
    expect([...mobStages.fragment.matchAll(/52\.9829189/g)].length).toBe(1)
    expect(mobStages.fragment).not.toMatch(/\bfwidth\(/)
    // Desktop preserves full grazing-card fade and MSAA alpha-to-coverage.
    expect(dskStages.fragment).toMatch(/dpd[xy]\(\s*v_positionView\s*\)/)
  })

  it('hoists impostor yaw trig out of the fragment shader and drops CSM shadow taps on Mobile Medium', () => {
    const tex = dummyAtlas()
    const atlas: ImpostorAtlas = {
      color: tex, normal: tex, cols: 4, rows: 4, frame: 64, bakeMs: 0, dispose() {},
      variants: Array.from({ length: 16 }, (_, i) => ({ radius: 3, halfWidth: 3, centerY: 8, col: i % 4, row: Math.floor(i / 4) })),
    }
    const reach = { near: { value: 42 }, band: { value: 6 }, worldSize: { value: 2048 }, far: { value: 1200 } }
    const mobMat = impostorMaterial(atlas, reach, 2)
    const dskMat = impostorMaterial(atlas, reach, 3)
    expect(mobMat.alphaToCoverage).toBe(false)
    expect(dskMat.alphaToCoverage).toBe(true)

    const mobMesh = new THREE.Mesh(impostorGeometry(2), mobMat)
    mobMesh.receiveShadow = false
    const mobStages = buildStages(mobMesh, THREE.WGSLNodeBuilder, [], ['shader-f16'])
    expect(shaderScopeErrors(mobStages.vertex, mobStages.fragment, 'wgsl')).toEqual([])
    expect(mobStages.fragment).not.toMatch(/\b(?:cos|sin)\(/)
    expect(mobStages.fragment).not.toMatch(/\bfwidth\(/)

    const unshadowedFrag = buildShadowedWgsl(mobMesh)
    const shadowedMesh = new THREE.Mesh(impostorGeometry(2), impostorMaterial(atlas, reach, 2))
    shadowedMesh.receiveShadow = true
    const shadowedFrag = buildShadowedWgsl(shadowedMesh)
    expect([...unshadowedFrag.matchAll(/textureLoad\(/g)].length).toBe(0)
    expect([...shadowedFrag.matchAll(/textureLoad\(/g)].length).toBeGreaterThan(0)
    expect(unshadowedFrag.length).toBeLessThan(shadowedFrag.length * 0.7)
  })
})
