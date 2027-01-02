/**
 * Core elevation and forest-floor undergrowth shapes for the ground cover treadmill (#762):
 * bracken-like ferns, low huckleberry and willow shrubs at grove edges and banks, meadow sward,
 * cushion mats, and needles/twigs/cones under tree stands. Procedural geometry, zero textures.
 *
 * Every shape stays under the cover's height cap (MAX_PLANT_HEIGHT in groundcover.ts), so a
 * shrub here is a knee-high mound, never a bush that reads as a tree. Each has a cheaper far
 * shape drawn past the cover's detail distance, so distant stands keep their mass at a tenth
 * of the triangles.
 */
import * as THREE from 'three/webgpu'
import { Builder } from './flora'

const C = (hex: number) => new THREE.Color(hex)
// Alpine turf doubled in linear light (#1838). Lift the same leaf colours on
// both meshes, leaving the ribs and stems dark and some contrast with the turf.
const meadowLeaf = (hex: number) => C(hex).multiplyScalar(1.85)
/** A repeatable 0..1 sequence for shaping, so geometry is the same on every client. */
const r01 = (i: number, k: number) => (((i * k) % 97) / 97)

/** Fern frond count, leaflet pairs per frond, and their far counterparts. */
export const FERN_SHAPE = { fronds: 7, pairs: 11, farFronds: 7 } as const

/**
 * A fern: arching pinnate fronds from one crown. Each frond rises, arches out and droops at the
 * tip; alternate leaflets taper from the middle toward both ends and fold slightly down.
 */
export function sierraFern(far = false): THREE.BufferGeometry {
  // A short root fade, so the deep forest-emerald crown anchors cleanly into dark woodland soil.
  const b = new Builder(0.035)
  const rachis = C(0x173a11), leaf = meadowLeaf(0x1f4d16), sun = meadowLeaf(0x4b7d2a)
  const fronds = far ? FERN_SHAPE.farFronds : FERN_SHAPE.fronds
  for (let f = 0; f < fronds; f++) {
    const heading = (f / fronds) * Math.PI * 2 + 0.9 * r01(f + 1, 41)
    const dx = Math.cos(heading), dz = Math.sin(heading)
    // Side vector across the frond, level with the ground.
    const sx = -dz, sz = dx
    const reach = 0.54 + 0.18 * r01(f + 2, 53)
    const height = 0.50 + 0.10 * r01(f + 3, 61)
    const on = (t: number) => {
      // Rises steeply from the crown, peaks two thirds out and droops gracefully at the tip.
      const y = height * (2.2 * t - 1.5 * t * t) - 0.03
      return [dx * reach * t, y, dz * reach * t]
    }
    const tipCol = sun
    const middle = on(0.5)
    b.blade(middle[0], middle[2])
    if (far) {
      // A strip with the outer edge above the inner one so the arch
      // stays visible from the side. At 2.49 times the near fern's leaf area
      // and 86 per cent of its brightness, it became a black clump in the meadow (#1007).
      // Keep the area close (0.356 m² against 0.353 near) and the same
      // area-weighted mean luminance.
      const foot = 0.065 + 0.06 * r01(f + 3, 37)
      const edge = (t: number, width: number, lift: number) => {
        const offset = foot * (1 - t)
        const p = on(t)
        p[0] += dx * offset + sx * width
        p[1] += lift
        p[2] += dz * offset + sz * width
        return p
      }
      const a = edge(0, 0, 0), rise = edge(0.32, -0.054, 0.018)
      const inside = edge(0.49, 0.044, -0.069), crest = edge(0.73, -0.026, 0.005)
      const tip = edge(0.985, 0, -0.04 * r01(f + 2, 29))
      const heart = rachis.clone().lerp(leaf, 0.6)
      const outer = leaf.clone().lerp(sun, 0.45)
      b.tri(a, inside, rise, [heart, leaf, outer], [0, 0.49, 0.32], 1)
      b.tri(rise, inside, crest, [outer, leaf, outer], [0.32, 0.49, 0.73], 1)
      b.tri(inside, tip, crest, [leaf, tipCol, outer], [0.49, 1, 0.73], 1)
      continue
    }
    const pairs = FERN_SHAPE.pairs
    for (let i = 0; i < pairs; i++) {
      const t0 = (i + 0.35) / (pairs + 0.6), t1 = (i + 1.35) / (pairs + 0.6)
      const p0 = on(t0), p1 = on(Math.min(1, t1))
      // The rachis: one thin triangle per segment, enough to read between the leaflets.
      const rw = 0.007 * (1 - t0)
      b.tri([p0[0] - sx * rw, p0[1], p0[2] - sz * rw], [p0[0] + sx * rw, p0[1], p0[2] + sz * rw], p1,
        [rachis, rachis, rachis], [t0, t0, t1], 1)
      const span = 0.125 * Math.pow(Math.sin(Math.PI * (0.12 + 0.88 * t0)), 0.8) + 0.014
      // Deep emerald at the rachis and base, natural sunlit fern-green toward each leaflet tip.
      const colour = leaf.clone().lerp(tipCol, 0.14 + 0.5 * t0 + 0.15 * r01(f * 7 + i, 29))
      const lit = leaf.clone().lerp(tipCol, 0.45 + 0.55 * t0)
      for (const side of [-1, 1]) {
        // Alternate leaflets: one side a little further up the rachis than the other.
        const base = side < 0 ? p0 : on((t0 * 0.55 + t1 * 0.45))
        const st = side < 0 ? t0 : (t0 + t1) * 0.5
        const tip = [base[0] + sx * side * span + dx * span * 0.42, base[1] - span * 0.30, base[2] + sz * side * span + dz * span * 0.42]
        const forward = [base[0] + dx * 0.036, base[1] + 0.005, base[2] + dz * 0.036]
        b.tri(base, side < 0 ? tip : forward, side < 0 ? forward : tip,
          side < 0 ? [rachis, lit, colour] : [rachis, colour, lit], side < 0 ? [st, st + 0.1, st + 0.05] : [st, st + 0.05, st + 0.1], 1)
      }
    }
  }
  return b.build()
}

