import { Fn, If, clamp, dot, float, max, min, mix, vec2, vec3 } from 'three/tsl'

type N = any // Composable TSL expression, as in PostChain.

// Flat central face has normal = (0, 0, 1) -> reflected = (0, 0, 1) -> dot with window dir = 0.3505278.
const FLAT_WINDOW_T = Math.max(0, Math.min(1, (0.3505278 - (-0.15)) / (0.8 - (-0.15))))
const FLAT_WINDOW = FLAT_WINDOW_T * FLAT_WINDOW_T * (3 - 2 * FLAT_WINDOW_T)
const FLAT_ENV_R = 0.12 + (1.12 - 0.12) * FLAT_WINDOW
const FLAT_ENV_G = 0.13 + (1.15 - 0.13) * FLAT_WINDOW
const FLAT_ENV_B = 0.15 + (1.18 - 0.15) * FLAT_WINDOW

/** Orthographic view ray through a flat-backed slab. All lengths are CSS pixels
 * and the sampled scene is on the rear plane. The curved part of the front
 * surface is a quarter ellipse tangent to the flat central face. */
export function glassOptics(localHalf: N, distance: N, gradient: N, screen: N, size: N, material: N, state: N, tint: N, sample: (uv: N) => N, knownInvSize?: N): N {
  return Fn(() => {
    const half = min(localHalf.x, localHalf.y).toVar()
    const width = max(half.mul(material.y).mul(float(1).add(state.w.mul(0.24))), 0.5).toVar()
    const u = clamp(float(1).add(distance.div(width)), 0, 1).toVar()
    const ior = material.z
    const r = ior.sub(1).div(ior.add(1)).toVar()
    const f0 = r.mul(r).toVar()
    const through = vec3(0).toVar()
    const green = vec2(screen).toVar()
    const fresnel = float(f0).toVar()
    const environment = vec3(FLAT_ENV_R, FLAT_ENV_G, FLAT_ENV_B).toVar()
    const invSize = (knownInvSize ?? vec2(1).div(size)).toVar()
    // Flat central face (u == 0) has normal = (0,0,1): all 3 chromatic rays hit `screen` identically,
    // skipping 3x refract, 2 extra texture fetches, sqrt, normalize, and reflect on ~65-75% of button pixels.
    If(u.greaterThan(0.001), () => {
      const thickness = half.mul(material.x).mul(float(1).add(state.z.mul(0.08)).sub(state.w.mul(0.23))).toVar()
      const arc = max(float(1).sub(u.mul(u)), 0).sqrt().toVar()
      const rise = thickness.mul(0.48)
      const height = thickness.mul(arc.mul(0.48).add(0.52))
      const heightInvSize = invSize.mul(height).toVar()
      // dz/dd = -rise*u/(width*arc). Multiply the normal through by the
      // denominator so the vertical tangent at the edge remains finite.
      const normal = vec3(vec2(gradient.mul(rise.mul(u))), float(width.mul(arc) as N)).normalize().toVar()
      // Algebraic refraction for fixed orthographic incident (0, 0, -1):
      // shares nz, sin2I = 1 - nz^2, and baseStep = normal.xy * heightInvSize across R, G, B.
      const nz = normal.z
      const sin2I = max(float(1).sub(nz.mul(nz)), 0).toVar()
      const baseStep = normal.xy.mul(heightInvSize).toVar()
      const exit = (index: N) => {
        const eta = float(1).div(index).toVar()
        const k = max(float(1).sub(eta.mul(eta).mul(sin2I)), 0).sqrt().toVar()
        const scale = eta.mul(nz).sub(k).div(max(eta.mul(sin2I).add(nz.mul(k)), 0.001))
        return clamp(screen.add(baseStep.mul(scale)), 0, 1)
      }
      const gUv = exit(ior).toVar()
      green.assign(gUv)
      If(material.w.greaterThan(0.0001), () => {
        const halfSpread = material.w.mul(0.5).toVar()
        through.assign(vec3(sample(exit(ior.sub(halfSpread))).r, sample(gUv).g, sample(exit(ior.add(halfSpread))).b))
      }).Else(() => {
        through.assign(sample(gUv))
      })
      const omz = float(1).sub(nz).toVar()
      const omz2 = omz.mul(omz).toVar()
      fresnel.assign(f0.add(float(1).sub(f0).mul(omz2.mul(omz2).mul(omz))))
      // A broad window and a dark surround, reflected by the very same surface.
      // reflect((0,0,-1), n) dot w === 2 * n.z * dot(n, w) - w.z for unit normal n.
      const winDot = nz.mul(2).mul(dot(normal, vec3(-0.6209349, -0.7010556, 0.3505278))).sub(0.3505278)
      const wt = clamp(winDot.add(0.15).mul(1 / 0.95), 0, 1).toVar()
      const window = wt.mul(wt).mul(float(3).sub(wt.mul(2)))
      environment.assign(mix(vec3(0.12, 0.13, 0.15), vec3(1.12, 1.15, 1.18), window))
    }).Else(() => {
      through.assign(sample(screen))
    })
    // A small scatter around the green ray supplies frost without blurring away
    // the image folded through the bevel. Skip 2 scatter fetches and mix when frost is 0.
    If(state.x.greaterThan(0.001), () => {
      const scatter = vec2(0.16, -0.16).mul(state.x).mul(invSize).toVar()
      const frost = sample(clamp(green.add(scatter), 0, 1)).add(sample(clamp(green.sub(scatter), 0, 1))).mul(0.5)
      through.assign(mix(through, frost, 0.065))
    })
    const transmitted = mix(through, tint.rgb, tint.a)
    return mix(transmitted, environment, fresnel)
  })()
}
