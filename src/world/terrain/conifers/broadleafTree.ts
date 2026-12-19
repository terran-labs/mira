/**
 * Bank plants for the Alpine lake (issue 762): a multi-stemmed willow shrub and a small
 * alder-like tree, in the conifers' generated style.
 *
 * Both are built from many small leaf clusters: crossed cards carrying the atlas's leafy
 * twig tiles (coniferAtlas.ts), set at the ends and along woody stems, with crown normals
 * and occlusion from an ellipsoidal crown so the plant shades as one soft volume. No leaf
 * is a large flat polygon; the smallest card holds dozens of leaves.
 *
 * Unit frame as everywhere in the tree renderer: foot at the origin, metres at scale 1.
 */
import type { BufferGeometry } from 'three/webgpu'
import { rng } from '../noise'
import { barkUV, sprayUV, type SprayTile } from './coniferAtlas'
import {
  MeshOut, WHITE, add, clamp01, cross, len, lerp, norm, smooth, sub, v3, SHELL_LEAF, type Vec,
} from './coniferTree'

export type BroadleafForm = 'willow' | 'alder'

interface Crown { center: Vec; radius: Vec }

/** Where a point sits in an ellipsoidal crown: 0 at the centre, 1 on the surface. */
const crownDepth = (c: Crown, p: Vec) => Math.hypot((p.x - c.center.x) / c.radius.x, (p.y - c.center.y) / c.radius.y, (p.z - c.center.z) / c.radius.z)

function crownNormal(c: Crown, p: Vec): Vec {
  const n = v3((p.x - c.center.x) / (c.radius.x * c.radius.x), (p.y - c.center.y) / (c.radius.y * c.radius.y) + 0.15,
    (p.z - c.center.z) / (c.radius.z * c.radius.z))
  return len(n) > 1e-6 ? norm(n) : v3(0, 1, 0)
}

const occlusion = (c: Crown, p: Vec) => {
  const d = crownDepth(c, p)
  return lerp(0.38, 1.08, smooth(0.2, 1.0, d) ** 1.1) * lerp(0.82, 1, clamp01((p.y - c.center.y + c.radius.y) / (2 * c.radius.y)))
}

/** One leaf card: a twig tile from `root` along `dir`, `length` long, rolled about its axis. */
function leafCard(out: MeshOut, crown: Crown, tile: SprayTile, root: Vec, dir: Vec, length: number, width: number,
  roll: number, droop: number, tone: number): void {
  const axis = norm(dir)
  const ref = Math.abs(axis.y) > 0.95 ? v3(1, 0, 0) : v3(0, 1, 0)
  const side0 = norm(cross(ref, axis)), up0 = cross(axis, side0)
  const side = norm(add(v3(side0.x * Math.cos(roll), side0.y * Math.cos(roll), side0.z * Math.cos(roll)), up0, Math.sin(roll)))
  const up = norm(cross(axis, side))
  const start = out.position.length / 3
  for (let i = 0; i < 3; i++) {
    const t = i / 2
    const p = add(add(root, axis, t * length), v3(0, -1, 0), droop * length * t * t)
    const w = width * (0.55 + 0.45 * Math.sin(Math.PI * (0.2 + 0.8 * t)))
    for (let j = 0; j < 3; j++) {
      const across = j - 1
      const q = add(add(p, side, across * w), up, -0.2 * w * Math.abs(across))
      out.vertex(q, crownNormal(crown, q), occlusion(crown, q) * tone, WHITE, sprayUV(tile, t, (across + 1) / 2), 1)
    }
  }
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
    const a = start + i * 3 + j
    out.quad(a, a + 3, a + 4, a + 1)
  }
}

/** A woody limb through points, three sided. */
function limb(out: MeshOut, crown: Crown, pts: Vec[], r0: number, r1: number) {
  const n = 3, start = out.position.length / 3
  pts.forEach((p, i) => {
    const s = i / (pts.length - 1)
    const tangent = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]))
    const u = norm(cross(tangent, Math.abs(tangent.y) > 0.9 ? v3(1, 0, 0) : v3(0, 1, 0))), w = cross(u, tangent)
    for (let j = 0; j < n; j++) {
      const a = j / n * Math.PI * 2
      const d = add(v3(u.x * Math.cos(a), u.y * Math.cos(a), u.z * Math.cos(a)), w, Math.sin(a))
      out.vertex(add(p, d, lerp(r0, r1, s)), d, 0.5 + 0.4 * occlusion(crown, p), WHITE, barkUV('alder', j / n, s * 0.5), 0)
    }
  })
  for (let i = 0; i + 1 < pts.length; i++) for (let j = 0; j < n; j++) {
    const a = start + i * n + j, b = start + i * n + (j + 1) % n
    out.quad(a, a + n, b + n, b)
  }
}

