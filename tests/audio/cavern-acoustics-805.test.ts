import { describe, expect, it, vi } from 'vitest'
import { CavernAcoustics, cavernAcousticsAt } from '../../src/audio/CavernAcoustics'
import type { AudioTerrain } from '../../src/audio/WorldAudio'
import type { CavernPlacement } from '../../src/world/terrain/caves/cavernShape'

function makeParam(initial = 0) {
  const calls: Array<{ method: string; args: number[] }> = []
  return {
    value: initial,
    calls,
    automationRate: 'a-rate',
    setValueAtTime: vi.fn(function (this: { value: number }, v: number, t: number) {
      this.value = v
      calls.push({ method: 'setValueAtTime', args: [v, t] })
    }),
    linearRampToValueAtTime: vi.fn(function (this: { value: number }, v: number, t: number) {
      this.value = v
      calls.push({ method: 'linearRampToValueAtTime', args: [v, t] })
    }),
    exponentialRampToValueAtTime: vi.fn(function (this: { value: number }, v: number, t: number) {
      this.value = v
      calls.push({ method: 'exponentialRampToValueAtTime', args: [v, t] })
    }),
    setTargetAtTime: vi.fn(function (this: { value: number }, v: number, t: number, tc: number) {
      this.value = v
      calls.push({ method: 'setTargetAtTime', args: [v, t, tc] })
    }),
    cancelScheduledValues: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  }
}

function makeMockAudioContext(sampleRate = 48000) {
  const nodes: Array<{
    kind: string
    type: string
    onended: (() => void) | null
    gain: ReturnType<typeof makeParam>
    frequency: ReturnType<typeof makeParam>
    Q: ReturnType<typeof makeParam>
    delayTime: ReturnType<typeof makeParam>
    pan: ReturnType<typeof makeParam>
    connect: ReturnType<typeof vi.fn>
    disconnect: ReturnType<typeof vi.fn>
    start: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
  }> = []

  const makeNode = (kind: string) => {
    const n = {
      kind,
      type: 'lowpass',
      buffer: null as AudioBuffer | null,
      loop: false,
      onended: null as (() => void) | null,
      gain: makeParam(0),
      frequency: makeParam(440),
      Q: makeParam(1),
      delayTime: makeParam(0),
      pan: makeParam(0),
      connect: vi.fn(function (target: unknown) { return target }),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }
    nodes.push(n)
    return n
  }

  const ctx = {
    currentTime: 0,
    sampleRate,
    createGain: () => makeNode('gain'),
    createBiquadFilter: () => makeNode('biquad'),
    createDelay: () => makeNode('delay'),
    createBufferSource: () => makeNode('bufferSource'),
    createOscillator: () => makeNode('oscillator'),
    createStereoPanner: () => makeNode('panner'),
    createChannelMerger: () => makeNode('merger'),
    createBuffer: (_ch: number, len: number) => ({
      length: len,
      numberOfChannels: 1,
      sampleRate,
      getChannelData: () => new Float32Array(len),
    }),
  }

  return { ctx: ctx as unknown as AudioContext, nodes }
}

function makeCavernWithDescent(): CavernPlacement {
  const groundHeights = new Float32Array(40 * 40).fill(72)
  const groundVolcanic = new Float32Array(40 * 40).fill(0)
  return {
    x: 0,
    z: 0,
    y: 22,
    dirX: 1,
    dirZ: 0,
    length: 96,
    bend: 0,
    tunnelHalf: 6.5,
    tunnelHeight: 7,
    chamberS: 60,
    chamberLong: 16,
    chamberWide: 15,
    chamberHeight: 11,
    apron: 12,
    portal: 14,
    centreX: 52,
    centreZ: 0,
    clearRadius: 110,
    seed: 805,
    hasCrystals: true,
    ground: { ix0: 480, iz0: 492, nx: 40, nz: 40, heights: groundHeights, volcanic: groundVolcanic },
    descent: {
      startS: 62,
      levelS: 88,
      drop: 8,
      bend: 0,
      cathedral: true,
    },
  }
}

