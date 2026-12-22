import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { CrashWatcher } from '../../src/audio/Impacts'
import { audioAtmosphericAcoustics } from '../../src/audio/params'
import { waterUnderwater } from '../../src/world/water/underwater'

vi.mock('../../src/audio/score/ScoreSynth', async () => {
  const actual = await vi.importActual<typeof import('../../src/audio/score/ScoreSynth')>('../../src/audio/score/ScoreSynth')
  return {
    ...actual,
    ScoreSynth: function (_c: unknown, _o: unknown, lite = false, network = lite) {
      return new Proxy({ lite, network, convoy: null as unknown, wind: 0, doppler: 1 }, {
        get: (target, key) => (key in target ? target[key as keyof typeof target] : () => {}),
      })
    },
  }
})

const { GameAudio, cameraSubmersion } = await import('../../src/audio')
const { Score } = await import('../../src/audio/score/Score')

function audioHarness(terrainConfig: { liquidHeightAt?: (x: number, z: number) => number; liquidKindAt?: (x: number, z: number) => 'water' | 'lava' | null; heightAt?: (x: number, z: number) => number }) {
  const ctx = {
    state: 'running',
    currentTime: 0,
    listener: {
      positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 },
      forwardX: { value: 0 }, forwardY: { value: 0 }, forwardZ: { value: 0 },
      upX: { value: 0 }, upY: { value: 0 }, upZ: { value: 0 },
    },
  }
  const vehiclePos = new T.Vector3(0, 0, 0)
  const local = {
    kind: 'buggy' as const,
    zorbed: false,
    wheelsGrounded: 0,
    wingsOpen: false,
    landedThisStep: false,
    landingImpact: 0,
    input: { x: 0, y: 0, z: 0 },
    object: { position: vehiclePos, quaternion: new T.Quaternion() },
    body: {
      isValid: () => true,
      translation: () => vehiclePos,
      linvel: () => ({ x: 0, y: 0, z: 0 }),
    },
  }
  const camera = new T.PerspectiveCamera()
  const score = new Score(ctx as unknown as BaseAudioContext, {} as AudioNode, 1)
  score.setActive(true)
  let targetFreq = 20000
  let targetQ = 0.7
  const submerge = {
    frequency: { setTargetAtTime: vi.fn((v: number) => { targetFreq = v }) },
    Q: { setTargetAtTime: vi.fn((v: number) => { targetQ = v }) },
  }
  const windCalls: boolean[] = []
  const weatherWind = {
    update: vi.fn((_p: T.Vector3, _r: T.Quaternion, _t: number, enabled: boolean) => {
      windCalls.push(enabled)
      return enabled ? 0.65 : 0
    }),
  }
  const terrain = {
    heightAt: terrainConfig.heightAt ?? (() => -10),
    liquidHeightAt: terrainConfig.liquidHeightAt ?? (() => 0),
    liquidKindAt: terrainConfig.liquidKindAt ?? (() => 'water' as const),
  }
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context: ctx,
    disposed: false,
    paused: false,
    enabled: true,
    mixedFor: true,
    local,
    terrain,
    camera,
    position: new T.Vector3(),
    rotation: new T.Quaternion(),
    forward: new T.Vector3(0, 0, -1),
    up: new T.Vector3(0, 1, 0),
    right: new T.Vector3(1, 0, 0),
    motion: { zorbed: false, kind: 'buggy', speed: 0, throttle: 0, airborne: false, wings: false, slip: 0, slide: 0, altitude: 0, clearance: 0 },
    engine: { update: vi.fn(), noise: null },
    world: { update: vi.fn() },
    ambience: { update: vi.fn() },
    weatherWind,
    score,
    submerge,
    vehicleSource: () => [],
    remote: new Map(),
    events: new Map(),
    crashes: new CrashWatcher(), scrapes: new Map(),
    cueStops: new Set(),
    cue: vi.fn(),
    convoy: [],
    convoyMemory: new WeakMap(),
    others: [],
    reliefHeights: [],
    senseFrame: 1,
    sensedAt: 0,
    nextSpatial: 999999,
    lavaNear: 0,
    impactSeed: 0,
  }) as any

  const stepFrames = (count: number, dt = 0.1) => {
    for (let i = 0; i < count; i++) {
      ctx.currentTime += dt
      camera.updateMatrixWorld(true)
      audio.update()
    }
  }

  return {
    audio,
    camera,
    vehiclePos,
    score,
    windCalls,
    stepFrames,
    getFreq: () => targetFreq,
    getQ: () => targetQ,
    dispose: () => score.dispose(),
  }
}

