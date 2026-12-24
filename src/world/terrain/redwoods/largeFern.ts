import { Color } from 'three/webgpu'
import { rng } from '../noise'
import { DEFAULT_REDWOOD_LOOK, REDWOOD_LOOKS, type RedwoodLook } from './redwoodLook'
import { Builder } from '../flora'

export type FernLevel = 'near' | 'mid' | 'far'

/** Steps a frond's curve is walked in, and where the far form's three pieces meet along it. */
const WALK = 40
const FAR_KNOTS = [0, 0.4, 0.75, 1]

/**
 * A sword fern: a fountain of arching fronds, one old straw-brown one lying low, and in its middle
 * a few short furled crosiers. "Large graceful ferns" were the owner's words (#1044), so the arch
 * matters as much as the size. A clump stands about 0.4 as tall as it is wide (the Alpine lead, 24
 * December 2026: a taller vase, half as tall as wide, stood to a buggy's roof and hid it beside a
 * stump). Walk the same curved rachis at every distance. A frond's pitch falls all the way along
 * it, slowly at first and faster toward the tip, so it rises, arches over and its tip hangs.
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
  // Where the far form's three pieces meet: at the top of the arch and where the tip turns down.
  const knot = (k: number) => level === 'far' ? FAR_KNOTS[k] : k / segments
  const out = new Float32Array(WALK + 1), up = new Float32Array(WALK + 1)
  for (let i = 0; i < 22; i++) {
    // One frond a plant at most is last year's: straw brown and lying low.
    const old = i === 0
    const heading = phase + i * 2.4 + random() * 0.25
    const dx = Math.cos(heading), dz = Math.sin(heading)
    const length = (1.6 * fern + 0.34 * random()) * (old ? 0.85 : 1)
    // The outer fronds leave at about 56 degrees and hang past 50 at the tip; the inner ones stand
    // nearly upright and only nod, which is what gives the clump its height.
    const pitch = old ? 0.5 : 0.95 + i * 0.027
    const bend = old ? 0.95 : pitch + 0.9 - i * 0.028 + random() * 0.13
    const twist = random() * 1.6 - 0.8
    // The rachis, walked once: how far out and how far up it is at each step along it.
    for (let k = 0; k < WALK; k++) {
      const m = (k + 0.5) / WALK, a = pitch - bend * (0.3 * m + 0.7 * m * m)
      out[k + 1] = out[k] + Math.cos(a) * length / WALK
      up[k + 1] = up[k] + Math.sin(a) * length / WALK
    }
    const point = (t: number, side = 0, droop = 0) => {
      const f = Math.min(1, Math.max(0, t)) * WALK, k = Math.min(WALK - 1, Math.floor(f)), m = f - k
      const r = out[k] + (out[k + 1] - out[k]) * m
      const y = up[k] + (up[k + 1] - up[k]) * m
      const cross = side + twist * 0.28 * t * t
      return [dx * r - dz * cross, y + side * twist * t - droop, dz * r + dx * cross]
    }
    const span = (t: number) => 0.18 * fern * Math.sin(Math.PI * t ** 0.74) ** 0.8
    const dark = new Color(old ? 0x43361f : 0x14381e)
    const light = new Color(old ? 0x7d6f4a : 0x528b3e).multiplyScalar(old ? 1 : foliage)
    const middle = point(0.5)
    b.blade(middle[0], middle[2])
    const edge = (t: number, sign: number) => point(t, sign * (0.012 * (1 - t) + (level === 'far' ? 0.55 : level === 'mid' ? 0.13 : 0) * span(t)))
    for (let k = 0; k < segments; k++) {
      const t = knot(k)
      const u = knot(k + 1)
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
