/**
 * Regression tests for AudioWorklet parameter nominal bounds in ScoreSynth.
 *
 * Catches Chrome console clamp spam such as:
 *   AudioWorkletNode("choir").women.setTargetAtTime value 1.03682 outside nominal range [0, 1]
 * triggered at high altitude on biomes whose soundscape profile sets `layerTrims.choir > 1`,
 * as well as any future out-of-range targets on `choir` (`men`, `women`, `open`) or `hall`
 * (`decay`, `damping`) across all biomes, moods, arcs, and boosted trims.
 */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { LAYERS, ScoreSynth, WORKLET_PARAM_RANGES, type Arc, type Layer } from '../../src/audio/score/ScoreSynth'
import { SOUNDSCAPE_CATALOG } from '../../src/audio/score/soundscapes'
import type { Levels } from '../../src/audio/score/Composer'

interface ParamDescriptor {
  name: string
  minValue: number
  maxValue: number
}

function loadWorkletDescriptors(file: string): Record<string, readonly [number, number]> {
  const code = readFileSync(new URL(`../../src/audio/score/${file}`, import.meta.url), 'utf8')
  const registered: Record<string, ParamDescriptor[]> = {}
  const sandbox = {
    AudioWorkletProcessor: class {},
    registerProcessor: (name: string, ctor: { parameterDescriptors?: ParamDescriptor[] }) => {
      registered[name] = ctor.parameterDescriptors ?? []
    },
    sampleRate: 48000,
    currentFrame: 0,
    currentTime: 0,
  }
  vm.runInNewContext(code, sandbox)
  const out: Record<string, readonly [number, number]> = {}
  for (const list of Object.values(registered)) {
    for (const d of list) out[d.name] = [d.minValue, d.maxValue]
  }
  return out
}

interface RecordingParam {
  readonly minValue: number
  readonly maxValue: number
  readonly calls: number[]
  setTargetAtTime(v: number): void
  setValueAtTime(v: number): void
  cancelScheduledValues(): void
}

function recordingParam(minValue = -3.4e38, maxValue = 3.4e38): RecordingParam {
  const calls: number[] = []
  return {
    minValue,
    maxValue,
    calls,
    setTargetAtTime(v: number) { calls.push(v) },
    setValueAtTime(v: number) { calls.push(v) },
    cancelScheduledValues() {},
  }
}

function makeFakeSynth(sampleRate = 32000) {
  const gainNode = () => ({ gain: recordingParam() })
  const panNode = () => ({ pan: recordingParam(-1, 1) })
  const plug = () => ({ step() {} })
  const choirParams = new Map<string, RecordingParam>([
    ['men', recordingParam(0, 1)],
    ['women', recordingParam(0, 1)],
    ['open', recordingParam(0, 1)],
  ])
  const hallParams = new Map<string, RecordingParam>([
    ['decay', recordingParam(0.2, 30)],
    ['damping', recordingParam(0, 0.95)],
  ])
  const padFilter = {
    frequency: recordingParam(0, sampleRate * 0.5),
    Q: recordingParam(0.0001, 1000),
  }
  const trim = Object.fromEntries(LAYERS.map(l => [l, 1])) as Record<Layer, number>
  const synth = Object.assign(Object.create(ScoreSynth.prototype), {
    context: { currentTime: 10, sampleRate },
    parked: false,
    parkAt: Infinity,
    out: { disconnect() {} },
    trim,
    themedWorld: false,
    hushAt: Infinity,
    dry: gainNode(),
    swell: gainNode(),
    padBus: gainNode(),
    padFilter,
    droneGain: gainNode(),
    drone: [{ detune: recordingParam() }, { detune: recordingParam() }, { detune: recordingParam() }],
    droneVoices: [gainNode(), gainNode(), gainNode()],
    stringPan: panNode(),
    brassPan: panNode(),
    bellPan: panNode(),
    organPan: panNode(),
    choirGain: gainNode(),
    highChoirGain: gainNode(),
    choirPlug: plug(),
    highChoirPlug: plug(),
    choir: { parameters: choirParams },
    shimmerOut: gainNode(),
    stringBus: gainNode(),
    tagBus: gainNode(),
    weatherBus: gainNode(),
    climb() {},
    organGain: gainNode(),
    haloGain: gainNode(),
    arpBus: gainNode(),
    bassBus: gainNode(),
    bassDrive: gainNode(),
    bassTrim: gainNode(),
    organPlug: plug(),
    haloPlug: plug(),
    arpPlug: plug(),
    bassPlug: plug(),
    drumBus: gainNode(),
    leadBus: gainNode(),
    airBus: gainNode(),
    leadPlug: plug(),
    airPlug: plug(),
    airLevel: { update() {} },
    air: 1,
    wind: 0,
    pluckBus: gainNode(),
    glassBus: gainNode(),
    brassBus: gainNode(),
    bellBus: gainNode(),
    reverbSend: gainNode(),
    hall: { parameters: hallParams },
    lite: false,
    braamUntil: -1,
    drumPlug: plug(),
    drumVerbPlug: plug(),
    riserPlug: plug(),
    boomPlug: plug(),
    crashPlug: plug(),
    beepPlug: plug(),
    brassPlug: plug(),
    bellPlug: plug(),
    tagPlug: plug(),
    weatherPlug: plug(),
    stringPlug: plug(),
    lvlTargets: new Float64Array(42).fill(NaN),
  }) as ScoreSynth
  return { synth, choirParams, hallParams, padFilter, trim }
}