/**
 * A low shrub (huckleberry, mountain heather): woody stems from a dark seat carrying
 * lush clusters of oval woodland leaves, forming a rich knee-high green mound.
 */
export function sierraShrub(far = false, willow = false): THREE.BufferGeometry {
  const b = new Builder(0.06)
  // A dwarf willow has grey-green, narrow leaves on upright stems; woodland shrubs are deep forest green.
  const bark = C(willow ? 0x5c3a28 : 0x382d1e), dark = C(willow ? 0x263e24 : 0x0f240b)
  const leaf = meadowLeaf(willow ? 0x456640 : 0x1e4716), sun = meadowLeaf(willow ? 0x7c9e74 : 0x477428)
  const stems = willow ? 6 : 5
  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * Math.PI * 2 + 0.6 * r01(s + 1, 43)
    const ox = Math.cos(a), oz = Math.sin(a)
    const lean = (willow ? 0.12 : 0.22) + 0.18 * r01(s + 2, 31)
    const h = 0.35 + 0.14 * r01(s + 3, 37)
    const top = [ox * lean, h, oz * lean]
    b.blade(top[0], top[2])
    if (!far) {
      const w = 0.012
      b.tri([-oz * w, -0.03, ox * w], [oz * w, -0.03, -ox * w], top, [bark, bark, bark], [0, 0, 0.6], 0.3)
    }
    // Leaf clusters along the upper half of the stem and round its crown.
    const clusters = far ? 2 : 5
    for (let c = 0; c < clusters; c++) {
      const t = far ? 0.55 + 0.40 * c : 0.36 + 0.16 * c
      const cx = top[0] * t + (r01(s * 5 + c, 23) - 0.5) * 0.15
      const cy = top[1] * t + 0.016 * c
      const cz = top[2] * t + (r01(s * 5 + c, 47) - 0.5) * 0.15
      const leaves = far ? 3 : 5
      for (let l = 0; l < leaves; l++) {
        const la = a + (l / leaves) * Math.PI * 2 + 1.3 * r01(s * 11 + c * 3 + l, 19)
        const lx = Math.cos(la), lz = Math.sin(la)
        const len = far ? 0.165 : 0.068 + 0.034 * r01(s + c + l + 4, 59)
        const wid = len * (willow ? 0.26 : 0.60)
        const tint = leaf.clone().lerp(sun, 0.18 + 0.22 * c + 0.26 * r01(l + c + s, 17))
        const base = [cx, cy, cz]
        const end = [cx + lx * len, cy + 0.025 - (far ? 0.03 : 0.01 * l), cz + lz * len]
        const mid = [cx + lx * len * 0.5, cy + 0.03, cz + lz * len * 0.5]
        const side = [mid[0] - lz * wid, mid[1] - 0.008, mid[2] + lx * wid]
        const other = [mid[0] + lz * wid, mid[1] - 0.008, mid[2] - lx * wid]
        // One small pointed leaf, folded a little along its midrib by alternating the side.
        b.tri(base, l % 2 ? side : other, end, [dark, tint, tint], [0.6, 0.8, 1], 1)
      }
    }
  }
  return b.build()
}

