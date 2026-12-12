/**
 * Wingtip trail life is a live setting (issue 650), and the shared trail ring scales with it.
 * Bugs each test catches:
 *   (a) a longer trail in a crowded room refused at the wingtip, so trails detach from the jets;
 *   (b) the shipped 0.8 s trail drawing a larger range than before because the ring grew for the
 *       slider's top end (vertex cost paid by every player who never touches the setting).
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { trailLife } from '../../src/vehicles/effects'

const color = new T.Color(1, 1, 1)
/** `jets` jets, two tips each, laying a quad every 0.04 s for `seconds`, as the effects do. */
function fly(ring: RibbonBatch, jets: number, life: number, seconds: number) {
  const a = new T.Vector3(), b = new T.Vector3()
  let widest = 0
  for (let step = 0; step * 0.04 < seconds; step++) {
    ring.clock.value = step * 0.04
    ring.setSpan(2048 * life / 0.8)
    ring.expire()
    for (let tip = 0; tip < jets * 2; tip++) {
      a.set(tip, 100, step * 0.4); b.set(tip, 100, step * 0.4 + 0.4)
      ring.trail(a, ring.clock.value, 1, b, 1, 0.1, life, color)
    }
    widest = Math.max(widest, ring.mesh.geometry.drawRange.count / 6)
  }
  return widest
}

describe('wingtip trail life (issue 650)', () => {
  const capacity = Math.ceil(2048 * (trailLife.def.max ?? 4) / 0.8)

  it('a crowd of 50 jets keeps whole trails at the longest life', () => {
    const ring = new RibbonBatch(capacity, undefined, true, 1, { facing: true, keepLive: true })
    fly(ring, 50, trailLife.def.max!, 3 * trailLife.def.max!)
    expect(ring.refused).toBe(0)
  })

  it('at the shipped life the ring draws no more than the old 2,048 quads', () => {
    const ring = new RibbonBatch(capacity, undefined, true, 1, { facing: true, keepLive: true })
    // One jet trailing without a break, as on a long flight: the draw range must not creep up the ring.
    expect(fly(ring, 1, 0.8, 120)).toBeLessThanOrEqual(2048)
    expect(ring.refused).toBe(0)
  })
})
