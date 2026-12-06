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