/**
 * Forest floor litter: shed needles in a loose mat, a broken twig and a fir cone, all lying on
 * the ground. Takes almost nothing of the ground's colour, since it is mostly flat.
 */
export function sierraLitter(far = false): THREE.BufferGeometry {
  const b = new Builder(0.004)
  const needles = C(0x7d5f3c), pale = C(0x9c8058), dark = C(0x4a3826), cone = C(0x6a4a2c), coneTip = C(0x8a6a42)
  const lift = 0.012
  // Needle mat: thin slivers lying in many directions.
  const slivers = far ? 3 : 14
  for (let i = 0; i < slivers; i++) {
    const a = r01(i + 1, 37) * Math.PI * 2 + i * 0.9
    const rx = (r01(i + 2, 53) - 0.5) * 0.5, rz = (r01(i + 3, 61) - 0.5) * 0.5
    const len = far ? 0.22 : 0.07 + 0.05 * r01(i + 4, 29)
    const w = far ? 0.05 : 0.008
    const ex = rx + Math.cos(a) * len, ez = rz + Math.sin(a) * len
    const col = i % 3 === 0 ? pale : needles
    b.tri([rx - Math.sin(a) * w, lift, rz + Math.cos(a) * w], [rx + Math.sin(a) * w, lift, rz - Math.cos(a) * w], [ex, lift + 0.004, ez], [col, col, col], [0, 0, 0], 1)
  }
  if (far) return b.build()
  // A broken twig with one side shoot.
  const tw = [[-0.22, lift + 0.006, 0.05], [0.02, lift + 0.014, -0.03], [0.24, lift + 0.008, 0.02]]
  for (let i = 0; i < 2; i++) {
    const p = tw[i], q = tw[i + 1]
    const w = 0.011 - 0.003 * i
    b.tri([p[0], p[1], p[2] - w], [p[0], p[1], p[2] + w], [q[0], q[1], q[2] + w * 0.7], [dark, dark, dark], [0, 0, 0], 0.6)
    b.tri([p[0], p[1], p[2] - w], [q[0], q[1], q[2] + w * 0.7], [q[0], q[1], q[2] - w * 0.7], [dark, dark, dark], [0, 0, 0], 0.6)
  }
  b.tri([0.02, lift + 0.014, -0.03], [0.03, lift + 0.014, -0.012], [0.09, lift + 0.01, -0.13], [dark, dark, dark], [0, 0, 0], 0.6)
  // A fir cone on its side: a short four-sided spindle.
  const c0 = [0.1, 0.03, 0.14], c1 = [0.2, 0.03, 0.17], r = 0.022
  const ring = [[0, r, 0], [0, 0, r], [0, -r * 0.8, 0], [0, 0, -r]]
  for (let k = 0; k < 4; k++) {
    const a = ring[k], n = ring[(k + 1) % 4]
    const m = [(c0[0] + c1[0]) * 0.5, (c0[1] + c1[1]) * 0.5, (c0[2] + c1[2]) * 0.5]
    const pa = [m[0] + a[0], m[1] + a[1], m[2] + a[2]], pn = [m[0] + n[0], m[1] + n[1], m[2] + n[2]]
    b.tri(c0, pa, pn, [cone, coneTip, coneTip], [0, 0, 0], 0.5)
    b.tri(pa, c1, pn, [coneTip, cone, coneTip], [0, 0, 0], 0.5)
  }
  return b.build()
}

