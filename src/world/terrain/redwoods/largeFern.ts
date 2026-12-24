import { Color } from 'three/webgpu'
import { rng } from '../noise'
import { DEFAULT_REDWOOD_LOOK, REDWOOD_LOOKS, type RedwoodLook } from './redwoodLook'
import { Builder } from '../flora'

export type FernLevel = 'near' | 'mid' | 'far'

/**
 * A sword fern: a crown of arching fronds, two old brown ones lying low, and in its middle a few
 * short furled crosiers. Walk the same curved rachis at every distance. Its pitch decreases along
 * its length, from nearly vertical at the crown to hanging down at the tips.
 *
 * Three forms of one plant, chosen by distance (groveFerns.ts): every pinna near, a few broad ones
 * in the middle distance, and far off each frond as one broad arched blade of three pieces, which
 * is what a grove floor full of them can afford.
 */
export function largeFern(seed: number, level: FernLevel, look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const { fern, foliage } = REDWOOD_LOOKS[look]
  const random = rng(seed)
  const b = new Builder(0.05)
  const phase = random() * 2 * Math.PI
  const segments = level === 'near' ? 20 : level === 'mid' ? 8 : 3
  for (let i = 0; i < 22; i++) {
    const old = i < 2
    const heading = phase + i * 2.4 + random() * 0.25
    const dx = Math.cos(heading), dz = Math.sin(heading)
    const length = 1.47 * fern + 0.31 * random()
    const pitch = old ? 0.62 : 1.18 + i * 0.017
    const bend = old ? 1.09 : pitch + 1.23 - i * 0.05 + random() * 0.13
    const twist = random() * 1.6 - 0.8
    const point = (t: number, side = 0, droop = 0) => {
      const a = pitch - bend * t
      const r = length / bend * (Math.sin(pitch) - Math.sin(a))
      const y = length / bend * (Math.cos(a) - Math.cos(pitch))
      const cross = side + twist * 0.28 * t * t
      return [dx * r - dz * cross, y + side * twist * t - droop, dz * r + dx * cross]
    }
    const span = (t: number) => 0.153 * fern * Math.sin(Math.PI * t ** 0.74) ** 0.8
    const dark = new Color(old ? 0x442c18 : 0x14381e)
    const light = new Color(old ? 0x926235 : 0x528b3e).multiplyScalar(foliage)
    const middle = point(0.5)
    b.blade(middle[0], middle[2])
    const edge = (t: number, sign: number) => point(t, sign * (0.009 * (1 - t) + (level === 'far' ? 0.55 : level === 'mid' ? 0.13 : 0) * span(t)))
    for (let k = 0; k < segments; k++) {
      const t = k / segments
      const u = (k + 1) / segments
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
  // New fronds in the middle of the crown: a few short furled crosiers, green-brown, well below the
  // arch of the open fronds. (One tall pale frond stood here and read as a flower stalk: the Alpine
  // lead, 24 December 2026.) Too small to show far off, so the far form has none.
  if (level !== 'far') {
    const steps = level === 'near' ? 12 : 5
    const dark = new Color(0x3b3217), light = new Color(0x6c6a30).multiplyScalar(foliage)
    b.blade(0, 0)
    for (let i = 0; i < 3; i++) {
      const heading = phase + 1.1 + i * 2.2 + random() * 0.5
      const dx = Math.cos(heading), dz = Math.sin(heading)
      const stride = (0.26 + 0.16 * random()) * fern * 1.35 / steps
      // The stalk leans a little out of the crown, then its top half winds inward on itself.
      let r = 0.02 + 0.02 * i, y = 0, a = Math.PI / 2 - (0.2 + 0.2 * random())
      let winding = 0
      for (let k = 0; k < steps; k++) winding += Math.max(0, (k + 0.5) / steps - 0.5)
      // Each station: the middle of the stalk, then its half width across and within its own plane.
      const station = (wind: number) => {
        const w = (0.016 + 0.012 * wind) * fern
        return { at: [dx * r, y, dz * r], across: [-dz * w, 0, dx * w], within: [-dx * Math.sin(a) * w, Math.cos(a) * w, -dz * Math.sin(a) * w] }
      }
      const offset = (p: number[], d: number[], sign: number) => [p[0] + d[0] * sign, p[1] + d[1] * sign, p[2] + d[2] * sign]
      let from = station(0)
      for (let k = 0; k < steps; k++) {
        const wind = Math.max(0, (k + 0.5) / steps - 0.5)
        a += 4.6 * wind / winding
        const ds = stride * (1 - 1.24 * wind)
        r += Math.cos(a) * ds
        y += Math.sin(a) * ds
        const to = station(2 * wind)
        const t = k / steps, u = (k + 1) / steps
        const c0 = dark.clone().lerp(light, t), c1 = dark.clone().lerp(light, u)
        // Two ribbons crossed, so the coil shows from the side and the stalk from the front.
        for (const way of ['across', 'within'] as const) {
          b.tri(offset(from.at, from[way], -1), offset(from.at, from[way], 1), offset(to.at, to[way], -1), [c0, c0, c1], [0.15 * t, 0.15 * t, 0.15 * u], 1)
          b.tri(offset(from.at, from[way], 1), offset(to.at, to[way], 1), offset(to.at, to[way], -1), [c0, c1, c1], [0.15 * t, 0.15 * u, 0.15 * u], 1)
        }
        from = to
      }
    }
  }
  return b.build()
}
