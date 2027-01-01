import { Vector4, type Node } from 'three/webgpu'
import {
  Fn, If, abs, clamp, cos, dot, exp, float, fract, length, max, min, mix, mx_noise_float,
  positionWorld, renderGroup, sin, smoothstep, sqrt, vec2, vec3, vec4, uniform,
} from 'three/tsl'
import { directionIn, flatFrame, terminatorU } from './terminatorNodes'
import { atmoU } from './atmoNodes'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { AURORA_TOP, SEA_DAY, SEA_NIGHT, TWILIGHT_END, TWILIGHT_START } from './glacialOrbit'

// TSL overloads mix scalar and vector arithmetic.
type N = any
/** Orbit share, exposure, polar activity and high cloud opacity. Updated with the sun. */
export const iceLight = uniform(new Vector4(0, 1, 0, 0)).setGroup(renderGroup)
/** Nearest wrapped hearth x,z, inverse footprint and coverage. */
export const iceHearth = uniform(new Vector4(0, 0, 1, 0)).setGroup(renderGroup)
/** Inverse tile size, slow rotation, seed offsets. */
export const iceWeather = uniform(new Vector4()).setGroup(renderGroup)

/** Let small structures and slabs give way to the terrain and ice behind them.
 * The same pixels leave in every layer, including the inside of a glass dome. */
export const glacialDetailMask = () => lodDitherKeep(smoothstep(0.12, 0.88, iceLight.x).oneMinus())

/** Shear a broken patch of snow around a low, keeping the eye open. Noise in
 * Cartesian space avoids both an angle seam and the spokes of periodic arms. */
const cyclone = Fn(([point, spin, phase, layer]: [N, N, N, N]) => {
  const r = length(point).toVar()
  const cloud = float(0).toVar()
  If(r.lessThan(1), () => {
    const shear = float(4.3).div(r.add(0.22)).add(phase).mul(spin).toVar()
    const c = cos(shear), s = sin(shear)
    const q = vec2(point.x.mul(c).sub(point.y.mul(s)), point.y.mul(c).add(point.x.mul(s))).toVar()
    const curl = mx_noise_float(q.mul(4.7).add(3.1)).toVar()
    const advected = q.add(vec2(curl, layer).mul(0.055)).toVar()
    const wisps = mx_noise_float(advected.mul(11)).mul(0.43)
      .add(mx_noise_float(advected.mul(27)).mul(0.21)).add(mx_noise_float(advected.mul(51)).mul(0.10))
    const density = smoothstep(-0.12, 0.52, curl.mul(0.67).add(wisps))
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

/** One continuous pack-ice field across snow, the sea, lead walls and gaps in the
 * terrain. The torus repeats in both directions without visible map boundaries. */
function packIce(tile: N): N {
  const a = tile.mul(2 * Math.PI).toVar()
  const ring = cos(a.y).mul(0.38).add(0.92).toVar()
  const p = vec3(cos(a.x).mul(ring), sin(a.x).mul(ring), sin(a.y).mul(0.58)).toVar()
  const basin = mx_noise_float(p.mul(1.24)).toVar()
  const shelf = mx_noise_float(p.mul(4.9)).mul(0.24).add(mx_noise_float(p.mul(13)).mul(0.11))
    .add(mx_noise_float(p.mul(35)).mul(0.052))
  return basin.add(shelf).toVar()
}

export function glacialLight(lit: N, worldXZ: N, relief?: { normal: N; height: N }): N {
  const frame = flatFrame(vec3(worldXZ.x, 0, worldXZ.y)).toVar()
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
    // Work from the drawn relief. Fade the last wrapping corners to the same sea as
    // the ice apron before the square of available ground ends.
    const delta = abs(worldXZ.sub(terminatorU.frame.xy)).mul(iceWeather.x)
    const reach = float(1).sub(smoothstep(0.40, 0.49, max(delta.x, delta.y)))
    const land = smoothstep(0, 38, relief.height).mul(reach).toVar()
    sheet.assign(mix(sheet, float(1), land))
    const n = relief.normal.normalize().toVar()
    const incidence = dot(n, sun).sub(sun.y).mul(0.65).add(n.y.mul(0.65)).add(0.35)
    slopeLight.assign(mix(float(1), clamp(incidence, 0.23, 1.45), land))
  }
  // Local direct lighting and its short-range shadows have no contribution once
  // individual cliffs and lead lips fall below a pixel. Keep their actual normals.
  const pearl = mix(vec3(0.044, 0.095, 0.275), vec3(1.27, 1.57, 1.88), day).toVar()
  const ice = pearl.mul(slopeLight).mul(pack.mul(0.32).add(0.96))
  const water = mix(vec3(...SEA_NIGHT), vec3(...SEA_DAY), day).mul(pack.mul(0.82).add(1.28))
  const result = mix(water, ice, sheet).toVar()
  If(iceLight.w.greaterThan(0), () => {
    const low = snowAt(tile.add(shellOffset(view, 0.017)), -0.5).toVar()
    const high = snowAt(tile.add(shellOffset(view, 0.029)), 0.5).toVar()
    const shade = snowAt(tile.add(shellOffset(sun, 0.023)), 0)
    result.mulAssign(float(1).sub(shade.mul(iceLight.w).mul(day).mul(0.38)))
    const column = low.add(high).mul(iceLight.w).mul(limb.mul(0.45).add(0.72))
    const opacity = float(1).sub(exp(column.negate()))
    result.assign(mix(result, pearl.mul(high.mul(0.43).add(1.08)), opacity))
  })
  const grazing = limb.mul(limb).toVar()
  const rim = mix(vec3(0.016, 0.068, 0.25), vec3(0.44, 1.01, 1.75), day)
  result.assign(mix(result.mul(float(1).sub(grazing.mul(0.42))), rim, grazing.mul(grazing).mul(0.67)))
  return mix(lit, result.div(max(iceLight.y, 0.01)), iceLight.x)
}

export function glacialSurface(output: N, waterGate?: N, relief?: { normal: N; height: N }): N {
  return Fn(() => {
    const out = vec4(output).toVar()
    const enabled = iceLight.x.greaterThan(0)
    If(waterGate ? enabled.and(waterGate) : enabled, () => {
      out.rgb.assign(glacialLight(out.rgb, positionWorld.xz, relief))
      if (waterGate) out.a.assign(mix(out.a, float(1), iceLight.x))
    })
    // Resolve the small, warm flame against ice before the material applies shared air.
    if (relief) If(iceHearth.w.greaterThan(0), () => {
      const delta = positionWorld.xz.sub(iceHearth.xy).mul(iceHearth.z)
      const d2 = dot(delta, delta).toVar()
      If(d2.lessThan(0.5), () => {
        const centre = exp(d2.mul(-130))
        const halo = exp(d2.mul(-20))
        const coverage = min(1, centre.add(halo.mul(0.94))).mul(iceHearth.w)
        const amber = vec3(1.53, 0.125, 0.003).add(vec3(5, 1.25, 0.055).mul(centre))
        out.rgb.assign(mix(out.rgb, amber.div(max(iceLight.y, 0.01)), coverage))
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
