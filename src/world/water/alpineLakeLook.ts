import { Fn, If, color, dot, float, fract, mix, smoothstep, vec2, vec3, vec4 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL nodes

/** Optical terms used by the authored lake's material. */
export const alpineLakeLook = {
  // Clearer water retains more of the existing bed along the same optical path.
  extinction: 0.67,
  glint: 1.18,
  // The sky cube omits the shore. Trace the reflected direction through the existing
  // wrapping height field. Return the incident land radiance and remaining sky fraction.
  landscape(p: N, ray: N, bedAt: (xz: N) => N, sun: N, light: N, mobile: boolean): N {
    return Fn(() => {
      const distances = mobile ? [95, 295, 520, 712] : [36, 105, 205, 320, 435, 536, 645, 765]
      const tilt = float(ray.y).max(0).toVar()
      const transmittance = float(1).toVar()
      const range = float(0).toVar()
      // Blend adjacent hits over a small angular interval. A ripple crossing a
      // moraine should reveal the face behind it without jumping between samples.
      for (const d of distances) {
        const height = bedAt(p.xz.add(ray.xz.mul(d))).sub(p.y)
        const cover = smoothstep(-0.019, 0.047, height.div(d).sub(tilt)).toVar()
        range.addAssign(transmittance.mul(cover).mul(d))
        transmittance.mulAssign(float(1).sub(cover))
      }
      const coverage = float(1).sub(transmittance).toVar()
      const depth = range.div(coverage.max(0.01)).toVar()
      const altitude = depth.mul(tilt).toVar()
      const rock = smoothstep(14, 115, altitude)
      const ice = smoothstep(205, 352, altitude)
      const base = mix(vec3(0.055, 0.118, 0.094), vec3(0.29, 0.30, 0.305), rock)
      const albedo = mix(base, vec3(0.74, 0.82, 0.87), ice)
      const inward = ray.xz.negate().toVar()
      const normal = vec3(inward.x, 0.54, inward.y).normalize().toVar()
      if (!mobile) {
        // Two lateral taps resolve sun-facing ribs across the broad reflection.
        const hit = p.xz.add(ray.xz.mul(depth))
        const across = vec2(ray.z, ray.x.negate())
        const offset = across.mul(9)
        const grade = bedAt(hit.add(offset)).sub(bedAt(hit.sub(offset))).div(18).clamp(-2, 2)
        const n = inward.sub(across.mul(grade))
        normal.assign(vec3(n.x, 0.54, n.y).normalize())
      }
      const diffuse = light.mul(normal.dot(sun).max(0).mul(1 / Math.PI))
      const skylight = vec3(0.54, 0.73, 0.94)
      const haze = smoothstep(90, 760, depth).mul(0.29)
      const radiance = mix(albedo.mul(diffuse.add(skylight)), skylight, haze)
      return vec4(radiance.mul(coverage), transmittance)
    })().toVar()
  },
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
