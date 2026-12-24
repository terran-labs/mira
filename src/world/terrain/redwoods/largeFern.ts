import { Color } from 'three/webgpu'
import { rng } from '../noise'
import { DEFAULT_REDWOOD_LOOK, REDWOOD_LOOKS, type RedwoodLook } from './redwoodLook'
import { Builder } from '../flora'

export type FernLevel = 'near' | 'mid' | 'far'

/** Walk the same curved rachis at every distance. Its pitch decreases along its
 * length, from nearly vertical at the crown to hanging down at the tips. */
export function largeFern(seed: number, level: FernLevel, look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const { fern, foliage } = REDWOOD_LOOKS[look]
  const random = rng(seed)
  const b = new Builder(0.05)
  const phase = random() * 2 * Math.PI
  const segments = level === 'near' ? 20 : level === 'mid' ? 8 : 5
  for (let i = 0; i < 22; i++) {
    const old = i < 2, young = i === 21
    const heading = phase + i * 2.4 + random() * 0.25
    const dx = Math.cos(heading), dz = Math.sin(heading)
    const length = young ? 1.31 + 0.035 * random() + (fern - 0.93) * 0.41 : 1.47 * fern + 0.31 * random()
    const pitch = old ? 0.62 : young ? 1.53 : 1.18 + i * 0.017
    const bend = old ? 1.09 : young ? 1.07 + random() * 0.11 : pitch + 1.23 - i * 0.05 + random() * 0.13
    const twist = random() * 1.6 - 0.8
    const point = (t: number, side = 0, droop = 0) => {
      // Emerging fronds carry a tightly curled crozier above the arch.
      const curl = young ? Math.max(0, t - 0.83) : 0
      const a = pitch - bend * (t - curl)
      const turn = 18
      const dr = (Math.sin(a) - Math.sin(a - turn * curl)) / turn
      const dy = (Math.cos(a - turn * curl) - Math.cos(a)) / turn
      const r = length / bend * (Math.sin(pitch) - Math.sin(a)) + length * dr
      const y = length / bend * (Math.cos(a) - Math.cos(pitch)) + length * dy
      const cross = side + twist * 0.28 * t * t
      return [dx * r - dz * cross, y + side * twist * t - droop, dz * r + dx * cross]
    }
    const span = (t: number) => (young ? 0.072 : 0.153) * fern * Math.sin(Math.PI * t ** 0.74) ** 0.8
    const dark = new Color(old ? 0x442c18 : young ? 0x57702b : 0x14381e)
    const light = new Color(old ? 0x926235 : young ? 0xb6c85a : 0x528b3e).multiplyScalar(foliage)
    const middle = point(0.5)
    b.blade(middle[0], middle[2])
    const edge = (t: number, sign: number) => point(t, sign * (0.009 * (1 - t) + (level === 'far' ? 0.55 : level === 'mid' ? 0.13 : 0) * span(t)))
    for (let k = 0; k < segments; k++) {
      // Keep the high point of the curl even in the five-segment silhouette.
      const t = young && level === 'far' && k === 4 ? 0.86 : k / segments
      const u = young && level === 'far' && k === 3 ? 0.86 : (k + 1) / segments
      const c = dark.clone().lerp(light, 0.65 * u)
      b.tri(edge(t, -1), edge(t, 1), edge(u, -1), [dark, c, c], [t, t, u], 1)
      if (k + 1 < segments) b.tri(edge(t, 1), edge(u, 1), edge(u, -1), [c, light, c], [t, u, u], 1)
    }
    const pairs = level === 'near' ? 24 : level === 'mid' ? 9 : 0
    for (let k = 0; k < pairs; k++) for (const sign of [-1, 1]) {
      const step = 0.83 / pairs
      const t = 0.12 + step * (k + (sign > 0 ? 0.39 : 0))
      const w = span(t), u = Math.min(1, t + 0.052 + w * 0.12)
      const tip = point(u, sign * w, w * 0.26)
      const c = dark.clone().lerp(light, 0.25 + t * 0.46)
      const next = Math.min(1, t + step * 0.69)
      if (level === 'near') {
        const shoulder = point(t + (u - t) * 0.29, sign * w * 0.49, 0.002)
        b.tri(point(t), point(next), shoulder, [dark, c, c], [t, next, t], 1)
        b.tri(shoulder, point(next), tip, [c, c, light], [t, next, u], 1)
      } else {
        b.tri(point(t), point(next), tip, [dark, c, light], [t, next, u], 1)
      }
    }
  }
  return b.build()
}