/** A closed ellipsoid of dense leaf card faces inside the crown, dissolved where edge on. */
function shell(out: MeshOut, crown: Crown, tile: SprayTile, share: number, rings: number, sides: number, random: () => number) {
  const at = (lat: number, lon: number) => v3(
    crown.center.x + Math.cos(lat) * Math.cos(lon) * crown.radius.x * share,
    crown.center.y + Math.sin(lat) * crown.radius.y * share,
    crown.center.z + Math.cos(lat) * Math.sin(lon) * crown.radius.z * share)
  for (let r = 0; r < rings; r++) for (let k = 0; k < sides; k++) {
    const la0 = -Math.PI / 2 * 0.7 + Math.PI * 0.85 * r / rings, la1 = -Math.PI / 2 * 0.7 + Math.PI * 0.85 * (r + 1) / rings
    const lo0 = k / sides * Math.PI * 2 + r * 0.4, lo1 = (k + 1) / sides * Math.PI * 2 + r * 0.4
    const quad = [at(la0, lo0), at(la0, lo1), at(la1, lo1), at(la1, lo0)]
    const u0 = 0.2 + 0.4 * random(), v0 = 0.3 + 0.1 * random()
    const uvs: [number, number][] = [[u0, v0], [u0, v0 + 0.3], [u0 + 0.3, v0 + 0.3], [u0 + 0.3, v0]]
    const ids = quad.map((p, m) => out.vertex(p, crownNormal(crown, p), occlusion(crown, p) * 0.85, WHITE, sprayUV(tile, uvs[m][0], uvs[m][1]), SHELL_LEAF))
    out.quad(ids[0], ids[3], ids[2], ids[1])
  }
}

/**
 * A bank willow: seven to ten stems fanning up and out from one root, leafy along their
 * upper two thirds, a soft dome about `top` tall and `radius` across.
 */
export function willowShrub(seed: number, top: number, radius: number): BufferGeometry {
  const random = rng(seed * 4099 + 3)
  const out = new MeshOut()
  const crown: Crown = { center: v3(0, top * 0.52, 0), radius: v3(radius * 0.9, top * 0.55, radius * 0.9) }
  const stems = 13 + Math.floor(random() * 4)
  for (let i = 0; i < stems; i++) {
    const az = i / stems * Math.PI * 2 + random() * 0.6
    const lean = lerp(0.2, 0.75, random()) * (i % 3 === 0 ? 0.5 : 1)
    const length = top * lerp(0.85, 1.15, random())
    const root = v3(Math.cos(az) * 0.12, -0.1, Math.sin(az) * 0.12)
    const dir = v3(Math.cos(az) * Math.sin(lean), Math.cos(lean), Math.sin(az) * Math.sin(lean))
    const pts: Vec[] = []
    for (let k = 0; k <= 3; k++) {
      const s = k / 3
      // Stems arch outward as they rise.
      const p = add(add(root, dir, length * s), v3(Math.cos(az), 0, Math.sin(az)), length * 0.18 * s * s)
      p.y = Math.min(top, p.y)
      pts.push(p)
    }
    // The wood stops short of the leaves at the tip, so no bare stick pokes out.
    limb(out, crown, [pts[0], pts[1], add(pts[1], sub(pts[2], pts[1]), 0.9)], 0.022, 0.01)
    // Leaf clusters along the upper stem: crossed pairs, the end one pointing on.
    for (let s = 0.22; s <= 1.001; s += 0.26) {
      const k = Math.min(2, Math.floor(s * 3)), f = s * 3 - k
      const at = add(pts[k], sub(pts[k + 1] ?? pts[k], pts[k]), f)
      const out2 = norm(add(sub(pts[3], pts[0]), v3(Math.cos(az + (random() - 0.5)), 0.2, Math.sin(az + (random() - 0.5))), 0.6))
      const size = lerp(0.6, 0.85, random()) * (0.75 + 0.25 * s)
      const tone = lerp(0.9, 1.12, random())
      const roll = random() * Math.PI
      leafCard(out, crown, 'willow', at, out2, size, size * 0.48, roll, 0.08, tone)
      leafCard(out, crown, 'willow', at, out2, size * 0.9, size * 0.44, roll + Math.PI / 2, 0.12, tone * 0.95)
    }
  }
  shell(out, crown, 'willow', 0.7, 3, 7, random)
  clampRadius(out, radius)
  return out.build()
}

