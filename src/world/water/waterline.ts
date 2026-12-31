/**
 * The waterline: crossing the surface is a moment, not a cut.
 *
 * A sheet just in front of the lens. While the lens is near the surface the sheet draws the
 * surface where it crosses the glass: everything below the line takes the liquid's colour and
 * the line itself is the meniscus, the film of liquid that clings to the glass there. At sea and on
 * inland sheets, drawnSurface.ts locates the cut on the displaced mesh. Lava and surfaces
 * without a mounted sheet use the local fitted plane.
 *
 * The meniscus has no light of its own (issue 278: it was unlit HDR white, a glowing bar at
 * night). It is a band several pixels wide, shaded with the liquid's colour as the lens sees it,
 * which follows daylight, with a faint lit lip on its air side. The scene remains visible
 * through the water film. Lava's film glows as lava does.
 * The post chain softens the picture under the band where it runs (PostChain.ts).
 *
 * After surfacing, a brief draining wet film and aspect-corrected procedural drops run down the
 * glass with gravity and stick-slip hesitation before evaporating cleanly (or glowing orange and
 * cooling into dark crust beads for lava). Zero textures or bitmaps.
 */
import { surfacingDrops } from '../../../shared/previewParams'
import { GatedViewportTexture, midPassCopyAllowed } from '../../core/midPassCopy'
import * as T from 'three/webgpu'
import {
  abs, dot, float, floor, Fn, fract, If, mat3, max, mix, positionLocal, renderGroup, screenUV, select, sin, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { liquidDaylightNode } from './daylight'
import { LensFilm, surfacingDetail } from './lensFilm'
export { surfacingDetail } from './lensFilm'
import { REFERENCE_HEIGHT, heightAtLens, lensCoverNow, lensNearSea, lensNearSeaNow, lensSurfacePx, meniscusOpacityNode, meniscusProfile, meniscusWidthNode, waterlineProbe, waterlineProbeNow } from './drawnSurface'

/** How far in front of the lens the sheet sits, in near-plane distances. */
const SHEET = 1.5
/** The sheet's size as a multiple of the view's, so its edge never shows. */
const SHEET_OVERSIZE = 1.05
/** Pixels at REFERENCE_HEIGHT that one unit of the sheet's -1..1 coordinate spans. */
const SHEET_UNIT_PX = (REFERENCE_HEIGHT / 2) * SHEET_OVERSIZE
/**
 * The film's colours, as multiples of the liquid's colour seen from inside (dark at night, since
 * that colour follows daylight). The body is the water itself, so under the line it is unseen and
 * above it the water seems to climb the glass. The lip is a whisper lighter, with a little of the
 * sky's light scaled by daylight, and is capped under white so that no exposure lifts it into the
 * glow pass ahead of the scene round it.
 */
const FILM_BODY = 1
const FILM_LIP = 1.12
const FILM_LIP_SKY = 0.03
const FILM_LIP_CAP = 0.8
/** Maximal tint strength on the water film. A wet lens still transmits the scene behind it. */
const WATER_FILM_ALPHA = 0.25
/** Lava's film, as multiples of its glow: the cooler skin at the glass, and its hotter lip. */
const LAVA_FILM_BODY = 0.6
const LAVA_FILM_LIP = 0.9
/** Default seconds the lens droplets take to clear after surfacing. */
export const DRIP_SECONDS = 2.2

export const waterLensDrops = defineParam<number>({
  id: 'water.lensDrops', label: 'Lens water drops', group: 'Water', scope: 'client',
  default: 0, min: 0, max: 2, step: 0.05,
})
export const waterLensDripSeconds = defineParam<number>({
  id: 'water.lensDripSeconds', label: 'Lens clearing time (s)', group: 'Water', scope: 'client',
  default: DRIP_SECONDS, min: 0.5, max: 5, step: 0.1,
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, lo: number, invSpan: number): N => smoothstep(lo, lo + 1 / invSpan, x)
const invHermite = (x: N, lo: number, invSpan: number): N => float(1).sub(hermite(x, lo, invSpan))

const hash21 = (p: N) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453))
const hash11 = (v: N) => fract(sin(v.mul(127.1)).mul(43758.5453))

interface DropLayerResult {
  body: N
  rim: N
  topShade: N
  caustic: N
  spec: N
  trail: N
}