/**
 * The first blades of each tuft are its entire distant mesh. Keep their positions, tint,
 * wind weights and root blend identical across a batch change. Negative glow marks extra
 * blades that shrink away in the vertex shader before the detailed mesh is dropped.
 */
const DETAIL_BLADE = [-1, -1, -1] as const
const BLADE_EARTH = 0.18
export const MEADOW_CLUMP = { blades: 22, farBlades: 11 } as const
export function sierraMeadowClump(far = false): THREE.BufferGeometry {
  const b = new Builder(0.03)
  const root = C(0x365624), body = C(0x3c622a), tip = C(0x4f782b), warm = C(0x667832), dark = C(0x33531e)
  const blades = far ? MEADOW_CLUMP.farBlades : MEADOW_CLUMP.blades
  for (let i = 0; i < blades; i++) {
    const detail = i >= MEADOW_CLUMP.farBlades
    const k = detail ? (i - MEADOW_CLUMP.farBlades) * 2 + 1 : i * 2
    const a = 2.39996 * k + 0.35 * r01(k + 1, 37)
    const ox = Math.cos(a), oz = Math.sin(a)
    // Overlapping organic tuft footprint (~0.8 m across) with natural height variation.
    const inner = r01(k + 2, 53)
    const h = 0.28 + 0.24 * inner
    const lean = 0.32 + 0.36 * (1 - inner) + 0.12 * r01(k + 3, 71)
    const seat = 0.05 + 0.34 * Math.sqrt((k + 0.5) / MEADOW_CLUMP.blades)
    const width = (detail ? 0.016 : 0.039) + (detail ? 0.008 : 0.014) * r01(k + 4, 29)
    const wx = -oz * width, wz = ox * width
    const cx = ox * seat, cz = oz * seat
    b.blade(cx, cz)
    // Natural wild-meadow depth: shaded emerald inner blades, rich green mid blades, subtle sunlit olive tips.
    const shaded = r01(k + 6, 61) < 0.36
    const sunTip = !shaded && r01(k + 5, 43) < 0.14
    const top = shaded ? body.clone().lerp(tip, 0.38) : sunTip ? warm : tip
    const mid = shaded ? dark : body
    const m = [cx + ox * h * lean * 0.48, h * 0.64, cz + oz * h * lean * 0.48]
    const t = [cx + ox * h * lean * 1.28, h * (0.94 - 0.22 * (1 - inner)), cz + oz * h * lean * 1.28]
    const a0 = [cx - wx, -0.025, cz - wz], a1 = [cx + wx, -0.025, cz + wz]
    // Keep some soil colour through the blades. At pixel scale a dark blade and its
    // brighter background alternate as the camera moves across the meadow.
    if (!detail) {
      b.tri(a0, a1, t, [root, root, top], [0, 0, 1], 1, undefined, BLADE_EARTH)
      continue
    }
    const m0 = [m[0] - wx * 0.75, m[1], m[2] - wz * 0.75], m1 = [m[0] + wx * 0.75, m[1], m[2] + wz * 0.75]
    b.tri(a0, a1, m1, [root, root, mid], [0, 0, 0.5], 1, DETAIL_BLADE, BLADE_EARTH)
    b.tri(a0, m1, m0, [root, mid, mid], [0, 0.5, 0.5], 1, DETAIL_BLADE, BLADE_EARTH)
    b.tri(m0, m1, t, [mid, mid, top], [0.5, 0.5, 1], 1, DETAIL_BLADE, BLADE_EARTH)
  }
  return b.build()
}

