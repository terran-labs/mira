import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { lavaProximity, type AudioTerrain } from '../../src/audio/WorldAudio'
import { landmarkMix } from '../../src/audio/landmarkVoice'
import { senseConvoy, senseRelief, type ConvoyVoice } from '../../src/audio/scoreSenses'
import { Travel } from '../../src/audio/score/arc'
import { Composer } from '../../src/audio/score/Composer'
import { Score } from '../../src/audio/score/Score'
import { ScoreSynth } from '../../src/audio/score/ScoreSynth'
import { repulsorHumGain } from '../../src/audio/Engine'
import { GameAudio, cameraSubmersion } from '../../src/audio/index'
import type { LandmarkResonance } from '../../src/world/terrain/landmarkResonance'

function mockParam(initial = 0) {
  const calls: Array<{ fn: string; args: number[] }> = []
  return {
    value: initial,
    minValue: -3.4e38,
    maxValue: 3.4e38,
    calls,
    setValueAtTime(v: number, t: number) {
      if (!Number.isFinite(v) || !Number.isFinite(t)) throw new TypeError(`Non-finite setValueAtTime(${v}, ${t})`)
      this.value = v
      calls.push({ fn: 'setValueAtTime', args: [v, t] })
    },
    linearRampToValueAtTime(v: number, t: number) {
      if (!Number.isFinite(v) || !Number.isFinite(t)) throw new TypeError(`Non-finite linearRamp(${v}, ${t})`)
      this.value = v
      calls.push({ fn: 'linearRampToValueAtTime', args: [v, t] })
    },
    exponentialRampToValueAtTime(v: number, t: number) {
      if (!Number.isFinite(v) || !Number.isFinite(t) || v <= 0) throw new RangeError(`Invalid expRamp(${v}, ${t})`)
      this.value = v
      calls.push({ fn: 'exponentialRampToValueAtTime', args: [v, t] })
    },
    setTargetAtTime(v: number, t: number, tau: number) {
      if (!Number.isFinite(v) || !Number.isFinite(t) || !Number.isFinite(tau) || tau <= 0) {
        throw new RangeError(`Invalid setTargetAtTime(${v}, ${t}, ${tau})`)
      }
      this.value = v
      calls.push({ fn: 'setTargetAtTime', args: [v, t, tau] })
    },
    cancelScheduledValues(t: number) {
      if (!Number.isFinite(t)) throw new TypeError(`Non-finite cancelScheduledValues(${t})`)
    },
    cancelAndHoldAtTime(t: number) {
      if (!Number.isFinite(t)) throw new TypeError(`Non-finite cancelAndHoldAtTime(${t})`)
    },
  }
}