/**
 * Pure leaf WGSL function for one procedural grid layer of gravity-sliding organic droplets with
 * stick-slip hesitation and narrow beaded trails. Emits one shared WGSL function body across the
 * large, medium, and fine droplet scales (~25 KB WGSL saved on waterline compile).
 *
 * Returns mat3 with column 0 = (body, rim, topShade), column 1 = (caustic, spec, trail).
 */
const dropLayerFn = Fn(([q, cfgA, cfgB, cfgC]: [N, N, N, N]) => {
  const scale = cfgA.x, seedOffset = cfgA.y, speedScale = cfgA.z, sizeScale = cfgA.w
  const presenceMin = cfgB.x, trailScale = cfgB.y, lava = cfgB.z, clearBase = cfgB.w
  const t = cfgC.x, frac = cfgC.y, lavaSpeed = cfgC.z

  const p = q.mul(scale).toVar()
  const col = floor(p.x).toVar()
  const colSeed = hash11(col.add(seedOffset)).toVar()
  const delay = colSeed.mul(0.18)
  const tau = max(float(0), t.sub(delay)).toVar()
  // tau^1.5 acceleration without pow(0, ...) risk on Metal/GLSL compilers.
  const accel = tau.mul(tau.add(1e-4).sqrt())
  const stick = sin(t.mul(float(3.2).add(colSeed.mul(3.5))).add(colSeed.mul(6.283))).mul(0.07)
  const slide = accel.mul(speedScale).mul(float(0.65).add(colSeed.mul(0.7))).mul(lavaSpeed).add(stick)
  const sy = p.y.add(slide).toVar()
  const row = floor(sy).toVar()
  const cell = vec2(col, row).add(seedOffset).toVar()
  const hA = hash21(cell)
  const body = float(0).toVar(), rim = float(0).toVar(), topShade = float(0).toVar()
  const caustic = float(0).toVar(), spec = float(0).toVar(), trail = float(0).toVar()
  // ~70% of cells have no drop (presenceMin 0.68..0.76); skip 3 hashes, 3 sin(), 4 sqrt(), and 10 smoothsteps there.
  If(hA.greaterThan(presenceMin), () => {
    const hB = hash21(cell.add(vec2(17.3, 9.7))).toVar()
    const hC = hash21(cell.add(vec2(31.1, 53.9))).toVar()
    const hD = hash21(cell.add(vec2(71.7, 13.3)))

    const clearFront = clearBase.add(sin(q.x.mul(5.5).add(hB.mul(6.283))).mul(0.08))
    const dyClear = q.y.sub(clearFront).toVar()
    const ageIn = frac.add(hB.mul(0.22)).min(1).toVar()
    const fade = float(0).toVar()
    If(dyClear.lessThan(0.36).and(ageIn.lessThan(1.0)), () => {
      const topClear = float(1).toVar()
      If(dyClear.greaterThan(0), () => { topClear.assign(invHermite(dyClear, 0, 1 / 0.36)) })
      const ageFade = float(1).toVar()
      If(ageIn.greaterThan(0.55), () => { ageFade.assign(invHermite(ageIn, 0.55, 1 / 0.45)) })
      fade.assign(topClear.mul(ageFade))
    })
    If(fade.greaterThan(0.001), () => {
      const fx = p.x.sub(col).sub(0.5).sub(hB.sub(0.5).mul(0.38))
      const fy = sy.sub(row).sub(0.5).sub(hC.sub(0.5).mul(0.34))
      const meander = sin(p.y.mul(float(1.8).add(hB.mul(1.4))).add(hC.mul(6.283))).mul(0.07)
      const lx = fx.sub(meander).toVar()
      const ly = fy.toVar()

      const rad: N = float(0.11).add(hD.mul(0.085)).mul(sizeScale).mul(float(0.42).add(fade.mul(0.58))).max(0.025).toVar()
      const taper = float(1).toVar()
      If(ly.greaterThan(-0.08), () => {
        If(ly.lessThan(0.24), () => { taper.assign(mix(float(1), float(1.6), hermite(ly, -0.08, 1 / 0.32))) })
          .Else(() => { taper.assign(1.6) })
      })
      const dx = lx.mul(taper).toVar(), dy = ly.mul(0.72).toVar()
      const distSq = dx.mul(dx).add(dy.mul(dy)).toVar()
      // Both drop body and rim are identically 0 for rn >= 1.03 (1.03^2 = 1.0609 < 1.07).
      If(distSq.lessThan(rad.mul(rad).mul(1.07)), () => {
        const invRad = float(1).div(rad).toVar()
        const rn = distSq.sqrt().mul(invRad).toVar()
        const bVal = float(1).toVar()
        If(rn.greaterThan(0.84), () => { bVal.assign(invHermite(rn, 0.84, 1 / 0.16)) })
        // Rim rises [0.76, 0.93] and falls [0.93, 1.03]: skip both Hermites inside core (rn <= 0.76).
        const rVal = float(0).toVar()
        If(rn.greaterThan(0.76), () => {
          If(rn.lessThan(0.93), () => { rVal.assign(hermite(rn, 0.76, 1 / 0.17)) })
            .Else(() => { rVal.assign(invHermite(rn, 0.93, 10)) })
        })

        const bf = bVal.mul(fade).toVar()
        body.assign(bf)
        rim.assign(rVal.mul(fade))
        // Lava droplets only use body, rim, and trail; skip all 3 water-bead highlight sqrts on lava.
        If(bVal.greaterThan(0.001).and(lava.lessThan(0.5)), () => {
          const nx = lx.mul(invRad).toVar(), ny = ly.mul(invRad).toVar()
          // Guard each highlight/caustic sqrt behind its exact squared support radius.
          If(ny.greaterThan(-0.1), () => {
            const vTop = vec2(nx.mul(0.9), ny.sub(0.34)).toVar()
            const topSq = dot(vTop, vTop).toVar()
            If(topSq.lessThan(0.5184), () => {
              topShade.assign(invHermite(topSq.sqrt(), 0, 1 / 0.72).mul(hermite(ny, -0.1, 1 / 0.55)).mul(bf))
            })
          })
          const vCaus = vec2(nx.mul(0.82), ny.add(0.36)).toVar()
          const causSq = dot(vCaus, vCaus).toVar()
          If(causSq.lessThan(0.3364), () => {
            caustic.assign(invHermite(causSq.sqrt(), 0, 1 / 0.58).mul(bf))
          })
          const vSpec = vec2(nx.add(0.25), ny.sub(0.32)).toVar()
          const specSq = dot(vSpec, vSpec).toVar()
          If(specSq.lessThan(0.1736), () => {
            const specRaw = max(float(0), float(1).sub(specSq.sqrt().mul(2.4))).toVar()
            const spec2 = specRaw.mul(specRaw).toVar()
            spec.assign(spec2.mul(spec2).mul(bf))
          })
        })
      })

      If(trailScale.greaterThan(0).and(ly.greaterThan(0.02)).and(ly.lessThan(0.46)), () => {
        // Test narrow vertical trail strip (|lx| < 1.15*tRad, ~5% of cell) before rise/fall Hermites and trail sin().
        const tRad = rad.mul(0.22).toVar()
        const absLx = abs(lx).toVar()
        If(absLx.lessThan(tRad.mul(1.15)), () => {
          // Rise [0.02, 0.14] and fall [0.26, 0.46] never overlap: evaluate only the active Hermite.
          const behind = float(1).toVar()
          If(ly.lessThan(0.14), () => { behind.assign(hermite(ly, 0.02, 1 / 0.12)) })
            .ElseIf(ly.greaterThan(0.26), () => { behind.assign(invHermite(ly, 0.26, 5)) })
          // hermite(sin*0.5 + 0.5, 0.15, 1/0.7) === hermite(sin, -0.7, 1/1.4).
          const beadBreak = hermite(sin(ly.mul(26).add(hC.mul(6.283))), -0.7, 1 / 1.4).mul(0.55).add(0.45)
          const across = float(1).toVar()
          If(absLx.greaterThan(tRad.mul(0.4)), () => {
            across.assign(float(1).sub(smoothstep(tRad.mul(0.4), tRad.mul(1.15), absLx)))
          })
          trail.assign(across.mul(behind).mul(beadBreak).mul(float(0.14).mul(trailScale)).mul(fade))
        })
      })
    })
  })
  return mat3(vec3(body, rim, topShade), vec3(caustic, spec, trail), vec3(0, 0, 0))
}, { q: 'vec2', cfgA: 'vec4', cfgB: 'vec4', cfgC: 'vec3', return: 'mat3' })

