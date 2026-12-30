import { afterEach, describe, expect, it } from 'vitest'
import { defaultForChannel, params, skyConvergence, skyConvergenceStyle } from '../../shared/params'
import '../../shared/previewParams'
import {
  CONVERGENCE_STYLES,
  angularSeparation,
  convergenceAlignment,
  miraSkyApi,
  resetSkyConvergence,
  resolveConvergenceStyle,
  surfaceSky,
  updateSkyConvergenceLive,
} from '../../src/world/sky/ephemeris'
import { skyBodyStyleForId } from '../../src/world/sky/skyPlanetAtlas'
import type { Vec3 } from '../../src/world/sky/skyMath'

const RAD_TO_DEG = 180 / Math.PI

afterEach(() => {
  resetSkyConvergence()
  params.set('sky.neighbourWorlds', 1)
})

describe('organic asymmetric planetary convergence compositions (#1671)', () => {
  it('registers sky.convergenceStyle with strict channel parity and zero-delta impact when sky.convergence === 0', () => {
    expect(skyConvergenceStyle.def.id).toBe('sky.convergenceStyle')
    expect(skyConvergenceStyle.def.default).toBe(0)
    expect(skyConvergenceStyle.def.scope).toBe('client')
    expect('betaDefault' in skyConvergenceStyle.def).toBe(false)
    expect(defaultForChannel(skyConvergenceStyle.def, 'production')).toBe(0)
    expect(defaultForChannel(skyConvergenceStyle.def, 'beta')).toBe(0)
    expect(resolveConvergenceStyle()).toBe('organic-triad')

    const baseSun: Vec3 = [0, 0, 0]
    const base = surfaceSky('ice', 2400, 22.0, 50, 0, baseSun, 0)
    for (let styleIdx = 0; styleIdx < CONVERGENCE_STYLES.length; styleIdx++) {
      params.set(skyConvergenceStyle.def.id, styleIdx)
      const sun: Vec3 = [0, 0, 0]
      const bodies = surfaceSky('ice', 2400, 22.0, 50, 0, sun, 0)
      expect(sun).toEqual(baseSun)
      expect(bodies.map(b => ({
        id: b.id,
        direction: [...b.direction],
        radius: b.radius,
        ringStrength: b.ringStrength ?? 0,
      }))).toEqual(base.map(b => ({
        id: b.id,
        direction: [...b.direction],
        radius: b.radius,
        ringStrength: b.ringStrength ?? 0,
      })))
    }
  })

  it('produces 3 genuinely distinct, non-collinear, non-overlapping organic compositions on Glacial Sea', () => {
    const expectedCounts: Record<(typeof CONVERGENCE_STYLES)[number], number> = {
      'organic-triad': 4,
      'ringed-conjunction': 3,
      'glacial-moon-triad': 3,
    }

    const fingerprints: string[] = []
    for (let i = 0; i < CONVERGENCE_STYLES.length; i++) {
      const style = CONVERGENCE_STYLES[i]
      miraSkyApi.setConvergenceStyle(style)
      miraSkyApi.setConvergence(1)
      const sun: Vec3 = [0, 0, 0]
      const bodies = surfaceSky('ice', 2400, 22.0, 50, 0, sun, 0)
      updateSkyConvergenceLive(bodies)

      expect(miraSkyApi.convergence.style).toBe(style)
      expect(bodies.length, style).toBe(expectedCounts[style])

      // Every composition must be strictly non-collinear (no straight-line syzygy!).
      const align = convergenceAlignment(bodies)
      expect(align.visibleCount, style).toBe(expectedCounts[style])
      expect(align.arcRMS * RAD_TO_DEG, `${style} arcRMS`).toBeGreaterThan(4.5)
      expect(align.minLimbGap * RAD_TO_DEG, `${style} limb gap`).toBeGreaterThan(2.5)
      expect(align.minElevation * RAD_TO_DEG, `${style} min elev`).toBeGreaterThan(12)
      expect(align.maxElevation * RAD_TO_DEG, `${style} max elev`).toBeLessThan(50)

      // Varied apparent angular sizes and coherent crescent-to-quarter lighting from one sky light direction.
      const radii = bodies.map(b => b.radius)
      expect(Math.max(...radii) / Math.min(...radii), `${style} radius ratio`).toBeGreaterThan(2.5)
      for (let a = 0; a < bodies.length; a++) {
        expect(bodies[a].phase, `${style} phase[${a}]`).toBeGreaterThan(0.24)
        expect(bodies[a].phase, `${style} phase[${a}]`).toBeLessThan(0.75)
        for (let b = a + 1; b < bodies.length; b++) {
          // Every body shares one sun-consistent light vector (within 0.01 rad).
          expect(angularSeparation(bodies[a].light, bodies[b].light), `${style} light parity`).toBeLessThan(0.01)
        }
      }

      if (style === 'organic-triad') {
        const moonlet = bodies.find(b => b.id === 'ice:convergenceMoonlet')
        expect(moonlet).toBeDefined()
        expect(moonlet!.kind).toBe('moonlet')
        expect(skyBodyStyleForId(moonlet!.id).style).toBe(4)
        expect(bodies.every(b => !(b.ringStrength && b.ringStrength > 0))).toBe(true)
      } else if (style === 'ringed-conjunction') {
        const ringed = bodies.filter(b => (b.ringStrength ?? 0) > 0.5)
        expect(ringed.length).toBe(1)
        // Outer ice ring (2.36x radius) clears the companion body cleanly without touching it.
        const hero = ringed[0]
        for (const other of bodies) {
          if (other === hero) continue
          const sep = angularSeparation(hero.direction, other.direction)
          expect(sep - (hero.radius * 2.36 + other.radius)).toBeGreaterThan(0.04)
        }
      } else if (style === 'glacial-moon-triad') {
        const glacialMoon = bodies.find(b => b.id === 'ice:glacialMoon')
        expect(glacialMoon).toBeDefined()
        expect(glacialMoon!.kind).toBe('moon')
        expect(glacialMoon!.radius).toBe(Math.max(...radii))
        expect(skyBodyStyleForId(glacialMoon!.id).style).toBe(4)
        // Distant low world sits noticeably lower to catch Glacial horizon extinction while moon dominates above.
        const elevs = bodies.map(b => Math.asin(b.direction[1]) * RAD_TO_DEG)
        expect(Math.max(...elevs) - Math.min(...elevs)).toBeGreaterThan(18)
      }

      fingerprints.push(bodies.map(b => `${b.id}:${b.radius.toFixed(3)}:${Math.round(Math.asin(b.direction[1]) * RAD_TO_DEG)}`).join('|'))
    }
    expect(new Set(fingerprints).size).toBe(3)
  })
})
