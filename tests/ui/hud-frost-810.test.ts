/**
 * In-play interface frost (#810, the owner: "disable it on all layers below high"). What must stay true:
 *  - While playing, glass has no blur below High (0, 1, 2) and keeps it at High and above (3, 4, 5).
 *  - The lobby keeps its frost at every level the budget allows.
 *  - Nothing turns frost back on where the level budget or the quality ladder shed it.
 */
import { describe, expect, it } from 'vitest'
import { HUD_FROST_MIN_LEVEL, uiFrostState } from '../../src/ui/hudFrost'

describe('in-play HUD frost (#810)', () => {
  it.each([0, 1, 2])('is off in play at level %i', level => {
    expect(uiFrostState({ budgetFrost: true, ladderStep: 0, level, playing: true })).toBe('off')
  })
  it.each([3, 4, 5])('stays on in play at level %i', level => {
    expect(uiFrostState({ budgetFrost: true, ladderStep: 0, level, playing: true })).toBe('on')
  })
  it.each([1, 2, 3, 4, 5])('stays on in the lobby at level %i', level => {
    expect(uiFrostState({ budgetFrost: true, ladderStep: 0, level, playing: false })).toBe('on')
  })
  it('never overrides the budget or the ladder', () => {
    expect(uiFrostState({ budgetFrost: false, ladderStep: 0, level: 5, playing: false })).toBe('off')
    expect(uiFrostState({ budgetFrost: true, ladderStep: 2, level: 5, playing: true })).toBe('off')
    expect(HUD_FROST_MIN_LEVEL).toBe(3)
  })
})