/**
 * A small alder: a trunk to the crown base, a leader and a dozen limbs rising at 40 to 60
 * degrees, each ending in clusters of crossed leaf cards round an ellipsoidal crown.
 */
export function alderTree(seed: number, level: 'hero' | 'mid', stem: { height: number; radius: number; tip: number }, limit: number): BufferGeometry {
  const random = rng(seed * 6151 + 11)
  const hero = level === 'hero'
  const out = new MeshOut()
  const top = 8.2, base = stem.height * 0.5
  const crown: Crown = { center: v3(0, (base + top) / 2 + 0.2, 0), radius: v3(3.2, (top - base) / 2 + 0.4, 3.2) }
  // Trunk, then a leader through the crown.
  const trunkPts = [v3(0, -0.5, 0), v3(0.05, stem.height * 0.5, 0.02), v3(0.1, stem.height, 0.05), v3(0.12, top - 0.6, 0.1)]
  const ringN = hero ? 8 : 6, startT = out.position.length / 3
  trunkPts.forEach((p, i) => {
    const r = i === 3 ? 0.05 : lerp(stem.radius, stem.tip, i / 2)
    for (let j = 0; j <= ringN; j++) {
      const a = j / ringN * Math.PI * 2
      out.vertex(v3(p.x + Math.cos(a) * r, p.y, p.z + Math.sin(a) * r), v3(Math.cos(a), 0, Math.sin(a)), 0.75, WHITE, barkUV('alder', j / ringN, (p.y + 0.5) / 9), 0)
    }
  })
  for (let i = 0; i < 3; i++) for (let j = 0; j < ringN; j++) {
    const a = startT + i * (ringN + 1) + j
    out.quad(a, a + ringN + 1, a + ringN + 2, a + 1)
  }
  const limbs = hero ? 20 : 14
  for (let i = 0; i < limbs; i++) {
    const t = (i + random() * 0.6) / limbs
    const y = lerp(base, top - 1.4, t)
    const az = i * 2.39996 + random() * 0.5
    const rise = lerp(0.6, 1.1, random()) - t * 0.2
    const length = lerp(1.8, 3.0, random()) * (1 - 0.4 * t)
    const from = v3(0.1, y, 0.05)
    const dir = norm(v3(Math.cos(az), rise, Math.sin(az)))
    const end = add(from, dir, length)
    const midP = add(add(from, dir, length * 0.5), v3(0, -0.12 * length, 0))
    if (hero) limb(out, crown, [from, midP, end], 0.07 * (1 - 0.5 * t), 0.015)
    // Clusters at the limb's end and along its outer half: three crossed cards each.
    const clusters = hero ? 4 : 3
    for (let k = 0; k < clusters; k++) {
      const s = lerp(0.35, 1, k / Math.max(1, clusters - 1))
      const at = add(from, dir, length * s)
      const outward = norm(add(dir, v3(Math.cos(az + (random() - 0.5) * 1.4), lerp(-0.1, 0.5, random()), Math.sin(az + (random() - 0.5) * 1.4)), 0.8))
      const size = lerp(0.9, 1.3, random()) * (hero ? 1 : 1.25)
      const tone = lerp(0.88, 1.1, random())
      for (let c = 0; c < (hero ? 3 : 2); c++) {
        leafCard(out, crown, 'alder', add(at, outward, -size * 0.35), outward, size, size * 0.5, c * Math.PI / 3 + random() * 0.5, 0.2, tone)
      }
    }
  }
  shell(out, crown, 'alder', 0.72, hero ? 5 : 4, hero ? 9 : 7, random)
  clampRadius(out, limit)
  return out.build()
}

function clampRadius(out: MeshOut, limit: number) {
  const p = out.position
  for (let i = 0; i < p.length; i += 3) {
    const d = Math.hypot(p[i], p[i + 2])
    if (d > limit) { p[i] *= limit / d; p[i + 2] *= limit / d }
  }
}
