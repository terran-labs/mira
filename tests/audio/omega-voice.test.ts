// The Omega's electric voice (src/audio/omegaVoice.ts). Bugs these catch: a non-finite gain or
// frequency, which makes setTargetAtTime throw and stops the frame's whole audio update; a truck
// that hums in the lobby or while parked, costing the audio thread for nothing; a roof latch
// cut off by the graph unplugging under it.
import { afterEach, describe, expect, it } from 'vitest'
import { OmegaVoice, omegaMix, scheduleLatch, type OmegaMotion } from '../../src/audio/omegaVoice'
import { engineVolume, omegaBaseHz, omegaResonance, omegaShimmer, omegaSpanHz } from '../../src/audio/params'

afterEach(() => {
  engineVolume.value = engineVolume.def.default
  omegaBaseHz.value = omegaBaseHz.def.default
  omegaSpanHz.value = omegaSpanHz.def.default
  omegaResonance.value = omegaResonance.def.default
  omegaShimmer.value = omegaShimmer.def.default
})

const motion = (over: Partial<OmegaMotion> = {}): OmegaMotion => ({ speed: 0, throttle: 0, grounded: true, submerged: 0, roofOpen: 0, crab: 0, ...over })
const finite = (o: object) => Object.values(o).every(Number.isFinite)

/** A stand-in audio context: every param refuses a non-finite value, as the real one does, and connections are counted. */
function fakeContext() {
  const links: [object, object][] = [], scheduled: { kind: string; value: number; time: number }[] = []
  const param = (value: number) => {
    const p = {
      value,
      setTargetAtTime(v: number, t: number, c: number) { if (![v, t, c].every(Number.isFinite)) throw new TypeError('non-finite'); p.value = v },
      setValueAtTime(v: number, t: number) { if (![v, t].every(Number.isFinite)) throw new TypeError('non-finite'); scheduled.push({ kind: 'set', value: v, time: t }) },
      linearRampToValueAtTime(v: number, t: number) { if (![v, t].every(Number.isFinite)) throw new TypeError('non-finite'); scheduled.push({ kind: 'linear', value: v, time: t }) },
      exponentialRampToValueAtTime(v: number, t: number) { if (!(v > 0) || !Number.isFinite(t)) throw new RangeError('not positive'); scheduled.push({ kind: 'exponential', value: v, time: t }) },
      cancelScheduledValues() {},
    }
    return p
  }
  const node = (extra: object = {}) => {
    const n: Record<string, unknown> = {
      connect(to: object) { links.push([n, to]); return to },
      disconnect(to?: object) { for (let i = links.length - 1; i >= 0; i--) if (links[i][0] === n && (!to || links[i][1] === to)) links.splice(i, 1) },
      ...extra,
    }
    return n
  }
  let started = 0, stopped = 0
  const oscillators: Record<string, unknown>[] = []
  const context = {
    currentTime: 0,
    createOscillator: () => {
      const o = node({ type: 'sine', frequency: param(440), detune: param(0), start() { started++ }, stop() { stopped++ } })
      oscillators.push(o)
      return o
    },
    createGain: () => node({ gain: param(1) }),
    createBiquadFilter: () => node({ type: 'lowpass', frequency: param(350), Q: param(1) }),
  }
  const output = node()
  return { context: context as unknown as BaseAudioContext, output: output as unknown as AudioNode, links, scheduled, oscillators, counts: () => ({ started, stopped }), reaches: () => links.some(l => l[1] === output) }
}

