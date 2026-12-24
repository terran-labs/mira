/**
 * Bed breakup (issue 898, src/world/terrain/bedBreakup.ts).
 *
 * What must stay true for a player: with the setting's numbers at zero the ground is untouched;
 * the height offset never steps (a step would shimmer as the camera moves); no fault block is so
 * narrow or so wide that the faults read as a ruled grid; and a joint's darkness is a finite
 * share. How strong any of it looks is tuned on the registry and is not pinned here.
 */
import { describe, expect, it } from 'vitest'
import { BED_BREAK, bedJoint, bedShift, blockAt, dipSlope, type BedBreakStyle } from '../../src/world/terrain/bedBreakup'
import { GEOLOGY_STYLES } from '../../src/world/terrain/cliffGeology'

const styleOf = (look: number): BedBreakStyle => {
  const rock = GEOLOGY_STYLES[look]
  return { slope: dipSlope(rock.dip), throwMetres: rock.throw, joints: rock.joints, seed: look * 7.31 + 1.7 }
}

describe('bed breakup (#898)', () => {
  it('moves nothing when its numbers are zero', () => {
    const off: BedBreakStyle = { slope: 0, throwMetres: 0, joints: 0, seed: 3 }
    for (let i = 0; i < 200; i++) {
      const x = i * 37.3 - 3000, z = i * -19.1 + 800
      expect(bedShift(x, z, off)).toBe(0)
      expect(bedJoint(x, i * 0.7, z, off)).toBe(0)
    }
  })

  it('never steps: the offset is continuous across every fault, on every planet', () => {
    const step = 0.05
    for (let look = 0; look < GEOLOGY_STYLES.length; look++) {
      const style = styleOf(look)
      // The steepest a sharp fault's ramp can be, metres of offset per metre of ground.
      const steepest = 1.5 * 2 * style.throwMetres * (1 + BED_BREAK.tilt) / (BED_BREAK.rampSharp * BED_BREAK.cell) + style.slope + 1
      for (const [dx, dz] of [[1, 0], [0, 1], [0.6, 0.8]] as const) {
        let last = bedShift(-900 * dx, -900 * dz, style)
        for (let d = -900 + step; d < 900; d += step) {
          const now = bedShift(d * dx, d * dz, style)
          expect(Number.isFinite(now)).toBe(true)
          expect(Math.abs(now - last)).toBeLessThanOrEqual(steepest * step)
          last = now
        }
      }
    }
  })

  it('cuts blocks of uneven width, none narrower than 0.6 of a cell or wider than 1.4', () => {
    const B = BED_BREAK, seed = 9.01
    const widths: number[] = []
    let lastFault = Number.NaN, wasPast = false, lastCell = Number.NaN
    // Walk straight along the strike, so the distance walked is the distance across the blocks.
    for (let d = -2000; d < 2000; d += 0.05) {
      const k = blockAt(d * B.strikeX, d * B.strikeZ, seed)
      if (k.cell !== lastCell) { lastCell = k.cell; wasPast = false }
      const past = k.into >= k.fault
      if (past && !wasPast) {
        if (Number.isFinite(lastFault)) widths.push(d - lastFault)
        lastFault = d
      }
      wasPast = past
    }
    expect(widths.length).toBeGreaterThan(60)
    for (const w of widths) {
      expect(w).toBeGreaterThanOrEqual(B.cell * 0.6 - 0.1)
      expect(w).toBeLessThanOrEqual(B.cell * 1.4 + 0.1)
    }
    // Uneven: the widths are not all alike.
    expect(Math.max(...widths) - Math.min(...widths)).toBeGreaterThan(B.cell * 0.3)
  })

  it('keeps joint darkness a finite share, and leaves some blocks without a second joint', () => {
    const style = styleOf(0)
    let withSecond = 0, cells = 0
    for (let c = 0; c < 400; c++) {
      const x = c * 13.7 - 2700, z = c * 5.3
      const j = bedJoint(x, c * 0.31, z, style, 0.2)
      expect(j).toBeGreaterThanOrEqual(0)
      expect(j).toBeLessThanOrEqual(1)
    }
    for (let cell = -200; cell < 200; cell++) {
      cells++
      if (Math.abs(Math.sin(cell * 12.9898 + style.seed) * 43758.5453) % 1 > BED_BREAK.secondFrom) withSecond++
    }
    expect(withSecond).toBeGreaterThan(cells * 0.1)
    expect(withSecond).toBeLessThan(cells * 0.9)
  })
})