describe('ScoreSynth AudioWorklet parameter bounds', () => {
  it('matches every declared parameterDescriptors range in choir, hall, and shimmer worklets', () => {
    expect(loadWorkletDescriptors('choir.worklet.js')).toEqual(WORKLET_PARAM_RANGES.choir)
    expect(loadWorkletDescriptors('hall.worklet.js')).toEqual(WORKLET_PARAM_RANGES.hall)
    expect(loadWorkletDescriptors('shimmer.worklet.js')).toEqual(WORKLET_PARAM_RANGES.shimmer)
  })

  it('keeps choir, hall, and filter targets strictly inside nominal bounds across all biomes, high altitude, and boosted trims', () => {
    const { synth, choirParams, hallParams, padFilter, trim } = makeFakeSynth(32000)
    const highFlight: Levels = {
      bpm: 112, pad: 1, drone: 1, arp: 1, bass: 1, drums: 1, lead: 1, choir: 1, air: 1, brightness: 1, drive: 1,
    }
    const quiet: Levels = {
      bpm: 84, pad: 0, drone: 0, arp: 0, bass: 0, drums: 0, lead: 0, choir: 0, air: 0, brightness: 0, drive: 0,
    }

    let t = 1
    for (const variations of Object.values(SOUNDSCAPE_CATALOG)) {
      for (const profile of variations) {
        for (const choirTrim of [1, 1.5, 2.0]) {
          trim.choir = choirTrim
          const arcs: Arc[] = [
            { tension: 1, release: 1, travel: 1, profile, warmth: 0 },
            { tension: 0.9, release: 0, travel: 0.8, profile, warmth: 1 },
            { tension: 0, release: 0, profile, lobby: { pad: 1, pluck: 1, glass: 1, shimmer: 1, hall: 1 } },
          ]
          for (const arc of arcs) {
            synth.setLevels(highFlight, 1, 1, arc, t++)
            synth.setLevels(quiet, 0, 0, arc, t++)
          }
        }
      }
    }

    // Also test extreme synthetic hall values (beyond 0.2..30 and 0..0.95) and non-finite inputs.
    const extremeProfile = {
      ...SOUNDSCAPE_CATALOG.alpine[0],
      hallDecayScale: 10,
      hallDamping: 1.5,
      padCutoffScale: 8,
    }
    synth.setLevels(highFlight, 1, 1, { tension: 1, release: 1, travel: 1, profile: extremeProfile, warmth: 0 }, t++)
    const tinyHallProfile = { ...SOUNDSCAPE_CATALOG.alpine[0], hallDecayScale: 0, hallDamping: -0.5 }
    synth.setLevels(quiet, 0, 0, { tension: 0, release: 0, travel: 0, profile: tinyHallProfile }, t++)

    for (const [name, p] of choirParams) {
      expect(p.calls.length, `choir.${name} was never updated`).toBeGreaterThan(0)
      for (const v of p.calls) {
        expect(Number.isFinite(v), `choir.${name} non-finite`).toBe(true)
        expect(v, `choir.${name} below min`).toBeGreaterThanOrEqual(p.minValue)
        expect(v, `choir.${name} above max`).toBeLessThanOrEqual(p.maxValue)
      }
    }
    for (const [name, p] of hallParams) {
      expect(p.calls.length, `hall.${name} was never updated`).toBeGreaterThan(0)
      for (const v of p.calls) {
        expect(Number.isFinite(v), `hall.${name} non-finite`).toBe(true)
        expect(v, `hall.${name} below min`).toBeGreaterThanOrEqual(p.minValue)
        expect(v, `hall.${name} above max`).toBeLessThanOrEqual(p.maxValue)
      }
    }
    for (const hz of padFilter.frequency.calls) {
      expect(Number.isFinite(hz)).toBe(true)
      expect(hz).toBeGreaterThan(0)
      expect(hz).toBeLessThanOrEqual(padFilter.frequency.maxValue)
    }
  })
})
