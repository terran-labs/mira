/**
 * Riparian broadleaf trees for the Alpine lake's banks and islets (issue 762, Track 1): the bright
 * deciduous band in front of the dark conifers.
 *
 *   aspen       a slender pale trunk, bare for half its height, under a narrow airy crown of small
 *               round yellow-green leaves.
 *   cottonwood  a stout trunk forking into two or three leaders under a broad, lumpy emerald crown.
 *   willow      a trunk that rises straight through its collider, then leans out over the water
 *               (local +x; the planting turns +x downhill) under a dome hung with long strands.
 *
 * Built like the alders (broadleafTree.ts): trunk rings, limbs, crossed leaf cards on the one conifer
 * material and atlas, crown normals and occlusion from an ellipsoid so each crown shades as one soft
 * volume, and an inner shell that keeps the crown from reading as separate cards. One mesh per tree
 * at every mesh distance (no detail layer): each stays near the fir base's triangle count.
 *
 * Unit frame as everywhere: foot at the origin, metres at scale 1. Every trunk covers the conifer
 * collider it replaces (forest.ts: a 4.2 m stem of radius 0.52 tapering to 0.37), so a tree that
 * becomes a broadleaf on the bank still stops a vehicle where its bark is.
 */
import type { BufferGeometry } from 'three/webgpu'
import { rng } from '../noise'
import { barkUV, type BarkTile, type SprayTile } from './coniferAtlasPaint'
import { MeshOut, WHITE, add, lerp, norm, sub, v3, len, type Vec } from './coniferTree'
import { clampRadius, leafCard, limb, shell, type Crown } from './broadleafTree'

export type RiparianKind = 'aspen' | 'cottonwood' | 'willow'

/** The foot of each trunk, unit frame: where it starts below ground and its first ring above, with their radii. */
const FOOT_Y = -0.5
const TRUNK_FOOT: Record<RiparianKind, { ringY: number; radius: readonly [number, number] }> = {
  aspen: { ringY: 1.0, radius: [0.56, 0.46] },
  cottonwood: { ringY: 1.2, radius: [0.66, 0.56] },
  willow: { ringY: 1.5, radius: [0.62, 0.52] },
}

/**
 * The drawn trunk radius of a bank tree `y` metres up its own frame, over the span a vehicle meets
 * (issue 1011). These trees draw in a conifer's slot; their collider takes this radius, not the
 * conifer's, so a slim aspen stops a hull at its bark and not a hand's width outside it.
 */
export function riparianTrunkRadiusAt(kind: RiparianKind, y: number): number {
  const foot = TRUNK_FOOT[kind]
  const t = Math.min(1, Math.max(0, (y - FOOT_Y) / (foot.ringY - FOOT_Y)))
  return foot.radius[0] + (foot.radius[1] - foot.radius[0]) * t
}

type RGB = readonly [number, number, number]

/** Leaf colour per kind, multiplied into the atlas tile by vertex colour. */
const COTTONWOOD_TINT: RGB = [0.78, 0.98, 0.7]
const WILLOW_TINT: RGB = [1.0, 1.1, 0.82]

/** A trunk through `pts` with radius `radii[i]` at each point. Bark restarts every `period` m up the
 * stem, so the tile is never stretched along a tall trunk (a tile's v cannot wrap inside the atlas). */
function trunk(out: MeshOut, pts: Vec[], radii: number[], bark: BarkTile, sides: number, shade: number, period = 2.5): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1]
    const span = len(sub(b, a))
    const pieces = Math.max(1, Math.ceil(span / period))
    for (let k = 0; k < pieces; k++) {
      const p0 = add(a, sub(b, a), k / pieces), p1 = add(a, sub(b, a), (k + 1) / pieces)
      const r0 = lerp(radii[i], radii[i + 1], k / pieces), r1 = lerp(radii[i], radii[i + 1], (k + 1) / pieces)
      const v1 = span / pieces / period
      const start = out.position.length / 3
      for (const [p, r, v] of [[p0, r0, 0], [p1, r1, v1]] as const) {
        for (let j = 0; j <= sides; j++) {
          const ang = j / sides * Math.PI * 2
          const n = v3(Math.cos(ang), 0, Math.sin(ang))
          out.vertex(v3(p.x + n.x * r, p.y, p.z + n.z * r), n, shade, WHITE, barkUV(bark, j / sides, v), 0)
        }
      }
      for (let j = 0; j < sides; j++) out.quad(start + j, start + sides + 1 + j, start + sides + 2 + j, start + j + 1)
    }
  }
}

/** A point on a lobe's surface at azimuth u and elevation v (radians). */
const onLobe = (l: Crown, u: number, v: number, share = 0.95): Vec =>
  v3(l.center.x + Math.cos(u) * Math.cos(v) * l.radius.x * share, l.center.y + Math.sin(v) * l.radius.y * share, l.center.z + Math.sin(u) * Math.cos(v) * l.radius.z * share)

