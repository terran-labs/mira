/**
 * #1646: Skip CausticMap.draw when no sunlit underwater bed can be seen, while keeping
 * a generous margin for edges, fast camera turns, underwater views, raised lakes/rivers,
 * and cave water so no switch between traced and per-pixel ripples is ever visible.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { TerrainData } from '../../src/world/terrain/generate'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { qualityProfile } from '../../src/core/quality'
import {
  BASELINE_SAMPLED_TEXTURES, CAUSTIC_MAP_TEXTURES, GROUND_SAMPLED_TEXTURES,
  noteGrantedSampledTextures,
} from '../../src/core/textureBudget'
import { pinnedParams, readFlashSwitches } from '../../src/core/flashSwitches'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { Underwater, waterCaustics, waterUnderwater } from '../../src/world/water/underwater'
import {
  CAUSTIC_FRUSTUM_BASE_PAD_RAD, CAUSTIC_VISIBILITY_REACH, causticBedVisible, waterCausticMap,
  type CausticBedVisibilityInput,
} from '../../src/world/water/causticMap'
import { CAUSTIC_NO_LEVEL } from '../../src/world/water/waterEffectsMath'
import { resetDrawnSea } from '../../src/world/water/drawnSurface'
import { heightFog, weatherFog } from '../../src/world/weather/fog'

const saved = params.snapshot('all')

function grant(limit: number): void {
  noteGrantedSampledTextures({
    backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: limit } } },
  })
}

function makeFakeWebGPURenderer(): THREE.WebGPURenderer {
  let target: THREE.RenderTarget | null = null
  const clearColor = new THREE.Color(0x000000)
  let clearAlpha = 1
  return {
    backend: { isWebGPUBackend: true },
    getRenderTarget: () => target,
    setRenderTarget: (rt: THREE.RenderTarget | null) => { target = rt },
    getClearColor: (out: THREE.Color) => out.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c: number | THREE.Color, a = 1) => {
      if (typeof c === 'number') clearColor.setHex(c)
      else clearColor.copy(c)
      clearAlpha = a
    },
    clear: () => {},
    render: () => {},
  } as unknown as THREE.WebGPURenderer
}

function cameraBasis(camera: THREE.PerspectiveCamera) {
  camera.updateMatrixWorld()
  const e = camera.matrixWorld.elements
  return {
    camX: e[12], camY: e[13], camZ: e[14],
    rx: e[0], ry: e[1], rz: e[2],
    ux: e[4], uy: e[5], uz: e[6],
    fx: -e[8], fy: -e[9], fz: -e[10],
    fovDeg: camera.fov,
    aspect: camera.aspect,
  }
}

function setupSceneAndRenderer() {
  params.set('world.seaKind', 1)
  params.set('world.seaFrozen', false)
  params.set('terrain.dry', 0)
  waterUnderwater.value = true
  waterCaustics.value = 1
  waterCausticMap.value = 1
  qualityProfile.value = 2 // desktop
  grant(GROUND_SAMPLED_TEXTURES + CAUSTIC_MAP_TEXTURES)
  snapSeaLevel()

  const scene = new THREE.Scene()
  const haze = heightFog(uniform(new THREE.Color(0x6ea0cc)), uniform(0.0002))
  scene.fogNode = weatherFog(haze)
  const sky = new THREE.Object3D() as THREE.Object3D & {
    sunDirection: { value: THREE.Vector3 }
    betaR: number
    underwaterTint: { value: THREE.Vector3 }
    underwaterCamera: THREE.Camera | null
    underwaterAmount: number
  }
  sky.sunDirection = { value: new THREE.Vector3(0.2, 0.85, 0.3).normalize() }
  sky.betaR = 1
  sky.underwaterTint = { value: new THREE.Vector3() }
  sky.underwaterCamera = null
  sky.underwaterAmount = 0
  scene.add(sky)

  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
  const renderer = makeFakeWebGPURenderer()
  return { scene, sky, camera, renderer }
}

afterEach(() => {
  params.applySnapshot(saved)
  grant(BASELINE_SAMPLED_TEXTURES)
  snapSeaLevel()
  resetDrawnSea()
})

describe('#1646 causticBedVisible pure frustum visibility', () => {
  it('skips sky-only views above the sea and high-altitude views beyond reach', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    // Standing 14 m above sea, pitched +45 deg into pure sky (bottom of 60 deg FOV is +15 deg, padded bottom is +7 deg).
    cam.position.set(0, 14, 0)
    cam.rotation.set(THREE.MathUtils.degToRad(45), 0, 0)
    const skyInput: CausticBedVisibilityInput = {
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: 0,
      disc: null,
      riverSegs: [],
      heightAt: () => -12,
    }
    expect(causticBedVisible(skyInput)).toBe(false)

    // Flying at 240 m above sea, even looking straight down (> CAUSTIC_VISIBILITY_REACH = 180 m).
    cam.position.set(0, CAUSTIC_VISIBILITY_REACH + 60, 0)
    cam.rotation.set(THREE.MathUtils.degToRad(-90), 0, 0)
    expect(causticBedVisible({ ...skyInput, ...cameraBasis(cam) })).toBe(false)
  })

  it('skips waterless inland views and draws as soon as sea enters the generous frustum margin', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    // Island interior: dry terrain (+15 m) everywhere for z < 220 m, sea (-8 m) only behind at z >= 220 m.
    const inlandTerrain = (_x: number, z: number) => (z >= 220 ? -8 : 15)
    cam.position.set(0, 22, 0)
    cam.lookAt(0, 22, -100)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: 0,
      disc: null,
      riverSegs: [],
      heightAt: inlandTerrain,
    })).toBe(false)

    // Coastline just outside the bottom of the visible viewport: pitch +34 deg at 60 deg VFOV puts
    // the horizon 4 deg below the visible bottom edge, well inside the 8 deg base pad.
    cam.position.set(0, 8, 0)
    cam.rotation.set(THREE.MathUtils.degToRad(34), 0, 0)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: 0,
      disc: null,
      riverSegs: [],
      heightAt: () => -6,
    })).toBe(true)
  })

  it('widens visibility margin dynamically during fast camera turns before water enters the frame', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    // Pitch +42 deg puts the horizon 12 deg below the visible bottom edge:
    // steady camera (8 deg pad -> bottom +4 deg) skips; fast turn (+10 deg turn pad -> bottom -6 deg) pre-arms.
    cam.position.set(0, 10, 0)
    cam.rotation.set(THREE.MathUtils.degToRad(42), 0, 0)
    const base: CausticBedVisibilityInput = {
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: 0,
      disc: null,
      riverSegs: [],
      heightAt: () => -8,
    }
    expect(causticBedVisible({ ...base, turnPadRad: 0 })).toBe(false)
    expect(causticBedVisible({ ...base, turnPadRad: THREE.MathUtils.degToRad(10) })).toBe(true)
    expect(CAUSTIC_FRUSTUM_BASE_PAD_RAD).toBeGreaterThanOrEqual(THREE.MathUtils.degToRad(7))
  })

  it('always draws when camera is underwater, even looking straight up at the sky', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    cam.position.set(0, -4, 0)
    cam.rotation.set(THREE.MathUtils.degToRad(88), 0, 0)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: true,
      bedSeaLevel: 0,
      disc: null,
      riverSegs: [],
      heightAt: () => -20,
    })).toBe(true)
  })

  it('handles raised lakes, rivers, and coastal sea caves / tide-grottos under dry cliff roofs', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)

    // 1. Landlocked raised Alpine lake ahead at z = -30, surface = 120 m.
    cam.position.set(0, 126, 0)
    cam.lookAt(0, 120, -30)
    const lakeDisc = { cx: 0, cz: -30, radiusSq: 18 * 18, surface: 120 }
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: CAUSTIC_NO_LEVEL,
      disc: lakeDisc,
      riverSegs: [],
    })).toBe(true)

    // Looking straight away from the raised lake skips it.
    cam.lookAt(0, 126, 80)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: CAUSTIC_NO_LEVEL,
      disc: lakeDisc,
      riverSegs: [],
    })).toBe(false)

    // 2. Elevated river segment ahead at z = -15.. -25, surface = 80 m.
    const riverSegs = [{ ax: 0, ay: 80, az: -15, hwSq: 9, dx: 0, dy: -0.5, dz: -10, invLenSq: 0.01 }]
    cam.position.set(0, 84, 0)
    cam.lookAt(0, 80, -20)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: CAUSTIC_NO_LEVEL,
      disc: null,
      riverSegs,
    })).toBe(true)
    // Looking straight up at sky above river skips it.
    cam.rotation.set(THREE.MathUtils.degToRad(65), 0, 0)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: CAUSTIC_NO_LEVEL,
      disc: null,
      riverSegs,
    })).toBe(false)

    // 3. Coastal tide-grotto under a dry cliff roof (heightAt returns +14 m cliff top everywhere!).
    cam.position.set(0, 3, 0)
    cam.lookAt(0, 0, -25)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: 0,
      disc: null,
      riverSegs: [],
      heightAt: () => 14,
      caverns: [{ centreX: 0, centreZ: -25, clearRadius: 16, y: -4.5, coastalGrotto: true }],
      wrapSize: 2048,
    })).toBe(true)
  })
})

describe('#1646 Underwater integration, fast turn, diagnostic switches, and zero recompile', () => {
  it('skips CausticMap.draw on sky-only and inland views, pre-arms on fast turn, and keeps fogNode unchanged', () => {
    const { scene, sky, camera, renderer } = setupSceneAndRenderer()
    // Island: dry hills for z < -10 (or z < 200), sea at z >= 10 (wait: sea is in -Z beyond 220 or +Z beyond 20).
    // Place dry island in -Z (z < 20) and open sea in +Z (z >= 20).
    const groundAt = (_x: number, z: number) => (z >= 20 ? -8 : 12)
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      heightAt: groundAt,
      liquidKindAt: (x: number, z: number) => (groundAt(x, z) < seaLevel() ? 'water' : null),
      liquidHeightAt: () => seaLevel(),
      liquidLevelAt: () => seaLevel(),
    } as unknown as Terrain

    const underwater = new Underwater({ scene, camera, renderer } as unknown as Game, terrain)
    try {
      const initialFogNode = scene.fogNode
      // Covered warmup compiles pipeline once.
      underwater.prepareCovered()
      const drawsAfterWarmup = underwater.causticMapDraws
      expect(drawsAfterWarmup).toBe(1)

      // 1. Sky-only view over sea: 0 caustic map draws.
      camera.position.set(0, 14, 60)
      camera.rotation.set(THREE.MathUtils.degToRad(50), 0, 0)
      camera.updateMatrixWorld()
      for (let i = 0; i < 5; i++) underwater.update(1 / 60)
      expect(underwater.causticMapDraws).toBe(drawsAfterWarmup)
      expect(underwater.causticMapActive).toBe(false)

      // 2. Dry inland view looking away from the sea (facing -Z, sea is behind at z >= 20): 0 draws.
      camera.position.set(0, 16, -20)
      camera.lookAt(0, 16, -120)
      camera.updateMatrixWorld()
      for (let i = 0; i < 5; i++) underwater.update(1 / 60)
      expect(underwater.causticMapDraws).toBe(drawsAfterWarmup)
      expect(underwater.causticMapActive).toBe(false)

      // 3. Fast camera turn from sky (+65 deg pitch) down toward open sea (+Z, sea to horizon) at 5 deg/frame:
      // Sea at y = 0 within 160 m first enters the visible 60 deg VFOV at pitch ~+26.4 deg;
      // generous base + turn-rate padding must pre-arm well before +30 deg.
      camera.position.set(0, 10, 60)
      camera.rotation.order = 'YXZ'
      let firstActivePitchDeg = -999
      for (let pitchDeg = 65; pitchDeg >= 0; pitchDeg -= 5) {
        camera.rotation.set(THREE.MathUtils.degToRad(pitchDeg), Math.PI, 0)
        camera.updateMatrixWorld()
        underwater.update(1 / 60)
        if (underwater.causticMapActive && firstActivePitchDeg === -999) firstActivePitchDeg = pitchDeg
      }
      expect(firstActivePitchDeg).toBeGreaterThan(35)
      expect(underwater.causticMapActive).toBe(true)
      expect(underwater.causticMapDraws).toBeGreaterThan(drawsAfterWarmup)

      // 3b. Fast camera turn toward nearby shoreline (-Z, sea ends 40 m ahead at z = 20, elevation -14 deg):
      // Shore first enters the visible 60 deg VFOV at pitch +16 deg; must pre-arm at >= +25 deg.
      let firstShoreActivePitchDeg = -999
      for (let pitchDeg = 65; pitchDeg >= 0; pitchDeg -= 5) {
        camera.rotation.set(THREE.MathUtils.degToRad(pitchDeg), 0, 0)
        camera.updateMatrixWorld()
        underwater.update(1 / 60)
        if (underwater.causticMapActive && firstShoreActivePitchDeg === -999) firstShoreActivePitchDeg = pitchDeg
      }
      expect(firstShoreActivePitchDeg).toBeGreaterThanOrEqual(25)
      camera.rotation.order = 'XYZ'

      // 4. Underwater looking straight up at the sky: always draws!
      const drawsBeforeDive = underwater.causticMapDraws
      camera.position.set(0, -3, 60)
      camera.rotation.set(THREE.MathUtils.degToRad(85), 0, 0)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(true)
      expect(underwater.causticMapDraws).toBe(drawsBeforeDive + 1)

      // 5. ?causticMap=0 disables draws even underwater/looking at sea; ?causticMap=1 re-enables on lit sea and still skips at night.
      expect(pinnedParams(readFlashSwitches('?causticMap=0'))['water.causticMap']).toBe(0)
      expect(pinnedParams(readFlashSwitches('?causticMap=1'))['water.causticMap']).toBe(1)
      waterCausticMap.value = 0
      const drawsWhenOff = underwater.causticMapDraws
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(false)
      expect(underwater.causticMapDraws).toBe(drawsWhenOff)

      waterCausticMap.value = 1
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(true)
      expect(underwater.causticMapDraws).toBe(drawsWhenOff + 1)

      // Night sun: skips even with water.causticMap = 1.
      sky.sunDirection.value.set(0, -0.3, 1).normalize()
      const drawsBeforeNight = underwater.causticMapDraws
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(false)
      expect(underwater.causticMapDraws).toBe(drawsBeforeNight)

      // Zero shader graph / fogNode replacement across every visibility transition.
      expect(scene.fogNode).toBe(initialFogNode)
    } finally {
      underwater.dispose()
    }
  })

  it('draws for raised Alpine lake and elevated spring cave pool when in view, skips when looking away', () => {
    const { scene, camera, renderer } = setupSceneAndRenderer()
    const pool = { x: 0, z: -20, radius: 12, surface: 95 }
    const settings = { ...defaultTerrainSettings(), landlocked: true, look: 3, kind: 1, dry: 0 }
    const data = {
      size: 2048,
      settings,
      lava: { lake: null, pools: [pool], rivers: [] },
      caves: [{ poolX: 40, poolZ: 0, poolRadius: 8, surfaceY: 92 }],
    } as unknown as TerrainData
    const inPool = (x: number, z: number) => Math.hypot(x - pool.x, z - pool.z) < pool.radius
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      data,
      heightAt: (x: number, z: number) => (inPool(x, z) ? 91 : 98),
      liquidKindAt: (x: number, z: number) => (inPool(x, z) ? 'water' : null),
      liquidHeightAt: (x: number, z: number) => (inPool(x, z) ? pool.surface : -1e9),
      liquidLevelAt: (x: number, z: number) => (inPool(x, z) ? pool.surface : -1e9),
    } as unknown as Terrain

    const underwater = new Underwater({ scene, camera, renderer } as unknown as Game, terrain)
    try {
      // Looking directly at the raised lake -> draws.
      camera.position.set(0, 100, 0)
      camera.lookAt(0, 95, -20)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(true)
      const drawsAfterLake = underwater.causticMapDraws
      expect(drawsAfterLake).toBe(1)

      // Looking directly opposite (+Z) away from the raised lake -> skips.
      camera.lookAt(0, 100, 80)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(false)
      expect(underwater.causticMapDraws).toBe(drawsAfterLake)

      // Move near the elevated spring cave pool (40, 0) and look into it -> draws.
      camera.position.set(30, 96, 0)
      camera.lookAt(40, 92, 0)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(true)
      expect(underwater.causticMapDraws).toBe(drawsAfterLake + 1)
    } finally {
      underwater.dispose()
    }
  })
})
