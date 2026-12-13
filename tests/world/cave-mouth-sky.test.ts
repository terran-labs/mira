import { describe, expect, it } from 'vitest'
import { luminance, recolourAmbient } from '../../src/world/terrain/caves/mouthSky'

// #644: the cave rock's sky ambient takes the mouth's horizon colour, never its brightness. If the
// replaced ambient's luminance drifted from the removed one's, the cave would go dark or glow.
describe('the cave sky ambient recoloured by the mouth', () => {
  it('keeps the ambient luminance at gain 1, whatever the mouth colour', () => {
    const grey = [0.8, 0.8, 0.8]
    for (const mouth of [[1, 0.6, 0.3], [0.2, 0.3, 0.9], [0.05, 1, 0.1]]) for (const share of [0.25, 0.5, 1]) {
      expect(luminance(recolourAmbient(grey, mouth, share, 1))).toBeCloseTo(luminance(grey), 9)
    }
    // A coloured sky as well: the violet zenith the cave used to take.
    const violet = [0.5, 0.3, 0.9]
    expect(luminance(recolourAmbient(violet, [1, 0.7, 0.4], 1, 1))).toBeCloseTo(luminance(violet), 9)
  })
  it('changes nothing with the share at 0, and takes the mouth hue in full at 1', () => {
    const sky = [0.5, 0.3, 0.9], mouth = [1, 0.7, 0.4]
    expect(recolourAmbient(sky, mouth, 0, 1)).toEqual(sky)
    const full = recolourAmbient(sky, mouth, 1, 1)
    expect(full[0] / full[2]).toBeCloseTo(mouth[0] / mouth[2], 9)
  })
})
