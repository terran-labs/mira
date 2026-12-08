import { expect, it, vi } from 'vitest'
import { synthHoverJump } from '../../src/audio/VehicleCues'

it.each(['natural', 'cancelled'])('bounds and disconnects the air and hull voices on %s completion', mode => {
  const param = () => ({
    value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(),
  })
  const node = () => ({
    connect: vi.fn(n => n), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: undefined as (() => void) | undefined,
    gain: param(), frequency: param(), Q: param(),
  })
  const nodes: ReturnType<typeof node>[] = []
  const create = () => { const n = node(); nodes.push(n); return n }
  const air = node(), hull = node(), ended = vi.fn()
  const context = { currentTime: 7, createGain: create, createBiquadFilter: create, createOscillator: create, createBufferSource: create }
  const cancel = synthHoverJump(context as unknown as BaseAudioContext, air as unknown as AudioNode,
    hull as unknown as AudioNode, {} as AudioBuffer, ended, 0.5)
  expect(nodes.some(n => n.connect.mock.calls.some(([target]) => target === air))).toBe(true)
  expect(nodes.some(n => n.connect.mock.calls.some(([target]) => target === hull))).toBe(true)
  const sources = nodes.filter(n => n.start.mock.calls.length > 0)
  expect(sources.length).toBeGreaterThan(0)
  for (const n of sources) {
    const expires = n.stop.mock.calls[0]?.[0]
    expect(expires).toBeGreaterThan(context.currentTime)
    expect(expires).toBeLessThan(context.currentTime + 1)
  }
  for (const { gain, frequency } of nodes) {
    for (const p of [gain, frequency]) {
      for (const [value, time] of [...p.setValueAtTime.mock.calls, ...p.linearRampToValueAtTime.mock.calls, ...p.exponentialRampToValueAtTime.mock.calls]) {
        expect(Number.isFinite(value) && Number.isFinite(time)).toBe(true)
      }
    }
  }
  const finished = sources.find(n => n.onended)!.onended!
  if (mode === 'natural') finished()
  else cancel()
  finished()
  cancel()
  expect(ended).toHaveBeenCalledOnce()
  for (const n of nodes) expect(n.disconnect).toHaveBeenCalledOnce()
})
