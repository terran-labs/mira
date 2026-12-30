import { expect, it } from 'vitest'
import { lavaSurfaceAt, riverBankWeight, riverSectionY, riverStripAt, type LavaFeatures } from '../../src/world/terrain/lava'
import { KIND_ALPINE } from '../../src/world/terrain/settings'
import { seatLevel, waterRibbon, waterRiverLines } from '../../src/world/water/falls'
import { buildRiverSurface } from '../../src/world/water/surface'

// The right shoulder falls away. The opposite bank and the centre must not follow it.
it.each([false, true])('keeps drawing and flotation together with a missing bank (%s)', open => {
  const points = [{ x: 0, y: 2, z: 0 }, { x: 12, y: 2, z: 0 }]
  const pool = { x: 30, z: 0, surface: 0, radius: 1 }
  const r = { points, width: 8, drops: [], pool, bounds: { minX: 0, maxX: 12, minZ: 0, maxZ: 0 } }
  const lava: LavaFeatures = { lake: null, rivers: [r], pools: [pool] }
  const ground = { heightAt: (_x: number, z: number) => open && z > 0 ? 1 : Math.max(1, Math.abs(z) - 2) }
  const settings = { kind: KIND_ALPINE, dry: 1, riverSeating: 1, waterwaysV2: 1 }
  const lines = waterRiverLines({ lava, settings }, ground, 0)!
  const { riverLine, halfWidths, riverBlendAt } = waterRibbon(lines[0])
  const geo = buildRiverSurface(ground, riverLine, 10.5, () => 1, 2.5, {
    seat: seatLevel(r, riverBlendAt), bankTucked: true, halfWidths,
    waterBanks: { cell: 1, carvedHead: false, strip: lines[0] },
  })
  const p = geo.getAttribute('position')
  let checked = 0
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), y = p.getY(i)
    if (Math.abs(z) > 4) continue
    const bed = ground.heightAt(x, z)
    const queried = lavaSurfaceAt(lava, x, z, -Infinity, lines, bed)
    expect(queried).toBeCloseTo(y, 4)
    expect(riverStripAt(lines[0], 4, x, z)).toBeCloseTo(y, 4)
    if (z === 0) expect(y).toBe(2)
    if (open && z === 4) {
      expect(y - bed).toBeGreaterThanOrEqual(0)
      expect(y - bed).toBeLessThanOrEqual(0.05)
      checked++
    } else if (!open || z <= 0) {
      // Original hydraulic section with a supported shore, including its shallow roll.
      const roll = Math.max(0, (Math.abs(z) / 4 - 0.48) / 0.52)
      const level = Math.min(2, 2 + (Math.max(bed + 0.08, 2 - 4 * 0.18) - 2) * roll * roll)
      expect(Math.abs(y - level)).toBeLessThan(0.001)
      checked++
    }
  }
  expect(checked).toBeGreaterThan(0)
  expect(riverStripAt(lines[0], 4, 6, 4)).toBeCloseTo(open ? 1.045 : 2, 4)
  geo.dispose()
})

it('approaches a containing bank continuously from below', () => {
  const rim = (bank: number) => riverSectionY(2, 1, -Infinity, 4, 4, riverBankWeight(bank, 2), 0)
  expect(rim(2)).toBe(rim(3))
  expect(rim(2) - rim(1.999)).toBeLessThan(0.001)
  expect(rim(1.9)).toBeGreaterThan(rim(1))
  expect(rim(1.9)).toBeLessThan(rim(2))
})