describe('underwater audio follows camera submersion', () => {
  const savedUnder = waterUnderwater.value

  beforeEach(() => {
    params.set(waterUnderwater.def.id, true)
  })

  afterEach(() => {
    params.set(waterUnderwater.def.id, savedUnder)
  })

  it('restores local engine and score air when the listener returns from vacuum or goes underwater', () => {
    const previous = audioAtmosphericAcoustics.value
    const h = audioHarness({ liquidHeightAt: () => 0, liquidKindAt: () => 'water' })
    const air = { update: vi.fn() }
    h.audio.airMix = air
    try {
      params.set(audioAtmosphericAcoustics.def.id, true)
      const step = (y: number) => { h.camera.position.y = y; h.stepFrames(1) }
      step(0)
      const surface = h.audio.engine.update.mock.lastCall[3]
      step(1e6)
      expect(air.update.mock.lastCall?.[0]).toBe(0)
      expect(h.audio.engine.update.mock.lastCall[3]).toBe(0)
      expect(h.score.synth.air).toBe(0)
      step(0)
      expect(h.audio.engine.update.mock.lastCall[3]).toBe(surface)
      expect(h.score.synth.air).toBe(surface)
      step(-2)
      expect(air.update.mock.lastCall?.[0]).toBeUndefined()
      expect(h.audio.engine.update.mock.lastCall[3]).toBe(1)
      expect(h.windCalls.at(-1)).toBe(false)
    } finally {
      params.set(audioAtmosphericAcoustics.def.id, previous)
      h.dispose()
    }
  })

  it('cameraSubmersion measures only camera depth beneath real non-frozen liquid', () => {
    const sea = { liquidHeightAt: () => 2, liquidKindAt: () => 'water' as const }
    expect(cameraSubmersion({ x: 0, y: 3, z: 0 }, sea)).toBe(0)
    expect(cameraSubmersion({ x: 0, y: 2, z: 0 }, sea)).toBe(0)
    expect(cameraSubmersion({ x: 0, y: 1.25, z: 0 }, sea)).toBeCloseTo(0.75)

    // Dry ground or frozen ice (liquidKindAt null) never muffles even if below sea rest height.
    const dryOrFrozen = { liquidHeightAt: () => 2, liquidKindAt: () => null }
    expect(cameraSubmersion({ x: 0, y: 1, z: 0 }, dryOrFrozen)).toBe(0)
    expect(cameraSubmersion({ x: 0, y: 1, z: 0 }, { liquidHeightAt: () => -Infinity, liquidKindAt: () => 'water' })).toBe(0)
  })

  it('keeps audio clear when vehicle is deep underwater while camera remains above water', () => {
    const h = audioHarness({ liquidHeightAt: () => 0, liquidKindAt: () => 'water' })
    try {
      h.vehiclePos.set(0, -5, 0)
      h.camera.position.set(0, 2, 0)
      h.stepFrames(15, 0.1)

      expect(h.score.mood.depth).toBe(0)
      expect(h.getFreq()).toBe(20000)
      expect(h.getQ()).toBe(0.7)
      expect(h.windCalls.at(-1)).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('applies underwater lowpass and disables air wind when camera goes underwater even if vehicle is high and dry', () => {
    const h = audioHarness({ liquidHeightAt: () => 0, liquidKindAt: () => 'water' })
    try {
      h.vehiclePos.set(0, 4, 0)
      h.camera.position.set(0, -1.2, 0)
      h.stepFrames(20, 0.1)

      expect(h.score.mood.depth).toBeGreaterThan(0.95)
      expect(h.getFreq()).toBeLessThan(400)
      expect(h.getQ()).toBeGreaterThan(3.7)
      expect(h.windCalls.at(-1)).toBe(false)

      // Rising the camera back above water while leaving the vehicle submerged restores clear audio.
      h.vehiclePos.set(0, -5, 0)
      h.camera.position.set(0, 1.5, 0)
      h.stepFrames(25, 0.1)

      expect(h.score.mood.depth).toBeLessThan(0.01)
      expect(h.getFreq()).toBeGreaterThan(19000)
      expect(h.getQ()).toBeLessThan(0.75)
      expect(h.windCalls.at(-1)).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('follows the rendered lens medium from Underwater (including wave hold) when active', async () => {
    const { Underwater, cameraMediumFor } = await import('../../src/world/water/underwater')
    const h = audioHarness({ liquidHeightAt: () => 0, liquidKindAt: () => 'water' })
    const fakeGame = { scene: { fogNode: null, environmentIntensity: 1, children: [] }, camera: h.camera }
    const u = new Underwater(fakeGame as any, h.audio.terrain)
    try {
      // Lens submerged while vehicle is dry above surface
      h.vehiclePos.set(0, 5, 0)
      h.camera.position.set(0, -1, 0)
      u.update(0.1, 0)
      expect(cameraMediumFor(h.camera)?.kind).toBe('water')
      expect(cameraMediumFor(h.camera)?.depth).toBeCloseTo(1)
      h.stepFrames(20, 0.1)
      expect(h.score.mood.depth).toBeGreaterThan(0.95)
      expect(h.getFreq()).toBeLessThan(400)

      // If WaterEffects.applyLens held camera just above surface (cameraMedium kind: null),
      // audio stays unmuffled too, even while the vehicle sits deep below.
      h.vehiclePos.set(0, -5, 0)
      h.camera.position.set(0, 0.22, 0)
      u.update(0.1, 0)
      expect(cameraMediumFor(h.camera)?.kind).toBeNull()
      h.stepFrames(25, 0.1)
      expect(h.score.mood.depth).toBeLessThan(0.01)
      expect(h.getFreq()).toBeGreaterThan(19000)
    } finally {
      u.dispose()
      h.dispose()
    }
  })

  it('disposes UnderwaterAmbience on Lobby return and on in-place terrain regeneration', () => {
    const h = audioHarness({ liquidHeightAt: () => 0, liquidKindAt: () => 'water' })
    const disposeAmb1 = vi.fn()
    const disposeAmb2 = vi.fn()
    let onRegen: (() => void) | undefined
    const terrain = {
      heightAt: () => -10,
      liquidHeightAt: () => 0,
      liquidKindAt: () => 'water' as const,
      onRegenerate: (cb: () => void) => { onRegen = cb; return () => { onRegen = undefined } },
    }
    try {
      h.audio.ambience = { dispose: disposeAmb1 }
      h.audio.setLobbyVisible(true)
      expect(disposeAmb1).toHaveBeenCalledOnce()
      expect(h.audio.ambience).toBeUndefined()

      h.audio.setPlayer(h.audio.local, terrain)
      h.audio.ambience = { dispose: disposeAmb2 }
      onRegen?.()
      expect(disposeAmb2).toHaveBeenCalledOnce()
      expect(h.audio.ambience).toBeUndefined()
    } finally {
      h.dispose()
    }
  })

  it('still applies and clears underwater lowpass muffle when music is muted (score disposed)', () => {
    const h = audioHarness({ liquidHeightAt: () => 0, liquidKindAt: () => 'water' })
    try {
      h.audio.score = undefined
      h.audio.submergeDepth = 0
      h.audio.submergeAt = NaN
      // Submerge camera with music disposed: lowpass must engage smoothly.
      h.camera.position.set(0, -1.5, 0)
      h.stepFrames(20, 0.1)
      expect(h.getFreq()).toBeLessThan(400)
      expect(h.getQ()).toBeGreaterThan(3.7)

      // Teleport straight to dry high ground: muffle must clear cleanly back to Nyquist.
      h.camera.position.set(0, 12, 0)
      h.stepFrames(25, 0.1)
      expect(h.getFreq()).toBeGreaterThan(19000)
      expect(h.getQ()).toBeLessThan(0.75)
    } finally {
      h.dispose()
    }
  })

  it('immediately unmuffles submerge filter, restores airMix, and silences world voices on Lobby return', () => {
    const h = audioHarness({ liquidHeightAt: () => 0, liquidKindAt: () => 'water' })
    const airUpdate = vi.fn()
    const biomeUpdate = vi.fn()
    const cavernUpdate = vi.fn()
    const ambienceDispose = vi.fn()
    h.audio.airMix = { update: airUpdate }
    h.audio.biomeAmbience = { update: biomeUpdate }
    h.audio.cavernAcoustics = { update: cavernUpdate }
    h.audio.ambience = { update: vi.fn(), dispose: ambienceDispose }
    try {
      // Dunk underwater until fully muffled.
      h.camera.position.set(0, -2, 0)
      h.stepFrames(20, 0.1)
      expect(h.getFreq()).toBeLessThan(400)

      // Exit world to Lobby while submerged.
      h.audio.enabled = false
      h.audio.setLobbyVisible(true)
      expect(h.getFreq()).toBe(20000)
      expect(h.getQ()).toBeCloseTo(0.7)
      expect(h.score.mood.depth).toBe(0)
      expect(airUpdate).toHaveBeenLastCalledWith(undefined, expect.any(Number))
      expect(h.audio.engine.update).toHaveBeenLastCalledWith(expect.anything(), false, expect.any(Number), 1)
      expect(h.audio.world.update).toHaveBeenLastCalledWith(0, false, undefined, expect.any(Number))
      expect(biomeUpdate).toHaveBeenLastCalledWith('lobby', 0, 0, 0, false, 0, expect.any(Number))
      expect(cavernUpdate).toHaveBeenLastCalledWith(0, 0, 0, false, 0, expect.any(Number))
      expect(h.windCalls.at(-1)).toBe(false)

      // Even if lobbyUpdate runs directly after a muffled state without setLobbyVisible, it unmuffles too.
      h.audio.mixedFor = false
      h.audio.lastSubmergeDepth = 1
      h.audio.lobbyUpdate()
      expect(h.getFreq()).toBe(20000)
      expect(h.getQ()).toBeCloseTo(0.7)
    } finally {
      h.dispose()
    }
  })
})
