import { Fn, If, color, dot, float, fract, mix, smoothstep, vec2, vec3, uniform } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL nodes

/** Only the authored basin's mesh carries this flag. Keep the inland pipeline shared. */
export function alpineLakeLook() {
  const lake = uniform(0).onObjectUpdate(({ object }) => object?.userData.alpineAscentLake === true ? 1 : 0)
  return {
    // Clearer water retains more of the existing bed along the same optical path.
    extinction: mix(float(1), float(0.67), lake),
    glint: mix(float(1), float(1.18), lake),
    grazing(flatGrazing: N, normal: N, toEye: N): N {
      // Keep the planet curvature term and let wave facets modulate its grazing angle.
      return mix(flatGrazing, flatGrazing.add(normal.dot(toEye).sub(toEye.y)).clamp(-1, 1), lake)
    },
    gravel(body: N, xz: N, depth: N, path: N, toEye: N, distance: N, foam: N): N {
      return Fn(() => {
        const out = vec3(body).toVar()
        If(lake.greaterThan(0.5).and(depth.greaterThan(0.04)).and(depth.lessThan(2.4))
          .and(path.lessThan(4)).and(distance.lessThan(14)), () => {
          // Project the pattern onto the real shallow bed along the viewing ray. Fade it
          // before the strokes become subpixel and leave the opaque terrain visible through it.
          const bed = xz.sub(toEye.xz.mul(depth.div(toEye.y.max(0.3)))).mul(3.3).toVar()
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
}
