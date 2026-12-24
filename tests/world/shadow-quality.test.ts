import { expect, it } from 'vitest'
import {
  BufferAttribute, DirectionalLight, LightsNode, Mesh, MeshStandardNodeMaterial, PerspectiveCamera, PlaneGeometry, Scene, Vector3,
  WGSLNodeBuilder, WebGLCoordinateSystem, WebGPURenderer, type Camera, type Light, type Material,
} from 'three/webgpu'
import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { shadowQuality } from '../../src/world/sky/skyParams'
import { shadowFloor } from '../../src/world/lowSunShadow'
import { cloudAtlas } from '../../src/fx/post/cloudAtlas'
import { cloudShadowUniforms } from '../../src/world/weather/cloudShadow'
import { createSeaIceMaterial } from '../../src/world/terrain/seaIce'

/**
 * The shader text three writes for `mesh` under every light in `scene`, built offline the way
 * tests/core/uniform-buffer-budget-892.test.ts builds the frozen sea.
 */
function shaderText(mesh: Mesh, scene: Scene, camera: Camera, shadows = true): string {
  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  mesh.receiveShadow = shadows
  scene.add(mesh)
  try {
    const lights = scene.children.filter(o => (o as Light).isLight) as Light[]
    const b = new WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: Scene; camera: Camera; lightsNode: unknown; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new LightsNode().setLights(lights)
    b.fogNode = (scene as unknown as { fogNode: unknown }).fogNode
    b.build()
    return `${b.vertexShader}\n// fragment\n${b.fragmentShader}`
  } finally { scene.remove(mesh) }
}

it('writes one shader for twin lit materials: every material reads one graph for the sun’s cascades (#1019)', () => {
  // The bug: three made the cascades' range uniforms anew for each lit material, and a shader lists its uniforms
  // by age. The first material the sun's shadow met got them in another order than every later one, so it never
  // shared a shader with its twin, and a frozen sea compiled its ice twice over. QualitySunShadow.setup now hands
  // every material the same graph. An upgrade of three that changes how a shadow node is set up would undo that
  // without a sound: the game would look the same and load longer.
  const saved = params.snapshot('all')
  const scene = new Scene(), camera = new PerspectiveCamera()
  const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const flat = new PlaneGeometry(4, 4, 2, 2)
  flat.setAttribute('iceShore', new BufferAttribute(new Float32Array(flat.getAttribute('position').count * 2), 2))
  const made: Material[] = []
  const text = (material: Material, shadows = true): string => { made.push(material); return shaderText(new Mesh(flat, material), scene, camera, shadows) }
  const plainLit = () => new MeshStandardNodeMaterial({ color: 0x8090a0, roughness: 0.6 })
  try {
    // The first of these is the first lit material this sun's shadow has met: the one that used to stand apart.
    const plain = [text(plainLit()), text(plainLit()), text(plainLit())]
    // The frozen sea's own pair: the plain ice and the rings' ice differ by one uniform's value and nothing else.
    const ice = [text(createSeaIceMaterial()), text(createSeaIceMaterial({ clipmap: true })), text(createSeaIceMaterial())]
    for (const [name, twins] of [['a plain lit material', plain], ['the sea ice', ice]] as const) {
      expect(twins[1] === twins[0], `${name}: the second twin's shader is the first's`).toBe(true)
      expect(twins[2] === twins[0], `${name}: the third twin's shader is the first's`).toBe(true)
    }
    // The cascades are in the text compared: without them the same material writes another shader.
    expect(text(plainLit(), false) === plain[0], 'a material that takes no shadow writes another shader').toBe(false)
  } finally {
    for (const m of made) m.dispose()
    flat.dispose()
    env.dispose?.()
    params.applySnapshot(saved)
  }
}, 60_000)

it('casts the paused Ultra cloud deck’s shadows and clears them when the play graph returns', () => {
  const saved = params.snapshot('all')
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: {}, worldDrawDue: () => false }
  const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  try {
    params.set('sun.dayLength', 0)
    params.set('sun.timeOfDay', 12)
    params.set('sky.lobbyCelestial', 0)
    params.set('world.atmosphere', 1)
    params.set('weather.cloudCoverage', 0.6)
    params.set('weather.cloudShadows', 1)
    params.set('post.cloudLook', 2)
    cloudAtlas()
    env.update!(0, 0)
    expect(cloudShadowUniforms.strength.value).toBe(0)

    env.setVolumetricCloudsActive(true)
    expect(cloudShadowUniforms.strength.value).toBeGreaterThan(0)
    env.setVolumetricCloudsActive(false)
    expect(cloudShadowUniforms.strength.value).toBe(0)
  } finally {
    env.dispose?.()
    params.applySnapshot(saved)
  }
})

