import { describe, expect, it } from 'vitest'
import { domeCloudDelta } from '../../src/world/sky/AlienSkyMesh'

// Evaluate the shader arithmetic for one colour channel without needing a GPU.
class Channel {
  constructor(readonly value: number) {}
  sub(b: Channel) { return new Channel(this.value - b.value) }
  mul(b: Channel) { return new Channel(this.value * b.value) }
  oneMinus() { return new Channel(1 - this.value) }
}

function composite(background: number, body: number | null, cloud: number, air: number, opacity: number) {
  const sky = new Channel(background + (body ?? 0))
  const delta = domeCloudDelta(sky, new Channel(cloud), new Channel(air), new Channel(opacity),
    body === null ? null : new Channel(body))
  return sky.value + delta.value
}

describe('celestial light through dome clouds', () => {
  it('hides the disc and halo through opaque cloud and passes only the uncovered share through gaps', () => {
    // A bright halo adds light. A dark limb can obscure a brighter background star.
    for (const body of [0.4, -0.1]) for (const air of [0, 0.6, 1]) for (const opacity of [0, 0.3, 1]) {
      const withBody = composite(0.2, body, 0.5, air, opacity)
      const withoutBody = composite(0.2, 0, 0.5, air, opacity)
      expect(withBody - withoutBody).toBeCloseTo(body * (1 - opacity))
    }
  })

  it('preserves the atmospheric mix when there is no celestial contribution', () => {
    for (const sky of [0, 0.2, 3]) for (const air of [0, 0.6, 1]) for (const opacity of [0, 0.3, 1]) {
      const original = sky + (0.5 - sky) * air * opacity
      expect(composite(sky, 0, 0.5, air, opacity)).toBeCloseTo(original)
      expect(composite(sky, null, 0.5, air, opacity)).toBeCloseTo(original)
    }
  })
})
