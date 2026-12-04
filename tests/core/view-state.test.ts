import { describe, expect, it } from 'vitest'
import { COVERED_TICK_MS, coveredTickDue, viewState } from '../../src/core/renderOptions'
import { QualityGovernor, frameCapMs } from '../../src/core/quality'

const shell = (...names: string[]) => ({ contains: (name: string) => names.includes(name) })

describe('view state from the shell', () => {
  it('judges and draws only what the player can see', () => {
    expect(viewState(null)).toBe('playing')
    expect(viewState(shell('is-playing', 'is-galaxy'))).toBe('playing')
    // The plain lobby shows the world behind it.
    expect(viewState(shell())).toBe('lobby')
    // The galaxy hides it, except while descending into it.
    expect(viewState(shell('is-galaxy'))).toBe('covered')
    expect(viewState(shell('is-galaxy', 'is-descending'))).toBe('lobby')
  })
})

describe('governor in the lobby', () => {
  it('never steps down on frames it is told not to judge, however slow', () => {
    const judged = new QualityGovernor({ level: 2 }), spared = new QualityGovernor({ level: 2 })
    let judgedChanges = 0, sparedChanges = 0
    // A minute of 12 fps: the galaxy over the world on a middling device.
    for (let i = 0; i < 720; i++) {
      if (judged.sample(83, true)) judgedChanges++
      if (spared.sample(83, false)) sparedChanges++
    }
    expect(judgedChanges).toBeGreaterThan(0)
    expect(sparedChanges).toBe(0); expect(spared.level).toBe(2); expect(spared.rung).toBe(0)
  })
})

describe('the loop behind the opaque galaxy', () => {
  it('ticks about thirty times a second, or at a slower frame cap', () => {
    expect(COVERED_TICK_MS).toBe(30)
    // 120 Hz animation frames: the fourth frame after a tick is the next tick; 60 Hz: the second.
    expect(coveredTickDue(3 * 1000 / 120, 0)).toBe(false); expect(coveredTickDue(4 * 1000 / 120, 0)).toBe(true)
    expect(coveredTickDue(1000 / 60, 0)).toBe(false); expect(coveredTickDue(2 * 1000 / 60, 0)).toBe(true)
    // A 60 cap (15 ms pacing) is faster than the covered tick and changes nothing; a 30 cap paces it.
    expect(coveredTickDue(29, frameCapMs(60))).toBe(false); expect(coveredTickDue(31, frameCapMs(60))).toBe(true)
    expect(coveredTickDue(31, frameCapMs(20))).toBe(false); expect(coveredTickDue(46, frameCapMs(20))).toBe(true)
  })
})
