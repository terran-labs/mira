import {
  Fn, If, atan, float, mat4, max, mix, normalLocal, normalViewGeometry, positionGeometry, positionPrevious,
  positionView, referenceAttribute, sin, smoothstep, vec3, vec4,
} from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { batchCurvePivot } from '../curve'
import { nightVisNode } from './bioGlow'
import { ditherThreshold } from './conifers/coniferImpostor'

// TSL node expressions, as in Grottos.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** The drift follows the tangent plane under this stem. The stand only
 * translates, so the sampled world normal is also its local normal. */
export function iceDrift(bio: N, bent: N): N {
  const floor = referenceAttribute('userData.iceNormal', 'vec3') as N
  const root = batchCurvePivot('instance', mat4())
  return Fn((_: unknown[], builder: N) => {
    const p = bent.toVar()
    // On the stalk bio.w holds its radius. Leave the cap and bend alone.
    If(bio.x.lessThan(1).and(positionGeometry.y.lessThan(bio.w.mul(0.35))), () => {
      const share = smoothstep(0.05, 0.35, positionGeometry.y.div(bio.w)).oneMinus()
      const lift = floor.xz.dot(p.xz.sub(root.xz)).negate().div(floor.y.max(0.4)).mul(share).toVar()
      p.y.addAssign(lift)
      if (builder.needsPreviousData()) positionPrevious.y.addAssign(lift)
      normalLocal.assign(mix(normalLocal, floor, share).normalize())
    })
    return p
  })()
}

/** Draw on the cap's own coordinates, so every branch follows the bend and
 * stays put when the mesh changes detail. The rim lies at zone 3, the crown at 5. */
function hoarfrost(bio: N, pattern: N, cloud: N): N {
  const zone = bio.x
  return Fn(() => {
    const ice = float(0).toVar()
    If(zone.greaterThan(2.85).and(zone.lessThan(4.75)), () => {
      // Wrap before seeding the feathers so the atan seam is an ordinary gap.
      const turn = atan(bio.w, bio.y.add(1e-5)).mul(1 / (2 * Math.PI))
      const h = zone.sub(3.12).max(0).toVar()
      const sector = turn.add(pattern.x).fract().mul(pattern.z.mul(2)).toVar()
      const seed = sin(sector.floor().add(pattern.x).mul(73.17)).mul(437.31).fract().toVar()
      // A dense fringe of short crystals and a few long, leaning plumes.
      const length = seed.mul(seed).mul(seed).mul(1.19).add(0.35).toVar()
      const taper = smoothstep(0.14, length, h).oneMinus().toVar()
      const lean = seed.mul(23).fract().sub(0.5).mul(h).mul(0.46)
      const x = sector.fract().sub(seed.mul(7).fract().mul(0.42).add(0.29)).add(lean).add(cloud.mul(0.09)).toVar()
      const side = x.abs().toVar()
      // Stagger the two sides. Each side shoot carries smaller crystal tips.
      const row = h.mul(seed.mul(5).add(9)).add(x.sign().mul(seed)).sub(side.mul(seed.mul(2).add(2.7))).toVar()
      const shoot = row.fract().sub(0.5).toVar()
      const reach = row.floor().mul(0.618).add(seed).fract().mul(0.25).add(0.16).mul(taper)
      const tips = side.mul(13).sub(shoot.abs().mul(1.7)).fract().sub(0.5).abs()
      const twigs = smoothstep(0, 0.18, tips).oneMinus().mul(smoothstep(0.07, 0.38, shoot.abs()).oneMinus())
      const branch = max(smoothstep(0, 0.14, shoot.abs()).oneMinus(), twigs.mul(0.7))
        .mul(smoothstep(0, reach.add(0.001), side).oneMinus())
      const spine = smoothstep(0, 0.054, side).oneMinus()
      const plume = max(spine, branch).mul(taper).mul(smoothstep(3, 3.22, zone))
      // A scattering of crystals along the lip with bare ice between them.
      const chip = sector.mul(6).add(cloud).fract().sub(0.5).abs().add(cloud.mul(0.42))
      const edge = zone.sub(3.18).add(cloud.mul(0.22)).abs().mul(3.6)
      const fringe = smoothstep(0.05, 0.55, edge.add(chip)).oneMinus()
      ice.assign(max(plume, fringe).mul(smoothstep(20, 55, positionView.z.negate()).oneMinus()))
    })
    return ice
  })().toVar()
}

/** Use the same frost for pigment, roughness and relief. Evaluate derivatives
 * outside the zone branches so all four fragments in a quad participate. */
export function iceSurface(bio: N, pattern: N, stem: N, cap: N, rim: N, gill: N, mark: N) {
  const ground = (referenceAttribute('userData.iceGround', 'vec3') as N).toVarying('vIceGround')
  const zone = bio.x
  const cloud = fastNoise3(positionGeometry.mul(9).add(pattern.x)).toVar()
  const frost = hoarfrost(bio, pattern, cloud)
  const surface = Fn(() => {
    const paint = vec4(0).toVar()
    If(zone.lessThan(1), () => {
      const y = positionGeometry.y.div(bio.z.max(0.1)).add(cloud.mul(0.018)).toVar()
      const rise = smoothstep(0.015, 0.21, y).toVar()
      const inset = positionGeometry.y.div(bio.w).add(cloud.mul(0.03))
      const drift = smoothstep(0, 0.09, inset.sub(0.15).abs()).oneMinus()
      const fibre = fastNoise3(positionGeometry.mul(vec3(9, 0.85, 9))).toVar()
      const stalk = stem.mul(fibre.mul(0.19).add(0.27))
      // The foot sits in the cap's shade. Only the low drift catches white frost.
      const snow = ground.mul(cloud.mul(0.025).add(0.25)).add(mark.mul(drift.mul(0.046)))
      paint.assign(vec4(vec3(mix(snow, stalk, rise)), mix(0.9, 0.55, rise)))
    }).Else(() => {
      const edge = smoothstep(0.08, 0.8, zone.sub(3).abs()).oneMinus().toVar()
      const thick = smoothstep(3.28, 4.95, zone)
      const blue = rim.mul(vec3(0.37, 0.49, 0.63)).toVar()
      const core = mix(blue, vec3(blue.dot(vec3(0.213, 0.715, 0.072))), nightVisNode.oneMinus().mul(0.2))
      const dome = mix(cap.mul(0.42), core, thick).add(cloud.mul(0.035))
      const deep = mix(gill.mul(0.38), dome, smoothstep(2, 3, zone))
      const clear = mix(deep, cap.mul(0.68), edge)
      paint.assign(vec4(vec3(mix(clear, mark, frost)), float(0.49).sub(edge.mul(0.2)).add(frost.mul(0.27))))
    })
    return paint
  })().toVar()
  const relief = frost.mul(0.003).add(cloud.mul(0.0007).mul(smoothstep(2.9, 3.3, zone))).toVar()
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const n = normalViewGeometry
  const t = sy.cross(n).toVar(), b = n.cross(sx)
  const det = sx.dot(t).toVar()
  const slope = t.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign()).div(max(det.abs(), 1e-10))
  // The ground has fine detail the mean colour cannot supply. Show the
  // actual floor through the outer drift, without a transparent draw.
  const mask = zone.greaterThanEqual(1).or(bio.y.lessThanEqual(ditherThreshold()))
  return { color: surface.xyz, roughness: surface.w, normal: n.sub(slope).normalize(), mask }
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
