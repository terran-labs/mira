/**
 * Space inside the Zorb closes the ball and opens the wings (owner, 30 November 2026), and the
 * ball's close, which otherwise stows them (zorb.ts `hold`), keeps them open for that press.
 */
import { describe, expect, it } from 'vitest'
import { Input, KEEP_SPECIAL_ON_EXIT } from '../../src/core/Input'

const input = () => new Input({ addEventListener: () => {} } as unknown as Window)

describe('Space in the Zorb', () => {
  it('closes the Zorb and turns the wings on', () => {
    const i = input()
    i.toggleZorb()
    expect(i.state.zorb).toBe(true)
    i.pressSpecial()
    expect(i.state.zorb).toBe(false)
    expect(i.state.special).toBe(true)
    expect(KEEP_SPECIAL_ON_EXIT.has(i.state)).toBe(true)
  })
  it('still toggles the wings outside the Zorb', () => {
    const i = input()
    i.pressSpecial(); expect(i.state.special).toBe(true)
    i.pressSpecial(); expect(i.state.special).toBe(false)
    expect(KEEP_SPECIAL_ON_EXIT.has(i.state)).toBe(false)
  })
})