/**
 * A lush arching bank sedge and rush tussock for the damp shoreline and boulder bases (#762):
 * graceful fanning emerald blades arching over wet granite and boulder skirts.
 */
export function sierraRush(far = false): THREE.BufferGeometry {
  const b = new Builder(0.03)
  const root = C(0x0b1d09), body = C(0x1d4815), tip = C(0x4b782b), seed = C(0x3a4420)
  const blades = far ? 6 : 14
  for (let i = 0; i < blades; i++) {
    const k = far ? Math.round((i / blades) * 14) : i
    const a = (k / 14) * Math.PI * 2 + 1.7 * r01(k + 1, 41)
    const ox = Math.cos(a), oz = Math.sin(a)
    const inner = r01(k + 2, 59)
    const h = 0.34 + 0.20 * inner
    // Inner blades stand tall-arching; outer blades sweep out gracefully around boulder skirts.
    const arch = 0.24 + 0.42 * (1 - inner) + 0.10 * r01(k + 3, 31)
    const w = far ? 0.042 : 0.018
    const wx = -oz * w, wz = ox * w
    const seat = 0.04 + 0.20 * (1 - inner)
    const cx = ox * seat, cz = oz * seat
    b.blade(cx, cz)
    const topCol = r01(k + 4, 47) < 0.32 ? body.clone().lerp(tip, 0.50) : tip
    const t = [cx + ox * h * arch * 1.18, h * (0.94 - 0.18 * (1 - inner)), cz + oz * h * arch * 1.18]
    const a0 = [cx - wx, -0.025, cz - wz], a1 = [cx + wx, -0.025, cz + wz]
    if (far) { b.tri(a0, a1, t, [root, root, topCol], [0, 0, 1], 1); continue }
    const m = [cx + ox * h * arch * 0.48, h * 0.62, cz + oz * h * arch * 0.48]
    const m0 = [m[0] - wx * 0.78, m[1], m[2] - wz * 0.78], m1 = [m[0] + wx * 0.78, m[1], m[2] + wz * 0.78]
    b.tri(a0, a1, m1, [root, root, body], [0, 0, 0.45], 1)
    b.tri(a0, m1, m0, [root, body, body], [0, 0.45, 0.45], 1)
    b.tri(m0, m1, t, [body, body, topCol], [0.45, 0.45, 1], 1)
    if (i % 5 === 1) {
      // A small olive-green sedge seed spike on upright inner stems.
      const s0 = [t[0] - ox * 0.02, h * 0.84, t[2] - oz * 0.02]
      b.tri([s0[0] - wx * 1.4, s0[1], s0[2] - wz * 1.4], [s0[0] + wx * 1.4, s0[1], s0[2] + wz * 1.4],
        [s0[0] + ox * 0.012, s0[1] + 0.045, s0[2] + oz * 0.012], [seed, seed, seed], [0.85, 0.85, 0.95], 1)
    }
  }
  return b.build()
}

/**
 * Lush mossy turf sward (#762): an overlapping mat of natural forest-green blades (~0.95 m across)
 * laid across meadows and banks so neighbouring mats knit cleanly without bare dirt strips.
 */
