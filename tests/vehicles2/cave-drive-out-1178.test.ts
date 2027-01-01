/**
 * The caves #1178 was found at: a car drives in and cannot drive back out (#1178).
 *
 * Mars, seed 4, burrow at (817, -352): its floor is cut level, and the hill the cave draws back over
 * the end of the cut stood 1.6 m up within 2 m. All five vehicles drove in down that drop and stopped
 * with their noses on the bank, 13 to 16 m out. Swamp, seed 5: a cavern at (479, -41) and a through
 * tunnel at (210, 594) hold a gully in the apron. The carve never raises ground and the approach rule
 * lets the apron lie 0.44 m a metre below the floor, so a car rolled down into the gully from the
 * mouth and could not climb its far side.
 *
 * Every vehicle that drives into these mouths at Earth gravity must drive back out from rest just
 * inside the portal, at a careful 6 m/s, to 26 m past the mouth. The same drive over every dry mouth
 * on 100 worlds is `npx tsx tools/cave-exit-report.ts`, run on Nexus.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initPhysics } from '../../src/core/physics'
import { toWorld } from '../../src/world/terrain/caves/cavernShape'
import { type Mouth, trappedFor, worldMouths } from './caveDriveScenarios'

beforeAll(initPhysics)

/** The mouth of `list` whose opening lies nearest (x, z), and how far from it (m). */
function nearest(list: readonly Mouth[], x: number, z: number): { mouth: Mouth; off: number } {
  const w = { x: 0, z: 0 }
  let best: { mouth: Mouth; off: number } | null = null
  for (const m of list) {
    toWorld(m.cave, m.exit ? m.cave.length : 0, 0, w)
    const off = Math.hypot(w.x - x, w.z - z)
    if (!best || off < best.off) best = { mouth: m, off }
  }
  return best!
}

const CASES: readonly [string, number, [number, number][]][] = [
  ['ares', 4, [[817, -352]]],
  ['swamp', 5, [[479, -41], [210, 594]]],
]

describe('every vehicle drives back out of the caves #1178 was found at', () => {
  for (const [planet, seed, spots] of CASES) {
    it(`${planet} ${seed}: ${spots.map(s => `(${s.join(', ')})`).join(' and ')}`, () => {
      const { mouths } = worldMouths(planet, seed)
      const list = spots.map(([x, z]) => {
        const { mouth, off } = nearest(mouths, x, z)
        // The mouth is where it was reported: the fix reshapes the ground, and moves no cave.
        expect(off, `${planet} ${seed}: no mouth near (${x}, ${z})`).toBeLessThan(3)
        return mouth
      })
      const trapped = trappedFor(list, 9.81)
      expect(trapped, trapped.join('\n')).toEqual([])
    }, 120_000)
  }
})
