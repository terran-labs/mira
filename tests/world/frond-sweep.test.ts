import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { FrondSweep, SWEEP_POINTS, waterFrondAlong, waterFrondBend, waterFrondRecover } from '../../src/world/terrain/frondSweep'

afterEach(() => {
  for (const p of [waterFrondAlong, waterFrondBend, waterFrondRecover]) params.set(p.def.id, p.def.default)
})

const SIZE = 2048
const finite = (s: FrondSweep): boolean =>
  s.points.every(p => Number.isFinite(p.x + p.y + p.z + p.w)) && s.leans.every(l => Number.isFinite(l.x + l.y + l.z))

/** Drive from (x, z) along (dx, dz) at `speed` for `seconds`, 60 steps a second; returns where it ended and when. */
function drive(s: FrondSweep, from: { x: number; z: number; t: number }, dx: number, dz: number, speed: number, seconds: number) {
  let { x, z, t } = from
  for (let i = 0; i < seconds * 60; i++) {
    x += dx * speed / 60; z += dz * speed / 60; t += 1 / 60
    // The game hands over tile coordinates: wrapped into the tile.
    const wx = x - SIZE * Math.round(x / SIZE), wz = z - SIZE * Math.round(z / SIZE)
    s.move(wx, -6, wz, speed, SIZE, t)
    expect(finite(s)).toBe(true)
  }
  return { x, z, t }
}

describe('the sweep a vehicle drags through sea plants (#229)', () => {
  // Bug this catches: fronds parting sideways or the wrong way as a vehicle drives through.
  it('leans plants the way the vehicle travels, and the other way when it turns back', () => {
    const s = new FrondSweep()
    let at = drive(s, { x: 100, z: 50, t: 10 }, 1, 0, 12, 3)
    // The head carries plants forward, and the trail lies behind it leaning the same way.
    expect(s.leans[0].x).toBeGreaterThan(0.5)
    expect(Math.abs(s.leans[0].y)).toBeLessThan(0.05)
    for (let i = 1; i < SWEEP_POINTS; i++) {
      expect(s.points[i].w).toBeGreaterThan(0)
      expect(s.points[i].x).toBeLessThan(s.points[i - 1].x)
      expect(s.leans[i].x).toBeGreaterThan(0.9)
      expect(s.points[i].w).toBeLessThan(s.points[i - 1].w)
    }
    at = drive(s, at, 0, -1, 12, 3)
    expect(s.leans[0].y).toBeLessThan(-0.5)
    expect(Math.abs(s.leans[0].x)).toBeLessThan(0.05)
    for (let i = 1; i < SWEEP_POINTS; i++) expect(s.leans[i].y).toBeLessThan(-0.9)
  })

  // Bug this catches: fronds left leaning for good behind a parked vehicle.
  it('lets plants stand back up once the vehicle stops, and only parts them round it', () => {
    const s = new FrondSweep()
    const at = drive(s, { x: 0, z: 0, t: 5 }, 0.6, 0.8, 10, 2)
    drive(s, at, 0, 0, 0, waterFrondRecover.value + 0.5)
    for (let i = 1; i < SWEEP_POINTS; i++) expect(s.points[i].w).toBeLessThan(1e-6)
    expect(Math.hypot(s.leans[0].x, s.leans[0].y)).toBeLessThan(1e-6)
    expect(s.leans[0].z).toBeCloseTo(1, 6)
    expect(s.points[0].w).toBeGreaterThan(0)
  })

  // Bug this catches: a forest flattened across the map, or every plant vanishing, on a NaN.
  it('stays finite and does not sweep a path across a teleport, the first call or the world seam', () => {
    const s = new FrondSweep()
    s.move(10, -5, 10, 0, SIZE, 1)
    expect(finite(s)).toBe(true)
    expect(s.points.slice(1).every(p => p.w === 0)).toBe(true)
    // Across the seam at x = 1024: the direction holds and the trail stays just behind.
    drive(s, { x: 1000, z: 0, t: 2 }, 1, 0, 15, 3)
    expect(s.leans[0].x).toBeGreaterThan(0.5)
    for (let i = 1; i < SWEEP_POINTS; i++) {
      const gap = s.points[i].x - s.points[0].x, wrapped = gap - SIZE * Math.round(gap / SIZE)
      expect(wrapped).toBeLessThan(0)
      expect(wrapped).toBeGreaterThan(-40)
    }
    // A teleport forgets the path: no trail point is left where it came from.
    s.move(-400, -5, 300, 0, SIZE, 20)
    expect(finite(s)).toBe(true)
    expect(s.points.slice(1).every(p => p.w === 0)).toBe(true)
    s.move(NaN, 0, 0, 0, SIZE, 21)
    expect(finite(s)).toBe(true)
  })

  it('parts plants straight outward at any speed when the lean is turned off', () => {
    params.set(waterFrondAlong.def.id, 0)
    const s = new FrondSweep()
    drive(s, { x: 0, z: 0, t: 1 }, 1, 0, 14, 2)
    expect(s.leans[0].z).toBe(1)
    expect(s.points.slice(1).every(p => p.w === 0)).toBe(true)
  })
})
