import { expect, it } from 'vitest'
import { DirectionalLight, PerspectiveCamera, Scene, Vector3, WebGLCoordinateSystem } from 'three/webgpu'
import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { deckChurn } from '../../src/world/sky/paintedDeck'
import { shadowQuality } from '../../src/world/sky/skyParams'
import { shadowFloor } from '../../src/world/lowSunShadow'
import { cloudAtlas } from '../../src/fx/post/cloudAtlas'
import { cloudShadowUniforms } from '../../src/world/weather/cloudShadow'
import { activeWeather } from '../../src/world/weather/weatherState'

it('casts the paused Ultra cloud deck’s shadows and clears them when the play graph returns', () => {
  const saved = params.snapshot('all')
  params.set('terrain.look', 2) // Alpine has an ordinary cloud deck. Fire replaces it.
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

    env.setVolumetricCloudsActive(true)
    for (const look of [5, 0, 2]) {
      params.set('terrain.look', look)
      env.update!(0, 0)
      expect(cloudShadowUniforms.strength.value > 0).toBe(look === 2)
    }
  } finally {
    env.dispose?.()
    params.applySnapshot(saved)
  }
})

// The shader reads slice + page seconds * turnRate, whichever clock it is on. Were either number wrong, the shadows
// would boil apart from the clouds that cast them, or change for everyone who never switched anything.
it('turns the cloud shadows over as it always did, or with weather.shared on the room\'s clock alone', () => {
  const saved = params.snapshot('all')
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: {}, worldDrawDue: () => false }
  params.set('terrain.look', 2)
  params.set('weather.shared', 0)
  const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  try {
    for (const [id, value] of Object.entries({
      'sun.dayLength': 0, 'sun.timeOfDay': 12, 'sky.lobbyCelestial': 0, 'world.atmosphere': 1,
      'weather.cloudCoverage': 0.6, 'weather.cloudShadows': 1, 'post.cloudLook': 2,
    })) params.set(id, value)
    cloudAtlas()
    env.setVolumetricCloudsActive(true)
    const frame = () => { env.update!(1 / 60, 0); return [cloudShadowUniforms.slice.value, cloudShadowUniforms.turnRate.value] as [number, number] }
    const today = frame()
    expect(cloudShadowUniforms.strength.value).toBeGreaterThan(0)
    expect(today[1]).toBe(env.clouds.speed * deckChurn(300))
    expect(today[1]).toBeGreaterThan(0)
    for (let i = 0; i < 5; i++) expect(frame()).toEqual(today)
    params.set('weather.shared', 1)
    for (let i = 0; i < 5; i++) {
      const [slice, rate] = frame()
      expect(rate).toBe(0)
      expect(slice).toBeCloseTo(today[0] + deckChurn(activeWeather()!.turn), 9)
    }
    params.set('weather.shared', 0)
    expect(frame()).toEqual(today)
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

it('goes on with the far shadows as if the draws while the entry waits had not been (#1477)', () => {
  const scene = new Scene(), quality = shadowQuality.value, cadence = params.get('gfx.shadowFarCadence')!, every = cadence.value
  params.set(shadowQuality.def.id, 3)
  cadence.value = 3
  const environment = createEnvironment({ scene } as Game, { size: 0 } as Terrain)
  try {
    const sun = scene.children.find(o => o instanceof DirectionalLight)!, camera = new PerspectiveCamera()
    const rig = (sun.shadow as typeof sun.shadow & { shadowNode: CSMShadowNode & { _init(builder: object): void } }).shadowNode
    rig._init({ camera, renderer: { coordinateSystem: WebGLCoordinateSystem } })
    const frames = (count: number) => Array.from({ length: count }, () => {
      rig.updateBefore({ camera } as unknown as Parameters<CSMShadowNode['updateBefore']>[0])
      return rig.lights.map(light => light.shadow!.autoUpdate)
    })
    frames(4)
    const back = environment.keepDrawCount!()!, next = frames(6)
    back()
    frames(2)
    back()
    expect(frames(6)).toEqual(next)
    expect(new Set(next.map(String)).size, 'they are not drawn every frame').toBeGreaterThan(1)
  } finally {
    environment.dispose?.()
    cadence.value = every
    params.set(shadowQuality.def.id, quality)
  }
})
