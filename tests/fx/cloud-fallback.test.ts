import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { SkyEnvironmentMap } from '../../src/world/sky/SkyEnvironmentMap'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { averageCloudCover } from '../../src/world/sky/evenClouds'
import { skyPaintedDeck } from '../../src/world/sky/skyParams'

function fixture(sky = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicNodeMaterial()) as unknown as AlienSkyMesh) {
  const scene = new THREE.Scene()
  scene.environment = new THREE.Texture()
  Object.assign(sky, { sunDirection: { value: new THREE.Vector3(1, 0, 0) }, cloudLayerVisible: false, showSunDisc: { value: 1 } })
  const caller = { target: new THREE.CubeRenderTarget(8), face: 2, mip: 1 }
  const callerMrt = {}
  let mrt: object | null = callerMrt
  const state = { ...caller }
  const draws: { target: THREE.CubeRenderTarget; face: number; mip: number; object: THREE.Object3D }[] = []
  const renderer = {
    coordinateSystem: THREE.WebGPUCoordinateSystem, xr: { enabled: true }, autoClear: false, autoClearColor: false,
    getMRT: () => mrt,
    setMRT: (next: object | null) => { mrt = next },
    getRenderTarget: () => state.target,
    getActiveMipmapLevel: () => state.mip,
    getActiveCubeFace: () => state.face,
    setRenderTarget(target: THREE.CubeRenderTarget, face: number, mip: number) { Object.assign(state, { target, face, mip }) },
    render: vi.fn((object: THREE.Object3D) => {
      expect.soft(mrt).toBeNull()
      if (object instanceof THREE.Scene) {
        expect.soft(sky.cloudLayerVisible).toBe(true)
        expect.soft(sky.showSunDisc.value).toBe(0)
        expect.soft((object.children[0] as THREE.Mesh).material).toBe(sky.material)
      }
      draws.push({ ...state, object })
    }),
  }
  const map = new SkyEnvironmentMap(scene, renderer as unknown as THREE.WebGPURenderer, sky)
  return { scene, sky, map, caller, callerMrt, draws, renderer, state }
}

