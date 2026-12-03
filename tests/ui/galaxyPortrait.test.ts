import { describe, expect, it } from 'vitest'
import { lobbyFrameY } from '../../src/ui/galaxy/Galaxy'
import { orbitLineOpacity } from '../../src/ui/galaxy/orbitSpacing'

describe('lobby portrait framing and subtle orbital traces', () => {
  it('vertically centers the sun on tall portrait screens while preserving desktop framing', () => {
    expect(lobbyFrameY(390, 844)).toBe(0.5)
    expect(lobbyFrameY(744, 1133)).toBe(0.5)
    expect(lobbyFrameY(1440, 900)).toBe(0.47)
    expect(lobbyFrameY(844, 390)).toBe(0.47)
  })

  it('restores the subtle original orbital trace opacity', () => {
    expect(orbitLineOpacity.def.default).toBe(0.1)
  })
})
