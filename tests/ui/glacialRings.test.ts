/**
 * Procedural translucent multi-band ice rings for Glacial in the Galaxy Lobby (#1678).
 * Verifies axial tilt bounds, Cassini/Encke multi-band profile, planet umbra shadow,
 * canonical Glacial targeting, arrival/dive/editing gating, and zero added texture samplers.
 */
import { describe, expect, it } from 'vitest'
import {
  GLACIAL_RING_CASSINI, GLACIAL_RING_ENCKE, GLACIAL_RING_INNER, GLACIAL_RING_OUTER,
  GLACIAL_RING_TILT_DEG, glacialRingAxis, glacialRingDensity, glacialRingShadow,
  glacialRingState, glacialRingsGlsl, NO_GLACIAL_RING,
} from '../../src/ui/galaxy/glacialRings'

describe('Glacial lobby procedural ice rings (#1678)', () => {
  it('uses a normalized axial tilt in the 22 to 26 deg window and compact outer bounds', () => {
    expect(GLACIAL_RING_TILT_DEG).toBeGreaterThanOrEqual(22)
    expect(GLACIAL_RING_TILT_DEG).toBeLessThanOrEqual(26)
    expect(GLACIAL_RING_INNER).toBeGreaterThan(1.15)
    expect(GLACIAL_RING_OUTER).toBeGreaterThan(GLACIAL_RING_INNER + 0.7)
    expect(GLACIAL_RING_OUTER).toBeLessThanOrEqual(2.4)

    const [nx, ny, nz] = glacialRingAxis()
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 6)
    const tiltDeg = (Math.acos(ny) * 180) / Math.PI
    expect(tiltDeg).toBeCloseTo(GLACIAL_RING_TILT_DEG, 4)
  })

  it('produces bright inner/outer ice bands separated by a deep Cassini gap and subtle Encke ripple', () => {
    expect(glacialRingDensity(GLACIAL_RING_INNER)).toBe(0)
    expect(glacialRingDensity(GLACIAL_RING_OUTER)).toBe(0)
    expect(glacialRingDensity(0.9)).toBe(0)
    expect(glacialRingDensity(3.0)).toBe(0)

    const bRing = glacialRingDensity(1.70)
    const cassini = glacialRingDensity(GLACIAL_RING_CASSINI)
    const aRing = glacialRingDensity(2.04)
    const encke = glacialRingDensity(GLACIAL_RING_ENCKE)

    expect(bRing).toBeGreaterThan(0.5)
    expect(aRing).toBeGreaterThan(0.35)
    // Cassini division cuts deeply between B and A rings.
    expect(cassini).toBeLessThan(bRing * 0.25)
    expect(cassini).toBeLessThan(aRing * 0.35)
    // Encke ripple notches the outer A ring subtly without severing it.
    expect(encke).toBeLessThan(aRing * 0.85)
    expect(encke).toBeGreaterThan(cassini)
  })

  it('casts a clean 3D planet shadow strictly on the anti-solar back arc', () => {
    const sunDir: [number, number, number] = [1, 0, 0]
    // Directly behind planet from sun (anti-solar axis): full umbra.
    expect(glacialRingShadow([-1.7, 0, 0], sunDir, 1)).toBe(0)
    // Directly on sunlit side of planet: fully lit.
    expect(glacialRingShadow([1.7, 0, 0], sunDir, 1)).toBe(1)
    // Side ansa outside planet cylinder: fully lit.
    expect(glacialRingShadow([-1.2, 0, 1.4], sunDir, 1)).toBe(1)
    // Soft penumbra right at the cylinder boundary (perp = 1.0 * R).
    const penumbra = glacialRingShadow([-1.5, 0, 1.0], sunDir, 1)
    expect(penumbra).toBeGreaterThan(0.3)
    expect(penumbra).toBeLessThan(0.7)
  })

  it('activates only on canonical non-forming Glacial and fades smoothly on arrival, dive, and solo editing', () => {
    const worlds = [
      { id: 'volcanic' },
      { id: 'alpine' },
      { id: 'ice' },
      { id: 'custom', forming: true, recipe: 'ice' },
    ]
    const fullArrival = [1, 1, 1, 1]
    const active = glacialRingState(worlds, fullArrival, -1, 0, -1, 12, 0.28)
    expect(active.index).toBe(2)
    expect(active.axis[3]).toBeCloseTo(1, 5)

    // Still arriving (early opening): hidden; mid-arrival: smoothly fading in.
    expect(glacialRingState(worlds, [1, 1, 0.2, 1], -1, 0, -1)).toBe(NO_GLACIAL_RING)
    const midArrive = glacialRingState(worlds, [1, 1, 0.65, 1], -1, 0, -1)
    expect(midArrive.axis[3]).toBeGreaterThan(0.2)
    expect(midArrive.axis[3]).toBeLessThan(0.8)

    // Solo editing another world hides Glacial's rings; solo editing Glacial keeps them.
    expect(glacialRingState(worlds, fullArrival, 3, 0, 3)).toBe(NO_GLACIAL_RING)
    expect(glacialRingState(worlds, fullArrival, 2, 0, 2).index).toBe(2)

    // Diving into Glacial dissolves rings cleanly before atmospheric entry.
    expect(glacialRingState(worlds, fullArrival, -1, 0.5, 2)).toBe(NO_GLACIAL_RING)
    // Eye approaching inside outer ring radius fades smoothly to zero.
    expect(glacialRingState(worlds, fullArrival, -1, 0, 2, 0.28 * GLACIAL_RING_OUTER, 0.28)).toBe(NO_GLACIAL_RING)
    // Missing Glacial returns NO_GLACIAL_RING cleanly.
    expect(glacialRingState([{ id: 'alpine' }], [1], -1, 0, -1)).toBe(NO_GLACIAL_RING)
  })

  it('keeps the embedded GLSL 100% procedural with zero texture samplers and zero divergent fwidth calls', () => {
    const glsl = glacialRingsGlsl()
    expect(glsl).not.toMatch(/sampler2D|samplerCube|texture\s*\(/i)
    expect(glsl).not.toMatch(/\bfwidth\s*\(/)
    expect(glsl).toContain('uRingIndex')
    expect(glsl).toContain('uRingAxis')
    expect(glsl).toContain('glacialRingSample')
    expect(glsl).toContain('out float ringT')
    expect(glsl).toContain('glacialGlobeRingShadow')
  })
})