export const SWARD = { blades: 26, farBlades: 14 } as const
export function sierraSward(far = false): THREE.BufferGeometry {
  const b = new Builder(0.025)
  const root = C(0x345421), body = C(0x385e24), tip = C(0x4b7228)
  const blades = far ? SWARD.farBlades : SWARD.blades
  for (let i = 0; i < blades; i++) {
    const detail = i >= SWARD.farBlades
    const k = detail ? (i - SWARD.farBlades) * 2 + 1 : Math.min(i * 2, SWARD.blades - 1)
    // Broad overlapping disc so adjacent 0.4 m and 0.8 m mats carpet hills without showing bare soil.
    const a = 2.39996 * k
    const r = 0.48 * Math.sqrt((k + 0.5) / SWARD.blades)
    const cx = Math.cos(a) * r, cz = Math.sin(a) * r
    b.blade(cx, cz)
    const h = 0.14 + 0.15 * r01(k + 1, 53) * (1 - 0.25 * r / 0.48)
    const lean = 0.32 + 0.40 * r01(k + 2, 31)
    const d = a + 1.1 * (r01(k + 3, 71) - 0.5)
    const ox = Math.cos(d), oz = Math.sin(d)
    const w = detail ? 0.016 : 0.033
    const wx = -oz * w, wz = ox * w
    const top = body.clone().lerp(tip, 0.40 + 0.60 * r01(k + 5, 29))
    b.tri([cx - wx, -0.02, cz - wz], [cx + wx, -0.02, cz + wz], [cx + ox * h * lean, h, cz + oz * h * lean],
      [root, root, top], [0, 0, 1], 1, detail ? DETAIL_BLADE : undefined, BLADE_EARTH)
  }
  return b.build()
}

/**
 * Alpine heath and sedge turf (#762) for the subalpine and tree-limit bands: a low mat about
 * 0.45 m across, 0.15 to 0.2 m tall, of tawny sedge blades with heather sprigs of tiny dark leaves among them, a
 * few carrying small pink-purple bells. Laid edge to edge it hides the ground. One small triangle
 * a blade, leaf or bell; no far form, it is cheap already.
 */
export function sierraHeathMat(): THREE.BufferGeometry {
  const b = new Builder(0.02)
  const root = C(0x1e2414), sedge = C(0x6e6a40), tawny = C(0xa8965e), heath = C(0x2a3a1e), heathLit = C(0x4e5e30), rust = C(0x7a4a2e)
  const bell = C(0xb070b8), bellPale = C(0xd8a8d8)
  for (let i = 0; i < 28; i++) {
    const a = 2.39996 * i, r = 0.4 * Math.sqrt((i + 0.5) / 28)
    const cx = Math.cos(a) * r, cz = Math.sin(a) * r
    b.blade(cx, cz)
    const d = a + 1.3 * (r01(i + 1, 37) - 0.5), ox = Math.cos(d), oz = Math.sin(d)
    // Taller toward the mat's heart, so neighbouring mats knit into one turf from standing height.
    const h = (0.1 + 0.09 * r01(i + 2, 53)) * (1 - 0.35 * r / 0.4), w = 0.0085
    const tip = r01(i + 3, 29) < 0.4 ? tawny : sedge
    b.tri([cx - oz * w, -0.015, cz + ox * w], [cx + oz * w, -0.015, cz - ox * w], [cx + ox * h * 0.45, h, cz + oz * h * 0.45], [root, root, tip], [0, 0, 1], 1)
  }
  // Thatch: last year's sedge blades lying out from the mat a little off the ground, so seen from
  // standing height, looking down, the turf covers the soil instead of showing it between blades.
  const thatch = C(0x7a6a42), thatchPale = C(0x9a8656)
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + 0.7 * r01(i + 7, 43), ox = Math.cos(a), oz = Math.sin(a)
    const r0 = 0.05 + 0.12 * r01(i + 8, 31), len = 0.14 + 0.06 * r01(i + 9, 59), w = 0.016
    const bx = ox * r0, bz = oz * r0
    b.blade(bx, bz)
    b.tri([bx - oz * w, 0.012, bz + ox * w], [bx + oz * w, 0.012, bz - ox * w], [bx + ox * len, 0.03 + 0.02 * r01(i, 23), bz + oz * len],
      [thatch, thatch, i % 3 ? thatch : thatchPale], [0.1, 0.1, 0.4], 1)
  }
  for (let s = 0; s < 8; s++) {
    // A heather sprig: a short dark stem of tiny leaves, sometimes a bell at its tip.
    const a = 2.39996 * (s * 3 + 1), r = 0.36 * Math.sqrt((s + 0.5) / 8)
    const sx = Math.cos(a) * r, sz = Math.sin(a) * r
    b.blade(sx, sz)
    const lean = a + 0.8, lx = Math.cos(lean), lz = Math.sin(lean)
    for (let k = 0; k < 3; k++) {
      const y = 0.03 + 0.035 * k, px = sx + lx * 0.012 * k, pz = sz + lz * 0.012 * k
      const side = k % 2 ? 1 : -1, l = 0.022
      b.tri([px, y, pz], [px - lz * l * side, y + 0.012, pz + lx * l * side], [px + lx * 0.014, y + 0.02, pz + lz * 0.014],
        [heath, k === 2 ? heathLit : heath, r01(s + k, 41) < 0.15 ? rust : heathLit], [0.3, 0.5, 0.6], 1)
    }
    if (s % 3 === 0) {
      const tx = sx + lx * 0.04, tz = sz + lz * 0.04
      b.tri([tx - 0.009, 0.12, tz], [tx + 0.009, 0.12, tz], [tx, 0.137, tz + 0.007], [bell, bell, bellPale], [0.7, 0.7, 0.8], 1)
    }
  }
  return b.build()
}

