import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isHoldInsideHillZone } from './bots-net-check.mjs'

describe('isHoldInsideHillZone (#790)', () => {
  it('accepts centred disc holds when inner <= 1 (matching hillHold in src/net/bots.ts)', () => {
    const disc = { x: 120, z: -45, inner: 0, outer: 14 }
    assert.equal(isHoldInsideHillZone({ x: 120, z: -45, radius: 14 }, disc), true)

    const boundaryDisc = { x: 10, z: 20, inner: 1, outer: 18 }
    assert.equal(isHoldInsideHillZone({ x: 10, z: 20, radius: 18 }, boundaryDisc), true)

    // Off-centre smaller hold still inside the disc, plus small floating-point tolerance
    assert.equal(isHoldInsideHillZone({ x: 124, z: -45, radius: 10 }, disc), true)
    assert.equal(isHoldInsideHillZone({ x: 120, z: -45, radius: 14.005 }, disc), true)
  })

  it('rejects holds extending outside a disc zone', () => {
    const disc = { x: 120, z: -45, inner: 0, outer: 14 }
    assert.equal(isHoldInsideHillZone({ x: 125, z: -45, radius: 10 }, disc), false)
    assert.equal(isHoldInsideHillZone({ x: 120, z: -45, radius: 14.5 }, disc), false)
    assert.equal(isHoldInsideHillZone({ x: 140, z: -45, radius: 1 }, disc), false)
  })

  it('accepts ring holds inside [inner, outer] when inner > 1', () => {
    const ring = { x: 0, z: 0, inner: 10, outer: 24 }
    // Exact hillHold output: mid = 17, half-width = 7
    assert.equal(isHoldInsideHillZone({ x: 17, z: 0, radius: 7 }, ring), true)
    assert.equal(isHoldInsideHillZone({ x: 0, z: -17, radius: 7 }, ring), true)

    // Right above the inner > 1 threshold
    const thinInnerRing = { x: 5, z: -5, inner: 1.01, outer: 15 }
    assert.equal(isHoldInsideHillZone({ x: 5 + 8.005, z: -5, radius: 6.995 }, thinInnerRing), true)
  })

  it('rejects holds inside the ring hole or past the outer edge when inner > 1', () => {
    const ring = { x: 0, z: 0, inner: 10, outer: 24 }
    // Centred in the hole (the lake)
    assert.equal(isHoldInsideHillZone({ x: 0, z: 0, radius: 7 }, ring), false)
    assert.equal(isHoldInsideHillZone({ x: 0, z: 0, radius: 24 }, ring), false)
    // Overlapping inner edge
    assert.equal(isHoldInsideHillZone({ x: 15, z: 0, radius: 7 }, ring), false)
    // Extending past outer edge
    assert.equal(isHoldInsideHillZone({ x: 18, z: 0, radius: 7 }, ring), false)
  })

  it('rejects missing, non-finite, or malformed inputs', () => {
    const disc = { x: 0, z: 0, inner: 0, outer: 14 }
    assert.equal(isHoldInsideHillZone(null, disc), false)
    assert.equal(isHoldInsideHillZone({ x: 0, z: 0, radius: 14 }, null), false)
    assert.equal(isHoldInsideHillZone({ x: NaN, z: 0, radius: 14 }, disc), false)
    assert.equal(isHoldInsideHillZone({ x: 0, z: 0, radius: -1 }, disc), false)
    assert.equal(isHoldInsideHillZone({ x: 0, z: 0, radius: 5 }, { x: 0, z: 0, inner: 20, outer: 10 }), false)
  })
})
