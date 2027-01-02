import { Vector4, type Node } from 'three/webgpu'
import {
  Fn, If, abs, asin, cameraWorldMatrix, clamp, cos, dot, exp, float, fract, length, max, mix, mx_noise_float,
  positionViewDirection, positionWorld, renderGroup, sin, smoothstep, sqrt, vec2, vec3, vec4, uniform,
} from 'three/tsl'
import { directionIn, orbitalFrame, terminatorU } from './terminatorNodes'
import { atmoU } from './atmoNodes'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { AURORA_TOP, SEA_DAY, SEA_NIGHT, TWILIGHT_END, TWILIGHT_START } from './glacialOrbit'

// TSL overloads mix scalar and vector arithmetic.
type N = any
/** Orbit share, exposure, polar activity and high cloud opacity. Updated with the sun. */
export const iceLight = uniform(new Vector4(0, 1, 0, 0)).setGroup(renderGroup)
/** Nearest wrapped hearth x,z, inverse footprint and coverage. */
export const iceHearth = uniform(new Vector4(0, 0, 1, 0)).setGroup(renderGroup)
/** Shared by the terrain and water at the hearth. */
export const icePulse = uniform(1).setGroup(renderGroup)
/** Inverse tile size, slow rotation, seed offsets. */
export const iceWeather = uniform(new Vector4()).setGroup(renderGroup)

/** Let small structures and slabs give way to the terrain and ice behind them.
 * The same pixels leave in every layer, including the inside of a glass dome. */
export const glacialDetailMask = () => lodDitherKeep(smoothstep(0.005, 0.21, iceLight.x).oneMinus())

/** One coverage for the ice holes, water, submerged shelf, walls and floes.
 * The uncut ice takes precisely the opposite pixels, including at zero coverage. */
export const iceShore = uniform(1).setGroup(renderGroup)
export const glacialLeadMask = () => lodDitherKeep(iceShore)
export const glacialShoreDetail = () => iceShore

/** Finish resolving the local shadows before the full disc comes into view. */
const distantLight = () => smoothstep(0, 0.32, iceLight.x)

/** Shear a broken patch of snow around a low, keeping the eye open. Noise in
 * Cartesian space avoids both an angle seam and the spokes of periodic arms. */
const cyclone = Fn(([point, spin, phase, layer]: [N, N, N, N]) => {
  const eddy = mx_noise_float(point.mul(3.3).add(2.7)).toVar()
  const bent = vec2(point.x.add(eddy.mul(0.082)), point.y.mul(1.16).sub(eddy.mul(0.048))).toVar()
  const r = length(bent).toVar()
  const cloud = float(0).toVar()
  If(r.lessThan(1), () => {
    const shear = float(1.48).div(r.add(0.20)).add(eddy.mul(0.27)).add(float(phase)).mul(float(spin)).toVar()
    const c = cos(shear), s = sin(shear)
    const q = vec2(bent.x.mul(c).sub(bent.y.mul(s)), bent.y.mul(c).add(bent.x.mul(s))).toVar()
    const curl = mx_noise_float(q.mul(4.7).add(3.1)).toVar()
    const advected = q.add(vec2(curl, layer).mul(0.055)).toVar()
    const wisps = mx_noise_float(advected.mul(11)).mul(0.43)
      .add(mx_noise_float(advected.mul(27)).mul(0.21)).add(mx_noise_float(advected.mul(51)).mul(0.10))
    const density = smoothstep(-0.09, 0.49, curl.mul(0.64).add(wisps).add(eddy.mul(0.22)))
    cloud.assign(density.mul(smoothstep(0.022, 0.095, r)).mul(float(1).sub(smoothstep(0.43, 1, r))))
  })
  return cloud
}, { point: 'vec2', spin: 'float', phase: 'float', layer: 'float', return: 'float' })