describe('sky reflections', () => {
  it('puts no shapes of hidden painted clouds in the picture, and gives the sky back its clouds (issue 1244)', () => {
    const { map, sky, renderer } = fixture()
    const clouds = {
      cloudScale: { value: 0.0002 }, cloudSpeed: { value: 0.00001 }, cloudOffset: { value: new THREE.Vector2(0.3, 0.7) },
      cloudCoverage: { value: 0.45 }, cloudDensity: { value: 0.5 }, cloudGlacialSheets: { value: 0.2 }, paintedDeck: { ready: { value: 0 } },
    }
    Object.assign(sky, clouds, { cloudLayerVisible: true, cloudDomeBlend: 1 })
    const settings = () => [clouds.cloudScale.value, clouds.cloudSpeed.value, ...clouds.cloudOffset.value.toArray(),
      clouds.cloudCoverage.value, clouds.cloudDensity.value, clouds.cloudGlacialSheets.value]
    const before = settings()
    const captured: number[][] = []
    const draw = renderer.render.getMockImplementation()!
    renderer.render.mockImplementation((object: THREE.Object3D) => { if (object instanceof THREE.Scene) captured.push(settings()); draw(object) })
    // The painted clouds are the ones in view: they are mirrored as they are.
    map.update(0, 2)
    expect(captured).toHaveLength(6)
    for (const seen of captured) expect(seen).toEqual(before)
    // The volume takes over under a still sun: a new picture, with the same clouds' light and no pattern.
    captured.length = 0
    Object.assign(sky, { cloudLayerVisible: false, cloudDomeBlend: 0 })
    map.update(1 / 60, 2)
    expect(captured).toHaveLength(6)
    for (const [scale, speed, x, y, coverage, density, sheets] of captured) {
      expect([scale, speed, x, y, sheets]).toEqual([0, 0, 0, 0, 0])
      expect(1 - Math.exp(-12 * density * (coverage - 0.5))).toBeCloseTo(averageCloudCover(0.45, 0.5), 6)
    }
    expect(settings()).toEqual(before)
    // It is eased in over what was there: no round lays in more than a small part, and the last one leaves none of the old.
    const eased = map as unknown as { share: { value: number } }
    let old = 1
    for (let frame = 0; frame < 120 && map.stats.captures < 2; frame++) {
      map.update(1 / 60, 2)
      if (frame % 4 === 0) {
        const next = old * (1 - eased.share.value)
        expect(old - next).toBeLessThan(0.15)
        old = next
      }
    }
    expect(old).toBe(0)
    expect(map.stats.captures).toBe(2)
    expect(renderer.autoClear).toBe(false)
    // And the sky on screen keeps its settings when a face of the picture fails.
    map.invalidate()
    renderer.render.mockImplementationOnce(() => { throw new Error('Injected face failure') })
    expect(() => map.update(1, 2)).toThrow('Injected face failure')
    expect(settings()).toEqual(before)
    map.dispose()
  })

  // The sky above is a stand-in, and one that still had a field the game's own sky had lost would hide a capture that throws.
  it('takes its picture of the game\'s own sky, with the painted deck off and on (#954)', () => {
    for (const look of [0, 3]) {
      skyPaintedDeck.value = look
      const sky = new AlienSkyMesh()
      Object.assign(sky, { cloudLayerVisible: false, cloudDomeBlend: 0 })
      sky.sunDirection.value.set(1, 0, 0)
      sky.cloudCoverage.value = 0.45
      sky.cloudScale.value = 0.0002
      // What the deck says of itself once it has a sky to draw from.
      if (look) sky.paintedDeck.ready.value = 1
      const { map, renderer } = fixture(sky), draw = renderer.render.getMockImplementation()!, scales: number[] = []
      renderer.render.mockImplementation((object: THREE.Object3D) => { if (object instanceof THREE.Scene) scales.push(Number(sky.cloudScale.value)); draw(object) })
      try {
        map.update(0, 2)
        // The dome's clouds are not the ones in view, so they are evened out. The painted deck's are the same clouds, and stay.
        expect(scales, `look ${look}`).toEqual(new Array(6).fill(look ? 0.0002 : 0))
        expect(sky.cloudScale.value).toBe(0.0002)
      } finally {
        map.dispose()
        sky.geometry.dispose()
        ;(sky.material as THREE.Material).dispose()
        skyPaintedDeck.value = skyPaintedDeck.def.default
      }
    }
  })

  it('publishes complete roughness levels and bounds each periodic callback to one cube', () => {
    const { map, scene, draws, sky } = fixture()
    map.update(0, 2)
    const texture = scene.environment as THREE.CubeTexture
    expect(texture).toMatchObject({ isPMREMTexture: true, generateMipmaps: false })
    const levels = texture.mipmaps!
    expect(levels.length).toBeGreaterThan(1)
    const faceOrder = [0, 1, 2, 3, 4, 5]
    for (let mip = 0; mip < levels.length; mip++) {
      expect(levels[mip]).toMatchObject({ width: map.stats.size >> mip, height: map.stats.size >> mip })
      expect(draws.filter(d => d.target.texture === texture && d.mip === mip).map(d => d.face)).toEqual(faceOrder)
    }
    expect(sky.cloudLayerVisible).toBe(false)
    draws.length = 0
    map.update(10, 2)
    expect(draws).toHaveLength(0)
    sky.sunDirection.value.set(0, 1, 0)
    for (let stage = 0; stage <= levels.length; stage++) {
      draws.length = 0
      map.update(1, 2)
      map.update(0, 2)
      expect(draws.map(d => d.face)).toEqual(faceOrder)
      expect(draws.every(d => stage === 0 ? d.target.texture !== texture : d.target.texture === texture && d.mip === stage - 1)).toBe(true)
      expect(scene.environment).toBe(texture)
      expect(map.stats.captures).toBe(stage === levels.length ? 2 : 1)
    }
    map.dispose()
  })

  it('restores caller state after failures, retries the interrupted stage and releases owned resources once', () => {
    const { map, sky, scene, caller, callerMrt, state, renderer, draws } = fixture()
    const previous = scene.environment
    const fail = () => { throw new Error('Injected face failure') }
    function verifyFailure() {
      renderer.render.mockImplementationOnce(fail)
      expect(() => map.update(1, 2)).toThrow('Injected face failure')
      expect(renderer.getMRT()).toBe(callerMrt)
      expect(state.target).toBe(caller.target)
      expect([state.face, state.mip]).toEqual([caller.face, caller.mip])
      expect(renderer.xr.enabled).toBe(true)
      expect(renderer.autoClear).toBe(false)
      expect(renderer.autoClearColor).toBe(false)
      expect(sky.cloudLayerVisible).toBe(false)
    }
    verifyFailure()
    expect(scene.environment).toBe(previous)
    map.update(1, 2)
    map.invalidate()
    map.update(1, 2)
    verifyFailure()
    for (let i = 0; i < scene.environment!.mipmaps!.length; i++) map.update(1, 2)
    expect(map.stats.captures).toBe(2)
    const targets = [...new Set(draws.map(d => d.target))]
    expect(targets).toHaveLength(2)
    const filter = draws.find(d => d.object instanceof THREE.Mesh)!.object as THREE.Mesh<THREE.BoxGeometry, THREE.NodeMaterial>
    const own = [...targets, filter.material, filter.geometry].map(o => vi.spyOn(o, 'dispose'))
    const borrowed = [vi.spyOn(sky.material as THREE.Material, 'dispose'), vi.spyOn(sky.geometry, 'dispose')]
    map.dispose()
    map.dispose()
    expect(scene.environment).toBe(previous)
    expect(scene.environmentIntensity).toBe(1)
    expect(scene.userData.skyEnvironment).toBeUndefined()
    for (const spy of own) expect(spy).toHaveBeenCalledTimes(1)
    for (const spy of borrowed) expect(spy).not.toHaveBeenCalled()
  })
})