function dropLayer(
  q: N, scale: number, seedOffset: number, speedScale: number, sizeScale: number,
  presenceMin: number, trailScale: number, t: N, frac: N, lava: N, clearBase: N, lavaSpeed: N,
): DropLayerResult {
  const m: N = dropLayerFn(
    q,
    vec4(scale, seedOffset, speedScale, sizeScale),
    vec4(presenceMin, trailScale, lava, clearBase),
    vec3(t, frac, lavaSpeed),
  ).toVar()
  const c0 = m.element(0)
  const c1 = m.element(1)
  return { body: c0.x, rim: c0.y, topShade: c0.z, caustic: c1.x, spec: c1.y, trail: c1.z }
}

/**
 * Height above the water surface of points on the sheet: writes (centre, per unit right, per
 * unit up) into `out` for sheet coordinates in -1..1. `height` is the lens' height above the
 * surface under it, `forward`, `right` and `up` the lens' unit axes in world space, `d` the
 * sheet's distance, `halfW` and `halfH` its half size, and the slopes the surface's rise per
 * metre along x and z there. The surface is a plane over the sheet's few centimetres.
 */
export function waterlinePlane(
  height: number, forward: { x: number; y: number; z: number }, right: readonly number[], up: readonly number[],
  d: number, halfW: number, halfH: number, slopeX: number, slopeZ: number, out: T.Vector3,
): T.Vector3 {
  return out.set(
    height + d * (forward.y - slopeX * forward.x - slopeZ * forward.z),
    halfW * (right[1] - slopeX * right[0] - slopeZ * right[2]),
    halfH * (up[1] - slopeX * up[0] - slopeZ * up[2]),
  )
}