function snowAt(tile: N, layer: number): N {
  const low = (offset: N, scale: number, spin: number) => {
    const local = fract(tile.add(offset).add(0.5)).sub(0.5).mul(scale)
    return cyclone(local, float(spin), iceWeather.y, float(layer))
  }
  return max(low(vec2(0), 2.8, 1), low(vec2(-0.38, 0.29), 5.1, -1))
}

/** Sample a ray through nested shells above the surface. The positive root of
 * |up + d * ray|² = (1 + altitude)² stays finite even at the tangent. */
function shellOffset(ray: N, altitude: number): N {
  const mu = max(ray.y, 0).toVar()
  const d = sqrt(mu.mul(mu).add(altitude * (2 + altitude))).sub(mu)
  return ray.xz.mul(d).mul(atmoU.shape.x).mul(iceWeather.x)
}

/** Intersect the camera ray with the cloud shells in the drawn, curved frame.
 * This keeps the same wisp over the valleys and peaks, even where a cave inset
 * or the ice apron supplies the surface below it. */
function snowColumn(ray: Node<'vec3'>, eye: Node<'float'>, altitude: number, layer: number): N {
  const lateral = length(ray.xz).toVar()
  const impact = lateral.mul(eye).div(1 + altitude).toVar()
  const arc = asin(clamp(impact, 0, 1)).sub(asin(clamp(lateral, 0, 1)))
  const offset = ray.xz.mul(arc.mul(atmoU.shape.x).div(max(lateral, 1e-6)))
  const tile = terminatorU.frame.xy.add(offset).mul(iceWeather.x).add(iceWeather.zw)
  const visibility = float(1).sub(smoothstep(0.975, 1, impact))
  return snowAt(tile, layer).mul(visibility)
}

/** One continuous pack-ice field across snow, the sea, lead walls and gaps in the
 * terrain. The torus repeats in both directions without visible map boundaries. */
function packIce(tile: N): N {
  const a = tile.mul(2 * Math.PI).toVar()
  const ring = cos(a.y).mul(0.38).add(0.92).toVar()
  const p = vec3(cos(a.x).mul(ring), sin(a.x).mul(ring), sin(a.y).mul(0.58)).toVar()
  const breakUp = mx_noise_float(p.mul(8.3)).mul(0.043).add(mx_noise_float(p.mul(37)).mul(0.012))
  const basin = mx_noise_float(p.add(breakUp).mul(1.24)).toVar()
  const shelf = mx_noise_float(p.mul(4.9)).mul(0.24).add(mx_noise_float(p.mul(13)).mul(0.11))
    .add(mx_noise_float(p.mul(35)).mul(0.052)).add(mx_noise_float(p.mul(85)).mul(0.026))
  return basin.add(shelf).toVar()
}

