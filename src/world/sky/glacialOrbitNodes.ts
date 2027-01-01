import { Vector4, type Node } from 'three/webgpu'
import {
  Fn, If, abs, atan, clamp, cos, diffuseColor, dot, exp, float, fract, length, max, min, mix,
  positionWorld, renderGroup, sin, smoothstep, vec2, vec3, vec4, uniform,
} from 'three/tsl'
import { flatFrame, heightIn, terminatorU } from './terminatorNodes'
import { AURORA_TOP, SEA_DAY, SEA_NIGHT, TWILIGHT_END, TWILIGHT_START } from './glacialOrbit'

// TSL overloads mix scalar and vector arithmetic.
type N = any
/** Orbit share, exposure, polar activity and high cloud opacity. Updated with the sun. */
export const iceLight = uniform(new Vector4(0, 1, 0, 0)).setGroup(renderGroup)
/** Nearest wrapped hearth x,z, inverse footprint and coverage. */
export const iceHearth = uniform(new Vector4(0, 0, 1, 0)).setGroup(renderGroup)
/** Inverse tile size, slow rotation, seed offsets. */
export const iceWeather = uniform(new Vector4()).setGroup(renderGroup)

/** Wind the streaks around two low pressure centres on the same wrapping tile as the terrain.
 * Integer arm counts keep atan's branch cut invisible. Each storm ends before the wrap. */
function cyclone(tile: Node<'vec2'>, scale: number, spin: number): N {
  const p = fract(tile.add(0.5)).sub(0.5).mul(scale).toVar()
  const r = length(p).toVar()
  const cloud = float(0).toVar()
  If(r.lessThan(1).and(r.greaterThan(0.025)), () => {
    const angle = atan(p.y, p.x).add(iceWeather.y.mul(spin)).toVar()
    const shear = r.mul(16).div(r.add(0.48)).mul(spin)
    const arm = angle.add(shear).add(sin(angle.mul(3).add(r.mul(14))).mul(0.14)).toVar()
    const filament = sin(arm.mul(11).add(sin(r.mul(45)).mul(0.8))).mul(0.23)
      .add(cos(arm.mul(21).sub(r.mul(9))).mul(0.12))
    const bands = cos(arm.mul(3)).mul(0.38).add(sin(arm.mul(5)).mul(0.22)).add(filament)
    const wall = float(1).sub(smoothstep(0.045, 0.16, r))
    cloud.assign(clamp(bands.add(0.27).add(wall.mul(0.64)), 0, 1)
      .mul(smoothstep(0.025, 0.07, r)).mul(float(1).sub(smoothstep(0.38, 1, r))))
  })
  return cloud
}

/** Distant incident light. Retain the actual albedo, slopes and local shading. Roll highlights
 * off before fog and bloom. Both water paths and the dome's gap fill use the same twilight. */
export function glacialLight(lit: N, albedo: N, sunHeight: N, worldXZ: N, sea: boolean): N {
  const day = smoothstep(TWILIGHT_START, TWILIGHT_END, sunHeight).toVar()
  const exposure = max(iceLight.y, 0.01).toVar()
  const source = max(lit.mul(exposure), vec3(0)).toVar()
  const peak = max(source.x, max(source.y, source.z)).toVar()
  const relief = source.div(peak.add(0.25)).toVar()
  const wrap = mix(vec3(0.048, 0.11, 0.34), vec3(0.84, 1.05, 1.38), day)
  const ocean = mix(vec3(...SEA_NIGHT), vec3(...SEA_DAY), day)
  const surface = sea
    ? ocean.add(relief.mul(0.09))
    : albedo.mul(0.88).add(0.06).mul(wrap).mul(relief.mul(0.52).add(0.68)).add(relief.mul(0.032))
  const result = vec3(surface).toVar()
  If(iceLight.w.greaterThan(0), () => {
    const tile = worldXZ.mul(iceWeather.x).add(iceWeather.zw).toVar()
    const opacity = max(cyclone(tile, 2.6, 1), cyclone(tile.add(vec2(-0.38, 0.29)), 5.1, -1)).mul(iceLight.w)
    // A soft blue shadow below the ice crystals preserves their spiral over white snow.
    const shadow = smoothstep(0.01, 0.26, opacity).mul(0.34)
    result.assign(mix(result.mul(shadow.oneMinus()), wrap.mul(1.65), opacity))
  })
  return mix(lit, result.div(exposure), iceLight.x)
}

export function glacialSurface(output: N, seaGate?: N): N {
  return Fn(() => {
    const out = vec4(output).toVar()
    const enabled = iceLight.x.greaterThan(0)
    If(seaGate ? enabled.and(seaGate) : enabled, () => {
      const sunHeight = heightIn(flatFrame(positionWorld), terminatorU.sun)
      out.rgb.assign(glacialLight(out.rgb, diffuseColor.rgb, sunHeight, positionWorld.xz, !!seaGate))
    })
    // Resolve the small, warm flame against ice before the material applies shared air.
    if (!seaGate) If(iceHearth.w.greaterThan(0), () => {
      const delta = positionWorld.xz.sub(iceHearth.xy).mul(iceHearth.z)
      const d2 = dot(delta, delta).toVar()
      If(d2.lessThan(0.25), () => {
        const centre = exp(d2.mul(-260))
        const halo = exp(d2.mul(-53))
        const coverage = min(1, centre.add(halo.mul(0.68))).mul(iceHearth.w)
        const amber = vec3(1.5, 0.13, 0.007).add(vec3(3, 0.73, 0.09).mul(centre))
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
      const hem = impact.sub(1.033).add(ripple.mul(0.008)).div(0.019).toVar()
      const light = exp(hem.mul(hem).negate()).mul(polar).mul(iceLight.z)
        .mul(float(1).sub(smoothstep(-0.18, 0.45, dot(tangent, sun))))
      colour.addAssign(vec3(0.13, 1, 0.78).mul(light.div(max(iceLight.y, 0.01))))
    })
  })
}
