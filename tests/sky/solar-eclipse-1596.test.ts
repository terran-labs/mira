import { afterEach, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Scene, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { params } from '../../shared/params'
import '../../shared/previewParams'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { auroraConfluence } from '../../src/world/sky/auroraConfluence'
import {
  ECLIPSE_AURORA_ACTIVITY,
  ECLIPSE_DIRECT_FLOOR,
  ECLIPSE_SKY_FLOOR,
  eclipseHorizonColor,
  eclipseTwilightAmbientFill,
  evaluateSolarEclipse,
} from '../../src/world/sky/eclipse'
import {
  SUN_ANGULAR_RADIUS,
  angularSeparation,
  applyEclipsePreview,
  circleCircleOverlapFraction,
  eclipsePreviewPhaseForFraction,
  findSolarTransit,
  skyEclipsePreview,
  solarOccultation,
  sunAngularRadius,
  surfaceSky,
} from '../../src/world/sky/ephemeris'
import { SUN_DISC_COS, sunDiscShape } from '../../src/world/sky/marsSky'
import { skyViewLut } from '../../src/world/sky/skyParams'
import type { Vec3 } from '../../src/world/sky/skyMath'

afterEach(() => {
  params.set(skyEclipsePreview.def.id, 0)
})

describe('circle-circle solar occultation geometry (#1596)', () => {
  it('computes exact miss, tangency, partial, annular, and total fractions', () => {
    const rSun = SUN_ANGULAR_RADIUS
    const rEqual = rSun
    const rLarger = rSun * 1.35
    const rSmaller = rSun * 0.5

    // Complete miss and exact external tangency -> exact 0
    expect(circleCircleOverlapFraction(rSun + rLarger + 0.01, rSun, rLarger)).toBe(0)
    expect(circleCircleOverlapFraction(rSun + rLarger, rSun, rLarger)).toBe(0)
    expect(circleCircleOverlapFraction(rSun + rEqual, rSun, rEqual)).toBe(0)

    // Grazing overlap -> strictly positive and small
    const graze = circleCircleOverlapFraction(rSun + rLarger - 1e-4, rSun, rLarger)
    expect(graze).toBeGreaterThan(0)
    expect(graze).toBeLessThan(0.01)

    // Equal discs separated by one radius: exact analytical lens area / (pi * r^2) = 2/3 - sqrt(3)/(2*pi)
    const analytical = 2 / 3 - Math.sqrt(3) / (2 * Math.PI)
    expect(circleCircleOverlapFraction(rEqual, rSun, rEqual)).toBeCloseTo(analytical, 10)
    expect(circleCircleOverlapFraction(0, rSun, rEqual)).toBe(1)

    // Total eclipse (rBody > rSun, d <= rBody - rSun) -> exact 1
    expect(circleCircleOverlapFraction(0, rSun, rLarger)).toBe(1)
    expect(circleCircleOverlapFraction(rLarger - rSun, rSun, rLarger)).toBe(1)
    expect(circleCircleOverlapFraction(rLarger - rSun + 1e-4, rSun, rLarger)).toBeLessThan(1)

    // Annular eclipse / interior transit (rBody < rSun, d <= rSun - rBody) -> exact (rBody / rSun)^2
    expect(circleCircleOverlapFraction(0, rSun, rSmaller)).toBeCloseTo(0.25, 10)
    expect(circleCircleOverlapFraction(rSun - rSmaller, rSun, rSmaller)).toBeCloseTo(0.25, 10)
    expect(circleCircleOverlapFraction(rSun - rSmaller + 1e-4, rSun, rSmaller)).toBeLessThan(0.25)

    // Monotonically non-increasing across partial sweep
    let prev = 1
    for (let i = 0; i <= 100; i++) {
      const d = (i / 100) * (rSun + rLarger)
      const f = circleCircleOverlapFraction(d, rSun, rLarger)
      expect(Number.isFinite(f)).toBe(true)
      expect(f).toBeGreaterThanOrEqual(0)
      expect(f).toBeLessThanOrEqual(prev + 1e-12)
      prev = f
    }
  })

  it('guards non-finite inputs and ignores bodies behind the Sun (superior conjunction)', () => {
    expect(circleCircleOverlapFraction(NaN, SUN_ANGULAR_RADIUS, 0.01)).toBe(0)
    expect(circleCircleOverlapFraction(0, 0, 0.01)).toBe(0)
    expect(circleCircleOverlapFraction(0, SUN_ANGULAR_RADIUS, -0.01)).toBe(0)

    const sun: Vec3 = [0, 0.6, 0.8]
    // Body directly behind the Sun (inFrontOfSun: false) must never trigger an eclipse
    const behind = solarOccultation(sun, [
      { id: 'far-neighbour', direction: [...sun], radius: 0.02, kind: 'neighbour', phase: 1, inFrontOfSun: false },
    ])
    expect(behind.fraction).toBe(0)
    expect(behind.total).toBe(false)

    // Full-phase body without inFrontOfSun flag is also behind the Sun
    const fullPhase = solarOccultation(sun, [
      { id: 'full-neighbour', direction: [...sun], radius: 0.02, kind: 'neighbour', phase: 0.99 },
    ])
    expect(fullPhase.fraction).toBe(0)

    // Same body in front of the Sun (inferior conjunction, phase ~ 0) triggers full totality
    const inFront = solarOccultation(sun, [
      { id: 'near-neighbour', direction: [...sun], radius: 0.015, kind: 'neighbour', phase: 0.01, inFrontOfSun: true },
    ])
    expect(inFront.fraction).toBe(1)
    expect(inFront.total).toBe(true)
    expect(inFront.annular).toBe(false)
    expect(inFront.bodyId).toBe('near-neighbour')

    // Small body in front of the Sun triggers annular eclipse
    const annular = solarOccultation(sun, [
      { id: 'small-moonlet', direction: [...sun], radius: SUN_ANGULAR_RADIUS * 0.6, kind: 'moonlet', phase: 0, inFrontOfSun: true },
    ])
    expect(annular.fraction).toBeCloseTo(0.36, 8)
    expect(annular.total).toBe(false)
    expect(annular.annular).toBe(true)
  })

  it('matches AlienSkyMesh sunDiscShape angular radius accurately across default and Mars scales', () => {
    expect(sunAngularRadius(SUN_DISC_COS)).toBeCloseTo(SUN_ANGULAR_RADIUS, 12)
    const marsShape = sunDiscShape(0.66)
    expect(sunAngularRadius(marsShape[0])).toBeCloseTo(SUN_ANGULAR_RADIUS * 0.66, 8)
    expect(angularSeparation([1, 0, 0], [1, 0, 0])).toBe(0)
    expect(angularSeparation([1, 0, 0], [0, 1, 0])).toBeCloseTo(Math.PI / 2, 10)
  })
})

describe('solar eclipse totality response curves (#1596)', () => {
  it('preserves exact midday invariance when occultation is zero or the Sun is below the limb', () => {
    const midday = evaluateSolarEclipse(0, 0.5, 0.015, 'alpine')
    expect(midday.fraction).toBe(0)
    expect(midday.directScale).toBe(1)
    expect(midday.shadowScale).toBe(1)
    expect(midday.glareScale).toBe(1)
    expect(midday.skyScale).toBe(1)
    expect(midday.zenithDeepen).toBe(0)
    expect(midday.horizonRing).toBe(0)
    expect(midday.starReveal).toBe(0)
    expect(midday.auroraReveal).toBe(0)
    expect(midday.coronaStrength).toBe(0)
    expect(midday.diamondRing).toBe(0)
    expect(midday.twilightFloor).toBe(0)
    expect(midday.occulterRadius).toBe(0)

    // Sun behind planet at night -> exact zero eclipse even if raw alignment is 1
    const belowLimb = evaluateSolarEclipse(1, -0.1, 0.02, 'moon')
    expect(belowLimb.fraction).toBe(0)
    expect(belowLimb.directScale).toBe(1)
    expect(belowLimb.coronaStrength).toBe(0)

    expect(eclipseHorizonColor(0, 1, [1, 0.7, 0.4])).toEqual([0, 0, 0])
    expect(eclipseTwilightAmbientFill(0, 0.3, 1.5)).toEqual([0, 0, 0])
  })

  it('dims direct light and sky monotonically while keeping a finite playable totality floor', () => {
    let prevDirect = 1
    let prevSky = 1
    let prevShadow = 1
    let prevGlare = 1
    let prevZenith = 0
    let prevHorizon = 0
    let prevStars = 0
    let prevAurora = 0
    let prevCorona = 0
    let maxDiamond = 0

    for (let i = 0; i <= 100; i++) {
      const f = i / 100
      const r = evaluateSolarEclipse(f, 0.6, 0.014, 'alpine')
      for (const v of [
        r.fraction, r.directScale, r.shadowScale, r.glareScale, r.skyScale,
        r.zenithDeepen, r.horizonRing, r.starReveal, r.auroraReveal,
        r.coronaStrength, r.diamondRing, r.twilightFloor,
      ]) {
        expect(Number.isFinite(v)).toBe(true)
      }
      expect(r.directScale).toBeLessThanOrEqual(prevDirect + 1e-12)
      expect(r.skyScale).toBeLessThanOrEqual(prevSky + 1e-12)
      expect(r.shadowScale).toBeLessThanOrEqual(prevShadow + 1e-12)
      expect(r.glareScale).toBeLessThanOrEqual(prevGlare + 1e-12)
      expect(r.zenithDeepen).toBeGreaterThanOrEqual(prevZenith - 1e-12)
      expect(r.horizonRing).toBeGreaterThanOrEqual(prevHorizon - 1e-12)
      expect(r.starReveal).toBeGreaterThanOrEqual(prevStars - 1e-12)
      expect(r.auroraReveal).toBeGreaterThanOrEqual(prevAurora - 1e-12)
      expect(r.coronaStrength).toBeGreaterThanOrEqual(prevCorona - 1e-12)
      maxDiamond = Math.max(maxDiamond, r.diamondRing)
      prevDirect = r.directScale
      prevSky = r.skyScale
      prevShadow = r.shadowScale
      prevGlare = r.glareScale
      prevZenith = r.zenithDeepen
      prevHorizon = r.horizonRing
      prevStars = r.starReveal
      prevAurora = r.auroraReveal
      prevCorona = r.coronaStrength
    }

    const total = evaluateSolarEclipse(1, 0.6, 0.014, 'alpine')
    expect(total.directScale).toBeCloseTo(ECLIPSE_DIRECT_FLOOR, 8)
    expect(total.directScale).toBeGreaterThan(0)
    expect(total.skyScale).toBeCloseTo(ECLIPSE_SKY_FLOOR, 8)
    expect(total.shadowScale).toBe(0)
    expect(total.glareScale).toBe(0)
    expect(total.starReveal).toBe(1)
    expect(total.auroraReveal).toBe(1)
    expect(total.coronaStrength).toBe(1)
    expect(total.diamondRing).toBe(0)
    expect(maxDiamond).toBeGreaterThan(0.5)

    // Playable twilight floor and 360-degree warm horizon ring at totality
    const fill = eclipseTwilightAmbientFill(total.twilightFloor, 0.9, 0.05)
    expect(fill[0] + fill[1] + fill[2]).toBeGreaterThan(0.1)
    const ring = eclipseHorizonColor(total.horizonRing, 1, [1.0, 0.72, 0.45])
    expect(ring[0]).toBeGreaterThan(ring[2]) // warm sunset-amber bias
    expect(eclipseHorizonColor(total.horizonRing, 0, [1, 1, 1])).toEqual([0, 0, 0]) // airless stays dark
  })

  it('reveals world-appropriate aurora during totality without leaking into midday or airless Moon', () => {
    // Glacial Sea (look 4) at midday (sunY = +0.55): zero aurora when not eclipsed
    expect(auroraConfluence(4, ECLIPSE_AURORA_ACTIVITY, 0.8, 0.55, 0.2, 0)).toBe(0)
    // Glacial Sea during totality (eclipseDarkness = 1): strong emerald-violet aurora
    expect(auroraConfluence(4, ECLIPSE_AURORA_ACTIVITY, 0.8, 0.55, 0.2, 1)).toBeGreaterThan(0.4)
    // Airless Moon (look 7): zero aurora even in totality
    expect(auroraConfluence(7, ECLIPSE_AURORA_ACTIVITY, 0.8, 0.55, 0, 1)).toBe(0)
    // Desert (look 1, threshold 0.85): zero aurora at normal eclipse activity
    expect(auroraConfluence(1, ECLIPSE_AURORA_ACTIVITY, 0.8, 0.55, 0.1, 1)).toBe(0)
  })
})

describe('deterministic transit finder & preview alignment (#1596)', () => {
  it('defaults sky.eclipsePreview to 0 and aligns partial, totality, and diamond ring on Glacial Sea', () => {
    expect(skyEclipsePreview.def.default).toBe(0)
    expect(skyEclipsePreview.value).toBe(0)

    const sun: Vec3 = [0, 0, 0]
    const baseBodies = surfaceSky('ice', 1000, 15.5, 50, 0, sun, 0)
    expect(baseBodies.length).toBeGreaterThan(0)
    const baseOcc = solarOccultation(sun, baseBodies)
    expect(baseOcc.fraction).toBe(0)

    // Preview totality (0.5): body centered on the Sun, dark backlit phase = 0
    const totBodies = baseBodies.map(b => ({ ...b, direction: [...b.direction] as Vec3, light: [...b.light] as Vec3 }))
    const occulter = applyEclipsePreview(totBodies, sun, 0.5)
    expect(occulter).toBeDefined()
    const totOcc = solarOccultation(sun, totBodies)
    expect(totOcc.fraction).toBe(1)
    expect(totOcc.total).toBe(true)
    expect(occulter!.phase).toBe(0)

    // Preview exact 50% partial ingress
    const p50 = eclipsePreviewPhaseForFraction(0.5, SUN_ANGULAR_RADIUS, occulter!.radius, false)
    const partBodies = baseBodies.map(b => ({ ...b, direction: [...b.direction] as Vec3, light: [...b.light] as Vec3 }))
    applyEclipsePreview(partBodies, sun, p50)
    const partOcc = solarOccultation(sun, partBodies)
    expect(partOcc.fraction).toBeCloseTo(0.5, 2)
    expect(partOcc.total).toBe(false)

    // Preview diamond-ring egress (~97% occultation)
    const pDiamond = eclipsePreviewPhaseForFraction(0.97, SUN_ANGULAR_RADIUS, occulter!.radius, true)
    const diamBodies = baseBodies.map(b => ({ ...b, direction: [...b.direction] as Vec3, light: [...b.light] as Vec3 }))
    applyEclipsePreview(diamBodies, sun, pDiamond)
    const diamOcc = solarOccultation(sun, diamBodies)
    expect(diamOcc.fraction).toBeCloseTo(0.97, 2)
    const diamResp = evaluateSolarEclipse(diamOcc.fraction, 0.6, diamOcc.occulterRadius, diamOcc.bodyId)
    expect(diamResp.diamondRing).toBeGreaterThan(0.5)
  })

  it('finds real orbital alignments deterministically via findSolarTransit', () => {
    const a = findSolarTransit('alpine', { startTime: 0, duration: 2400, steps: 240, hour: 14 })
    const b = findSolarTransit('alpine', { startTime: 0, duration: 2400, steps: 240, hour: 14 })
    expect(a.time).toBe(b.time)
    expect(a.fraction).toBe(b.fraction)
    expect(Number.isFinite(a.separation)).toBe(true)
    expect(a.bodyId).toBeDefined()
  })

  it('adds zero extra texture samplers to AlienSkyMesh across desktop and mobile SkyViewLut builds', () => {
    const prevLut = skyViewLut.value
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    renderer.hasFeature = (f: string) => f === 'shader-f16'
    const countSamplers = (mesh: AlienSkyMesh) => {
      const builder = new WGSLNodeBuilder(mesh, renderer) as WGSLNodeBuilder & {
        scene: Scene; build(): void; fragmentShader: string
      }
      builder.scene = new Scene()
      builder.camera = new PerspectiveCamera()
      builder.build()
      return new Set(Array.from(builder.fragmentShader.matchAll(/\btexture(?:Sample\w*|Load)\(\s*(\w+)/g), m => m[1])).size
    }
    try {
      for (const lut of [0, 1]) {
        params.set('sky.viewLut', lut)
        const sky = new AlienSkyMesh()
        try {
          expect(countSamplers(sky)).toBeLessThanOrEqual(6)
        } finally {
          sky.geometry.dispose()
          ;(sky.material as { dispose(): void }).dispose()
        }
      }
    } finally {
      params.set('sky.viewLut', prevLut)
    }
  })
})
