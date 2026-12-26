import { Fn, If, atan, float, max, mix, normalViewGeometry, positionGeometry, positionView, sin, smoothstep, vec3, vec4 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'

// TSL node expressions, as in Grottos.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Draw on the cap's own coordinates, so every branch follows the bend and
 * stays put when the mesh changes detail. The rim lies at zone 3, the crown at 5. */
function hoarfrost(bio: N, pattern: N, cloud: N): N {
  const zone = bio.x
  return Fn(() => {
    const ice = float(0).toVar()
    If(zone.greaterThan(2.85).and(zone.lessThan(4.75)), () => {
      const turn = atan(bio.w, bio.y.add(1e-5)).mul(1 / (2 * Math.PI))
      const inward = zone.sub(3).max(0).toVar()
      // Each angular sector holds a single frond. Offset its spine as it grows.
      const sector = turn.mul(pattern.z).add(pattern.x).add(cloud.mul(0.14)).toVar()
      const side = sector.fract().sub(0.5).abs().toVar()
      const length = sin(sector.floor().mul(2 * Math.PI * 7).div(pattern.z)).mul(0.34).add(1.32).toVar()
      const t = inward.div(length).toVar()
      const taper = smoothstep(0.15, 1, t).oneMinus().toVar()
      // Pairs of angled barbs, with progressively shorter branches near the tip.
      const tooth = inward.mul(8).sub(side.mul(3.7)).add(cloud.mul(0.26)).fract().sub(0.5).abs()
      const barbs = smoothstep(0.025, 0.18, tooth).oneMinus().mul(smoothstep(0.05, 0.44, side.div(taper.max(0.04))).oneMinus())
      const spine = smoothstep(0.01, 0.055, side).oneMinus()
      const frond = max(spine, barbs).mul(taper).mul(smoothstep(2.88, 3.18, zone))
      const fringe = smoothstep(0.012, 0.09, zone.sub(3.15).add(cloud.mul(0.22)).abs()).oneMinus()
      ice.assign(max(frond, fringe).mul(smoothstep(20, 55, positionView.z.negate()).oneMinus()))
    })
    return ice
  })().toVar()
}

/** Use the same frost for pigment, roughness and relief. Evaluate derivatives
 * outside the zone branches so all four fragments in a quad participate. */
export function iceSurface(bio: N, pattern: N, stem: N, cap: N, rim: N, gill: N, mark: N, ground: N) {
  const zone = bio.x
  const cloud = fastNoise3(positionGeometry.mul(3.6).add(pattern.x)).toVar()
  const frost = hoarfrost(bio, pattern, cloud)
  const surface = Fn(() => {
    const paint = vec4(0).toVar()
    If(zone.lessThan(1), () => {
      const y = positionGeometry.y.div(bio.z.max(0.1)).add(cloud.mul(0.035)).toVar()
      const rise = smoothstep(0, 0.21, y).toVar()
      const drift = smoothstep(0.01, 0.1, y.sub(0.13).abs()).oneMinus()
      const fibre = fastNoise3(positionGeometry.mul(vec3(9, 0.85, 9))).toVar()
      const stalk = stem.mul(fibre.mul(0.26).add(0.31)).add(vec3(0.09, 0.14, 0.17).mul(drift))
      paint.assign(vec4(vec3(mix(ground, stalk, rise)), mix(0.88, 0.55, rise)))
    }).Else(() => {
      const edge = smoothstep(0.08, 0.8, zone.sub(3).abs()).oneMinus().toVar()
      const dome = mix(rim, cap, smoothstep(3.25, 4.9, zone))
      const deep = mix(gill, dome, smoothstep(1.35, 2.8, zone)).mul(cloud.mul(0.21).add(0.38))
      const clear = mix(deep, cap.mul(0.76), edge)
      paint.assign(vec4(vec3(mix(clear, mark, frost)), float(0.49).sub(edge.mul(0.2)).add(frost.mul(0.27))))
    })
    return paint
  })().toVar()
  const relief = frost.mul(0.004).add(cloud.mul(0.003)).toVar()
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const n = normalViewGeometry
  const t = sy.cross(n).toVar(), b = n.cross(sx)
  const det = sx.dot(t).toVar()
  const slope = t.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign()).div(max(det.abs(), 1e-10))
  return { color: surface.xyz, roughness: surface.w, normal: n.sub(slope).normalize() }
}

/** The warmer core is just where the gills meet the stem. Break the aqua
 * lines up in the cap's plane and let them die before the rolled lip. */
export function iceGills(bio: N, pulse: N, night: N): N {
  const zone = bio.x
  return Fn(() => {
    const light = vec3(0).toVar()
    If(night.greaterThan(0.001).and(zone.greaterThanEqual(1)).and(zone.lessThan(1.72)), () => {
      const out = zone.sub(1).toVar()
      const grain = fastNoise3(vec3(bio.y.mul(4), bio.w.mul(4), 2.7)).toVar()
      const angle = atan(bio.w, bio.y.add(1e-5))
      const fine = sin(angle.mul(32).add(grain.mul(0.9))).abs()
      const lines = smoothstep(0.04, 0.34, fine).oneMinus().mul(smoothstep(-0.45, 0.12, grain))
      const veins = lines.mul(0.105).add(0.018).mul(smoothstep(0.12, 0.72, out).oneMinus())
      const heart = smoothstep(0.08, 0.29, out.add(grain.mul(0.04))).oneMinus()
      light.assign(mix(pulse.xyz.mul(veins), vec3(1, 0.49, 0.23).mul(night.mul(0.125)), heart).mul(pulse.w))
    })
    return light
  })()
}
