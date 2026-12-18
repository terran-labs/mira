import { Fn, If, color, dot, float, fract, mix, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { NodeBuilder } from 'three/webgpu'
import { fogLayersOf } from '../weather/fog'
import { airFogOf } from './underwater'
import { liquidDaylightNode } from './daylight'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL nodes

export const sierraLakeLook = {
  extinction: 0.49,
  reflectionNormal(normal: N, depth: N, gust: N, ripples: N): N {
    const strength = mix(float(0.48), float(1.16), smoothstep(0.1, 2.1, depth))
      .mul(mix(float(0.74), float(1.24), gust))
    const slope = normal.xz.sub(ripples.mul(normal.y)).mul(strength).toVar()
    return vec3(slope.x, normal.y, slope.y).normalize().toVar()
  },
  rippleFootprint(wavelength: N, invFootprint: N): N {
    // Resolve the reflection slopes by pixel footprint only. An annular
    // distance threshold would move as a ring when the camera turns or rises.
    return smoothstep(3, 8, float(wavelength).mul(invFootprint))
  },
  glint(depth: N, gust: N): N {
    return mix(float(0.88), float(1.48), gust).mul(smoothstep(0.02, 0.38, depth))
  },
  fresnel(cosine: N, depth: N, grazingGain: N): N {
    const edge = smoothstep(0.025, 0.56, depth)
    return float(0.0204).add(float(1).sub(cosine.clamp(0, 1)).pow(4.4).mul(grazingGain.sub(0.0204)).mul(edge))
  },
  body(body: N, depth: N, foam: N): N {
    // The recipe's low body scatter keeps the bed clear. Lift green in the water that
    // does scatter, with a little less lift in the deeper basin and none on white foam.
    const shallows = smoothstep(0.04, 0.34, depth).mul(float(1).sub(smoothstep(1.4, 5, depth)))
    const gain = mix(vec3(1.17, 1.76, 1.28), vec3(1.28, 2.20, 1.47), shallows)
    return vec3(body).mul(mix(gain, vec3(1), foam))
  },
  /** R/G pairs are bed height and actual canopy height, so the trace still uses one tap per step. */
  landscape(p: N, ray: N, sample: (xz: N) => N, sun: N, light: N, mobile: boolean): N {
    return Fn((_: unknown[], builder: NodeBuilder) => {
      const depths = mobile ? [6, 24, 62, 136, 300, 760] : [4, 13, 30, 61, 104, 168, 258, 379, 550, 760]
      const tilt = float(ray.y).max(0.005).toVar()
      const through = float(1).toVar()
      const range = float(0).toVar()
      const woods = float(0).toVar()
      const height = float(0).toVar()
      for (const d of depths) {
        const point = p.xz.add(ray.xz.mul(d))
        const pair = vec2(sample(point)).toVar()
        const h = pair.x.sub(p.y).toVar()
        const dry = smoothstep(-0.38, 0.74, h)
        const clearance = h.sub(tilt.mul(d)).toVar()
        const feather = 1.2 + d * 0.022
        const land = smoothstep(-feather, feather, clearance).mul(dry).toVar()
        const crown = smoothstep(0.28, 3.3, pair.y)
          .mul(smoothstep(-feather, feather, clearance.add(pair.y)))
          .mul(dry).mul(0.90).toVar()
        const hit = crown.add(land.mul(float(1).sub(crown))).toVar()
        const seen = through.mul(hit).toVar()
        woods.addAssign(through.mul(crown))
        range.addAssign(seen.mul(d))
        height.addAssign(seen.mul(h.max(0)))
        through.mulAssign(float(1).sub(hit))
      }
      const cover = float(1).sub(through).toVar()
      const invCover = float(1).div(cover.max(0.015)).toVar()
      const distance = range.mul(invCover).toVar()
      const altitude = height.mul(invCover).toVar()
      const bank = p.xz.add(ray.xz.mul(distance)).toVar()
      const mottle = sin(bank.x.mul(0.073).add(bank.y.mul(0.039)))
        .mul(sin(bank.y.mul(0.109).sub(bank.x.mul(0.021)))).mul(0.5).add(0.5).toVar()
      const bankTone = mix(color(0x596345), color(0x998a6a), mottle)
      const granite = mix(color(0x7a7b74), color(0xb8b4a8), mottle)
      const rock = smoothstep(6, 95, altitude).toVar()
      const stone = mix(bankTone, granite, rock)
      const foliage = mix(color(0x3c5439), color(0x708058), mottle)
      const albedo = mix(stone, foliage, woods.mul(invCover).clamp(0, 1))
      const slopeNormal = vec3(ray.x.negate().mul(rock), mix(float(0.95), float(0.49), rock), ray.z.negate().mul(rock)).normalize()
      const direct = light.mul(slopeNormal.dot(sun).max(0).mul(1 / Math.PI))

      // Use the scene's live fog colour and density for the bank-to-water leg.
      // The common water fog still handles the water-to-camera leg after shading.
      const fog = fogLayersOf(airFogOf((builder as { fogNode?: unknown }).fogNode))?.fxFog
      const fill = vec3(0.56, 0.63, 0.65).mul(liquidDaylightNode)
      const bankLight = albedo.mul(direct.add(fill))
      const fogColor = fog?.tintedColor ?? vec3(0)
      const haze = fog
        ? float(1).sub(distance.mul(fog.uniformDensity.add(fog.density.div(altitude.mul(fog.invHeight).mul(0.55).add(1)))).negate().exp())
        : float(0)
      const radiance = mix(bankLight, fogColor, haze)
      // A finite set of height-field taps estimates the silhouette. Keep a little sky
      // through it to soften the transition at unresolved crowns and distant banks.
      const mask = cover.mul(mix(float(0.88), float(0.76), smoothstep(25, 420, distance))).toVar()
      return vec4(radiance.mul(mask), float(1).sub(mask))
    })().toVar()
  },
  gravel(body: N, xz: N, depth: N, path: N, toEye: N, distance: N, foam: N): N {
    return Fn(() => {
      const out = vec3(body).toVar()
      If(depth.greaterThan(0.035).and(depth.lessThan(2.8)).and(path.lessThan(5.5)).and(distance.lessThan(25)), () => {
        const eye = vec3(toEye)
        // A water/air IOR of 1.333 bends the bedwards ray even when the view grazes the surface.
        const slope = eye.xz.mul(0.75).div(eye.y.mul(eye.y).mul(0.5625).add(0.4375).sqrt())
        const bed = vec2(xz).sub(slope.mul(depth)).toVar()
        const warp = vec2(sin(bed.y.mul(1.9)), sin(bed.x.mul(1.47))).mul(0.18)
        const lattice = bed.add(warp).mul(vec2(4.3, 3.4)).toVar()
        const cell = lattice.floor().toVar()
        const hash = fract(cell.mul(vec2(0.1031, 0.11369))).toVar()
        const stone = fract(dot(hash, hash.yx.add(19.19)).mul(7.31)).toVar()
        const size = mix(float(0.22), float(0.64), fract(stone.mul(17.6))).toVar()
        const centre = vec2(stone, fract(stone.mul(23.1))).sub(0.5).mul(0.52)
        const delta = fract(lattice).sub(0.5).sub(centre).toVar()
        const shape = vec2(delta.x.add(delta.y.mul(stone.sub(0.5))), delta.y.mul(1.32)).div(size).toVar()
        const edge = float(1).sub(smoothstep(0.35, 0.91, dot(shape, shape)))
        const mineral = mix(color(0x3b4640), color(0xa49a79), stone.mul(stone)).mul(edge.mul(0.22).add(0.78))
        const share = smoothstep(0.035, 0.18, depth).mul(float(1).sub(smoothstep(1.0, 2.8, depth)))
          .mul(float(1).sub(smoothstep(1.7, 5.5, path))).mul(float(1).sub(smoothstep(8, 25, distance)))
          .mul(float(1).sub(foam))
        out.assign(mix(body, mineral, edge.mul(share).mul(0.44)))
      })
      return out
    })()
  },
}

/** Optical terms used by the authored lake's material. */
export const alpineLakeLook = {
  // Clearer water retains more of the existing bed along the same optical path.
  extinction: 0.67,
  glint: 1.18,
  grazing(flatGrazing: N, normal: N, toEye: N): N {
    // Keep the planet curvature term and let wave facets modulate its grazing angle.
    return flatGrazing.add(normal.dot(toEye).sub(toEye.y)).clamp(-1, 1)
  },
  gravel(body: N, xz: N, depth: N, path: N, toEye: N, distance: N, foam: N): N {
    return Fn(() => {
      const out = vec3(body).toVar()
      If(depth.greaterThan(0.04).and(depth.lessThan(2.4))
        .and(path.lessThan(4)).and(distance.lessThan(14)), () => {
        // Project the pattern onto the real shallow bed along the viewing ray. Fade it
        // before the strokes become subpixel and leave the opaque terrain visible through it.
        const eye = vec3(toEye)
        const bed = vec2(xz).sub(eye.xz.mul(float(depth).div(eye.y.max(0.3)))).mul(3.3).toVar()
        const cell = bed.floor().toVar()
        const hash = fract(cell.mul(vec2(0.1031, 0.11369))).toVar()
        const stone = fract(dot(hash, hash.yx.add(19.19)).mul(7.31)).toVar()
        const offset = vec2(stone.sub(0.5), fract(stone.mul(7.31)).sub(0.5)).mul(0.36)
        const shape = fract(bed).sub(0.5).sub(offset).mul(vec2(1, 1.25)).toVar()
        const gravel = float(1).sub(smoothstep(0.065, 0.19, dot(shape, shape)))
        const mineral = mix(color(0x56564a), color(0xa69775), stone)
        const share = smoothstep(0.04, 0.22, depth)
          .mul(float(1).sub(smoothstep(0.8, 2.4, depth))).mul(float(1).sub(smoothstep(1.6, 4, path)))
          .mul(float(1).sub(smoothstep(5, 14, distance))).mul(float(1).sub(foam))
        out.assign(mix(body, mineral, gravel.mul(share).mul(0.34)))
      })
      return out
    })()
  },
}
