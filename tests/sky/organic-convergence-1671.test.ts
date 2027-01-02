import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultForChannel, params, skyConvergence, skyConvergenceStyle, skyGlacialRing } from '../../shared/params'
import '../../shared/previewParams'
import {
  GLACIAL_RING_CASSINI,
  GLACIAL_RING_ENCKE,
  GLACIAL_RING_INNER,
  GLACIAL_RING_OUTER,
} from '../../src/ui/galaxy/glacialRings'
import {
  CONVERGENCE_STYLES,
  angularSeparation,
  convergenceAlignment,
  getConvergenceFramingAzimuth,
  miraSkyApi,
  resetSkyConvergence,
  resolveConvergenceStyle,
  surfaceSky,
  updateSkyConvergenceLive,
} from '../../src/world/sky/ephemeris'
import {
  glacialRingRadius,
  GLACIAL_SKY_RING_ARCH_LAT_DEG,
  GLACIAL_SKY_RING_CASSINI,
  GLACIAL_SKY_RING_CONVERGENCE_OFFSET_DEG,
  GLACIAL_SKY_RING_ENCKE,
  GLACIAL_SKY_RING_INNER,
  GLACIAL_SKY_RING_OUTER,
  GLACIAL_TERRAIN_LOOK_INDEX,
  glacialSkyRingDensity,
  glacialSkyRingState,
  sampleGlacialSkyRing,
} from '../../src/world/sky/glacialSkyRing'
import { skyBodyStyleForId } from '../../src/world/sky/skyPlanetAtlas'
import type { Vec3 } from '../../src/world/sky/skyMath'

const RAD_TO_DEG = 180 / Math.PI

afterEach(() => {
  resetSkyConvergence()
  params.set(skyGlacialRing.def.id, skyGlacialRing.def.default)
  params.set('sky.neighbourWorlds', 1)
})