export class Waterline {
  readonly mesh: T.Mesh<T.PlaneGeometry, T.MeshBasicNodeMaterial>
  /**
   * Height above the water surface of a point on the sheet, metres, as h = x + y s.x + z s.y for
   * sheet coordinates s in -1..1 (centre, right, up). Exact for a plane surface; the sheet spans
   * centimetres, over which the surface is one.
   */
  private readonly plane = uniform(new T.Vector3(10, 0, 0))
  /** 0..1: how far into a crossing the lens is (the lens rule's wash); the line shows only then. */
  private readonly crossing = uniform(0)
  /** Seconds since the lens last came up out of a liquid. */
  private readonly sinceUp = uniform(99)
  private readonly tint = uniform(new T.Color(0.1, 0.4, 0.45))
  private readonly lava = uniform(0)
  private readonly aspect = uniform(1.6)
  private readonly dropGain = uniform(0)
  private readonly dripDur = uniform(DRIP_SECONDS)
  private readonly invDripDur = uniform(1 / DRIP_SECONDS)
  private wasUnder = false
  private emergedFromWater = false
  private lastSubmergedKind: string | null = null
  private readonly previewFilm = uniform(0)
  private surfaced = 99
  private readonly film = new LensFilm()
  private readonly forward = new T.Vector3()
  private readonly rightAxis: [number, number, number] = [0, 0, 0]
  private readonly upAxis: [number, number, number] = [0, 0, 0]
  private lastFov = Number.NaN
  private tanHalfFov = 0

