/**
 * #1646: Skip CausticMap.draw when no sunlit underwater bed can be seen, backed by a
 * world-fixed coarse wet/dry grid (lazily evaluated at 2 m sub-sampling) and a 2.0 s
 * hysteresis hold so narrow creeks, Mire's shallow lane (~5.55 m), edges, fast turns,
 * underwater views, raised lakes/rivers, and cave water never flicker or pop.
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
  CAUSTIC_FRUSTUM_BASE_PAD_RAD, CAUSTIC_MAX_COLD_CELLS_PER_FRAME, CAUSTIC_VISIBILITY_HOLD_S, CAUSTIC_VISIBILITY_REACH,
  WetBedGrid, causticBedVisibilityState, causticBedVisible, waterCausticMap, type CausticBedVisibilityInput,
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

describe('#1646 causticBedVisible pure frustum visibility and WetBedGrid', () => {
  it('skips sky-only views above the sea and high-altitude views beyond reach', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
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

    cam.position.set(0, CAUSTIC_VISIBILITY_REACH + 60, 0)
    cam.rotation.set(THREE.MathUtils.degToRad(-90), 0, 0)
    expect(causticBedVisible({ ...skyInput, ...cameraBasis(cam) })).toBe(false)
  })

  it('never misses narrow 4 m creeks or Mire 5.55 m shallow lanes while moving smoothly', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    const grid = new WetBedGrid()
    grid.sync(2048, 0, 1)
    // Narrow 4.0 m creek running along x = 16 (right on a coarse 16 m cell boundary!) from z = -160 to z = -20.
    const narrowCreek = (x: number, z: number) => (Math.abs(x - 16) < 2.0 && z <= -20 && z >= -160 ? -1.5 : 8.0)

    // Move camera smoothly along a dry berm parallel to the creek; must stay true on 100% of frames.
    for (let step = 0; step < 60; step++) {
      cam.position.set(16, 6, 40 - step * 1.2)
      cam.lookAt(16, 0, -60 - step * 1.2)
      expect(causticBedVisible({
        ...cameraBasis(cam),
        underwater: false,
        bedSeaLevel: 0,
        disc: null,
        riverSegs: [],
        heightAt: narrowCreek,
        wetGrid: grid,
        wrapSize: 2048,
      })).toBe(true)
    }

    // Mire-style 5.55 m shallow lane running diagonally at 37 deg, 75 m ahead.
    const mireGrid = new WetBedGrid()
    mireGrid.sync(2048, 0, 1)
    const ca = Math.cos(0.65), sa = Math.sin(0.65)
    const mireLane = (x: number, z: number) => {
      const along = x * ca + (z + 75) * sa
      const across = -x * sa + (z + 75) * ca
      return Math.abs(across) < 2.775 && Math.abs(along) < 40 ? -0.8 : 6.0
    }
    cam.position.set(0, 8, 0)
    cam.lookAt(0, 0, -75)
    // Warm up through cold budget; every frame stays true (unknown then wet) and ends confirmed wet.
    let state: string = 'dry'
    for (let f = 0; f < 40; f++) {
      state = causticBedVisibilityState({
        ...cameraBasis(cam),
        underwater: false,
        bedSeaLevel: 0,
        disc: null,
        riverSegs: [],
        heightAt: mireLane,
        wetGrid: mireGrid,
        wrapSize: 2048,
      })
      expect(state).not.toBe('dry')
      if (state === 'wet') break
    }
    expect(state).toBe('wet')
  })

  it('bounds cold cell evals to <= 8/frame on a 180-deg dry turn, turns dry once known, and invalidates on version change', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    const grid = new WetBedGrid()
    grid.sync(2048, 0, 1)
    let pondDug = false
    const terrainFn = (x: number, z: number) => (pondDug && Math.hypot(x, z + 45) < 3.5 ? -2.0 : 12.0)

    cam.position.set(0, 18, 0)
    cam.rotation.order = 'YXZ'
    const baseInput = () => ({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: 0,
      disc: null,
      riverSegs: [],
      heightAt: terrainFn,
      wetGrid: grid,
      wrapSize: 2048,
    })

    // Cold 180-deg turn on dry terrain: never exceeds CAUSTIC_MAX_COLD_CELLS_PER_FRAME (8) per frame.
    let maxPerFrame = 0
    for (let step = 0; step < 30; step++) {
      cam.rotation.set(0, (step / 29) * Math.PI, 0)
      const prev = grid.evals
      causticBedVisibilityState(baseInput())
      const delta = grid.evals - prev
      if (delta > maxPerFrame) maxPerFrame = delta
    }
    expect(CAUSTIC_MAX_COLD_CELLS_PER_FRAME).toBeLessThanOrEqual(8)
    expect(maxPerFrame).toBeLessThanOrEqual(CAUSTIC_MAX_COLD_CELLS_PER_FRAME)
    expect(maxPerFrame).toBeGreaterThan(0)

    // Hold heading looking -Z until every visible cell is warm, then confirm dry with 0 further evals.
    cam.rotation.set(0, 0, 0)
    let finalState = causticBedVisibilityState(baseInput())
    for (let f = 0; f < 60 && finalState === 'unknown'; f++) {
      const prev = grid.evals
      finalState = causticBedVisibilityState(baseInput())
      expect(grid.evals - prev).toBeLessThanOrEqual(CAUSTIC_MAX_COLD_CELLS_PER_FRAME)
    }
    expect(finalState).toBe('dry')
    const evalsAfterWarm = grid.evals

    // Subsequent steady frames perform zero new cell evaluations.
    for (let i = 0; i < 10; i++) expect(causticBedVisibilityState(baseInput())).toBe('dry')
    expect(grid.evals).toBe(evalsAfterWarm)

    // Build Mode digs a pond and increments terrain version -> grid invalidates and draws safely (unknown/wet -> wet).
    pondDug = true
    grid.sync(2048, 0, 2)
    let sawWet = false
    for (let f = 0; f < 40; f++) {
      const s = causticBedVisibilityState(baseInput())
      expect(s).not.toBe('dry')
      if (s === 'wet') { sawWet = true; break }
    }
    expect(sawWet).toBe(true)
  })

  it('widens visibility margin dynamically during fast camera turns before water enters the frame', () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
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

    cam.lookAt(0, 126, 80)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: CAUSTIC_NO_LEVEL,
      disc: lakeDisc,
      riverSegs: [],
    })).toBe(false)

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

    cam.rotation.set(THREE.MathUtils.degToRad(65), 0, 0)
    expect(causticBedVisible({
      ...cameraBasis(cam),
      underwater: false,
      bedSeaLevel: CAUSTIC_NO_LEVEL,
      disc: null,
      riverSegs,
    })).toBe(false)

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

describe('#1646 Underwater integration, 2 s hold, Build Mode edits, and zero recompile', () => {
  it('enforces 2.0 s hysteresis hold, clears on jump/night/reset, pre-arms on fast turn, and keeps fogNode unchanged', () => {
    const { scene, sky, camera, renderer } = setupSceneAndRenderer()
    const groundAt = (_x: number, z: number) => (z >= 20 ? -8 : 12)
    const hooks: { regen: (() => void) | null } = { regen: null }
    let version = 1
    let pondDug = false
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      get version() { return version },
      onRegenerate: (fn: () => void) => { hooks.regen = fn; return () => { hooks.regen = null } },
      heightAt: (x: number, z: number) => (pondDug && Math.hypot(x, z + 60) < 4 ? -3 : groundAt(x, z)),
      liquidKindAt: (x: number, z: number) => ((pondDug && Math.hypot(x, z + 60) < 4) || groundAt(x, z) < seaLevel() ? 'water' : null),
      liquidHeightAt: () => seaLevel(),
      liquidLevelAt: () => seaLevel(),
    } as unknown as Terrain

    const underwater = new Underwater({ scene, camera, renderer } as unknown as Game, terrain)
    try {
      const initialFogNode = scene.fogNode
      underwater.prepareCovered()
      const drawsAfterWarmup = underwater.causticMapDraws
      expect(drawsAfterWarmup).toBe(1)

      // 1. Sky-only view over sea: 0 draws.
      camera.position.set(0, 14, 60)
      camera.rotation.set(THREE.MathUtils.degToRad(50), 0, 0)
      camera.updateMatrixWorld()
      for (let i = 0; i < 5; i++) underwater.update(1 / 60)
      expect(underwater.causticMapDraws).toBe(drawsAfterWarmup)
      expect(underwater.causticMapActive).toBe(false)

      // 2. Dry inland view looking away from sea (jump > 8 m clears hold):
      // Unknown cells warm safely within the 8 cells/frame budget WITHOUT arming the 2.0 s hold, then drop immediately to OFF.
      camera.position.set(0, 16, -20)
      camera.lookAt(0, 16, -120)
      camera.updateMatrixWorld()
      for (let i = 0; i < 35; i++) {
        const prevEvals = underwater.causticWetGrid.evals
        underwater.update(1 / 60)
        expect(underwater.causticWetGrid.evals - prevEvals).toBeLessThanOrEqual(CAUSTIC_MAX_COLD_CELLS_PER_FRAME)
        expect(underwater.causticHoldRemaining).toBe(0)
        if (!underwater.causticMapActive) break
      }
      expect(underwater.causticMapActive).toBe(false)
      expect(underwater.causticHoldRemaining).toBe(0)
      const drawsOnceDry = underwater.causticMapDraws
      for (let i = 0; i < 5; i++) underwater.update(1 / 60)
      expect(underwater.causticMapDraws).toBe(drawsOnceDry)

      // 2b. Build Mode digs a pond ahead in previously cached dry terrain -> onRegenerate clears cache -> draws immediately and confirms wet.
      pondDug = true
      version++
      hooks.regen?.()
      for (let i = 0; i < 35; i++) {
        underwater.update(1 / 60)
        expect(underwater.causticMapActive).toBe(true)
        if (underwater.causticHoldRemaining > 0) break
      }
      expect(underwater.causticHoldRemaining).toBe(CAUSTIC_VISIBILITY_HOLD_S)
      pondDug = false
      version++
      hooks.regen?.()

      // 3. Hysteresis hold: after pond disappears without a jump, bedLit stays active for ~2.0 s (unknown warmup does NOT refresh hold), then turns off.
      for (let i = 0; i < 90; i++) underwater.update(1 / 60) // 1.5 s < 2.0 s
      expect(underwater.causticMapActive).toBe(true)
      expect(underwater.causticHoldRemaining).toBeGreaterThan(0.3)
      for (let i = 0; i < 40; i++) underwater.update(1 / 60) // total ~2.17 s > 2.0 s
      expect(underwater.causticMapActive).toBe(false)
      expect(underwater.causticHoldRemaining).toBe(0)
      expect(CAUSTIC_VISIBILITY_HOLD_S).toBe(2.0)

      // 4. Fast camera turn from sky (+65 deg) down toward open sea (+Z) at 5 deg/frame:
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

      // Reset hold via world reset before testing nearby shore turn (-Z, sea ends 40 m ahead at z = 20).
      underwater.reset()
      let firstShoreActivePitchDeg = -999
      for (let pitchDeg = 65; pitchDeg >= 0; pitchDeg -= 5) {
        camera.rotation.set(THREE.MathUtils.degToRad(pitchDeg), 0, 0)
        camera.updateMatrixWorld()
        underwater.update(1 / 60)
        if (underwater.causticMapActive && firstShoreActivePitchDeg === -999) firstShoreActivePitchDeg = pitchDeg
      }
      expect(firstShoreActivePitchDeg).toBeGreaterThanOrEqual(25)
      camera.rotation.order = 'XYZ'

      // 5. Underwater looking straight up at sky: always draws.
      const drawsBeforeDive = underwater.causticMapDraws
      camera.position.set(0, -3, 60)
      camera.rotation.set(THREE.MathUtils.degToRad(85), 0, 0)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(true)
      expect(underwater.causticMapDraws).toBe(drawsBeforeDive + 1)

      // 6. ?causticMap=0 disables draws; ?causticMap=1 re-enables; night clears hold immediately.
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

      const dayGain = underwater['bedGain'].value
      sky.sunDirection.value.set(0, -0.3, 1).normalize()
      const drawsBeforeNight = underwater.causticMapDraws
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(false)
      expect(underwater.causticHoldRemaining).toBe(0)
      expect(underwater.causticMapDraws).toBe(drawsBeforeNight)
      // Moonlight still reaches the bed through the wave shader, without solar shafts (#1819).
      expect(underwater['bedGain'].value).toBeGreaterThan(0)
      expect(underwater['bedGain'].value).toBeLessThan(dayGain)
      expect(underwater['causticGain'].value).toBe(0)
      waterCaustics.value = 0
      underwater.update(1 / 60)
      expect(underwater['bedGain'].value).toBe(0)

      // Zero shader graph replacement across all transitions.
      expect(scene.fogNode).toBe(initialFogNode)
    } finally {
      underwater.dispose()
    }
  })

  it('keeps raised Alpine lakes active within the 45 m disc activation range and skips dry landlocked terrain verbatim', () => {
    const { scene, camera, renderer } = setupSceneAndRenderer()
    const pool = { x: 0, z: -20, radius: 14, surface: 95 }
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
      version: 1,
      data,
      heightAt: (x: number, z: number) => (inPool(x, z) ? 91 : 98),
      liquidKindAt: (x: number, z: number) => (inPool(x, z) ? 'water' : null),
      liquidHeightAt: (x: number, z: number) => (inPool(x, z) ? pool.surface : -1e9),
      liquidLevelAt: (x: number, z: number) => (inPool(x, z) ? pool.surface : -1e9),
    } as unknown as Terrain

    const underwater = new Underwater({ scene, camera, renderer } as unknown as Game, terrain)
    try {
      // Far outside the 45 m disc range on a dry landlocked world: hasWaterCaustics stays false (matching 57cab498f verbatim).
      camera.position.set(0, 102, 120)
      camera.lookAt(0, 95, -20)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(false)

      // Approach the raised lake continuously inside the 45 m disc activation radius (z = 36 down to 0): 0 switches!
      for (let z = 36; z >= 0; z -= 4) {
        camera.position.set(0, 102, z)
        camera.lookAt(0, 95, -20)
        camera.updateMatrixWorld()
        underwater.update(1 / 60)
        expect(underwater.causticMapActive).toBe(true)
      }

      // Turn away (+Z) and wait > 2.0 s: stays on during 2.0 s hold, then turns cleanly off.
      camera.lookAt(0, 102, 80)
      camera.updateMatrixWorld()
      for (let i = 0; i < 60; i++) underwater.update(1 / 60) // 1.0 s -> still held on
      expect(underwater.causticMapActive).toBe(true)
      for (let i = 0; i < 70; i++) underwater.update(1 / 60) // total ~2.17 s -> off
      expect(underwater.causticMapActive).toBe(false)
      const drawsAfterHold = underwater.causticMapDraws
      underwater.update(1 / 60)
      expect(underwater.causticMapDraws).toBe(drawsAfterHold)

      // Move near elevated spring cave pool (40, 0) and look into it -> draws.
      camera.position.set(30, 96, 0)
      camera.lookAt(40, 92, 0)
      camera.updateMatrixWorld()
      underwater.update(1 / 60)
      expect(underwater.causticMapActive).toBe(true)
    } finally {
      underwater.dispose()
    }
  })
})
