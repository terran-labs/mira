/**
 * Blocking invariants for #1577 / #1355 deterministic zero-allocation combustion DSP and
 * distance-attenuated fire/lava audio integration.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultForChannel, params, planetaryAmbienceDensity, planetaryAmbienceVolume } from '../../shared/params'
import { combustionVolume, musicMuted, muted } from '../../src/audio/params'
import { noiseBuffer } from '../../src/audio/Engine'
import {
  CombustionDsp,
  buildCombustionLoopBuffer,
  encodeStereoWav16,
  type CombustionParams,
} from '../../src/audio/CombustionDsp'
import { PlanetaryMicroBeds, planetaryMicroBedMix } from '../../src/audio/PlanetaryMicroBeds'

function makeParam(initial = 1) {
  let value = initial
  return {
    get value() { return value },
    set value(v: number) { value = v },
    automationRate: 'a-rate' as AutomationRate,
    setValueAtTime: vi.fn((v: number) => { value = v }),
    setTargetAtTime: vi.fn((v: number) => { value = v }),
    linearRampToValueAtTime: vi.fn((v: number) => { value = v }),
    exponentialRampToValueAtTime: vi.fn((v: number) => { value = v }),
    cancelScheduledValues: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  }
}

function makeMockAudioContext(sampleRate = 48000) {
  const createdNodes: Array<{ connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = []
  const createdSources: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended: null | (() => void) }> = []
  const track = <T extends object>(extra: T) => {
    const n = { connect: vi.fn((d: unknown) => d), disconnect: vi.fn(), ...extra }
    createdNodes.push(n)
    return n
  }
  let now = 5
  const ctx = {
    sampleRate,
    get currentTime() { return now },
    set currentTime(t: number) { now = t },
    state: 'running' as AudioContextState,
    destination: track({}),
    createBuffer: (channels: number, length: number, rate: number) => {
      const chs = Array.from({ length: channels }, () => new Float32Array(length))
      return { length, numberOfChannels: channels, sampleRate: rate, getChannelData: (c: number) => chs[c] }
    },
    createGain: () => track({ gain: makeParam(1) }),
    createStereoPanner: () => track({ pan: makeParam(0) }),
    createOscillator: () => {
      const s = track({ type: 'sine' as OscillatorType, frequency: makeParam(440), detune: makeParam(0), start: vi.fn(), stop: vi.fn(), onended: null as null | (() => void) })
      createdSources.push(s)
      return s
    },
    createBufferSource: () => {
      const s = track({ buffer: null as unknown, loop: false, playbackRate: makeParam(1), start: vi.fn(), stop: vi.fn(), onended: null as null | (() => void) })
      createdSources.push(s)
      return s
    },
    createBiquadFilter: () => track({ type: 'lowpass' as BiquadFilterType, frequency: makeParam(350), Q: makeParam(1), context: { sampleRate } }),
  }
  return { ctx: ctx as unknown as AudioContext & { currentTime: number }, createdNodes, createdSources }
}

afterEach(() => {
  params.set(muted.def.id, false)
  params.set(musicMuted.def.id, false)
  params.set(combustionVolume.def.id, combustionVolume.def.default)
  params.set(planetaryAmbienceVolume.def.id, planetaryAmbienceVolume.def.default)
  params.set(planetaryAmbienceDensity.def.id, planetaryAmbienceDensity.def.default)
})

function rmsAndPeak(l: Float32Array, r: Float32Array) {
  let sumSq = 0, peak = 0, midSq = 0, sideSq = 0, diffSq = 0
  for (let i = 0; i < l.length; i++) {
    const a = l[i], b = r[i]
    expect(Number.isFinite(a) && Number.isFinite(b)).toBe(true)
    sumSq += 0.5 * (a * a + b * b)
    peak = Math.max(peak, Math.abs(a), Math.abs(b))
    const m = 0.5 * (a + b), s = 0.5 * (a - b)
    midSq += m * m
    sideSq += s * s
    if (i > 0) {
      const dl = a - l[i - 1], dr = b - r[i - 1]
      diffSq += 0.5 * (dl * dl + dr * dr)
    }
  }
  return {
    rms: Math.sqrt(sumSq / l.length),
    peak,
    stereoRatio: Math.sqrt(sideSq / Math.max(1e-12, midSq)),
    hfProxy: Math.sqrt(diffSq / Math.max(1e-12, sumSq)),
  }
}

describe('CombustionDsp (#1577)', () => {
  it('is strictly deterministic per seed and stays finite within clean headroom at 24/32/48 kHz', () => {
    for (const rate of [24000, 32000, 48000]) {
      const frames = Math.round(rate * 1.2)
      const p: CombustionParams = { intensity: 0.82, distance: 1.8, wind: 0.35, profile: 'hearth', gain: 1 }
      const aL = new Float32Array(frames), aR = new Float32Array(frames)
      const bL = new Float32Array(frames), bR = new Float32Array(frames)
      new CombustionDsp(rate, 1577).processBlock(aL, aR, p)
      new CombustionDsp(rate, 1577).processBlock(bL, bR, p)
      expect(aL).toEqual(bL)
      expect(aR).toEqual(bR)
      const stats = rmsAndPeak(aL, aR)
      expect(stats.rms).toBeGreaterThan(0.01)
      expect(stats.peak).toBeLessThan(0.75)
    }
  })

  it('outputs exact silence when intensity is zero and encodes valid stereo 16-bit WAV headers', () => {
    const dsp = new CombustionDsp(48000, 99)
    const l = new Float32Array(2048), r = new Float32Array(2048)
    dsp.processBlock(l, r, { intensity: 0, distance: 2, wind: 0.5, profile: 'volcanic', gain: 1 })
    expect(l.every(v => v === 0)).toBe(true)
    expect(r.every(v => v === 0)).toBe(true)

    const wav = encodeStereoWav16(l, r, 48000)
    expect(wav.byteLength).toBe(44 + 2048 * 4)
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe('RIFF')
    expect(String.fromCharCode(...wav.subarray(8, 12))).toBe('WAVE')
  })

  it('attenuates level, absorbs high frequencies, and narrows stereo width with listener distance', () => {
    const frames = 48000 * 2
    const nearL = new Float32Array(frames), nearR = new Float32Array(frames)
    const farL = new Float32Array(frames), farR = new Float32Array(frames)
    new CombustionDsp(48000, 1577).processBlock(nearL, nearR, { intensity: 0.85, distance: 1.5, wind: 0.3, profile: 'hearth' })
    new CombustionDsp(48000, 1577).processBlock(farL, farR, { intensity: 0.85, distance: 22, wind: 0.3, profile: 'hearth' })
    const near = rmsAndPeak(nearL, nearR)
    const far = rmsAndPeak(farL, farR)
    expect(far.rms).toBeLessThan(near.rms * 0.4)
    expect(far.hfProxy).toBeLessThan(near.hfProxy)
    expect(far.stereoRatio).toBeLessThan(near.stereoRatio * 0.5)
  })

  it('builds seamless non-silent stereo loop buffers for both hearth and volcanic profiles', () => {
    const { ctx } = makeMockAudioContext(48000)
    for (const profile of ['hearth', 'volcanic'] as const) {
      const buf = buildCombustionLoopBuffer(ctx, profile, 1.5, 1577)
      expect(buf.numberOfChannels).toBe(2)
      const stats = rmsAndPeak(buf.getChannelData(0), buf.getChannelData(1))
      expect(stats.rms).toBeGreaterThan(0.01)
      expect(stats.peak).toBeLessThan(0.75)
    }
  })
})

describe('PlanetaryMicroBeds combustion audio integration (#1577 / #1355)', () => {
  it('registers audio.combustion as client-scoped with identical beta/production default', () => {
    expect('betaDefault' in combustionVolume.def).toBe(false)
    expect(combustionVolume.def.scope).toBe('client')
    expect(defaultForChannel(combustionVolume.def, 'production')).toBe(1)
    expect(defaultForChannel(combustionVolume.def, 'beta')).toBe(1)
    expect(params.snapshot('world')).not.toHaveProperty(combustionVolume.def.id)
  })

  it('drives combustion audio near Yeti campfires and Volcanic lava, sleeps via IdlePlug when far, and cleans up on dispose', () => {
    const nearHearth = planetaryMicroBedMix({
      biome: 'ice', wind: 0.25, lavaProximity: 0, hearthProximity: 0.85, submerged: 0, enabled: true,
    })
    expect(nearHearth.combustionGain).toBeGreaterThan(0.03)
    expect(nearHearth.combustionGain).toBeLessThanOrEqual(0.16)
    expect(nearHearth.combustionProfile).toBe('hearth')
    expect(nearHearth.emberRate).toBeGreaterThan(0)

    const nearLava = planetaryMicroBedMix({
      biome: 'volcanic', wind: 0.4, lavaProximity: 0.9, hearthProximity: 0, submerged: 0, enabled: true,
    })
    expect(nearLava.combustionGain).toBeGreaterThan(0.03)
    expect(nearLava.combustionProfile).toBe('volcanic')

    // Music mute leaves combustion ambience alive; Master mute, submerged, or combustion=0 silences it.
    params.set(musicMuted.def.id, true)
    expect(planetaryMicroBedMix({
      biome: 'ice', wind: 0.25, lavaProximity: 0, hearthProximity: 0.85, submerged: 0, enabled: true,
    }).combustionGain).toBeGreaterThan(0.03)

    params.set(muted.def.id, true)
    expect(planetaryMicroBedMix({
      biome: 'ice', wind: 0.25, lavaProximity: 0, hearthProximity: 0.85, submerged: 0, enabled: true,
    }).combustionGain).toBe(0)
    params.set(muted.def.id, false)

    expect(planetaryMicroBedMix({
      biome: 'ice', wind: 0.25, lavaProximity: 0, hearthProximity: 0.85, submerged: 0.5, enabled: true,
    }).combustionGain).toBe(0)

    params.set(combustionVolume.def.id, 0)
    expect(planetaryMicroBedMix({
      biome: 'ice', wind: 0.25, lavaProximity: 0, hearthProximity: 0.85, submerged: 0, enabled: true,
    }).combustionGain).toBe(0)
    params.set(combustionVolume.def.id, 1)

    // Lifecycle & IdlePlug sleep: connects near hearth, unplugs after idle hold when far away, disposes cleanly.
    const { ctx } = makeMockAudioContext(48000)
    const beds = new PlanetaryMicroBeds(ctx, ctx.createGain(), noiseBuffer(ctx), 1577)
    expect(beds.combustionConnected).toBe(false)
    beds.update({ biome: 'ice', wind: 0.2, lavaProximity: 0, hearthProximity: 0.8, submerged: 0, enabled: true }, 10)
    expect(beds.combustionConnected).toBe(true)
    beds.update({ biome: 'ice', wind: 0.2, lavaProximity: 0, hearthProximity: 0, submerged: 0, enabled: true }, 10.1)
    beds.update({ biome: 'ice', wind: 0.2, lavaProximity: 0, hearthProximity: 0, submerged: 0, enabled: true }, 13.0)
    expect(beds.combustionConnected).toBe(false)
    beds.dispose()
    expect(beds.nodeCount).toBe(0)
  })
})