export function glacialLight(lit: N, worldXZ: N, relief?: { normal: N; height: N }): N {
  // The ground terminator narrows during ascent. Using it to compute the limb
  // as well would sweep a second front of light across the distant ice.
  const frame = orbitalFrame(worldXZ, atmoU.derived3.z).toVar()
  const sun = directionIn(frame, terminatorU.sun).toVar()
  const day = smoothstep(TWILIGHT_START, TWILIGHT_END, sun.y).toVar()
  const eye = atmoU.derived.y.mul(atmoU.derived3.z).toVar()
  const view = vec3(frame.x.mul(frame.z).mul(eye).negate(), eye.mul(frame.w).sub(1),
    frame.y.mul(frame.z).mul(eye).negate()).normalize().toVar()
  const limb = float(1).sub(clamp(view.y, 0, 1)).toVar()
  const tile = worldXZ.mul(iceWeather.x).add(iceWeather.zw).toVar()
  const pack = packIce(tile)
  const sheet = smoothstep(-0.085, 0.085, pack).toVar()
  const slopeLight = float(1).toVar()
  if (relief) {
    // The sea apron and terrain tiles must agree on the ice line. Use relief for
    // light only and ease its influence radially before the last ring of tiles.
    const range = length(vec2(worldXZ).sub(terminatorU.frame.xy)).mul(iceWeather.x)
    const reach = float(1).sub(smoothstep(0.33, 0.49, range))
    const land = smoothstep(0, 38, relief.height).mul(reach)
    const n = relief.normal.normalize().toVar()
    const incidence = dot(n, sun).sub(sun.y).mul(0.65).add(n.y.mul(0.65)).add(0.35)
    slopeLight.assign(mix(float(1), clamp(incidence, 0.29, 1.45), land))
  }
  // Local direct lighting and its short-range shadows have no contribution once
  // individual cliffs and lead lips fall below a pixel. Keep their actual normals.
  const pearl = mix(vec3(0.044, 0.095, 0.275), vec3(1.27, 1.57, 1.88), day).toVar()
  const ice = pearl.mul(pack.mul(0.38).add(0.96))
  const water = mix(vec3(...SEA_NIGHT), vec3(...SEA_DAY), day).mul(pack.mul(0.82).add(1.28))
  const result = mix(water, ice, sheet).mul(slopeLight).toVar()
  If(iceLight.w.greaterThan(0), () => {
    const ray = positionViewDirection.transformDirection(cameraWorldMatrix).negate().toVar()
    const low = snowColumn(ray, eye, 0.017, -0.5).toVar()
    const high = snowColumn(ray, eye, 0.029, 0.5).toVar()
    const shade = snowAt(tile.add(shellOffset(sun, 0.023)), 0)
    result.mulAssign(float(1).sub(shade.mul(iceLight.w).mul(day).mul(0.38)))
    const column = low.add(high).mul(iceLight.w).mul(limb.mul(0.45).add(0.72))
    const opacity = float(1).sub(exp(column.negate()))
    result.assign(mix(result, pearl.mul(high.mul(0.43).add(1.08)), opacity))
  })
  const grazing = limb.mul(limb).toVar()
  const rim = mix(vec3(0.016, 0.068, 0.25), vec3(0.44, 1.01, 1.75), day)
  result.assign(mix(result.mul(float(1).sub(grazing.mul(0.42))), rim, grazing.mul(grazing).mul(0.67)))
  // Roll off reflected sun before crossfading, so localized HDR highlights do
  // not stay clipped until the last few frames of the climb.
  const exposure = max(iceLight.y, 0.01)
  const peak = max(lit.r, max(lit.g, lit.b)).mul(exposure)
  const local = lit.div(max(0, peak.sub(1.3)).mul(iceLight.x).add(1))
  return mix(local, result.div(exposure), distantLight())
}

