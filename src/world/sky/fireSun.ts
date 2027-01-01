/** TRIAL (#1994): three suns for Fire's sky, switched live. The chosen one is compiled alone later. */
import { Vector3 } from 'three/webgpu'
import { clamp, cos, dot, exp, float, fract, If, inverseSqrt, mix, renderGroup, smoothstep, sqrt, uniform, vec2, vec3 } from 'three/tsl'

// TSL arithmetic over scalar and vector nodes.
type N = any

/** 0 as live, 1 crown, 2 living star, 3 ash rings, 4 the hole closed and nothing added. */
export const fireSunLook = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Number((globalThis as any).__fireSun ?? 0))
/** Size, unevenness and colour of the look, 1 as designed. */
const knobs = uniform(new Vector3(1, 1, 1)).setGroup(renderGroup).onRenderUpdate((_f: unknown, self: any) => { self.value.fromArray((globalThis as any).__fireKnobs ?? [1, 1, 1]) }) as N

/** What the vault leaves open round the sun: today a ball of 6 degrees, in the trial the disc alone. */
export const fireSunKeep = (cosTheta: N): N =>
  fireSunLook.lessThan(0.5).select(smoothstep(0.994, 1, cosTheta), smoothstep(0.99988, 0.99997, cosTheta))

/** Light to add round the sun. `glow` is what stands there already, which the living star replaces. */
export function fireSunNode(noise: (p: N) => N, time: N, direction: N, cosTheta: N, right: N, up: N, glow: N): void {
  const a = sqrt(float(2).sub(cosTheta.mul(2)).max(0)).toVar() as N
  If(fireSunLook.greaterThan(0.5).and(fireSunLook.lessThan(3.5)).and(a.lessThan(0.5)), () => {
    const across = vec2(dot(direction, right), dot(direction, up)).toVar() as N
    const round = across.mul(inverseSqrt(dot(across, across).max(1e-10))).toVar() as N
    const edge = smoothstep(0.32, 0.5, a).oneMinus()
    const size = knobs.x, uneven = knobs.y, colour = knobs.z
    const s = a.div(size).toVar() as N
    const q = across.div(size).toVar() as N
    const out = vec3(0).toVar() as N
    If(fireSunLook.lessThan(1.5), () => {
      // Crown: an eclipse's corona, all broad petals. The pattern is in the plane of the sky, bent by a slow warp, so no
      // petal is a spoke: only its slow part follows the direction from the sun.
      const warp = vec2(noise(q.mul(7).add(vec2(time.mul(0.008), 3.1))), noise(q.mul(7).add(vec2(8.7, time.mul(-0.006))))).toVar() as N
      const dir = round.add(warp.mul(s.mul(5).min(0.5))).toVar() as N
      const p1 = noise(dir.mul(1.05).add(vec2(2.3, time.mul(0.008)))).mul(0.62).add(0.5).clamp(0, 1).toVar() as N
      const p2 = noise(dir.mul(1.9).add(vec2(7.1, time.mul(-0.011)))).mul(0.6).add(0.5).clamp(0, 1).toVar() as N
      const petal = mix(float(0.46), p1.mul(p1).mul(0.85).add(p2.mul(p2).mul(0.45)), uneven.mul(smoothstep(0, 0.085, s).mul(0.85).add(0.15))).toVar() as N
      const length = petal.mul(0.085).add(0.022).toVar() as N
      const streamers = exp(s.div(length).negate()).mul(petal.mul(0.9).add(0.35))
      const skirt = float(0.00022).div(s.mul(s).add(0.0016))
      const inner = exp(s.mul(-1 / 0.013)).mul(3)
      const hue = smoothstep(0.01, 0.15, s).toVar() as N
      const tint = mix(mix(vec3(1, 0.93, 0.88), vec3(1, 0.42, 0.50), smoothstep(0, 0.5, hue)), vec3(0.46, 0.22, 1), smoothstep(0.3, 1, hue))
      out.assign(vec3(1, 0.95, 0.86).mul(inner).add(mix(vec3(0.8, 0.78, 0.85), tint, colour).mul(streamers.mul(1.7).add(skirt))))
    }).ElseIf(fireSunLook.lessThan(2.5), () => {
      // Living star: a near red-gold sun with a seething face, low tongues of fire on its rim and a soft rose air round it.
      const R = 0.034
      const r = s.div(R).toVar() as N
      const face = smoothstep(0.97, 1.02, r).oneMinus().toVar() as N
      const mu = sqrt(float(1).sub(r.mul(r)).max(0)).toVar() as N
      // Spread towards the rim as on a ball.
      const ball = q.div(R).div(mu.mul(0.45).add(0.55)).toVar() as N
      const g1 = noise(ball.mul(2.1).add(vec2(time.mul(0.03), 3.1))).toVar() as N
      const g2 = noise(ball.mul(5.2).add(vec2(g1.mul(1.2), time.mul(-0.05)))).toVar() as N
      const heat = clamp(mu.mul(0.8).add(0.10).add(g1.mul(0.24).add(g2.mul(0.17)).mul(uneven)), 0, 1).toVar() as N
      const surface = mix(mix(vec3(0.75, 0.05, 0.015), vec3(1.9, 0.42, 0.07), smoothstep(0, 0.45, heat)), vec3(3.4, 2.0, 0.85), smoothstep(0.4, 1, heat))
      glow.mulAssign(smoothstep(1, 2.2, r))
      // Tongues: a pattern in the plane of the sky, not by angle, so they curl as flames do. They stay under half a radius.
      const high = r.sub(1).max(0).toVar() as N
      const plane = q.div(R).toVar() as N
      const w = vec2(noise(plane.mul(1.5).add(vec2(time.mul(0.02), 1.7))), noise(plane.mul(1.5).add(vec2(5.3, time.mul(-0.017))))).toVar() as N
      const flame = noise(plane.mul(2.1).add(w.mul(1.4))).mul(0.6).add(0.5).clamp(0, 1).toVar() as N
      const tongues = smoothstep(high.mul(0.5).add(0.36), high.mul(0.5).add(0.92), flame).mul(exp(high.mul(-2.4))).mul(uneven)
      const rim = exp(high.mul(-9)).mul(0.9)
      const air = exp(high.mul(-0.62)).mul(0.30).add(exp(high.mul(-0.2)).mul(0.07))
      out.assign(surface.mul(face).add(vec3(2.2, 0.44, 0.10).mul(tongues.add(rim)).add(mix(vec3(0.9, 0.30, 0.16), vec3(0.85, 0.22, 0.52), colour.mul(0.8)).mul(air)).mul(float(1).sub(face))))
    }).Else(() => {
      // Ash rings: the ring round the sun after a great eruption. A pale bright middle, a copper edge, and one or two
      // fainter bands beyond, each colour by its own angle; grains of many sizes wash the later ones out.
      const turns = vec3(s.mul(1 / 0.105)).div(vec3(1, 0.86, 0.74)).toVar() as N
      const order = s.mul(1 / 0.09).toVar() as N
      const drift = vec2(time.mul(0.006), time.mul(0.002))
      const d1 = noise(q.mul(5).add(drift)).toVar() as N
      const d2 = noise(vec2(q.x.mul(11), q.y.mul(17)).add(drift.mul(2)).add(d1.mul(1.3))).toVar() as N
      const dust = mix(float(0.75), smoothstep(-0.6, 0.55, d1.add(d2.mul(0.55))).mul(0.95).add(0.08), uneven).toVar() as N
      const wavy = cos(turns.add(d2.mul(0.05)).mul(Math.PI * 2)).mul(exp(order.mul(-0.55))).mul(0.5).add(0.5).toVar() as N
      const grey = vec3(dot(wavy, vec3(0.3, 0.45, 0.25)))
      const bands = mix(grey, wavy, colour.mul(0.62)).max(0).toVar() as N
      const plain = exp(s.mul(-1 / 0.016)).mul(2.6)
      const envelope = exp(s.mul(-1 / 0.075)).mul(dust)
      out.assign(vec3(1, 0.94, 0.86).mul(plain).add(bands.mul(bands).mul(vec3(1.15, 0.80, 0.95)).mul(envelope).mul(1.5)))
    })
    // A grain under what eight bits can show, so the long fades do not band.
    const grain = fract(dot(across, vec2(7919.1, 6271.7))).sub(0.5).mul(0.02)
    glow.addAssign(out.mul(edge).mul(grain.add(1)))
  })
}