/** Point at height y along a polyline (clamped). */
function along(pts: Vec[], y: number): Vec {
  for (let i = 0; i + 1 < pts.length; i++) {
    if (y <= pts[i + 1].y || i + 2 === pts.length) {
      const t = Math.max(0, Math.min(1, (y - pts[i].y) / Math.max(1e-6, pts[i + 1].y - pts[i].y)))
      return add(pts[i], sub(pts[i + 1], pts[i]), t)
    }
  }
  return pts[pts.length - 1]
}

export function riparianTree(kind: RiparianKind, seed: number, limit: number): BufferGeometry {
  if (kind === 'aspen') return aspen(seed, limit)
  if (kind === 'cottonwood') return cottonwood(seed, limit)
  return willow(seed, limit)
}

function aspen(seed: number, limit: number): BufferGeometry {
  const random = rng(seed * 7919 + 101)
  const out = new MeshOut()
  const top = 15.5, crownBase = top * 0.3
  const whole: Crown = { center: v3(0, (crownBase + top) / 2, 0), radius: v3(3.0, (top - crownBase) / 2 + 0.4, 3.0) }
  // A slender, slightly sinuous stem: pale and bare to half its height.
  const sway = () => (random() - 0.5) * 0.35
  const stem = [v3(0, FOOT_Y, 0), v3(0, TRUNK_FOOT.aspen.ringY, 0), v3(sway(), 4.5, sway()), v3(sway(), 9, sway()), v3(sway(), 13, sway()), v3(sway() * 0.5, top - 0.3, sway() * 0.5)]
  trunk(out, stem, [...TRUNK_FOOT.aspen.radius, 0.36, 0.25, 0.14, 0.04], 'aspen', 7, 0.95)
  // Small lobes up the upper stem, alternating sides, so the crown is narrow and broken.
  const lobes: Crown[] = []
  const n = 9
  for (let i = 0; i < n; i++) {
    const y = lerp(crownBase + 1.2, top - 1.2, i / (n - 1)) + (random() - 0.5) * 0.6
    const a = i * 2.4 + random(), d = lerp(0.4, 1.1, random()) * (1 - 0.4 * i / n)
    const r = lerp(2.0, 2.7, random()) * (1 - 0.35 * i / n)
    const c = add(along(stem, y), v3(Math.cos(a) * d, 0, Math.sin(a) * d))
    lobes.push({ center: c, radius: v3(r, r * lerp(0.7, 0.9, random()), r) })
  }
  for (const lobe of lobes) {
    const from = along(stem, lobe.center.y - 0.8)
    limb(out, whole, [from, add(from, sub(lobe.center, from), 0.5), lobe.center], 0.07, 0.02, 'aspen')
    for (let i = 0; i < 13; i++) {
      const target = onLobe(lobe, random() * Math.PI * 2, lerp(-0.6, 1.1, random()))
      const outward = norm(sub(target, lobe.center))
      const tone = lerp(0.95, 1.18, random())
      const size = lerp(1.3, 1.8, random())
      // Two crossed clusters at the limb's end: an airy, fluttering crown.
      for (let k = 0; k < 2; k++) {
        leafCard(out, whole, 'aspen', add(target, outward, -size * 0.4), norm(add(outward, v3(random() - 0.5, 0.25, random() - 0.5), 0.6)),
          size, size * 0.55, k * Math.PI / 2 + random() * 0.5, 0.15, tone)
      }
    }
    shell(out, lobe, 'aspen', 0.65, 2, 5, random)
  }
  clampRadius(out, limit)
  return out.build()
}