it('raises only the shadow camera and restores the original caster when disabled', () => {
  const scene = new Scene()
  const environment = createEnvironment({ scene } as Game, { size: 0 } as Terrain)
  try {
    const sun = scene.children.find(o => o instanceof DirectionalLight)!
    const rig = (sun.shadow as typeof sun.shadow & { shadowNode: CSMShadowNode & {
      stabilizeSun: boolean
      enabled: { value: boolean }
      _init(builder: object): void
    } }).shadowNode
    rig._init({ camera: new PerspectiveCamera(), renderer: { coordinateSystem: WebGLCoordinateSystem } })
    rig.enabled.value = true
    for (const degrees of [1, 3, 5]) {
      const pitch = degrees * Math.PI / 180
      sun.position.set(Math.cos(pitch), Math.sin(pitch), 0)
      const direct = sun.position.clone()
      for (const enabled of [false, true, false]) {
        rig.stabilizeSun = enabled
        rig.updateBefore({} as Parameters<CSMShadowNode['updateBefore']>[0])
        expect(sun.position.toArray()).toEqual(direct.toArray())
        for (const cascade of rig.lights) {
          const direction = new Vector3().subVectors(cascade.position, cascade.target.position).normalize()
          expect(Math.asin(direction.y) * 180 / Math.PI).toBeCloseTo(enabled ? Math.max(degrees, shadowFloor.value) : degrees)
        }
      }
    }
  } finally {
    environment.dispose?.()
  }
})

it('suspends Low shadow draws and restores Medium on the same sun and cascades', () => {
  const scene = new Scene()
  const previous = shadowQuality.value
  params.set(shadowQuality.def.id, 1)
  const environment = createEnvironment({ scene } as Game, { size: 0 } as Terrain)
  try {
    const sun = scene.children.find(o => o instanceof DirectionalLight)!
    const readRig = () => (sun.shadow as typeof sun.shadow & { shadowNode?: object }).shadowNode
    const rig = readRig()
    expect(rig).toBeDefined()
    for (const quality of [0, 1]) {
      params.set(shadowQuality.def.id, quality)
      expect(scene.children.find(o => o instanceof DirectionalLight)).toBe(sun)
      expect(readRig()).toBe(rig)
      expect(sun.castShadow).toBe(true)
      expect(sun.shadow.autoUpdate).toBe(quality > 0)
    }
  } finally {
    environment.dispose?.()
    params.set(shadowQuality.def.id, previous)
  }
})

it('latches CSM cascade count on quality drops 3 -> 2 -> 1 -> 0 -> 2 -> 3 without disposing the sun light (#408)', () => {
  const scene = new Scene()
  const previous = shadowQuality.value
  params.set(shadowQuality.def.id, 3)
  const environment = createEnvironment({ scene } as Game, { size: 0 } as Terrain)
  try {
    const sun = scene.children.find(o => o instanceof DirectionalLight)!
    let disposed = 0
    sun.addEventListener('dispose', () => { disposed++ })
    const rig = (sun.shadow as typeof sun.shadow & {
      shadowNode: CSMShadowNode & {
        enabled: { value: boolean }
        activeCascades: number
        _cascades: { x: number; y: number }[]
        _init(builder: object): void
      }
    }).shadowNode
    rig._init({ camera: new PerspectiveCamera(), renderer: { coordinateSystem: WebGLCoordinateSystem } })
    const compiledCascades = rig.cascades
    expect(compiledCascades).toBeGreaterThanOrEqual(3)

    for (const quality of [2, 1, 0, 2, 3]) {
      params.set(shadowQuality.def.id, quality)
      expect(disposed, `dispose count after quality ${quality}`).toBe(0)
      expect((sun.shadow as typeof sun.shadow & { shadowNode?: object }).shadowNode).toBe(rig)
      expect(rig.cascades).toBe(compiledCascades)
      expect(rig.enabled.value).toBe(quality > 0)
      if (quality > 0) {
        expect(rig.activeCascades).toBeLessThanOrEqual(compiledCascades)
        rig.updateBefore({ camera: new PerspectiveCamera() } as unknown as Parameters<CSMShadowNode['updateBefore']>[0])
        for (let i = 0; i < compiledCascades; i++) {
          const sh = rig.lights[i].shadow!
          if (i < rig.activeCascades) {
            expect(sh.mapSize.width).toBeGreaterThan(1)
            expect(rig._cascades[i].y).toBeGreaterThan(0)
          } else {
            expect(sh.autoUpdate).toBe(false)
            expect(sh.needsUpdate).toBe(false)
            expect(sh.mapSize.width).toBe(1)
            expect(rig._cascades[i].x).toBe(-1)
            expect(rig._cascades[i].y).toBe(-1)
          }
        }
      }
    }
  } finally {
    environment.dispose?.()
    params.set(shadowQuality.def.id, previous)
  }
})
