import { expect, it } from 'vitest'
import { buildMonumentShape } from '../../src/world/terrain/monumentShapes'
import { MOTE_RADIUS, MOTE_START, moteSpace } from '../../src/world/terrain/monumentMotes'

it('keeps the complete Fire spiral between the pillars and below the first beam, including small landmarks', () => {
  for (const scale of [.484, .88, 1, 1.14]) {
    const shape = buildMonumentShape({
      x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind: 0, radius: 14, scale, seed: 255104,
    }, 0)
    const { position: p, index } = shape
    // The ties span both sides of the cleft. Every other face belongs to one pillar.
    let beam = Infinity, side = Infinity
    for (let i = 0; i < index.length; i += 3) {
      const a = 3 * index[i], b = 3 * index[i + 1], c = 3 * index[i + 2]
      const left = Math.min(p[a], p[b], p[c]), right = Math.max(p[a], p[b], p[c])
      if (left <= 0 && right >= 0) beam = Math.min(beam, p[a + 1], p[b + 1], p[c + 1])
      else side = Math.min(side, Math.abs(left), Math.abs(right))
    }
    expect(Number.isFinite(side + beam)).toBe(true)
    const { inner, outer, rise } = moteSpace(shape, 0)
    expect(inner).toBe(0)
    expect(outer).toBeGreaterThan(0)
    expect(rise).toBeGreaterThan(0)
    expect(outer + MOTE_RADIUS).toBeLessThan(side)
    expect(MOTE_START + rise + MOTE_RADIUS).toBeLessThan(beam)
  }
})
