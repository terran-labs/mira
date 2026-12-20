/**
 * Krummholz at the tree limit (issue 762): a low, wind-pruned mat of conifer, wider than
 * tall, with one flagged leader standing above it.
 *
 * Unit frame as for every tree: foot at the origin. The wind blows towards local +x; the
 * renderer turns each mat so that is the world's ZONE_WIND (elevationZones.ts), the same
 * wind the snow drifts follow. Stems layer along the ground mostly downwind, the mat is
 * densest in the lee, and the leader follows the planting's collider axis (trees.ts stems:
 * 2.4 m leaning 0.65 m towards +x), carrying foliage only on its lee side.
 *
 * Levels are additive, as for the firs (coniferTree.ts): `base` is the cheap mat drawn at
 * every mesh distance and baked into the impostor, `detail` is drawn on top of it near the
 * camera, `hero` is both in one mesh (the lab). Every stem, cap card and flag draws from its
 * own seeded stream, so the base is the same cards whether or not the detail is drawn.
 */
import type { BufferGeometry } from 'three/webgpu'
import { rng } from '../noise'
import { add, lerp, MeshOut, norm, v3, type Vec } from './coniferTree'
import { clampRadius, leafCard, limb, shell, type Crown } from './broadleafTree'

export type KrummholzLevel = 'base' | 'detail' | 'hero'

const STEMS = 12, BASE_STEMS = 7, CAP = 22, FLAGS = 10