  constructor(private readonly scene: T.Scene) {
    for (const u of [this.plane, this.sinceUp, this.tint, this.lava, this.crossing, this.aspect, this.dropGain, this.dripDur, this.invDripDur, this.previewFilm]) {
      (u as unknown as { setGroup(g: unknown): { onRenderUpdate(f: () => unknown): void } }).setGroup(renderGroup).onRenderUpdate(() => u.value)
    }
    const material = new T.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false })
    material.name = 'waterline-lens'
    material.fog = false
    // The capture camera can widen the projection after update() fits the sheet (#563).
    // Scale its vertices and the fitted liquid plane by the same render-time factor.
    const viewScale = uniform(1).setGroup(renderGroup).onRenderUpdate(({ camera }) => {
      const projectedHeight = this.tanHalfFov * Math.abs(camera?.projectionMatrix.elements[5] ?? 0)
      return projectedHeight > 1e-4 ? 1 / projectedHeight : 1
    })
    material.positionNode = positionLocal.mul(vec3(viewScale, viewScale, 1))
    const behind = new GatedViewportTexture()
    behind.gate = renderer => this.previewFilm.value > 0 && midPassCopyAllowed() && renderer.getRenderTarget() !== null
    const refracting = uniform(0).setGroup(renderGroup).onRenderUpdate(({ renderer }) => renderer && behind.gate(renderer) ? 1 : 0)

    // Hoist view-constant waterline plane metrics and film colours to vertex varyings.
    const planeSlope = vec2(this.plane.y, this.plane.z).mul(viewScale)
    const gradV = planeSlope.length().max(1e-6)
    const invGradV = float(1).div(gradV).toVar()
    const nearV = invHermite(abs(this.plane.x).mul(invGradV), 0.9, 1 / 0.3).mul(this.crossing).toVar()
    const notSeaV = float(1).sub(lensNearSea)
    const filmNearV = mix(nearV, float(1), lensNearSea)
    const vPlaneMeta = vec4(invGradV, nearV, filmNearV, notSeaV).toVarying('vWlPlaneMeta')
    const sVert = uv().mul(2).sub(1)
    const vSigned = this.plane.x.add(dot(planeSlope, sVert)).mul(invGradV).toVarying('vWlSigned')
    const waterLipV = this.tint.mul(FILM_LIP).add(vec3(0.8, 0.9, 1).mul(liquidDaylightNode).mul(FILM_LIP_SKY)).min(vec3(FILM_LIP_CAP))
    const vFilmBody = mix(this.tint.mul(FILM_BODY), this.tint.mul(LAVA_FILM_BODY), this.lava).toVarying('vWlFilmBody')
    const vFilmLip = mix(waterLipV, this.tint.mul(LAVA_FILM_LIP), this.lava).toVarying('vWlFilmLip')

    material.outputNode = Fn(() => {
      const out = vec4(0).toVar()
      If(waterlineProbe.equal(1), () => {
        out.assign(vec4(select(heightAtLens().lessThan(0), float(1), float(0)), 0, 0, 1))
      }).Else(() => {
        If(waterlineProbe.lessThan(1.5), () => {
          const s = uv().mul(2).sub(1).toVar()
          const signed = vSigned
          const under = vec3(0).toVar()
          const bodyAlpha = float(0).toVar()
          // Skip fitted-plane body shading when sea per-pixel mode owns the surface or crossing is off.
          If(vPlaneMeta.w.greaterThan(0.001).and(vPlaneMeta.y.greaterThan(0.001)).and(signed.lessThan(0.012)), () => {
            const below = float(1).toVar()
            If(signed.greaterThan(-0.012), () => { below.assign(invHermite(signed, -0.012, 1 / 0.024)) })
            const planeBody = below.mul(vPlaneMeta.y).mul(0.55).mul(vPlaneMeta.w).toVar()
            bodyAlpha.assign(planeBody)
            If(planeBody.greaterThan(0.001), () => {
              const depthS = signed.negate().toVar()
              const uMix = float(0).toVar()
              If(depthS.greaterThan(0), () => {
                If(depthS.lessThan(0.6), () => { uMix.assign(hermite(depthS, 0, 1 / 0.6)) }).Else(() => { uMix.assign(1) })
              })
              under.assign(mix(this.tint.mul(1.4), this.tint.mul(0.85), uMix))
            })
          })

          // The film: one profile across the line, from the sea's own curve while the medium is
          // decided per pixel (drawnSurface.ts), else from the fitted plane. Branch rather than
          // select() so lensSurfacePx() and meniscusProfile() are skipped when off the crossing line.
          const lineColour = vec3(vFilmBody).toVar()
          const lineAlpha = float(0).toVar()
          If(vPlaneMeta.z.greaterThan(0.001), () => {
            const surfPx = float(0).toVar()
            If(lensNearSea.greaterThan(0.5), () => {
              surfPx.assign(lensSurfacePx())
            }).Else(() => {
              surfPx.assign(signed.mul(SHEET_UNIT_PX))
            })
            const film = meniscusProfile(surfPx, meniscusWidthNode)
            lineColour.assign(mix(vFilmBody, vFilmLip, film.sheen))
            const filmStrength = mix(float(WATER_FILM_ALPHA), float(1), this.lava)
            lineAlpha.assign(film.shade.mul(meniscusOpacityNode).mul(vPlaneMeta.z).mul(filmStrength))
          })

          const dropColOut = vec3(0).toVar()
          const wetAlpha = float(0).toVar()
          If(this.sinceUp.lessThan(this.dripDur).and(this.dropGain.greaterThan(0.001)), () => {
            const q = vec2(uv().x.sub(0.5).mul(this.aspect), uv().y.sub(0.5)).toVar()
            const t = this.sinceUp
            const frac = t.mul(this.invDripDur).clamp(0, 1).toVar()

            // Draining top-down wet film sheen during the first half-second on surfacing; skip wave sines past 0.48 s.
            const film = float(0).toVar()
            If(t.lessThan(0.48), () => {
              const wave = sin(q.x.mul(8.5).add(t.mul(3.2))).mul(0.035).add(sin(q.x.mul(19).sub(1.4)).mul(0.014))
              const filmEdge = float(0.54).sub(hermite(t, 0, 1 / 0.48).mul(1.18)).add(wave)
              const belowFilm = filmEdge.sub(q.y).toVar()
              const filmBand = float(0).toVar()
              const absBF = abs(belowFilm).toVar()
              If(absBF.lessThan(0.04), () => { filmBand.assign(invHermite(absBF, 0, 25).mul(0.22)) })
              const filmSheet = float(0).toVar()
              If(belowFilm.greaterThan(-0.02), () => {
                If(belowFilm.lessThan(0.02), () => { filmSheet.assign(hermite(belowFilm, -0.02, 25).mul(0.055)) })
                  .Else(() => { filmSheet.assign(0.055) })
              })
              const filmFade = float(1).toVar()
              If(t.greaterThan(0.22), () => { filmFade.assign(invHermite(t, 0.22, 1 / 0.26)) })
              film.assign(max(filmBand, filmSheet).mul(filmFade))
            })

            // Multi-scale organic droplets: sparser, crystal-clear centers, bright refractive highlights.
            const clearBase = float(0.62).toVar()
            If(frac.greaterThan(0.1), () => {
              If(frac.lessThan(0.96), () => { clearBase.assign(float(0.62).sub(hermite(frac, 0.10, 1 / 0.86).mul(1.26))) })
                .Else(() => { clearBase.assign(-0.64) })
            })
            const lavaSpeed = mix(float(1), float(0.42), this.lava).toVar()
            const large = dropLayer(q, 4.6, 3.7, 0.95, 1.0, 0.72, 1.0, t, frac, this.lava, clearBase, lavaSpeed)
            const medium = dropLayer(q.add(vec2(0.19, 0.07)), 9.2, 19.1, 0.58, 0.86, 0.68, 0.65, t, frac, this.lava, clearBase, lavaSpeed)
            const fine = dropLayer(q.add(vec2(0.41, 0.23)), 18.0, 47.3, 0.14, 0.66, 0.76, 0.0, t, frac, this.lava, clearBase, lavaSpeed)

            const totalBody = max(max(large.body, medium.body.mul(0.88)), fine.body.mul(0.75)).toVar()
            const totalRim = max(max(large.rim, medium.rim.mul(0.85)), fine.rim.mul(0.65)).toVar()
            const totalTrail = max(large.trail, medium.trail.mul(0.85))

            // Uniform-branch water vs lava droplet shading (this.lava is strictly 0 or 1).
            If(this.lava.lessThan(0.5), () => {
              const totalTopShade = max(max(large.topShade, medium.topShade.mul(0.8)), fine.topShade.mul(0.55)).toVar()
              const totalCaustic = max(max(large.caustic, medium.caustic.mul(0.88)), fine.caustic.mul(0.7)).toVar()
              const totalSpec = max(max(large.spec, medium.spec.mul(0.9)), fine.spec.mul(0.75)).toVar()

              // Clear water beads: nearly transparent center, thin cool Fresnel edge, bright lower caustic & specular.
              const veilA = max(max(totalBody.mul(0.055), totalTrail.mul(0.14)), film).toVar()
              const edgeA = max(totalRim.mul(0.28), totalTopShade.mul(0.15)).toVar()
              const glowA = max(totalCaustic.mul(0.38), totalSpec.mul(0.85)).toVar()
              const waterAlpha = max(max(veilA, edgeA), glowA).clamp(0, 0.92).toVar()
              const edge = float(0).toVar()
              If(waterAlpha.greaterThan(0.001).or(refracting.greaterThan(0.5).and(totalBody.greaterThan(0.001))), () => {
                const sm = max(abs(s.x), abs(s.y)).toVar()
                If(sm.greaterThan(0.32), () => {
                  If(sm.lessThan(0.88), () => { edge.assign(hermite(sm, 0.32, 1 / 0.56)) }).Else(() => { edge.assign(1) })
                })
              })
              If(waterAlpha.greaterThan(0.001), () => {
                const veilCol = vec3(1.05, 1.15, 1.22)
                const edgeCol = mix(this.tint.mul(0.85), vec3(0.55, 0.72, 0.82), 0.55)
                const specShare = totalSpec.mul(0.85).div(glowA.max(1e-3)).clamp(0, 1)
                const glowCol = mix(vec3(1.45, 1.62, 1.75), vec3(2.4, 2.55, 2.7), specShare)

                const veilToEdge = edgeA.div(max(veilA, edgeA).max(1e-3)).clamp(0, 1)
                const baseWater = mix(veilCol, edgeCol, veilToEdge)
                const glowShare = glowA.div(waterAlpha.max(1e-3)).clamp(0, 1)
                dropColOut.assign(mix(baseWater, glowCol, glowShare))
                const gain = mix(float(1), edge, this.previewFilm)
                wetAlpha.assign(waterAlpha.mul(this.dropGain).mul(gain).clamp(0, 0.95))
              })
              If(refracting.greaterThan(0.5).and(wetAlpha.greaterThan(0.001).or(totalBody.greaterThan(0.001))), () => {
                const bend = vec2(s.x.mul(totalRim), totalTopShade.sub(totalCaustic).add(film)).mul(0.005)
                const sample = behind.sample(screenUV.add(bend).clamp(0.001, 0.999)).level(float(0))
                dropColOut.assign(mix(sample.rgb, dropColOut, 0.28))
                wetAlpha.assign(max(wetAlpha, totalBody.mul(edge).mul(float(1).sub(frac)).mul(0.5)))
              })
            }).Else(() => {
              // Molten lava droplets cool from incandescent orange centers to dark basalt crust over time.
              const lavaAlpha = max(totalBody.mul(0.86), totalTrail.mul(0.48)).clamp(0, 0.95).toVar()
              If(lavaAlpha.greaterThan(0.001), () => {
                const moltenHot = mix(vec3(4.2, 1.6, 0.25), vec3(1.25, 0.24, 0.03), hermite(frac, 0.06, 1 / 0.36))
                const moltenCooled = mix(moltenHot, vec3(0.14, 0.05, 0.03), hermite(frac, 0.35, 1 / 0.47))
                dropColOut.assign(mix(moltenCooled, vec3(0.10, 0.03, 0.02), totalRim.mul(0.85)))
                wetAlpha.assign(lavaAlpha.mul(this.dropGain).clamp(0, 0.95))
              })
            })
          })

          const baseAlpha = max(lineAlpha, bodyAlpha).toVar()
          const alpha = max(baseAlpha, wetAlpha).toVar()
          If(alpha.greaterThan(0.001), () => {
            const baseColour = mix(under, lineColour, lineAlpha.div(max(baseAlpha, 1e-3)))
            const colour = mix(baseColour, dropColOut, wetAlpha.div(max(alpha, 1e-3)))
            out.assign(vec4(colour, alpha))
          })
        })
      })
      return out
    })()

    this.mesh = new T.Mesh(new T.PlaneGeometry(1, 1), material)
    this.mesh.name = 'waterline'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 1000
    // The lens film just in front of the camera: it draws the waterline itself, over everything (#736).
    this.mesh.userData.waterSortExempt = 'lens film at the camera, drawn over the water by design'
    this.mesh.visible = false
    scene.add(this.mesh)
  }

  /**
   * Per frame, after the lens is placed. `surface` is the liquid height at the lens or
   * -Infinity, `slopeX` and `slopeZ` its rise per metre there; `kind` which liquid; `tint` its
   * colour as seen from inside.
   */
  update(camera: T.PerspectiveCamera, surface: number, kind: 'water' | 'lava' | null, tint: T.Color, dt: number, crossing = 1, slopeX = 0, slopeZ = 0, knownCover?: ReturnType<typeof lensCoverNow>): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const safeCrossing = Number.isFinite(crossing) ? Math.max(0, crossing) : 0
    this.crossing.value = Math.min(1, safeCrossing * 1.6)
    const height = Number.isFinite(surface) ? camera.position.y - surface : 10
    this.film.update(camera, kind === 'water' && Number.isFinite(surface), height, tint, safeDt)
    const under = height < 0
    if (under) {
      this.lastSubmergedKind = kind
      this.emergedFromWater = false
    } else if (this.wasUnder) {
      this.surfaced = 0
      this.emergedFromWater = this.lastSubmergedKind === 'water'
    }
    this.wasUnder = under
    if (this.surfaced < 99) this.surfaced = Math.min(99, this.surfaced + safeDt)
    const canDrip = !under && this.surfaced < 99
    const preview = canDrip && this.emergedFromWater && surfacingDrops.value > 0 && surfacingDetail.value > 0
    const gain = canDrip ? (preview ? Math.max(surfacingDetail.value, waterLensDrops.value) : waterLensDrops.value) : 0
    const dripSeconds = canDrip ? Math.max(0.2, waterLensDripSeconds.value + (preview ? 0.3 : 0)) : DRIP_SECONDS
    const dropsActive = canDrip && this.surfaced < dripSeconds && gain > 0
    this.previewFilm.value = preview && dropsActive ? 1 : 0
    const nearSea = lensNearSeaNow()
    const probe = waterlineProbeNow()
    // When per-pixel sea/plane mode is active but the near plane sits completely above or below the
    // conservative surface band (and neither lens drops nor debug probes are on), every fragment
    // outputs alpha 0; hide the full-screen quad to skip the transparent overdraw pass.
    if (nearSea && !dropsActive && !probe) {
      const cover = knownCover ?? lensCoverNow(camera)
      if (cover === 'above' || cover === 'under') {
        this.mesh.visible = false
        return
      }
    }
    // Fast skip on dry-land frames far from any liquid surface when no lens droplets remain.
    if (!Number.isFinite(camera.position.x + camera.position.y + camera.position.z)) {
      this.mesh.visible = false
      return
    }
    if (!dropsActive && !nearSea && !probe && (safeCrossing <= 0.01 || !Number.isFinite(surface) || Math.abs(height) > Math.max(5, camera.near * 6))) {
      this.mesh.visible = false
      return
    }

    const d = camera.near * SHEET
    if (camera.fov !== this.lastFov) {
      this.lastFov = camera.fov
      this.tanHalfFov = Math.tan((camera.fov * Math.PI) / 360)
    }
    const halfH = d * this.tanHalfFov * SHEET_OVERSIZE, halfW = halfH * camera.aspect
    camera.getWorldDirection(this.forward)
    this.mesh.position.copy(camera.position).addScaledVector(this.forward, d)
    this.mesh.quaternion.copy(camera.quaternion)
    this.mesh.scale.set(halfW * 2, halfH * 2, 1)

    const e = camera.matrixWorld.elements
    this.rightAxis[0] = e[0]; this.rightAxis[1] = e[1]; this.rightAxis[2] = e[2]
    this.upAxis[0] = e[4]; this.upAxis[1] = e[5]; this.upAxis[2] = e[6]
    const safeSlopeX = Number.isFinite(slopeX) ? slopeX : 0
    const safeSlopeZ = Number.isFinite(slopeZ) ? slopeZ : 0
    waterlinePlane(height, this.forward, this.rightAxis, this.upAxis, d, halfW, halfH, safeSlopeX, safeSlopeZ, this.plane.value)
    const p = this.plane.value
    const active = (p.x * p.x < (p.y * p.y + p.z * p.z) * 1.44 && safeCrossing > 0.01) || dropsActive || nearSea
    this.mesh.visible = active
    if (!active) return
    if (kind) {
      this.lava.value = kind === 'lava' ? 1 : 0
      this.tint.value.copy(tint)
    }
    this.sinceUp.value = this.surfaced
    this.aspect.value = camera.aspect || 1
    this.dropGain.value = dropsActive ? gain : 0
    this.dripDur.value = dripSeconds
    this.invDripDur.value = 1 / dripSeconds
  }

  /** Clear lens-drip and crossing state on world switch so the next world starts dry. */
  reset(): void {
    this.film.reset()
    this.wasUnder = false
    this.emergedFromWater = false
    this.lastSubmergedKind = null
    this.surfaced = 99
    this.crossing.value = 0
    this.sinceUp.value = 99
    this.dropGain.value = 0
    this.previewFilm.value = 0
    this.lava.value = 0
    this.mesh.visible = false
  }

  dispose(): void {
    this.film.reset()
    this.scene.remove(this.mesh)
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