function cottonwood(seed: number, limit: number): BufferGeometry {
  const random = rng(seed * 5023 + 7)
  const out = new MeshOut()
  const top = 17, fork = 5.6
  const whole: Crown = { center: v3(0, 11.5, 0), radius: v3(4.6, 6.2, 4.6) }
  // A stout trunk to the fork, then two or three leaders spreading into the crown.
  const base = [v3(0, FOOT_Y, 0), v3(0, TRUNK_FOOT.cottonwood.ringY, 0), v3((random() - 0.5) * 0.3, fork, (random() - 0.5) * 0.3)]
  trunk(out, base, [...TRUNK_FOOT.cottonwood.radius, 0.44], 'alder', 8, 0.78)
  const leaders = 2 + Math.floor(random() * 2)
  const lobes: Crown[] = []
  for (let k = 0; k < leaders; k++) {
    const a = k / leaders * Math.PI * 2 + random() * 0.8
    const lean = lerp(0.3, 0.5, random())
    const tipH = top - 1.5 - random() * 2
    const reach = (tipH - fork) * Math.tan(lean)
    const tip = add(base[2], v3(Math.cos(a) * reach, tipH - fork, Math.sin(a) * reach))
    const mid = add(add(base[2], sub(tip, base[2]), 0.45), v3(0, 0.4, 0))
    trunk(out, [base[2], mid, tip], [0.36, 0.24, 0.05], 'alder', 6, 0.78)
    // Two big lobes along each leader.
    for (const t of [0.55, 0.95]) {
      const c = add(base[2], sub(tip, base[2]), t)
      const r = lerp(3.0, 3.9, random())
      lobes.push({ center: add(c, v3(Math.cos(a) * 0.6, -0.3, Math.sin(a) * 0.6)), radius: v3(r, r * lerp(0.7, 0.85, random()), r) })
    }
  }
  for (const lobe of lobes) {
    for (let i = 0; i < 16; i++) {
      const target = onLobe(lobe, random() * Math.PI * 2, lerp(-0.5, 1.1, random()))
      const outward = norm(sub(target, lobe.center))
      const from = add(lobe.center, sub(target, lobe.center), 0.25)
      if (i % 3 === 0) limb(out, whole, [from, add(from, sub(target, from), 0.5), target], 0.06, 0.015, 'alder')
      const tone = lerp(0.88, 1.12, random())
      const size = lerp(1.7, 2.3, random())
      for (let k = 0; k < 2; k++) {
        leafCard(out, whole, 'aspen', add(target, outward, -size * 0.45), norm(add(outward, v3(random() - 0.5, 0.2, random() - 0.5), 0.6)),
          size, size * 0.55, k * Math.PI / 2 + random() * 0.5, 0.2, tone, COTTONWOOD_TINT)
      }
    }
    shell(out, lobe, 'aspen', 0.7, 2, 6, random, COTTONWOOD_TINT)
  }
  clampRadius(out, limit)
  return out.build()
}

function willow(seed: number, limit: number): BufferGeometry {
  const random = rng(seed * 3301 + 59)
  const out = new MeshOut()
  // Straight up through the collider (4.2 m), then out over the water towards +x.
  const lean = lerp(0.55, 0.8, random())
  const stem = [v3(0, FOOT_Y, 0), v3(0, TRUNK_FOOT.willow.ringY, 0), v3(0.12, 3.9, 0), v3(0.12 + 2.0 * Math.sin(lean), 3.9 + 3.2 * Math.cos(lean), (random() - 0.5) * 0.4)]
  const crownC = add(stem[3], v3(0.6, 1.4, 0))
  trunk(out, stem, [...TRUNK_FOOT.willow.radius, 0.42, 0.2], 'alder', 7, 0.8)
  const dome: Crown = { center: crownC, radius: v3(3.8, 2.4, 3.5) }
  // Limbs arch from the top of the stem out over the dome.
  const arms = 6
  for (let k = 0; k < arms; k++) {
    const a = k / arms * Math.PI * 2 + random() * 0.6
    const end = onLobe(dome, a, lerp(0.1, 0.6, random()), 0.9)
    const mid = add(add(stem[3], sub(end, stem[3]), 0.5), v3(0, 0.8, 0))
    limb(out, dome, [stem[2], mid, end], 0.12, 0.03, 'alder')
  }
  // The dome's outer skin of leaf clusters.
  for (let i = 0; i < 50; i++) {
    const target = onLobe(dome, random() * Math.PI * 2, lerp(-0.1, 1.2, random()))
    const outward = norm(sub(target, dome.center))
    const size = lerp(1.5, 2.1, random())
    leafCard(out, dome, 'willow', add(target, outward, -size * 0.4), norm(add(outward, v3(0, -0.3, 0))), size, size * 0.5,
      random() * Math.PI, 0.35, lerp(0.92, 1.12, random()), WILLOW_TINT)
  }
  // Hanging strands: long narrow cards falling from the dome's rim and underside, longer on the
  // water side, most of the way down to the bank.
  const strands = 130
  for (let i = 0; i < strands; i++) {
    const u = random() * Math.PI * 2, v = lerp(-0.35, 0.45, random())
    const root = onLobe(dome, u, v, 0.92)
    const outward = norm(v3(root.x - dome.center.x, 0, root.z - dome.center.z))
    const water = Math.max(0, outward.x)
    const length = lerp(2.4, 3.8, random()) * (1 + 0.35 * water)
    const dir = norm(v3(outward.x * 0.18, -1, outward.z * 0.18))
    leafCard(out, dome, 'willow', root, dir, length, lerp(0.6, 0.9, random()), random() * Math.PI, 0.05, lerp(0.95, 1.15, random()), WILLOW_TINT)
  }
  shell(out, dome, 'willow', 0.7, 2, 6, random, WILLOW_TINT)
  clampRadius(out, limit)
  return out.build()
}
