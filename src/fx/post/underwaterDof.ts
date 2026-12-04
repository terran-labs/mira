import { Fn, If, abs, clamp, float, getViewPosition, max, mix, rtt, smoothstep, uv, vec2, vec3, vec4 } from 'three/tsl'

type N = any

export function underwaterDofEligible(level: number, effects: boolean): boolean {
  return effects && level >= 3
}

export function underwaterDofAmount(kind: string | null | undefined, amount: number, strength: number, budget: number): number {
  return kind === 'water' ? Math.min(1, Math.max(0, amount * strength * budget)) : 0
}

export function createUnderwaterDof(color: N, depth: N, camera: { projInv: N }, settings: { amount: N; clarity: N; visibility: N; radius: N }) {
  const distance = (at: N): N => getViewPosition(at, depth.sample(at).r, camera.projInv).z.negate().max(0)
  const coc = (range: N): N => smoothstep(settings.clarity, max(settings.clarity.add(1), settings.visibility), range)
  const filter = (source: N, axis: N): N => Fn(() => {
    const at = uv(), range = distance(at)
    const stride = axis.mul(settings.radius).mul(coc(range)).div(vec2(color.size()).mul(0.5).max(vec2(1)))
    const sum = vec3(0).toVar(), weightSum = float(0).toVar()
    for (const [offset, weight] of [[-2, 1], [-1, 4], [0, 6], [1, 4], [2, 1]]) {
      const tap = clamp(at.add(stride.mul(offset)), 0, 1)
      const compatible = float(1).sub(smoothstep(0.05, 0.2, abs(distance(tap).sub(range)).div(range.max(1))))
      const contribution = compatible.mul(weight)
      sum.addAssign(source.sample(tap).rgb.mul(contribution))
      weightSum.addAssign(contribution)
    }
    return vec4(sum.div(weightSum.max(1e-5)), 1)
  })()
  const horizontal = rtt(filter(color, vec2(1, 0)), null, null, { depthBuffer: false }).setResolutionScale(0.5)
  const vertical = rtt(filter(horizontal, vec2(0, 1)), null, null, { depthBuffer: false }).setResolutionScale(0.5)
  horizontal.name = horizontal.value.name = 'Underwater DoF horizontal'
  vertical.name = vertical.value.name = 'Underwater DoF vertical'
  const passes = [horizontal, vertical]
  return {
    passes,
    update(active: boolean) { for (const target of passes) target.autoUpdate = active },
    sample(at: N, surface: N = color.sample(at).rgb): N {
      return Fn(() => {
        const result = surface.toVar()
        If(settings.amount.greaterThan(0.001), () => {
          const blurred = mix(horizontal.sample(at).rgb, vertical.sample(at).rgb, 1)
          result.assign(mix(result, blurred, coc(distance(at)).mul(settings.amount)))
        })
        return result
      })()
    },
  }
}
