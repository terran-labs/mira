import { describe, expect, it } from 'vitest'
import { DropVoice, dropLevel } from '../../src/audio/song/DropVoice'
import { dropStage, duration, rate, strokes } from '../../src/audio/song/sevenDrops'
import { stones } from '../../src/audio/song/stone'
import { dawnTimes, fitsCircle } from '../../src/world/creatures/dewCarriers/day'

describe('Seven Drops', () => {
  it('has a different hand available for every simultaneous strike and does not clip', () => {
    const hands = new Map<string, number>()
    for (const h of strokes) {
      const key = h.player + (h.type === 'Rib' ? 'rib' : 'pulse')
      expect(h.start - (hands.get(key) ?? -Infinity)).toBeGreaterThan(rate * .25)
      hands.set(key, h.start)
    }
    const [l, r] = stones(strokes)
    expect(l.length).toBe(duration * rate)
    expect(r.length).toBe(l.length)
    for (const channel of [l, r]) {
      let peak = 0
      for (let i = 0; i < channel.length; i++) peak = Math.max(peak, Math.abs(channel[i]))
      expect(peak).toBeGreaterThan(0)
      expect(peak).toBeLessThan(1)
    }
  })

  it('keeps a whole performance clear of the walk, even across noon and on a short day', () => {
    const m = { since: 0, rate: 0, hour: 0 }
    for (const day of [60, 420, 720]) {
      dawnTimes(6, 6, .5, day, m)
      expect(fitsCircle(m)).toBe(false)
    }
    // On a 420 second day the climb begins 225 seconds after
    // sunrise. There is time for a full take at 180, not at 210.
    dawnTimes(6 + 180 * 24 / 420, 6, .5, 420, m)
    expect(fitsCircle(m)).toBe(true)
    dawnTimes(18, 6, .5, 420, m)
    expect(fitsCircle(m)).toBe(false)
    dawnTimes(16, 6, .5, 60, m)
    expect(fitsCircle(m)).toBe(false)
    dawnTimes(17.99, 6, .5, 720, m)
    expect(fitsCircle(m)).toBe(true)
    dawnTimes(17.99, 6, .5, 0, m)
    expect(fitsCircle(m)).toBe(true)
    dawnTimes(6, 6, 0, 720, m)
    expect(fitsCircle(m)).toBe(true)
  })

  it('joins the playing bar through the world seam, then stops on mute or departure', () => {
    const starts: number[][] = []
    const param = { value: 0, setTargetAtTime(value: number) { this.value = value } }
    const node = { connect() { return node }, disconnect() {}, stop() {}, start(...args: number[]) { starts.push(args) },
      gain: param, frequency: { ...param }, Q: { ...param } }
    const ctx = { currentTime: 4, createGain: () => node, createBiquadFilter: () => node, createBufferSource: () => node, sampleRate: 48000 }
    const voice = new DropVoice(ctx as unknown as AudioContext, node as unknown as AudioNode)
    const here = { x: 511, y: 0, z: 1 }
    const previous = dropStage.circle
    try {
      dropStage.circle = { x: -511, y: 0, z: 0, start: 180 }
      Object.assign(voice, { sound: {} })
      voice.update(here, .45, 191, 1024)
      const normal = param.value
      voice.update(here, .45 * Math.SQRT2, 191, 1024)
      expect(param.value).toBeGreaterThan(normal)
      expect(starts).toEqual([[4, 11]])
      expect(voice.nearby).toBe(true)
      voice.update(here, 0, 191, 1024)
      expect(voice.nodeCount).toBe(0)
      expect(dropLevel(1)).toBeGreaterThan(dropLevel(12))
      expect(dropLevel(50)).toBeGreaterThan(0)
      expect(dropLevel(100)).toBe(0)
      Object.assign(voice, { sound: {} })
      voice.update(here, 1, 195, 1024)
      expect(starts[1]).toEqual([4, 15])
      voice.update(here, 1, 195, 1024, 0)
      expect(voice.nodeCount).toBe(0)
      dropStage.circle = undefined
      voice.update(here, 1, 196, 1024)
      expect(voice.nodeCount).toBe(0)
    } finally {
      voice.dispose()
      dropStage.circle = previous
    }
  })
})