/**
 * A cushion plant (moss campion, mountain avens) for sheltered tundra (#762): a tight low dome
 * of many tiny leaves, studded with small five-pointed flowers. The far form keeps the dome
 * as a ring of small facets and a few flowers.
 */
export function sierraCushion(far = false): THREE.BufferGeometry {
  const b = new Builder(0.02)
  const deep = C(0x1f3418), leaf = C(0x3e5e26), lit = C(0x6a8a3c), petal = C(0xf0b8d8), white = C(0xfaf6ee), eye = C(0xd8a830)
  const R = 0.2, H = 0.09
  const rings = far ? 2 : 3, per = far ? 6 : 11
  for (let ring = 0; ring < rings; ring++) {
    const r0 = R * (1 - ring / rings), r1 = R * (1 - (ring + 1) / rings)
    const y0 = H * (1 - (r0 / R) ** 2), y1 = H * (1 - (r1 / R) ** 2)
    for (let k = 0; k < per; k++) {
      const a0 = (k + 0.5 * ring) / per * Math.PI * 2, a1 = (k + 1 + 0.5 * ring) / per * Math.PI * 2, am = (a0 + a1) / 2
      // One small leaf facet per cell of the dome, its tip lifted a little off the surface.
      b.tri([Math.cos(a0) * r0, y0 - 0.005, Math.sin(a0) * r0], [Math.cos(a1) * r0, y0 - 0.005, Math.sin(a1) * r0],
        [Math.cos(am) * r1, y1 + 0.012, Math.sin(am) * r1], [ring ? leaf : deep, ring ? leaf : deep, ring === rings - 1 ? lit : leaf], [0.1, 0.1, 0.2], 1)
    }
  }
  const flowers = far ? 3 : 9
  for (let i = 0; i < flowers; i++) {
    const a = i * 2.39996, rr = R * 0.8 * Math.sqrt((i + 0.5) / flowers)
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr, y = H * (1 - (rr / R) ** 2) + 0.012
    const col = i % 3 === 0 ? white : petal, s = far ? 0.03 : 0.018
    for (let p = 0; p < (far ? 2 : 5); p++) {
      const q = a + p * (Math.PI * 2 / 5)
      b.tri([x, y + 0.003, z], [x + Math.cos(q - 0.35) * s, y, z + Math.sin(q - 0.35) * s], [x + Math.cos(q + 0.35) * s, y, z + Math.sin(q + 0.35) * s],
        [eye, col, col], [0.3, 0.3, 0.3], 0.4)
    }
  }
  return b.build()
}