describe('the Omega\'s mix', () => {
  it('is finite whatever it is given', () => {
    const odd = [0, 1e-9, -3, 30, 1e6, Infinity, -Infinity, NaN]
    for (const a of odd) for (const b of odd) {
      expect(finite(omegaMix(motion({ speed: a, throttle: b, submerged: a, roofOpen: b, crab: a, topSpeed: b }), a, true, b))).toBe(true)
      expect(finite(omegaMix(motion({ speed: b, throttle: a, grounded: false }), b, true))).toBe(true)
    }
  })

  it('is silent outside play, at zero volume, and parked with the pedal up', () => {
    const loud = motion({ speed: 20, throttle: 1, crab: 1 })
    for (const mix of [omegaMix(loud, 1, false), omegaMix(motion(), 0, true)]) expect(mix.hum + mix.whine + mix.roof + mix.servo).toBe(0)
    engineVolume.value = 0
    const muted = omegaMix(loud, 1, true)
    expect(muted.hum + muted.whine + muted.roof + muted.servo).toBe(0)
  })

  it('hums higher the faster it goes, and the note does not drop when the pedal lifts', () => {
    let last = 0
    for (let speed = 0; speed <= 42; speed += 2) { const pitch = omegaMix(motion({ speed, throttle: 1 }), 0, true).pitch; expect(pitch).toBeGreaterThan(last); last = pitch }
    expect(omegaMix(motion({ speed: 20, throttle: 0 }), 0, true).pitch).toBe(omegaMix(motion({ speed: 20, throttle: 1 }), 0, true).pitch)
    // Reverse sounds as forward does.
    expect(omegaMix(motion({ speed: -12, throttle: -1 }), 0, true).pitch).toBe(omegaMix(motion({ speed: 12, throttle: 1 }), 0, true).pitch)
  })

  it('whines only under torque, and louder with it', () => {
    expect(omegaMix(motion({ speed: 25, throttle: 0 }), 0, true).whine).toBe(0)
    const half = omegaMix(motion({ speed: 25, throttle: 0.5 }), 0, true).whine, full = omegaMix(motion({ speed: 25, throttle: 1 }), 0, true).whine
    expect(half).toBeGreaterThan(0); expect(full).toBeGreaterThan(half)
  })

  it('goes dull under water', () => {
    const dry = omegaMix(motion({ speed: 10, throttle: 1 }), 0, true).cutoff
    const half = omegaMix(motion({ speed: 10, throttle: 1, submerged: 0.5 }), 0, true).cutoff
    const wet = omegaMix(motion({ speed: 10, throttle: 1, submerged: 1 }), 0, true).cutoff
    expect(dry).toBeGreaterThan(10000); expect(half).toBeLessThan(dry); expect(wet).toBeLessThan(half); expect(wet).toBeLessThan(1000)
  })

  it('the roof whirs only while it moves, and the servos hum only while crabbing', () => {
    expect(omegaMix(motion({ roofOpen: 0.5 }), 0, true).roof).toBe(0)
    expect(omegaMix(motion({ roofOpen: 0.5 }), 0.7, true).roof).toBeGreaterThan(0)
    expect(omegaMix(motion({ roofOpen: 0.5 }), -0.7, true).roof).toBeGreaterThan(0)
    expect(omegaMix(motion({ speed: 5, throttle: 0.3 }), 0, true).servo).toBe(0)
    const servo = omegaMix(motion({ speed: 5, throttle: 0.3, crab: -1 }), 0, true)
    expect(servo.servo).toBeGreaterThan(0)
    // Faint: well under the hum it rides on.
    expect(servo.servo).toBeLessThan(servo.hum)
  })

  it('uses a deep resonant core without raw sawtooth buzz and keeps humCutoff warm (#500)', () => {
    const { context, output, oscillators } = fakeContext()
    const voice = new OmegaVoice(context, output)
    const types = oscillators.map(o => o.type)
    expect(types).not.toContain('sawtooth')
    expect(types.filter(t => t === 'triangle').length).toBeGreaterThanOrEqual(2)
    expect(types.filter(t => t === 'sine').length).toBeGreaterThanOrEqual(4)
    const cruise = omegaMix(motion({ speed: 20, throttle: 1 }), 0, true)
    const maxOut = omegaMix(motion({ speed: 42, throttle: 1 }), 0, true)
    expect(cruise.pitch).toBeGreaterThan(50)
    expect(cruise.pitch).toBeLessThan(90)
    expect(maxOut.humCutoff).toBeLessThan(1000)
    expect(cruise.whinePitch).toBeCloseTo(cruise.pitch * 4, 6)
    voice.dispose()
  })
})