describe('Track C cathedral acoustics, Nyquist clamping, and procedural drips (#805)', () => {
  it('scales cathedral feedback smoothly with chamber size and boosts scale in rear cathedral descents', () => {
    const cavern = makeCavernWithDescent()
    const terrain = {
      size: 4096,
      heightAt: () => 22,
      data: { size: 4096, cell: 4, caverns: [cavern] },
      thermalVentSites: () => [],
    } as unknown as AudioTerrain

    const rearCathedral = cavernAcousticsAt(terrain, { x: 80, y: 18, z: 0 })
    expect(rearCathedral.enclosure).toBeGreaterThan(0.85)
    expect(rearCathedral.scale).toBeGreaterThan(0.85)

    const { ctx } = makeMockAudioContext(48000)
    const cav = new CavernAcoustics(ctx, ctx.createGain(), ctx.createBuffer(1, 512, 48000))
    cav.update(1, 0.18, 0, true, 0.6, 1)
    const tightFb = cav.cathFeedback
    cav.update(1, 0.96, 1, true, 0.6, 2)
    const cathFb = cav.cathFeedback

    expect(cathFb).toBeGreaterThan(tightFb)
    expect(cathFb).toBeLessThan(0.78)
    cav.dispose()
  })

  it('clamps every BiquadFilter and Oscillator frequency to Nyquist on low-sample-rate AudioContexts', () => {
    for (const rate of [8000, 22050]) {
      const nyquist = rate * 0.5
      const { ctx, nodes } = makeMockAudioContext(rate)
      const cav = new CavernAcoustics(ctx, ctx.createGain(), ctx.createBuffer(1, 512, rate))

      // Step enough time inside a cathedral so reverb filters update AND procedural drips spawn.
      for (let t = 0; t <= 12; t += 0.5) {
        cav.update(1, 0.95, 1, true, 0.8, t)
      }
      expect(cav.dripCount).toBeGreaterThan(0)

      for (const n of nodes) {
        if (n.kind === 'biquad' || n.kind === 'oscillator') {
          expect(n.frequency.value).toBeLessThanOrEqual(nyquist)
          expect(n.frequency.value).toBeGreaterThanOrEqual(0)
          for (const c of n.frequency.calls) {
            expect(Number.isFinite(c.args[0])).toBe(true)
            expect(c.args[0]).toBeLessThanOrEqual(nyquist)
            expect(Number.isFinite(c.args[1])).toBe(true)
          }
        }
      }
      cav.dispose()
    }
  })

  it('spawns procedural water drips strictly indoors, caps polyphony, and disconnects every node on dispose()', () => {
    const { ctx, nodes } = makeMockAudioContext(48000)
    const cav = new CavernAcoustics(ctx, ctx.createGain(), ctx.createBuffer(1, 512, 48000))

    // Outdoors: strictly 0 drips ever scheduled.
    for (let t = 0; t <= 15; t += 0.5) {
      cav.update(0, 0.9, 1, true, 0.8, t)
    }
    expect(cav.dripCount).toBe(0)

    // Indoors: drips spawn, bounded by polyphony cap (<= 2 concurrent active drips if onended has not fired).
    const baseNodeCount = cav.nodeCount
    for (let t = 16; t <= 36; t += 0.5) {
      cav.update(1, 0.9, 1, true, 0.8, t)
    }
    expect(cav.dripCount).toBe(2) // capped at MAX_ACTIVE_DRIPS while previous mock drips have not fired onended
    expect(cav.nodeCount).toBeGreaterThan(baseNodeCount)

    // Firing onended on the first transient drip cleans up its nodes and frees a polyphony slot.
    const dripOscs = nodes.filter(n => n.kind === 'oscillator' && n.onended !== null)
    expect(dripOscs.length).toBe(2)
    dripOscs[0].onended?.()
    expect(cav.nodeCount).toBeLessThan(baseNodeCount + 6)

    // Non-finite `now` never throws or writes NaN timestamps.
    expect(() => cav.update(1, 0.5, 0, true, 0.5, NaN)).not.toThrow()
    expect(() => cav.update(1, 0.5, 0, true, 0.5, -Infinity)).not.toThrow()

    // dispose() disconnects EVERY owned and active transient node.
    const owned = nodes.slice(1)
    cav.dispose()
    expect(cav.nodeCount).toBe(0)
    for (const n of owned) {
      expect(n.disconnect).toHaveBeenCalled()
    }
  })
})