describe('organic asymmetric planetary convergence and canonical Glacial ice ring arch (#1671, #1678)', () => {
  it('registers sky.convergenceStyle and sky.glacialRing with strict channel parity and zero-delta impact when off', () => {
    expect(skyConvergenceStyle.def.id).toBe('sky.convergenceStyle')
    expect(skyConvergenceStyle.def.default).toBe(0)
    expect(skyConvergenceStyle.def.scope).toBe('client')
    expect('betaDefault' in skyConvergenceStyle.def).toBe(false)
    expect(defaultForChannel(skyConvergenceStyle.def, 'production')).toBe(0)
    expect(defaultForChannel(skyConvergenceStyle.def, 'beta')).toBe(0)
    expect(resolveConvergenceStyle()).toBe('organic-triad')

    expect(skyGlacialRing.def.id).toBe('sky.glacialRing')
    expect(skyGlacialRing.def.default).toBe(1)
    expect(skyGlacialRing.def.min).toBe(0)
    expect(skyGlacialRing.def.max).toBe(1)
    expect(skyGlacialRing.def.scope).toBe('client')
    expect('betaDefault' in skyGlacialRing.def).toBe(false)
    expect(defaultForChannel(skyGlacialRing.def, 'production')).toBe(1)
    expect(defaultForChannel(skyGlacialRing.def, 'beta')).toBe(1)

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

  it.each([82.59, null])('keeps the arch off all three discs at convergence bearing %s', azimuthDeg => {
    const settings = { azimuthDeg, elevationDeg: 30, tiltDeg: 14, spanScale: 0.72, sizeScale: 1.06 }
    const sun: Vec3 = [0, 0, 0]
    const scale = params.get('sky.celestialScale')!.value
    try {
      params.set('sky.celestialScale', 0.24)
      miraSkyApi.setConvergence(1, settings)
      const worlds = surfaceSky('ice', 2400, 23.5, 50, 0, sun, 0)
      const axis = glacialSkyRingState(GLACIAL_TERRAIN_LOOK_INDEX, 0, 1, getConvergenceFramingAzimuth(sun))
      expect(worlds).toHaveLength(3)
      for (const body of worlds) {
        const [x, y, z] = body.direction
        const h = Math.hypot(x, z)
        // Test the centre and points on the apparent limb in its own tangent plane.
        for (let i = -1; i < 32; i++) {
          const a = i * Math.PI / 16
          const r = i < 0 ? 0 : body.radius
          const side = Math.sin(r) * Math.cos(a) / h
          const up = Math.sin(r) * Math.sin(a) / h
          const forward = Math.cos(r) - up * y
          const dir: Vec3 = [x * forward - z * side, y * Math.cos(r) + h * h * up, z * forward + x * side]
          expect(sampleGlacialSkyRing(dir, sun, axis).hit, body.id).toBe(false)
        }
      }
    } finally {
      params.set('sky.celestialScale', scale)
    }
  })

  it('produces 3 genuinely distinct, non-collinear, non-overlapping 3-body organic compositions on Glacial Sea', () => {
    const fingerprints: string[] = []
    for (let i = 0; i < CONVERGENCE_STYLES.length; i++) {
      const style = CONVERGENCE_STYLES[i]
      miraSkyApi.setConvergenceStyle(style)
      miraSkyApi.setConvergence(1)
      const sun: Vec3 = [0, 0, 0]
      const bodies = surfaceSky('ice', 2400, 22.0, 50, 0, sun, 0)
      updateSkyConvergenceLive(bodies)

      expect(miraSkyApi.convergence.style).toBe(style)
      expect(bodies.length, style).toBe(3)

      // Every composition must be strictly non-collinear (no straight-line syzygy).
      const align = convergenceAlignment(bodies)
      expect(align.visibleCount, style).toBe(3)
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
          expect(angularSeparation(bodies[a].light, bodies[b].light), `${style} light parity`).toBeLessThan(0.01)
        }
      }

      // Glacial is the ONE canonical ringed planet: Alpine and other neighbours on Glacial carry zero rings.
      expect(bodies.every(b => !(b.ringStrength && b.ringStrength > 0)), `${style} no fake neighbour rings`).toBe(true)

      if (style === 'organic-triad') {
        const glacialMoon = bodies.find(b => b.id === 'ice:glacialMoon')
        expect(glacialMoon).toBeDefined()
        expect(glacialMoon!.kind).toBe('moon')
        expect(skyBodyStyleForId(glacialMoon!.id).style).toBe(4)
      } else if (style === 'glacial-moon-triad') {
        const glacialMoon = bodies.find(b => b.id === 'ice:glacialMoon')
        expect(glacialMoon).toBeDefined()
        expect(glacialMoon!.kind).toBe('moon')
        expect(glacialMoon!.radius).toBe(Math.max(...radii))
        expect(skyBodyStyleForId(glacialMoon!.id).style).toBe(4)
        const elevs = bodies.map(b => Math.asin(b.direction[1]) * RAD_TO_DEG)
        expect(Math.max(...elevs) - Math.min(...elevs)).toBeGreaterThan(18)
      }

      fingerprints.push(bodies.map(b => `${b.id}:${b.radius.toFixed(3)}:${Math.round(Math.asin(b.direction[1]) * RAD_TO_DEG)}`).join('|'))
    }
    expect(new Set(fingerprints).size).toBe(3)
  })

  it('gives Glacial its canonical #1678 ice rings (and no other world) when viewed from neighbouring worlds', () => {
    const sun: Vec3 = [0, 0, 0]
    const fromAlpine = surfaceSky('alpine', 2400, 22.0, 50, 0, sun, 0)
    const glacial = fromAlpine.find(b => b.id?.split('~')[0] === 'ice')
    expect(glacial).toBeDefined()
    expect(glacial!.ringStrength).toBeCloseTo(0.90, 5)
    for (const other of fromAlpine) {
      if (other !== glacial) expect(other.ringStrength ?? 0).toBe(0)
    }

    // In ringed-conjunction on Alpine, Glacial takes the ringed hero slot and clears companions cleanly.
    miraSkyApi.setConvergenceStyle('ringed-conjunction')
    miraSkyApi.setConvergence(1)
    const alpineConv = surfaceSky('alpine', 2400, 22.0, 50, 0, [0, 0, 0], 0)
    const ringed = alpineConv.filter(b => (b.ringStrength ?? 0) > 0.5)
    expect(ringed.length).toBe(1)
    expect(ringed[0].id?.split('~')[0]).toBe('ice')
    for (const other of alpineConv) {
      if (other === ringed[0]) continue
      const sep = angularSeparation(ringed[0].direction, other.direction)
      expect(sep - (ringed[0].radius * GLACIAL_SKY_RING_OUTER + other.radius)).toBeGreaterThan(0.04)
    }
  })

  it('shows the same rings as the lobby, honours sky.glacialRing=0 suppression, and gates skyNeed/bodyGlare cleanly', () => {
    // Two pictures of one planet. The driving sky draws the rings farther out (#1800) and the lobby
    // has moved its own bands (#1726), so compare the layout: each dark gap sits at the same share
    // of the rings' width, and the sky leaves at least the lobby's wide gap around the planet.
    const share = (r: number, inner: number, outer: number) => (r - inner) / (outer - inner)
    const inSky = (r: number) => share(r, GLACIAL_SKY_RING_INNER, GLACIAL_SKY_RING_OUTER)
    const inLobby = (r: number) => share(r, GLACIAL_RING_INNER, GLACIAL_RING_OUTER)
    expect(Math.abs(inSky(GLACIAL_SKY_RING_CASSINI) - inLobby(GLACIAL_RING_CASSINI))).toBeLessThan(0.02)
    expect(Math.abs(inSky(GLACIAL_SKY_RING_ENCKE) - inLobby(GLACIAL_RING_ENCKE))).toBeLessThan(0.02)
    expect(glacialRingRadius(GLACIAL_SKY_RING_INNER)).toBeGreaterThanOrEqual(GLACIAL_RING_INNER)

    // Strictly inactive on every non-Glacial biome.
    for (const look of [0, 1, 2, 3, 5, 6, 7]) {
      const inactive = glacialSkyRingState(look, 0, 0, null, 1)
      expect(inactive[3], `look=${look}`).toBe(0)
    }

    // sky.glacialRing = 0 suppresses Glacial's overhead arch cleanly (kill-switch & Pixel GPU off arm).
    const suppressed = glacialSkyRingState(GLACIAL_TERRAIN_LOOK_INDEX, 0, 1, 0, 0)
    expect(suppressed[3]).toBe(0)
    const azRad = GLACIAL_SKY_RING_CONVERGENCE_OFFSET_DEG * Math.PI / 180
    const sunDay: Vec3 = [0, 0.7, 0.714]
    const makeDir = (elevDeg: number): Vec3 => {
      const e = (elevDeg * Math.PI) / 180
      return [Math.sin(azRad) * Math.cos(e), Math.sin(e), -Math.cos(azRad) * Math.cos(e)]
    }
    expect(sampleGlacialSkyRing(makeDir(19), sunDay, suppressed).hit).toBe(false)

    // Active on Glacial with unit normal.
    const axis = glacialSkyRingState(GLACIAL_TERRAIN_LOOK_INDEX, 0, 1, 0, 1)
    expect(axis[3]).toBe(1)
    expect(Math.hypot(axis[0], axis[1], axis[2])).toBeCloseTo(1, 6)

    // Radial bands mirror #1678: bright B-ring, crisp Cassini gap dip at 1.91, Encke dip at 2.15, zero outside bounds.
    expect(glacialSkyRingDensity(1.20)).toBe(0)
    expect(glacialSkyRingDensity(2.35)).toBe(0)
    const bRing = glacialSkyRingDensity(1.72)
    const cassini = glacialSkyRingDensity(GLACIAL_SKY_RING_CASSINI)
    const aRing = glacialSkyRingDensity(2.04)
    const encke = glacialSkyRingDensity(GLACIAL_SKY_RING_ENCKE)
    expect(bRing).toBeGreaterThan(0.55)
    expect(cassini).toBeLessThan(bRing * 0.25)
    expect(aRing).toBeGreaterThan(cassini * 3.0)
    expect(encke).toBeLessThan(aRing * 0.85)

    // Aim at the same physical B ring as the scale and viewing latitude change.
    const lat = GLACIAL_SKY_RING_ARCH_LAT_DEG * Math.PI / 180
    const r = glacialRingRadius(1.72)
    const peak = Math.atan2(r * Math.cos(lat) - 1, r * Math.sin(lat)) * 180 / Math.PI
    const midHit = sampleGlacialSkyRing(makeDir(peak), sunDay, axis)
    expect(midHit.hit).toBe(true)
    expect(midHit.rNorm).toBeGreaterThan(1.50)
    expect(midHit.rNorm).toBeLessThan(1.90)
    expect(midHit.alpha).toBeGreaterThan(0.08)
    expect(midHit.alpha).toBeLessThanOrEqual(1)
    expect(midHit.shadow).toBeCloseTo(1, 5)

    // The same hit falls into the planet's shadow with the sun directly opposite.
    const antiUnit: Vec3 = [-Math.sin(azRad) * Math.sin(lat), -Math.cos(lat), Math.cos(azRad) * Math.sin(lat)]
    const shadowed = sampleGlacialSkyRing(makeDir(peak), antiUnit, axis)
    expect(shadowed.hit).toBe(true)
    expect(shadowed.shadow).toBeLessThan(0.35)

    // Normal play uses the equatorial meridian without the convergence offset.
    const normalAxis = glacialSkyRingState(GLACIAL_TERRAIN_LOOK_INDEX, 40)
    expect(Math.atan2(-normalAxis[0], normalAxis[2])).toBeCloseTo(140 * Math.PI / 180)

    // Below horizon and straight overhead miss cleanly.
    expect(sampleGlacialSkyRing([0, -0.1, -0.995], sunDay, axis).hit).toBe(false)
    expect(sampleGlacialSkyRing([0, 1, 0], sunDay, axis).hit).toBe(false)

    // Shader contract: underwater skyNeed gate and foreground sun glare (bodyGlare) stay wired.
    const ringSrc = readFileSync(resolve(process.cwd(), 'src/world/sky/glacialSkyRing.ts'), 'utf8')
    expect(ringSrc).toContain('If(skyNeed.and(ringStr.greaterThan(0.001))')
    expect(ringSrc).toContain('const front = bodyBg.add(bodyGlare)')
  })
})
