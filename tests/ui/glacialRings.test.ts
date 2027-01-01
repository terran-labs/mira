/**
 * Procedural translucent multi-band ice rings for Glacial in the Galaxy Lobby (#1678).
 * Verifies axial tilt bounds, Cassini/Encke multi-band profile, planet umbra shadow,
 * canonical Glacial targeting, arrival/dive/editing gating, and zero added texture samplers.
 */
import { describe, expect, it } from 'vitest'
import {
  GLACIAL_LOBBY_SCALE, GLACIAL_RING_CASSINI, GLACIAL_RING_ENCKE, GLACIAL_RING_INNER, GLACIAL_RING_OUTER,
  GLACIAL_RING_SHADOW_FLOOR_BASE, GLACIAL_RING_SHADOW_FLOOR_NIGHT, GLACIAL_RING_TILT_DEG,
  glacialLobbyScale, glacialRingAxis, glacialRingDensity, glacialRingShadow, glacialRingShadowFloor,
  glacialRingState, glacialRingsGlsl, NO_GLACIAL_RING,
} from '../../src/ui/galaxy/glacialRings'

describe('Glacial lobby procedural ice rings (#1678, #1726)', () => {
  it('uses a normalized axial tilt in the 22 to 26 deg window, shrunken lobby scale, and wide Roche gap', () => {
    expect(GLACIAL_RING_TILT_DEG).toBeGreaterThanOrEqual(22)
    expect(GLACIAL_RING_TILT_DEG).toBeLessThanOrEqual(26)
    expect(GLACIAL_LOBBY_SCALE).toBeGreaterThanOrEqual(0.55)
    expect(GLACIAL_LOBBY_SCALE).toBeLessThanOrEqual(0.75)
    expect(glacialLobbyScale('ice')).toBe(GLACIAL_LOBBY_SCALE)
    expect(glacialLobbyScale('ice~seed')).toBe(GLACIAL_LOBBY_SCALE)
    expect(glacialLobbyScale('alpine')).toBe(1)
    expect(glacialLobbyScale(undefined)).toBe(1)
    // Wide Roche separation between planet limb (1.0) and inner ring edge while keeping scaled outer footprint compact.
    expect(GLACIAL_RING_INNER).toBeGreaterThanOrEqual(1.55)
    expect(GLACIAL_RING_OUTER).toBeGreaterThan(GLACIAL_RING_INNER + 0.8)
    expect(GLACIAL_RING_OUTER).toBeLessThanOrEqual(2.8)
    expect(GLACIAL_LOBBY_SCALE * GLACIAL_RING_OUTER).toBeLessThan(1.9)

    const [nx, ny, nz] = glacialRingAxis()
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 6)
    const tiltDeg = (Math.acos(ny) * 180) / Math.PI
    expect(tiltDeg).toBeCloseTo(GLACIAL_RING_TILT_DEG, 4)
  })

  it('produces bright inner/outer ice bands separated by a deep Cassini gap and subtle Encke ripple', () => {
    expect(glacialRingDensity(GLACIAL_RING_INNER)).toBe(0)
    expect(glacialRingDensity(GLACIAL_RING_OUTER)).toBe(0)
    expect(glacialRingDensity(1.30)).toBe(0)
    expect(glacialRingDensity(3.0)).toBe(0)

    const bRing = glacialRingDensity(2.05)
    const cassini = glacialRingDensity(GLACIAL_RING_CASSINI)
    const aRing = glacialRingDensity(2.42)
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
    // Soft penumbra right at the cylinder boundary (perp = 1.0 * R) broadens cleanly with distance behind Glacial (#1726).
    const penumbraNear = glacialRingShadow([-1.3, 0, 1.0], sunDir, 1)
    const penumbraFar = glacialRingShadow([-2.1, 0, 1.12], sunDir, 1)
    expect(penumbraNear).toBeGreaterThan(0.3)
    expect(penumbraNear).toBeLessThan(0.7)
    expect(penumbraFar).toBeGreaterThan(0.7)
    expect(penumbraFar).toBeLessThan(0.98)
    // Inner edge of the penumbra at 0.92 * R is still softly shaded rather than a hard cliff.
    const innerEdge = glacialRingShadow([-1.8, 0, 0.92], sunDir, 1)
    expect(innerEdge).toBeGreaterThan(0.05)
    expect(innerEdge).toBeLessThan(0.45)
  })

  it('keeps the shaded ring umbra clearly visible yet obviously darker at default lobby.nightSide (#1726)', () => {
    const floorZero = glacialRingShadowFloor(0)
    const floorDefault = glacialRingShadowFloor(1.5)
    const floorHigh = glacialRingShadowFloor(2.5)
    expect(floorZero).toBeCloseTo(GLACIAL_RING_SHADOW_FLOOR_BASE, 5)
    expect(floorDefault).toBeCloseTo(GLACIAL_RING_SHADOW_FLOOR_BASE + 1.5 * GLACIAL_RING_SHADOW_FLOOR_NIGHT, 5)
    // Clearly legible cool ambient ice in shade (~0.28..0.44) while remaining obviously darker than sunlit arc (1.0).
    expect(floorDefault).toBeGreaterThanOrEqual(0.28)
    expect(floorDefault).toBeLessThanOrEqual(0.44)
    expect(floorHigh).toBeGreaterThan(floorDefault)
    expect(floorHigh).toBeLessThan(0.65)
    // Non-finite values fall back safely.
    expect(glacialRingShadowFloor(Number.NaN)).toBeCloseTo(floorDefault, 5)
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
    // Selected close-up (3.1 * r) keeps rings at full strength; eye reaching outer ring radius fades cleanly to zero.
    expect(glacialRingState(worlds, fullArrival, -1, 0, 2, 0.28 * 3.1, 0.28).axis[3]).toBeCloseTo(1, 5)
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
