// #556: the cloud march's jitter must leave no dot pattern after the resolve's 3x3 tent. With a 2x2
// Bayer cell, every tent neighbourhood weighs the four sub-step phases equally, wherever it is centred.
import { describe, expect, it } from 'vitest'
import { cloudJitterPhase } from '../../src/fx/post/cloudTemporal'

const TENT = [[1, 2, 1], [2, 4, 2], [1, 2, 1]]

describe('cloud march jitter (#556)', () => {
  it('uses the four Bayer phases once in each 2x2 cell', () => {
    const phases = [cloudJitterPhase(0, 0), cloudJitterPhase(1, 0), cloudJitterPhase(0, 1), cloudJitterPhase(1, 1)].sort()
    expect(phases).toEqual([0, 0.25, 0.5, 0.75])
  })

  it('gives each phase exactly a quarter of every 3x3 tent neighbourhood', () => {
    for (let cy = 0; cy < 4; cy++) for (let cx = 0; cx < 4; cx++) {
      const share = new Map<number, number>()
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
        const phase = cloudJitterPhase(cx + i - 1 + 8, cy + j - 1 + 8)
        share.set(phase, (share.get(phase) ?? 0) + TENT[j][i] / 16)
      }
      for (const v of share.values()) expect(v).toBeCloseTo(0.25, 12)
      expect(share.size).toBe(4)
    }
  })
})
