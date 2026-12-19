/**
 * Krummholz at the tree limit (issue 762): a low, wind-pruned mat of conifer, wider than
 * tall, with one flagged leader standing above it.
 *
 * Unit frame as for every tree: foot at the origin. The wind blows towards local +x; the
 * renderer turns each mat so that is the world's ZONE_WIND (elevationZones.ts), the same
 * wind the snow drifts follow. Stems layer along the ground mostly downwind, the mat is
 * densest in the lee, and the leader follows the planting's collider axis (trees.ts stems:
 * 2.4 m leaning 0.65 m towards +x), carrying foliage only on its lee side.
 */
import type { BufferGeometry } from 'three/webgpu'
import { rng } from '../noise'
import { add, lerp, MeshOut, norm, v3, type Vec } from './coniferTree'
import { clampRadius, leafCard, limb, shell, type Crown } from './broadleafTree'

export function krummholzMat(seed: number, level: 'hero' | 'mid', stem: { height: number; lean: number }, limit: number): BufferGeometry {
  const random = rng(seed * 7307 + 29)
  const hero = level === 'hero'
  const out = new MeshOut()
  // The mat's volume: low, long downwind, offset to the lee.
  // A cushion wider than it is tall: about 5 m across and 1.1 m high at unit scale.
  const crown: Crown = { center: v3(0.9, 0.5, 0), radius: v3(3.1, 0.85, 2.5) }

  // Prostrate stems: mostly downwind (+x), rising a little, then layering back down.
  const stems = hero ? 12 : 7
  for (let i = 0; i < stems; i++) {
    const az = (random() - 0.5) * Math.PI * 1.35
    const lee = Math.cos(az)
    const length = lerp(2.0, 3.3, random()) * (0.7 + 0.4 * Math.max(0, lee))
    // Hummocks: each stem arches up to its own height, so the top is lumpy, not a lid.
    const rise = lerp(0.55, 1.05, random()) * (0.75 + 0.25 * Math.max(0, lee))
    const dir = v3(Math.cos(az), 0, Math.sin(az))
    const at = (s: number): Vec => add(v3(0, rise * Math.sin(Math.PI * Math.min(1, s * 0.85)) - 0.1, 0), dir, length * s)
    if (hero) limb(out, crown, [at(0), at(0.4), at(0.8)], 0.05, 0.015, 'fir')
    // Dense, overlapping fir sprays along the stem: one lying flat, two tipped up to close
    // the mat from the side.
    // Mid keeps one card per station and wider steps: it is the level most mats are drawn at.
    const step = hero ? 0.14 : 0.24
    for (let s = 0.12; s <= 1.001; s += step) {
      const p = at(s)
      const along = norm(add(at(Math.min(1, s + 0.05)), at(Math.max(0, s - 0.05)), -1))
      const size = lerp(0.8, 1.15, random()) * (hero ? 1 : 1.3)
      const tone = lerp(0.85, 1.05, random())
      leafCard(out, crown, 'fir', p, along, size, size * 0.5, (random() - 0.5) * 0.4, 0.15, tone)
      if (hero || s > 0.5) leafCard(out, crown, 'fir', p, norm(add(along, v3(0, 0.6, 0))), size * 0.8, size * 0.42, 0.9 + random() * 0.4, 0.2, tone * 0.9)
      if (hero) leafCard(out, crown, 'fir', p, norm(add(along, v3(0, 0.4, 0))), size * 0.75, size * 0.4, -0.9 - random() * 0.4, 0.2, tone * 0.9)
    }
  }

  // A cap of sprays over the whole cushion: without it the stems radiate from the leader
  // and the middle of the mat is a see-through ring.
  const cap = hero ? 22 : 10
  for (let k = 0; k < cap; k++) {
    // Sunflower spread over the cushion's footprint, a little to the lee.
    const r = Math.sqrt((k + 0.5) / cap), a = k * 2.39996 + random() * 0.4
    const x = crown.center.x + Math.cos(a) * r * crown.radius.x * 0.85
    const z = crown.center.z + Math.sin(a) * r * crown.radius.z * 0.85
    const y = crown.center.y + crown.radius.y * Math.sqrt(Math.max(0, 1 - r * r)) * 0.8 - 0.15
    const dir = norm(v3(Math.cos(a + 1.2) + 0.4, lerp(-0.1, 0.25, random()), Math.sin(a + 1.2)))
    const size = lerp(0.9, 1.3, random()) * (hero ? 1 : 1.35)
    leafCard(out, crown, 'fir', v3(x, y, z), dir, size, size * 0.55, (random() - 0.5) * 0.5, 0.15, lerp(0.85, 1.05, random()))
  }

  // The flagged leader along the collider's axis, foliage only on its lee side.
  const top = stem.height + 0.25
  const leader = (t: number): Vec => v3(stem.lean * t * (top / stem.height), top * t, 0)
  limb(out, crown, [leader(0), leader(0.5), leader(1)], 0.07, 0.015, 'fir')
  // Flag: dense sprays on the lee side all the way up the exposed leader.
  const flags = hero ? 10 : 6
  for (let k = 0; k < flags; k++) {
    const t = lerp(0.32, 0.98, k / (flags - 1))
    const az = (random() - 0.5) * 1.3
    const reach = lerp(0.85, 1.3, random()) * (1.15 - 0.55 * t)
    const dir = norm(v3(Math.cos(az), lerp(-0.25, 0.05, random()), Math.sin(az)))
    const roll = (random() - 0.5) * 0.8
    leafCard(out, crown, 'fir', leader(t), dir, reach, reach * 0.6, roll, 0.25, lerp(0.8, 1, random()))
    if (hero) leafCard(out, crown, 'fir', leader(t), dir, reach * 0.85, reach * 0.5, roll + 1.4, 0.3, lerp(0.75, 0.95, random()))
  }

  shell(out, crown, 'fir', 0.6, hero ? 3 : 2, hero ? 9 : 6, random)
  clampRadius(out, limit)
  return out.build()
}
