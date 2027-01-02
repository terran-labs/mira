/**
 * At night the player's headlights light the ground, plants, and cave rock at every quality level:
 * real SpotLights where `light.headlights` is on, and the zero-SpotLight ground-pool + analytical
 * cave-headlight fallback where it is off, including Minimal (`gfx=0`) (#1560).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { presetCell, qualityLevel } from '../../src/core/quality'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { headlightBrightness, headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { lampPoseFor, LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { clearActivePoolLight, getActivePoolLight } from '../../src/vehicles/effects/poolLight'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'
import { caveHeadlightParams, clearCaveHeadlight } from '../../src/world/terrain/caves/caveHeadlight'

const before = {
  level: qualityLevel.value,
  lamps: headlightsEnabled.value,
  brightness: headlightBrightness.value,
}
let detach = () => {}

afterEach(() => {
  detach()
  detach = () => {}
  params.set(qualityLevel.def.id, before.level)
  headlightsEnabled.value = before.lamps
  params.set(headlightBrightness.def.id, before.brightness)
  clearActivePoolLight()
  clearCaveHeadlight()
})

function runEffectsFrame(opts: {
  level: 0 | 1 | 2 | 3 | 4 | 5
  profile: 'desktop' | 'mobile'
  nightLevel?: number
  zorbed?: boolean
  kind?: Vehicle['kind']
  config?: number
  spots?: HeadlightSpot[]
  brightness?: number
}) {
  params.set(qualityLevel.def.id, opts.level)
  headlightsEnabled.value = presetCell('light.headlights', opts.level, opts.profile) as boolean
  params.set(headlightBrightness.def.id, opts.brightness ?? before.brightness)

  const systems: System[] = []
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const object = new T.Group()
  scene.userData.headlightLevel = opts.nightLevel ?? 1
  camera.position.set(0, 4, 10)
  camera.updateMatrixWorld(true)
  object.position.set(0, LAMP_POSES.buggy.restHeight, 0)
  object.updateMatrixWorld(true)
  scene.add(object)

  const game = {
    scene,
    camera,
    frames: 1,
    renderer: { toneMappingExposure: 1 },
    add(s: System) { systems.push(s); return s },
    remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
  } as unknown as Game

  const terrain = {
    size: 400,
    renderCellSize: 4,
    heightAt: () => 0,
    liquidHeightAt: () => null,
    liquidLevelAt: () => null,
    liquidKindAt: () => null,
    normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
  } as unknown as Terrain

  const vehicle = {
    kind: opts.kind ?? 'buggy', config: opts.config ?? 0,
    object,
    body: { translation: () => object.position, linvel: () => ({ x: 0, y: 0, z: 0 }) },
    prevPos: new T.Vector3(),
    currPos: new T.Vector3(),
    input: { x: 0, y: 0, z: 0, brakes: false, special: false },
    colors: { accent: '#40c0ff' },
    wheelsGrounded: 4,
    wingsOpen: false,
    landedThisStep: false,
    landingImpact: 0,
    zorbed: opts.zorbed ?? false,
  } as unknown as Vehicle

  detach = attachVehicleEffects(game, terrain, vehicle, { local: true, spots: opts.spots })
  const effectWorld = systems[0] as unknown as {
    update(dt: number): void
    precompileMeshes(): Iterable<T.Mesh>
    stats: { pools: number }
  }
  effectWorld.update(1)
  scene.updateMatrixWorld(true)
  return {
    poolIntensity: getActivePoolLight().intensity,
    caveStrength: (caveHeadlightParams.value as T.Vector4).x,
    poolsDrawn: effectWorld.stats.pools,
    precompiledCount: [...effectWorld.precompileMeshes()].length,
    realSpotLights: headlightsEnabled.value,
  }
}

describe('light bar on the shared headlight rig (#2036)', () => {
  for (const kind of ['cyber', 'omega'] as const) {
    it.each([0, 1, 2, 3])(`${kind} build %i lights the full front strip with one emitter`, config => {
      const spots = [new HeadlightSpot(), new HeadlightSpot()]
      runEffectsFrame({ level: 4, profile: 'desktop', kind, config, spots })
      const [primary, spare] = spots
      expect(primary.parent).toBeTruthy()
      expect(spare.parent).toBe(primary.parent)
      expect(Math.abs(primary.position.x)).toBe(0)
      expect(Math.abs(primary.target.position.x)).toBe(0)
      expect(primary.bar.length()).toBeCloseTo(lampPoseFor(kind, config).barHalfWidth!, 5)
      expect(primary.intensity).toBeGreaterThan(0)
      expect(spare.intensity).toBe(0)
      detach()
      runEffectsFrame({ level: 4, profile: 'desktop', kind: 'buggy', spots })
      expect(primary.position.x).toBeLessThan(0)
      expect(spare.position.x).toBeGreaterThan(0)
      for (const spot of spots) {
        expect(spot.intensity).toBeGreaterThan(0)
        expect(spot.bar.length()).toBe(0)
        spot.dispose()
      }
    })
  }
})

describe('player headlight ground and cave fallback at every quality level (#1560)', () => {
  for (const profile of ['desktop', 'mobile'] as const) {
    for (const level of [0, 1, 2, 3, 4, 5] as const) {
      it(`${profile}, level ${level}: enables ground pool and cave beam whenever real SpotLights are off`, () => {
        const res = runEffectsFrame({ level, profile, nightLevel: 1 })
        const wantFallback = !res.realSpotLights
        expect(res.poolIntensity > 0).toBe(wantFallback)
        expect(res.caveStrength > 0).toBe(wantFallback)
        expect(res.poolsDrawn > 0).toBe(wantFallback)
      })
    }
  }

  it('reuses the exact precompiled lamp mesh set between Minimal (0) and Low (1) with zero new shaders', () => {
    const minimal = runEffectsFrame({ level: 0, profile: 'desktop', nightLevel: 1 })
    detach()
    detach = () => {}
    clearActivePoolLight()
    clearCaveHeadlight()

    const low = runEffectsFrame({ level: 1, profile: 'desktop', nightLevel: 1 })
    expect(minimal.precompiledCount).toBe(low.precompiledCount)
    expect(minimal.poolIntensity).toBeCloseTo(low.poolIntensity, 6)
    expect(minimal.caveStrength).toBeCloseTo(low.caveStrength, 6)
  })

  it('turns off cleanly at Minimal (gfx=0) in daylight, when zorbed, or when headlight brightness is 0', () => {
    for (const offCase of [
      { nightLevel: 0, zorbed: false, brightness: before.brightness },
      { nightLevel: 1, zorbed: true, brightness: before.brightness },
      { nightLevel: 1, zorbed: false, brightness: 0 },
    ]) {
      const res = runEffectsFrame({ level: 0, profile: 'desktop', ...offCase })
      expect(res.poolIntensity).toBe(0)
      expect(res.caveStrength).toBe(0)
      expect(res.poolsDrawn).toBe(0)
      detach()
      detach = () => {}
      clearActivePoolLight()
      clearCaveHeadlight()
    }
  })
})