export function glacialSurface(output: N, waterGate?: N, relief?: { normal: N; height: N }): N {
  return Fn(() => {
    const out = vec4(output).toVar()
    const enabled = iceLight.x.greaterThan(0)
    If(waterGate ? enabled.and(waterGate) : enabled, () => {
      out.rgb.assign(glacialLight(out.rgb, positionWorld.xz, relief))
      if (waterGate) out.a.assign(mix(out.a, float(1), distantLight()))
    })
    // A grazing view foreshortens the pool of light along the line of sight.
    // Spread that axis only, anchored to the nearest real camp in the world.
    If(iceHearth.w.greaterThan(0), () => {
      const delta = positionWorld.xz.sub(iceHearth.xy).mul(iceHearth.z).toVar()
      const radial = iceHearth.xy.sub(terminatorU.frame.xy)
      const distance = length(radial).max(1)
      const radialDir = radial.div(distance).toVar()
      const along = dot(delta, radialDir).toVar()
      const spread = smoothstep(0.34, 1.08, distance.mul(atmoU.derived3.z)).mul(0.91).toVar()
      const d2 = max(0, dot(delta, delta).sub(along.mul(along).mul(spread))).toVar()
      If(d2.lessThan(2.25), () => {
        // Un-foreshortened 2D hearth coordinates whose squared length equals d2.
        const compress = float(1).sub(sqrt(max(0.04, float(1).sub(spread))))
        const p = delta.sub(radialDir.mul(along.mul(compress))).toVar()
        const r = sqrt(d2).toVar()
        const dir = p.div(max(r, 1e-4)).toVar()
        const exposure = max(iceLight.y, 0.01).toVar()

        // Seamless multi-frequency orbital flicker driven by iceWeather.y (exact 2pi wrap
        // every 600 s) paired with CPU icePulse, quiet near the ground.
        const orbitFlicker = smoothstep(0.22, 0.70, iceLight.x).toVar()
        const aSlow = iceWeather.y.mul(59).toVar()
        const aMid = iceWeather.y.mul(151).toVar()
        const aFast = iceWeather.y.mul(337).toVar()

        // Dancing flame center sway + animated Cartesian noise lobes (angle-seam-free).
        const sway = vec2(
          sin(aMid).mul(0.55).add(cos(aFast).mul(0.45)),
          cos(aMid.mul(0.97).add(1.3)).mul(0.55).add(sin(aFast.mul(1.03)).mul(0.45)),
        ).mul(0.028).mul(orbitFlicker)
        const pCore = p.sub(sway).toVar()
        const rCore2 = dot(pCore, pCore).toVar()

        const flowSlow = vec3(cos(aSlow).mul(2.6), sin(aSlow).mul(2.6), cos(aMid).mul(1.7))
        const flowFast = vec3(cos(aFast).mul(2.1), sin(aFast).mul(2.1), sin(aMid).mul(1.5))
        // Pure Cartesian hearth-space noise avoids any r -> 0 radial starburst spokes while
        // giving billowing flame tongues at the core and irregular flickering lobes across the snow bowl.
        const outerAng = smoothstep(0.24, 0.72, r).mul(0.85)
        const uBroad = p.mul(1.85).add(dir.mul(outerAng)).toVar()
        const uCrackle = pCore.mul(5.4).toVar()
        const lobeBroad = mx_noise_float(vec3(uBroad.x, uBroad.y, float(0.4)).add(flowSlow.mul(orbitFlicker))).toVar()
        const flameCrackle = mx_noise_float(vec3(uCrackle.x, uCrackle.y, float(2.1)).add(flowFast.mul(orbitFlicker))).toVar()
        const tongueShape = lobeBroad.mul(0.55).add(flameCrackle.mul(0.75)).toVar()

        // Topography-aware firelight distribution: slopes facing the hearth catch warm golden
        // bounce while far sides of ridges drop into cool glacier-blue fire-shadow.
        const topoLight = float(0.68).toVar()
        if (relief) {
          const tileRange = length(positionWorld.xz.sub(terminatorU.frame.xy)).mul(iceWeather.x)
          const tileReach = float(1).sub(smoothstep(0.33, 0.49, tileRange))
          const n = relief.normal.normalize().toVar()
          const toHearth: N = iceHearth.xy.sub(positionWorld.xz)
          const toDir: N = toHearth.div(length(toHearth).max(1)).toVar()
          const loft: N = float(0.52).sub(smoothstep(0.08, 0.78, r).mul(0.32))
          const lightDir: N = vec3(toDir.x, loft, toDir.y).normalize()
          const ndotl = dot(n, lightDir)
          const slopeFacing = smoothstep(-0.24, 0.58, ndotl)
          const ridgeCatch = smoothstep(14, 115, relief.height)
            .mul(smoothstep(0.04, 0.52, dot(n.xz, toDir))).mul(0.62)
          const reliefBowl = mix(float(0.14), float(1.24), slopeFacing).add(ridgeCatch)
          topoLight.assign(mix(float(0.75), reliefBowl, tileReach))
        }
        // Right beneath the bonfire, immediate radiant bounce fills small surface variations.
        const bowlTopo = mix(float(1), topoLight, smoothstep(0.06, 0.28, r)).toVar()

        // Smooth radial window guarantees zero cutoff ring well before d2 = 2.25.
        const window = float(1).sub(smoothstep(0.95, 2.15, d2)).toVar()
        const pulse = max(0.55, icePulse).toVar()
        const coreEnergy = pulse.mul(float(1).add(flameCrackle.mul(0.42).add(lobeBroad.mul(0.22)).mul(orbitFlicker))).toVar()
        const coreReach = max(0.45, pulse.mul(float(1).add(tongueShape.mul(0.46)))).toVar()

        // True blackbody flame structure: incandescent yellow-white dancing core ->
        // ragged golden-amber flame tongues -> topography-lit snow-valley firelight wash.
        const core = exp(rCore2.div(coreReach).mul(-108)).toVar()
        const flameBody = exp(rCore2.div(coreReach).mul(-26)).mul(clamp(tongueShape.mul(0.55).add(0.82), 0.35, 1.38)).toVar()
        const lobeMod = clamp(lobeBroad.mul(0.65).add(flameCrackle.mul(0.28)).add(0.88), 0.38, 1.48).toVar()
        const corona = exp(d2.div(pulse.mul(0.95)).mul(-9.5)).mul(lobeMod).mul(bowlTopo).toVar()
        const spill = exp(d2.div(pulse.mul(1.08)).mul(-2.9)).mul(window).mul(lobeMod).mul(bowlTopo).toVar()

        // Snow-valley wash: warm golden firelight illuminates underlying snow & ridges additively
        // with gentle cool-shadow warm shift so the outer feather never turns magenta or opaque.
        const spillPower = spill.mul(0.72).add(corona.mul(0.85)).mul(pulse).mul(iceHearth.w).toVar()
        const warmCarry = clamp(spillPower.mul(0.42), 0, 0.38)
        const snowWash = mix(vec3(1.18, 0.62, 0.09), vec3(2.15, 0.86, 0.085), clamp(corona.mul(1.35), 0, 1))
          .mul(spillPower).div(exposure)
        const litSnow = out.rgb.mul(float(1).sub(warmCarry)).add(snowWash).toVar()

        // Self-luminous bonfire heart: warm incandescent pale-gold core over rich golden-amber flames.
        const flameRgb = vec3(4.8, 1.65, 0.11).mul(flameBody)
          .add(vec3(7.6, 5.1, 1.45).mul(core))
          .mul(coreEnergy).div(exposure)
        const flameOpaque = clamp(core.mul(0.96).add(flameBody.mul(0.52)), 0, 1).mul(iceHearth.w)
        out.rgb.assign(mix(litSnow, flameRgb, flameOpaque).add(flameRgb.mul(core.mul(0.35).mul(iceHearth.w))))
      })
    })
    return out
  })()
}

/** In orbit the eye resolves the polar oval at the limb, instead of separate vertical rays. */
export function polarRibbon(direction: Node<'vec3'>, eye: Node<'float'>, axis: N, sun: N, colour: N): void {
  If(iceLight.z.greaterThan(0).and(direction.y.lessThan(0)), () => {
    const impact = length(direction.xz).mul(eye).toVar()
    If(impact.greaterThan(1).and(impact.lessThan(AURORA_TOP)), () => {
      const tangent = direction.mul(direction.y.negate().mul(eye)).add(vec3(0, eye, 0)).normalize().toVar()
      const polar = smoothstep(0.51, 0.86, abs(dot(tangent, axis)))
      const ripple = sin(tangent.x.mul(19).add(tangent.z.mul(15)).add(iceWeather.y.mul(4)))
      const hem = impact.sub(1.018).add(ripple.mul(0.004)).div(0.010).toVar()
      const light = exp(hem.mul(hem).negate()).mul(polar).mul(iceLight.z)
        .mul(float(1).sub(smoothstep(-0.18, 0.45, dot(tangent, sun))))
      colour.addAssign(vec3(0.13, 1, 0.78).mul(light.div(max(iceLight.y, 0.01))))
    })
  })
}