export function krummholzMat(seed: number, level: KrummholzLevel, stem: { height: number; lean: number }, limit: number): BufferGeometry {
  const baseOn = level !== 'detail', detailOn = level !== 'base'
  const stream = (part: number, i: number) => rng(seed * 7307 + 29 + part * 104729 + i * 7919)
  const out = new MeshOut()
  // The mat's volume: low, long downwind, offset to the lee.
  // A cushion wider than it is tall: about 5 m across and 1.1 m high at unit scale.
  const crown: Crown = { center: v3(0.9, 0.5, 0), radius: v3(3.1, 0.85, 2.5) }

  // Prostrate stems: mostly downwind (+x), rising a little, then layering back down.
  // The base carries the first stems' sprays at every other station, enlarged to close the
  // mat; the detail adds the wood, the stations between and the remaining stems.
  for (let i = 0; i < STEMS; i++) {
    const random = stream(1, i)
    const az = (random() - 0.5) * Math.PI * 1.35
    const lee = Math.cos(az)
    const length = lerp(2.0, 3.3, random()) * (0.7 + 0.4 * Math.max(0, lee))
    // Hummocks: each stem arches up to its own height, so the top is lumpy, not a lid.
    const rise = lerp(0.55, 1.05, random()) * (0.75 + 0.25 * Math.max(0, lee))
    const dir = v3(Math.cos(az), 0, Math.sin(az))
    const at = (s: number): Vec => add(v3(0, rise * Math.sin(Math.PI * Math.min(1, s * 0.85)) - 0.1, 0), dir, length * s)
    if (detailOn) limb(out, crown, [at(0), at(0.4), at(0.8)], 0.05, 0.015, 'fir')
    const inBase = i < BASE_STEMS
    for (let k = 0, s = 0.12; s <= 1.001; k++, s += 0.14) {
      const p = at(s)
      const along = norm(add(at(Math.min(1, s + 0.05)), at(Math.max(0, s - 0.05)), -1))
      // Every station draws the same numbers whichever cards it emits.
      const size = lerp(0.8, 1.15, random()), tone = lerp(0.85, 1.05, random())
      const roll0 = (random() - 0.5) * 0.4, roll1 = 0.9 + random() * 0.4, roll2 = -0.9 - random() * 0.4
      const base = inBase && k % 2 === 0
      const scale = base ? 1.3 : 1
      if (base ? baseOn : detailOn) {
        // One spray lying flat; past halfway a second tipped up closes the mat from the side.
        leafCard(out, crown, 'fir', p, along, size * scale, size * scale * 0.5, roll0, 0.15, tone)
        if (s > 0.5 || !base) leafCard(out, crown, 'fir', p, norm(add(along, v3(0, 0.6, 0))), size * scale * 0.8, size * scale * 0.42, roll1, 0.2, tone * 0.9)
      }
      if (detailOn) {
        if (base && s <= 0.5) leafCard(out, crown, 'fir', p, norm(add(along, v3(0, 0.6, 0))), size * 0.8, size * 0.42, roll1, 0.2, tone * 0.9)
        leafCard(out, crown, 'fir', p, norm(add(along, v3(0, 0.4, 0))), size * 0.75, size * 0.4, roll2, 0.2, tone * 0.9)
      }
    }
  }

  // A cap of sprays over the whole cushion: without it the stems radiate from the leader
  // and the middle of the mat is a see-through ring. Alternate sunflower points go to the
  // base (enlarged) and to the detail, so each half covers the whole footprint.
  for (let k = 0; k < CAP; k++) {
    const random = stream(2, k)
    const base = k % 2 === 0
    const r = Math.sqrt((k + 0.5) / CAP), a = k * 2.39996 + random() * 0.4
    const x = crown.center.x + Math.cos(a) * r * crown.radius.x * 0.85
    const z = crown.center.z + Math.sin(a) * r * crown.radius.z * 0.85
    const y = crown.center.y + crown.radius.y * Math.sqrt(Math.max(0, 1 - r * r)) * 0.8 - 0.15
    const dir = norm(v3(Math.cos(a + 1.2) + 0.4, lerp(-0.1, 0.25, random()), Math.sin(a + 1.2)))
    const size = lerp(0.9, 1.3, random()) * (base ? 1.35 : 1)
    const roll = (random() - 0.5) * 0.5, tone = lerp(0.85, 1.05, random())
    if (base ? baseOn : detailOn) leafCard(out, crown, 'fir', v3(x, y, z), dir, size, size * 0.55, roll, 0.15, tone)
  }

  // The flagged leader along the collider's axis, foliage only on its lee side.
  const top = stem.height + 0.25
  const leader = (t: number): Vec => v3(stem.lean * t * (top / stem.height), top * t, 0)
  if (baseOn) limb(out, crown, [leader(0), leader(0.5), leader(1)], 0.07, 0.015, 'fir')
  // Flag: dense sprays on the lee side all the way up the exposed leader. Even flags are
  // the base, enlarged; odd flags and every flag's crossing spray are detail.
  for (let k = 0; k < FLAGS; k++) {
    const random = stream(3, k)
    const base = k % 2 === 0
    const t = lerp(0.32, 0.98, k / (FLAGS - 1))
    const az = (random() - 0.5) * 1.3
    const reach = lerp(0.85, 1.3, random()) * (1.15 - 0.55 * t) * (base ? 1.15 : 1)
    const dir = norm(v3(Math.cos(az), lerp(-0.25, 0.05, random()), Math.sin(az)))
    const roll = (random() - 0.5) * 0.8
    const tone0 = lerp(0.8, 1, random()), tone1 = lerp(0.75, 0.95, random())
    if (base ? baseOn : detailOn) leafCard(out, crown, 'fir', leader(t), dir, reach, reach * 0.6, roll, 0.25, tone0)
    if (detailOn) leafCard(out, crown, 'fir', leader(t), dir, reach * 0.85, reach * 0.5, roll + 1.4, 0.3, tone1)
  }

  // The inner shell keeps the base from reading as separate cards; the detail adds a
  // finer one inside it.
  if (baseOn) shell(out, crown, 'fir', 0.6, 2, 6, stream(4, 0))
  if (detailOn) shell(out, crown, 'fir', 0.5, 2, 7, stream(4, 1))
  clampRadius(out, limit)
  return out.build()
}