describe('the roof latch', () => {
  it('is a click that rises, falls and returns to silence in a tenth of a second', () => {
    const { context, scheduled } = fakeContext()
    const gain = (context.createGain() as unknown as { gain: AudioParam }).gain
    const end = scheduleLatch(gain, 5, 0.2)
    expect(end).toBeCloseTo(5.1, 9)
    expect(scheduled.every((s, i) => Number.isFinite(s.value) && (i === 0 || s.time >= scheduled[i - 1].time))).toBe(true)
    expect(Math.max(...scheduled.map(s => s.value))).toBeCloseTo(0.2, 9)
    expect(scheduled[scheduled.length - 1].value).toBe(0)
    // At zero volume it schedules silence, and never an exponential ramp to nothing.
    scheduled.length = 0
    scheduleLatch(gain, 6, 0)
    expect(scheduled.every(s => s.value === 0)).toBe(true)
  })
})

describe('the Omega\'s voice', () => {
  it('costs nothing at rest: it is unplugged until the truck moves, and again once it has been quiet', () => {
    const { context, output, reaches } = fakeContext()
    const voice = new OmegaVoice(context, output)
    expect(voice.nodeCount).toBeGreaterThan(10)
    voice.update(motion(), 1 / 60, true, 0)
    expect(reaches()).toBe(false)
    voice.update(motion({ speed: 8, throttle: 1 }), 1 / 60, true, 1)
    expect(reaches()).toBe(true); expect(voice.connected).toBe(true)
    // Parked again: plugged through the fade, then unplugged.
    voice.update(motion(), 1 / 60, true, 2)
    expect(reaches()).toBe(true)
    voice.update(motion(), 1 / 60, true, 2.7)
    expect(reaches()).toBe(false)
    // And never plugged outside play, whatever the truck is doing.
    voice.update(motion({ speed: 30, throttle: 1, crab: 1 }), 1 / 60, false, 3)
    expect(reaches()).toBe(false)
  })

  it('survives any input without a non-finite value reaching a param', () => {
    const { context, output } = fakeContext()
    const voice = new OmegaVoice(context, output)
    const odd = [0, -1, 1e9, Infinity, -Infinity, NaN]
    let now = 0
    for (const a of odd) for (const b of odd) {
      expect(() => voice.update(motion({ speed: a, throttle: b, submerged: b, roofOpen: a, crab: b, topSpeed: a }), b, true, now += 0.02, a)).not.toThrow()
    }
  })

  it('latches when the roof arrives, open or shut, and stays plugged for the click', () => {
    const { context, output, scheduled, reaches } = fakeContext()
    const voice = new OmegaVoice(context, output)
    let now = 0
    voice.update(motion({ roofOpen: 0 }), 0.1, true, now)
    for (const roofOpen of [0.3, 0.6, 0.9]) voice.update(motion({ roofOpen }), 0.1, true, now += 0.1)
    expect(voice.last.roof).toBeGreaterThan(0)
    expect(scheduled).toHaveLength(0)
    voice.update(motion({ roofOpen: 1 }), 0.1, true, now += 0.1)
    expect(scheduled.length).toBeGreaterThan(0)
    expect(Math.max(...scheduled.map(s => s.value))).toBeGreaterThan(0)
    // The whir has stopped, the click is still sounding: the graph is still plugged.
    voice.update(motion({ roofOpen: 1 }), 0.05, true, now += 0.05)
    expect(voice.last.roof).toBe(0); expect(reaches()).toBe(true)
    // Sitting open is not an arrival.
    const count = scheduled.length
    voice.update(motion({ roofOpen: 1 }), 0.1, true, now += 0.1)
    expect(scheduled).toHaveLength(count)
    for (const roofOpen of [0.5, 0]) voice.update(motion({ roofOpen }), 0.1, true, now += 0.1)
    expect(scheduled.length).toBeGreaterThan(count)
  })

  it('stops and lets go of everything when disposed', () => {
    const { context, output, links, counts, reaches } = fakeContext()
    const voice = new OmegaVoice(context, output)
    voice.update(motion({ speed: 8, throttle: 1 }), 1 / 60, true, 1)
    voice.dispose(); voice.dispose()
    expect(counts().stopped).toBe(counts().started)
    expect(links).toHaveLength(0); expect(reaches()).toBe(false); expect(voice.nodeCount).toBe(0)
    expect(() => voice.update(motion({ speed: 8, throttle: 1 }), 1 / 60, true, 2)).not.toThrow()
  })
})
