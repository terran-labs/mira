/** TRIAL (#1994): three suns for Fire's sky, switched live. The chosen one is compiled alone later. */
import { clamp, cos, dot, exp, float, fract, If, inverseSqrt, mix, pow, renderGroup, smoothstep, sqrt, uniform, vec2, vec3 } from 'three/tsl'

// TSL arithmetic over scalar and vector nodes.
type N = any

/** 0 as live, 1 crown, 2 living star, 3 ash rings, 4 the hole closed and nothing added. */
export const fireSunLook = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Number((globalThis as any).__fireSun ?? 0))

/** What the vault leaves open round the sun: today a ball of 6 degrees, in the trial the disc alone. */
export const fireSunKeep = (cosTheta: N): N =>
  fireSunLook.lessThan(0.5).select(smoothstep(0.994, 1, cosTheta), smoothstep(0.99988, 0.99997, cosTheta))

/** Light to add round the sun. `glow` is what stands there already, which the living star replaces. */
export function fireSunNode(noise: (p: N) => N, time: N, direction: N, cosTheta: N, right: N, up: N, glow: N): void {
  const a = sqrt(float(2).sub(cosTheta.mul(2)).max(0)).toVar() as N
  If(fireSunLook.greaterThan(0.5).and(fireSunLook.lessThan(3.5)).and(a.lessThan(0.34)), () => {
    const across = vec2(dot(direction, right), dot(direction, up)).toVar() as N
    const round = across.mul(inverseSqrt(dot(across, across).max(1e-10))).toVar() as N
    const edge = smoothstep(0.2, 0.34, a).oneMinus()
    const out = vec3(0).toVar() as N
    const wave = (scale: number, shift: number, rate: number, lean: number): N => {
      // Turned a little with the distance, so a streamer bends instead of running dead straight.
      const c = a.mul(lean), turned = vec2(round.x.sub(round.y.mul(c)), round.y.add(round.x.mul(c)))
      return clamp(noise(turned.mul(scale).add(vec2(time.mul(rate).add(shift), time.mul(-0.6 * rate).add(shift * 1.7)).add(a.mul(3)))).mul(0.5).add(0.5), 0, 1)
    }
    If(fireSunLook.lessThan(1.5), () => {
      // Crown: an eclipse's corona. Each direction has its own length, so the edge is uneven and nothing is a line.
      const p1 = wave(1.15, 2.3, 0.01, 1.6).toVar() as N, p2 = wave(2.6, 7.1, 0.016, -2.2).toVar() as N, p3 = wave(5.5, 4.4, 0.022, 2.8).toVar() as N
      const petal = p1.mul(p1).mul(0.9).add(p2.mul(p2).mul(0.55)).add(p3.mul(p3).mul(0.3)).toVar() as N
      const length = petal.mul(0.085).add(0.012).toVar() as N
      const inner = exp(a.mul(-1 / 0.016)).mul(3.2)
      const streamers = exp(a.div(length).negate()).mul(petal.mul(1.1).add(0.25))
      const hue = smoothstep(0.015, 0.15, a).toVar() as N
      const tint = mix(mix(vec3(1, 0.93, 0.80), vec3(1, 0.52, 0.55), smoothstep(0, 0.4, hue)), vec3(0.50, 0.24, 1), smoothstep(0.3, 1, hue))
      out.assign(vec3(1, 0.95, 0.86).mul(inner).add(tint.mul(streamers.mul(1.9))))
    }).ElseIf(fireSunLook.lessThan(2.5), () => {
      // Living star: a near red-gold sun with a seething face and slow arches of fire on its rim.
      const R = 0.034
      const r = a.div(R).toVar() as N
      const face = smoothstep(0.97, 1.02, r).oneMinus().toVar() as N
      const mu = sqrt(float(1).sub(r.mul(r)).max(0)).toVar() as N
      // Spread towards the rim as on a ball.
      const ball = across.div(R).div(mu.mul(0.45).add(0.55)).toVar() as N
      const g1 = noise(ball.mul(2.6).add(vec2(time.mul(0.03), 3.1))).toVar() as N
      const g2 = noise(ball.mul(6.5).add(vec2(g1.mul(1.2), time.mul(-0.05)))).toVar() as N
      const boil = g1.mul(0.45).add(g2.mul(0.4)).toVar() as N
      const heat = clamp(mu.mul(0.75).add(0.12).add(boil.mul(0.42)), 0, 1).toVar() as N
      const surface = mix(mix(vec3(0.75, 0.05, 0.015), vec3(1.9, 0.42, 0.07), smoothstep(0, 0.45, heat)), vec3(3.4, 2.0, 0.85), smoothstep(0.4, 1, heat))
      glow.mulAssign(smoothstep(1, 2.2, r))
      // Arches: rings standing on the rim, broken by a pattern in angle and height.
      const high = r.sub(1).max(0).toVar() as N
      const k1 = wave(2.2, 1.9, 0.012, 0).toVar() as N, k2 = noise(round.mul(5).add(vec2(high.mul(3.2).add(time.mul(0.02)), high.mul(-2.1)))).mul(0.5).add(0.5).toVar() as N
      const reach = k1.mul(k1).mul(k1).mul(1.5).add(0.05).toVar() as N
      const arch = exp(high.div(reach).negate()).mul(smoothstep(0.30, 0.72, k2).mul(0.8).add(0.2)).mul(k1.mul(k1).mul(1.6).add(0.15))
      const haze = exp(high.mul(-0.85)).mul(0.34)
      out.assign(surface.mul(face).add(vec3(1.9, 0.34, 0.10).mul(arch).add(vec3(0.9, 0.24, 0.34).mul(haze)).mul(float(1).sub(face))))
    }).Else(() => {
      // Ash rings: fine even ash bends each colour by its own angle, as round the sun after a great eruption.
      const turns = vec3(a.mul(1 / 0.066)).div(vec3(1, 0.84, 0.70)).toVar() as N
      const wavy = cos(turns.sub(0.12).mul(Math.PI * 2)).mul(0.5).add(0.5)
      const rings = pow(wavy, vec3(1.6)).mul(smoothstep(0.35, 0.8, turns)).toVar() as N
      const drift = vec2(time.mul(0.006), time.mul(0.002))
      const d1 = noise(across.mul(7).add(drift)).toVar() as N
      const dust = smoothstep(-0.55, 0.5, d1.add(noise(across.mul(19).add(drift.mul(2)).add(d1)).mul(0.45))).mul(0.85).add(0.15)
      const plain = exp(a.mul(-1 / 0.02)).mul(2.6)
      out.assign(vec3(1, 0.94, 0.86).mul(plain).add(rings.mul(vec3(1.05, 0.85, 1.25)).mul(exp(a.mul(-1 / 0.085))).mul(dust).mul(1.5)))
    })
    // A grain under what eight bits can show, so the long fades do not band.
    const grain = fract(dot(across, vec2(7919.1, 6271.7))).sub(0.5).mul(0.004)
    glow.addAssign(out.mul(edge).mul(grain.add(1)))
  })
}