function mockAudioContext(sampleRate = 32000) {
  const node = () => ({ connect(dest: unknown) { return dest }, disconnect() {} })
  return {
    sampleRate,
    currentTime: 10,
    state: 'running',
    audioWorklet: { addModule: () => Promise.reject(new Error('offline')) },
    createGain: () => ({ ...node(), gain: mockParam(1) }),
    createOscillator: () => ({ ...node(), type: 'sine', frequency: mockParam(440), detune: mockParam(0), setPeriodicWave() {}, start() {}, stop() {} }),
    createBiquadFilter: () => ({ ...node(), type: 'lowpass', frequency: mockParam(350), Q: mockParam(1), gain: mockParam(0) }),
    createStereoPanner: () => ({ ...node(), pan: mockParam(0) }),
    createDelay: () => ({ ...node(), delayTime: mockParam(0) }),
    createDynamicsCompressor: () => ({ ...node(), threshold: mockParam(-24), knee: mockParam(30), ratio: mockParam(12), attack: mockParam(0.003), release: mockParam(0.25) }),
    createWaveShaper: () => ({ ...node(), curve: null, oversample: 'none' }),
    createConvolver: () => ({ ...node(), buffer: null }),
    createPeriodicWave: () => ({}),
    createBuffer: (channels: number, length: number, rate: number) => ({
      numberOfChannels: channels,
      length,
      sampleRate: rate,
      duration: length / rate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource: () => ({ ...node(), buffer: null, loop: false, start() {}, stop() {}, onended: null }),
    createPanner: () => ({
      ...node(),
      panningModel: 'equalpower',
      distanceModel: 'inverse',
      refDistance: 1,
      maxDistance: 10000,
      rolloffFactor: 1,
      positionX: mockParam(0),
      positionY: mockParam(0),
      positionZ: mockParam(0),
    }),
  } as unknown as AudioContext
}

describe('Spatial audio toroidal wrap-seam and non-finite resilience', () => {
  it('wraps volcanic vent proximity in lavaProximity across the +-1024 m seam and guards NaN', () => {
    const terrain = {
      size: 2048,
      hasLava: () => true,
      vents: () => [{ x: 1018, y: 10, z: 0 }],
    } as unknown as AudioTerrain

    // Distance across the 2048 m wrap seam is 12 m (not 2036 m).
    const prox = lavaProximity(terrain, { x: -1018, y: 10, z: 0 })
    expect(prox).toBeCloseTo(1 - 12 / 70, 5)
    expect(lavaProximity(terrain, { x: Number.NaN, y: 10, z: 0 })).toBe(0)
  })

  it('wraps landmarkMix distance and pan across the +-1024 m seam', () => {
    const state: LandmarkResonance = {
      active: true,
      x: 1010,
      y: 10,
      z: 0,
      kind: 2,
      seed: 42,
      radius: 15,
      distance: 28,
      speed: 0,
      swell: 0,
      clock: 0,
      effect: 1,
      gathered: 0,
      chorus: 1,
    }
    const mix = landmarkMix(state, -1010, 10, 0, { x: 1, y: 0, z: 0 }, true, 1, 360, 1, undefined, 2048)
    // Across the wrap seam, x = 1010 is at -1038 relative to -1010 (28 m to the left -> negative pan, audible gain).
    expect(mix.gain).toBeGreaterThan(0.05)
    expect(mix.pan).toBeLessThan(-0.4)
    expect(landmarkMix(state, Number.NaN, 10, 0, { x: 1, y: 0, z: 0 }, true, 1, 360, 1, undefined, 2048).gain).toBe(0)
  })

  it('wraps senseConvoy distance across the +-1024 m seam and guards senseRelief against NaN', () => {
    const other = { pos: { x: 1015, y: 0, z: 0 } }
    const out: ConvoyVoice[] = []
    const mem = new WeakMap<typeof other, number>()
    senseConvoy(out, { x: -1015, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 }, [other], o => o.pos, mem, 0.1, 2048)
    expect(out).toHaveLength(1)
    expect(out[0].distance).toBeCloseTo(18, 5)
    expect(out[0].pan).toBeCloseTo(-1, 5)

    expect(senseRelief([], { x: Number.NaN, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, () => 0)).toBeUndefined()
    expect(senseRelief([], { x: 0, y: 0, z: 0 }, { x: Number.NaN, y: 0, z: 0 }, () => 0)).toBeUndefined()
  })

  it('computes head-on closing velocity and wrapped panner position across the +-1024 m seam in GameAudio', () => {
    const ctx = mockAudioContext()
    const audio = Object.create(GameAudio.prototype) as unknown as {
      context: AudioContext
      effects: AudioNode
      terrain: AudioTerrain
      position: THREE.Vector3
      worldSize(): number
      output(pos: { x: number; y: number; z: number }): { node: PannerNode; dispose(): void }
      pair(me: unknown, other: unknown): { along: number; slide: number; total: number; at: { x: number; y: number; z: number } }
    }
    audio.context = ctx
    audio.effects = ctx.createGain()
    audio.terrain = { size: 2048 } as unknown as AudioTerrain
    audio.position = new THREE.Vector3(-1020, 5, 0)

    const panned = audio.output({ x: 1020, y: 5, z: 0 })
    // Nearest image of +1020 relative to -1020 on a 2048 m world is -1028 (8 m away).
    expect(panned.node.positionX.value).toBeCloseTo(-1028, 5)

    // Two vehicles colliding head-on across the +-1024 m seam: me at +1022 moving +X (+10), other at -1022 moving -X (-10).
    const me = { body: { translation: () => ({ x: 1022, y: 1, z: 0 }), linvel: () => ({ x: 10, y: 0, z: 0 }) } }
    const other = { body: { translation: () => ({ x: -1022, y: 1, z: 0 }), linvel: () => ({ x: -10, y: 0, z: 0 }) } }
    const pair = audio.pair(me, other)
    expect(pair.along).toBeCloseTo(20, 5)
    expect(pair.slide).toBeCloseTo(0, 5)
    expect(pair.at.x).toBeCloseTo(1024, 5)

    expect(cameraSubmersion({ x: Number.NaN, y: 0, z: 0 }, { liquidHeightAt: () => 5, liquidKindAt: () => 'water' })).toBe(0)
  })

  it('keeps Travel, Composer.setContour, Score, ScoreSynth, and repulsorHumGain finite under hostile inputs', () => {
    const travel = new Travel()
    expect(travel.update(Number.NaN, 20, 1)).toBe(0)
    expect(travel.update(-5, Number.POSITIVE_INFINITY, Number.NaN)).toBe(0)
    for (let i = 0; i < 80; i++) travel.update(0.1, 20, 1)
    expect(travel.update(0.1, 20, 1)).toBeGreaterThan(0.5)

    const composer = new Composer(1234)
    composer.setContour([0, 1, Number.NaN, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
    for (let i = 0; i < 16; i++) {
      const step = composer.step({ intensity: 0.8, lift: 0.2, darkness: 0.2, triumph: 0 })
      if (step.arp) expect(Number.isFinite(step.arp.midi)).toBe(true)
    }

    const ctx = mockAudioContext(32000)
    const out = ctx.createGain()
    const score = new Score(ctx, out, 42)
    try {
      score.setActive(true, 0)
      score.combat(Number.NaN)
      score.setMatch({ holding: true, contested: false, progress: Number.NaN })
      score.update({
        playing: true,
        speed: Number.NaN,
        throttle: Number.POSITIVE_INFINITY,
        airborne: false,
        clearance: Number.NaN,
        altitude: Number.NaN,
        submerged: Number.NaN,
        lava: Number.NaN,
        convoy: [{ distance: Number.NaN, pan: Number.NaN, closing: Number.NaN }],
        relief: [Number.NaN, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        wind: Number.NaN,
        air: Number.NaN,
      }, 10)
      score.update({
        playing: true, speed: 20, throttle: 0.5, airborne: false, clearance: 0, altitude: 10, submerged: 0, lava: 0,
      }, Number.NaN)
      expect(Number.isFinite(score.tempo)).toBe(true)
      expect(Number.isFinite(score.mood.intensity)).toBe(true)
      expect(Number.isFinite(score.synth.doppler)).toBe(true)

      const synth = new ScoreSynth(ctx, out, true, false)
      try {
        synth.setLevel(1, 0)
        synth.setLevel(0, -1)
        synth.whistler(10, Number.NaN, -50, 0, Number.NaN, Number.NaN)
        synth.chorus(10, Number.NaN, Number.NaN)
      } finally {
        synth.dispose()
      }
    } finally {
      score.dispose()
    }

    expect(repulsorHumGain(Number.NaN)).toBe(0)
    expect(repulsorHumGain(-5)).toBe(0)
  })
})
