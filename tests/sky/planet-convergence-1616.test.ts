import { afterEach, describe, expect, it } from 'vitest'
import { defaultForChannel, params, skyConvergence } from '../../shared/params'
import '../../shared/previewParams'
import {
  CONVERGENCE_MAX_BODIES,
  angularSeparation,
  applyPlanetaryConvergence,
  convergenceAlignment,
  findPlanetaryConvergence,
  miraSkyApi,
  resetSkyConvergence,
  skyEclipsePreview,
  solarOccultation,
  surfaceSky,
  updateSkyConvergenceLive,
} from '../../src/world/sky/ephemeris'
import type { Vec3 } from '../../src/world/sky/skyMath'

const RAD_TO_DEG = 180 / Math.PI

afterEach(() => {
  resetSkyConvergence()
  params.set(skyEclipsePreview.def.id, 0)
  params.set('sky.neighbourWorlds', 1)
})

describe('multi-planet celestial convergence (#1616)', () => {
  it('defaults sky.convergence to 0 with strict channel parity and zero-delta ephemeris invariance', () => {
    expect(skyConvergence.def.id).toBe('sky.convergence')
    expect(skyConvergence.def.default).toBe(0)
    expect(skyConvergence.def.scope).toBe('client')
    expect('betaDefault' in skyConvergence.def).toBe(false)
    expect(defaultForChannel(skyConvergence.def, 'production')).toBe(0)
    expect(defaultForChannel(skyConvergence.def, 'beta')).toBe(0)
    expect(skyConvergence.value).toBe(0)

    const sunA: Vec3 = [0, 0, 0]
    const base = surfaceSky('ice', 1200, 21.5, 50, 0, sunA, 0)
    expect(base.length).toBeGreaterThanOrEqual(4)

    // Explicit 0-strength applyPlanetaryConvergence must leave every field bit-for-bit identical.
    const snapshot = base.map(b => ({
      id: b.id,
      direction: [...b.direction] as Vec3,
      radius: b.radius,
      light: [...b.light] as Vec3,
      phase: b.phase,
    }))
    applyPlanetaryConvergence(base, sunA, 0)
    expect(base.map(b => ({
      id: b.id,
      direction: [...b.direction],
      radius: b.radius,
      light: [...b.light],
      phase: b.phase,
    }))).toEqual(snapshot)

    // Dialing convergence up and back to 0 restores exact baseline ephemeris.
    params.set(skyConvergence.def.id, 1)
    const aligned = surfaceSky('ice', 1200, 21.5, 50, 0, [0, 0, 0], 0)
    expect(aligned.length).toBe(CONVERGENCE_MAX_BODIES)
    params.set(skyConvergence.def.id, 0)
    const restoredSun: Vec3 = [0, 0, 0]
    const restored = surfaceSky('ice', 1200, 21.5, 50, 0, restoredSun, 0)
    expect(restoredSun).toEqual(sunA)
    expect(restored.length).toBe(snapshot.length)
    for (let i = 0; i < snapshot.length; i++) {
      expect(restored[i].id).toBe(snapshot[i].id)
      expect(restored[i].direction).toEqual(snapshot[i].direction)
      expect(restored[i].radius).toBe(snapshot[i].radius)
      expect(restored[i].light).toEqual(snapshot[i].light)
      expect(restored[i].phase).toBe(snapshot[i].phase)
    }
  })

  it('gathers an organic asymmetric triad plus glacial moonlet well above the Glacial horizon at dusk and night', () => {
    params.set(skyConvergence.def.id, 1)
    for (const hour of [19.5, 22.5, 1.5]) {
      const sun: Vec3 = [0, 0, 0]
      const bodies = surfaceSky('ice', 1800, hour, 50, 0, sun, 0)
      expect(bodies.length).toBe(4)

      const radii: number[] = []
      for (const b of bodies) {
        const len = Math.hypot(b.direction[0], b.direction[1], b.direction[2])
        const lightLen = Math.hypot(b.light[0], b.light[1], b.light[2])
        expect(Number.isFinite(len)).toBe(true)
        expect(len).toBeCloseTo(1, 5)
        expect(Number.isFinite(lightLen)).toBe(true)
        expect(lightLen).toBeCloseTo(1, 5)
        expect(Number.isFinite(b.radius)).toBe(true)
        expect(b.radius).toBeGreaterThan(0.012)
        // Every aligned world stands well clear above the Glacial horizon (> 10 deg).
        expect(b.direction[1]).toBeGreaterThan(Math.sin(10 * Math.PI / 180))
        // Crisp crescent-to-gibbous sculptural lighting (neither pitch-black nor flat full sticker).
        expect(b.phase).toBeGreaterThan(0.20)
        expect(b.phase).toBeLessThan(0.85)
        radii.push(b.radius)
      }

      // Varied apparent sizes: hero world clearly dominates delicate glacial moonlet.
      const maxR = Math.max(...radii)
      const minR = Math.min(...radii)
      expect(maxR / minR).toBeGreaterThan(3.0)

      // Clean pairwise angular separation with zero overlapping blobs and organic non-collinearity (#1671).
      const align = convergenceAlignment(bodies)
      expect(align.visibleCount).toBe(4)
      expect(align.minLimbGap).toBeGreaterThan(0.045) // > 2.6 deg clear sky between limbs
      expect(align.minSeparation).toBeGreaterThan(0.12) // > 6.8 deg center-to-center
      expect(align.minElevation * RAD_TO_DEG).toBeGreaterThan(14)
      expect(align.maxElevation * RAD_TO_DEG).toBeLessThan(48)
      expect(align.arcRMS * RAD_TO_DEG).toBeGreaterThan(4.5)
      expect(align.score).toBeGreaterThan(0.55)
    }
  })

  it('smoothly transitions from normal ephemeris to organic convergence across (0, 1] with zero NaNs or abrupt jumps', () => {
    const sun: Vec3 = [0, 0, 0]
    const steps = [0.01, 0.05, 0.15, 0.3, 0.5, 0.75, 0.9, 1.0]
    let prevMoonletR = 0
    for (const s of steps) {
      params.set(skyConvergence.def.id, s)
      const bodies = surfaceSky('ice', 900, 22.0, 50, 0, sun, 0)
      expect(bodies.length).toBeGreaterThanOrEqual(4)
      if (s >= 0.3) expect(bodies.length).toBe(4)
      for (const b of bodies) {
        for (const c of [...b.direction, ...b.light, b.radius, b.phase]) {
          expect(Number.isFinite(c)).toBe(true)
        }
        expect(Math.hypot(b.direction[0], b.direction[1], b.direction[2])).toBeCloseTo(1, 5)
        expect(b.phase).toBeGreaterThanOrEqual(0)
        expect(b.phase).toBeLessThanOrEqual(1)
      }
      // The glacial moonlet eases smoothly up from tiny radius near 0+ (zero pop).
      const moonlet = bodies.find(b => b.id?.endsWith(':convergenceMoonlet'))
      expect(moonlet).toBeDefined()
      expect(moonlet!.radius).toBeGreaterThanOrEqual(prevMoonletR - 1e-9)
      prevMoonletR = moonlet!.radius
    }
    expect(prevMoonletR).toBeGreaterThan(0.012)

    // Antipodal starting direction must stay unit-length and finite at every midpoint.
    const antipodal = [
      { id: 'alpine', direction: [0, -1, 0] as Vec3, radius: 0.01, kind: 'neighbour' as const, light: [1, 0, 0] as Vec3, phase: 0.5 },
      { id: 'ares', direction: [0, 0, 1] as Vec3, radius: 0.01, kind: 'neighbour' as const, light: [1, 0, 0] as Vec3, phase: 0.5 },
      { id: 'archipelago', direction: [-1, 0, 0] as Vec3, radius: 0.01, kind: 'neighbour' as const, light: [1, 0, 0] as Vec3, phase: 0.5 },
    ]
    const mid = applyPlanetaryConvergence(antipodal, [0, -0.3, -0.95], 0.5, { azimuthDeg: 0, elevationDeg: 25 })
    for (const b of antipodal) {
      expect(Math.hypot(b.direction[0], b.direction[1], b.direction[2])).toBeCloseTo(1, 5)
      expect(Number.isFinite(b.direction[0] + b.direction[1] + b.direction[2])).toBe(true)
    }
    expect(Number.isFinite(mid.score)).toBe(true)
  })

  it('supports runtime cinematographer aiming via miraSkyApi and updates live telemetry', () => {
    const bearing = miraSkyApi.aimConvergenceAlong([0.6, 0.1, -0.8], 25, 0)
    expect(bearing).toBeCloseTo(Math.atan2(0.6, 0.8) * RAD_TO_DEG, 4)
    miraSkyApi.setConvergence(1)

    const sun: Vec3 = [0, 0, 0]
    const bodies = surfaceSky('ice', 1500, 22.0, 50, 0, sun, 0)
    updateSkyConvergenceLive(bodies)

    expect(miraSkyApi.convergence.strength).toBe(1)
    expect(miraSkyApi.convergence.style).toBe('organic-triad')
    expect(miraSkyApi.convergence.visibleCount).toBe(4)
    expect(miraSkyApi.bodies.length).toBe(4)
    expect(miraSkyApi.convergence.minLimbGapDeg).toBeGreaterThan(2.5)
    expect(miraSkyApi.convergence.minElevationDeg).toBeGreaterThan(14)

    const center = miraSkyApi.convergence.center
    const actualBearing = ((Math.atan2(center[0], -center[2]) * RAD_TO_DEG) % 360 + 360) % 360
    const diff = Math.abs(((actualBearing - bearing + 540) % 360) - 180)
    expect(diff).toBeLessThan(3.0)

    miraSkyApi.aimConvergence(null)
    expect(miraSkyApi.convergence.framing.azimuthDeg).toBeUndefined()
    expect(miraSkyApi.convergence.framing.elevationDeg).toBeUndefined()
    expect(miraSkyApi.convergence.framing.tiltDeg).toBeUndefined()

    miraSkyApi.clearConvergence()
    expect(skyConvergence.value).toBe(0)
    expect(miraSkyApi.convergence.strength).toBe(0)
  })

  it('finds real orbital convergence epochs deterministically via findPlanetaryConvergence without mutating params', () => {
    params.set(skyConvergence.def.id, 0.75)
    const a = findPlanetaryConvergence('ice', { startTime: 0, duration: 7200, steps: 180, hour: 19.25 })
    const b = findPlanetaryConvergence('ice', { startTime: 0, duration: 7200, steps: 180, hour: 19.25 })
    expect(skyConvergence.value).toBe(0.75)
    expect(a.time).toBe(b.time)
    expect(a.score).toBe(b.score)
    expect(a.visibleCount).toBe(b.visibleCount)
    expect(a.bodyIds).toEqual(b.bodyIds)
    expect(a.visibleCount).toBeGreaterThanOrEqual(2)
    expect(Number.isFinite(a.span)).toBe(true)
    expect(Number.isFinite(a.minSeparation)).toBe(true)
    expect(a.minLimbGap).toBeGreaterThan(0)
  })

  it('works cleanly across worlds and keeps #1596 planetary solar eclipse totality 100% intact', () => {
    params.set(skyConvergence.def.id, 1)
    for (const recipe of ['ice', 'alpine', 'moon', 'archipelago', 'ares', 'volcanic']) {
      const sun: Vec3 = [0, 0, 0]
      const bodies = surfaceSky(recipe, 1000, 21.0, 50, 0, sun, 0)
      const converged = bodies.slice(0, CONVERGENCE_MAX_BODIES)
      const align = convergenceAlignment(converged)
      expect(align.visibleCount, recipe).toBeGreaterThanOrEqual(3)
      expect(align.visibleCount, recipe).toBeLessThanOrEqual(CONVERGENCE_MAX_BODIES)
      expect(align.minLimbGap, recipe).toBeGreaterThan(0.03)
      expect(align.minElevation * RAD_TO_DEG, recipe).toBeGreaterThan(10)
    }

    // #1596 regression check: eclipse totality works cleanly both with convergence off and on.
    for (const conv of [0, 1]) {
      params.set(skyConvergence.def.id, conv)
      params.set(skyEclipsePreview.def.id, 0.5)
      const sun: Vec3 = [0, 0, 0]
      const bodies = surfaceSky('ice', 1000, 15.5, 50, 0, sun, 0)
      const occ = solarOccultation(sun, bodies)
      expect(occ.fraction).toBe(1)
      expect(occ.total).toBe(true)
      const occulter = bodies.find(b => b.id === occ.bodyId)
      expect(occulter).toBeDefined()
      expect(angularSeparation(sun, occulter!.direction)).toBeLessThan(1e-6)
      expect(occulter!.phase).toBe(0)
    }
  })
})
