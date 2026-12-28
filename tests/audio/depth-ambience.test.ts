import { describe, expect, it, vi } from 'vitest'
import { UnderwaterAmbience, underwaterLayers } from '../../src/audio/UnderwaterAmbience'
import { depthRamp, underwaterLook } from '../../src/world/water/waterEffectsMath'

describe('underwater depth', () => {
  it('keeps reefs shallow, calls deep, and hull strain responsive to descent', () => {
    expect(underwaterLayers(3, 2, 0, true).shrimp).toBeGreaterThan(0)
    expect(underwaterLayers(3, 30, 0, true).shrimp).toBe(0)
    expect(underwaterLayers(30, 2, 2, true).whale).toBeGreaterThan(0)
    expect(underwaterLayers(30, 2, 2, true).creak).toBeGreaterThan(underwaterLayers(30, 2, 0, true).creak)
    for (const d of [-1, 0, NaN, Infinity]) expect(Object.values(underwaterLayers(d, NaN, Infinity, true))).toEqual([0, 0, 0])
    expect(Object.values(underwaterLayers(30, 2, 5, false))).toEqual([0, 0, 0])
  })

  it('disposes sounding and echoing voices on a world change', () => {
    const param = () => ({ setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn() })
    const node = () => ({ connect: vi.fn(n => n), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), gain: param(), frequency: param(), Q: {}, delayTime: {} })
    const nodes: ReturnType<typeof node>[] = []
    const create = () => { const n = node(); nodes.push(n); return n }
    const ctx = { currentTime: 0, createOscillator: create, createBufferSource: create, createGain: create, createBiquadFilter: create, createDelay: create }
    const voice = new UnderwaterAmbience(ctx as unknown as AudioContext, node() as unknown as AudioNode, {} as AudioBuffer, 4)
    voice.update(3, 1, 1)
    ctx.currentTime = 1
    voice.update(32, 2, 1)
    ctx.currentTime = 40
    voice.update(32, 2, 1)
    expect(nodes.some(n => n.start.mock.calls.length)).toBe(true)
    voice.dispose()
    for (const n of nodes) expect(n.disconnect).toHaveBeenCalledOnce()
  })

  it('takes over the distant call mid-song, follows the mouth across a seam and lets the reef resume', () => {
    const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn() })
    const node = () => ({ type: '', connect: vi.fn(n => n), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), gain: param(), frequency: param(), Q: param(), delayTime: {}, setPeriodicWave: vi.fn() })
    const calls: ReturnType<typeof node>[] = []
    const pan = { ...node(), positionX: param(), positionY: param(), positionZ: param() }
    const ctx = {
      currentTime: 0, createPanner: () => pan, createPeriodicWave: vi.fn(), createGain: node,
      createOscillator: () => { const n = node(); calls.push(n); return n },
      createBiquadFilter: node, createDelay: node,
    }
    const bed = new UnderwaterAmbience(ctx as unknown as AudioContext, node() as unknown as AudioNode, {} as AudioBuffer, 4)
    const deep = () => bed.update(28, 20, 1, { marine: true })
    deep()
    ctx.currentTime = 29
    deep()
    const distantCalls = () => calls.filter(n => n.type === 'triangle' && !n.setPeriodicWave.mock.calls.length)
    const distant = distantCalls()[0]
    expect(distant).toBeDefined()
    const song = { singer: 0, x: 1023, y: 0, z: 0, seconds: 5, duration: 13, amplitude: 1, hz: 83,
      other: { x: 965, y: 0, z: 6 }, throat: .6, night: 1, restingHz: 83, elapsed: 18 }
    const extras = { song, listener: { x: -1020, y: 2, z: 0 }, mouth: { x: 1022, y: 6, z: 3 }, size: 2048, marine: true }
    bed.update(0, 20, 1, extras)
    expect(distant.stop).toHaveBeenCalledTimes(2)
    expect(pan.positionX.setTargetAtTime.mock.calls[0][0]).toBe(-1026)
    const singer = calls.find(n => n.setPeriodicWave.mock.calls.length)!
    expect(singer.setPeriodicWave).toHaveBeenCalledOnce()
    song.hz = 99
    ctx.currentTime += 8
    bed.update(28, 20, 1, extras)
    expect(singer.frequency.setTargetAtTime.mock.calls.at(-1)![0]).toBe(song.hz)
    for (let i = 0; i < 40; i++) { ctx.currentTime++; bed.update(28, 20, 1, extras) }
    expect(singer.stop).not.toHaveBeenCalled()
    expect(distantCalls()).toHaveLength(1)
    ctx.currentTime += 1 / 60
    deep()
    expect(singer.stop).toHaveBeenCalledOnce()
    // Let the reef scheduler wake after the last singing frame, then give
    // the first distant call its full random delay.
    for (let i = 0; i < 30; i++) { ctx.currentTime++; deep() }
    expect(distantCalls()).toHaveLength(2)
    bed.dispose()
  })

  it('tears down looping vent and sea-cave beds after surfacing and makes double dispose idempotent', () => {
    const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn() })
    const node = () => ({ connect: vi.fn(n => n), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), gain: param(), frequency: param(), Q: param(), delayTime: param() })
    const sources: ReturnType<typeof node>[] = []
    const ctx = {
      currentTime: 0,
      createOscillator: () => node(),
      createBufferSource: () => { const s = node(); sources.push(s); return s },
      createGain: () => node(),
      createBiquadFilter: () => node(),
      createDelay: () => node(),
    }
    const voice = new UnderwaterAmbience(ctx as unknown as AudioContext, node() as unknown as AudioNode, {} as AudioBuffer, 7)
    voice.update(20, 4, 1, { ventProximity: 0.9, seaCaveEnclosure: 0.8, marine: true })
    expect(sources.length).toBeGreaterThanOrEqual(2)
    // Surface above water and advance past the 1.2 s settle window.
    ctx.currentTime = 1
    voice.update(0, 20, 1, { ventProximity: 0, seaCaveEnclosure: 0, marine: false })
    ctx.currentTime = 2.5
    voice.update(0, 20, 1, { ventProximity: 0, seaCaveEnclosure: 0, marine: false })
    expect(sources[0].stop).toHaveBeenCalledOnce()
    expect(sources[1].stop).toHaveBeenCalledOnce()
    expect(() => { voice.dispose(); voice.dispose() }).not.toThrow()
  })

  it('blends continuously and retains the shipped look with the preview off', () => {
    for (const [start, end] of [[5, 17], [18, 32]]) {
      let previous = 0
      for (let d = 0; d <= 40; d += .1) {
        const weight = depthRamp(d, start, end)
        expect(weight).toBeGreaterThanOrEqual(previous)
        expect(weight).toBeLessThanOrEqual(1)
        expect(weight - previous).toBeLessThan(.02)
        previous = weight
      }
      expect(previous).toBe(1)
    }
    expect(underwaterLook(32, undefined, undefined, 0)).toEqual(underwaterLook(32))
    const shallow = underwaterLook(3, undefined, undefined, 1)
    const twilight = underwaterLook(16, undefined, undefined, 1)
    const abyss = underwaterLook(32, undefined, undefined, 1)
    expect(shallow.transmission).toBeGreaterThan(twilight.transmission)
    expect(twilight.transmission).toBeGreaterThan(abyss.transmission)
    expect(abyss.transmission).toBeGreaterThan(0)
    expect(abyss.blue).toBeGreaterThan(0)
  })
})
