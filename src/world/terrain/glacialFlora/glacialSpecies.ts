/**
 * Live Glacial (Ice) Biome Procedural Vegetation Geometry (#802):
 *  1. Frost-Crowned Bristlecone (`glacial-bristlecone`):
 *     wind-sculpted spirally fluted silver-white deadwood trunks with dense rime-frosted evergreen needle pads.
 *  2. Crystalline Ice-Lotus (`glacial-ice-lotus`):
 *     sculpted translucent sapphire-and-alabaster crystalline lotus rosettes with faceted frost petals,
 *     glowing pale cyan-gold heart filaments, and flanking buds.
 *
 * Emits attributes compatible with both `glacialMaterial.ts` and `coniferImpostor.ts`
 * (`position`, `normal`, `color`, `uv`, `leaf`, plus `fx`).
 */
import * as THREE from 'three/webgpu'
import { rng } from '../noise'
import { glacialSprayUV, glacialSurfaceUV } from './glacialAtlasPaint'

export type GlacialVegLOD = 'hero' | 'mid'
export type GlacialSpeciesKind = 'glacial-bristlecone' | 'glacial-ice-lotus'

interface Vec { x: number; y: number; z: number }
type RGB = readonly [number, number, number]

const v3 = (x: number, y: number, z: number): Vec => ({ x, y, z })
const add = (a: Vec, b: Vec, s = 1): Vec => v3(a.x + b.x * s, a.y + b.y * s, a.z + b.z * s)
const sub = (a: Vec, b: Vec): Vec => v3(a.x - b.x, a.y - b.y, a.z - b.z)
const len = (a: Vec): number => Math.hypot(a.x, a.y, a.z)
const norm = (a: Vec): Vec => {
  const l = len(a) || 1
  return v3(a.x / l, a.y / l, a.z / l)
}
const cross3 = (a: Vec, b: Vec): Vec =>
  v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x)
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))
const scaleV = (v: Vec, s: number): Vec => v3(v.x * s, v.y * s, v.z * s)

const hexLin = (hex: number): RGB => {
  const c = new THREE.Color(hex)
  return [c.r, c.g, c.b]
}
const mixRGB = (a: RGB, b: RGB, t: number): RGB => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
]
const scaleRGB = (a: RGB, s: number): RGB => [a[0] * s, a[1] * s, a[2] * s]

interface FxFlags {
  wax?: number
  glow?: number
  crystal?: number
  rough?: number
}

class GlacialMeshBuilder {
  readonly position: number[] = []
  readonly normal: number[] = []
  readonly color: number[] = []
  readonly uv: number[] = []
  readonly leaf: number[] = []
  readonly fx: number[] = []
  readonly index: number[] = []

  vertex(
    p: Vec,
    n: Vec,
    col: RGB,
    texUV: [number, number],
    leaf: number,
    fx: FxFlags = {},
  ): number {
    const i = this.position.length / 3
    this.position.push(p.x, p.y, p.z)
    this.normal.push(n.x, n.y, n.z)
    this.color.push(col[0], col[1], col[2])
    this.uv.push(texUV[0], texUV[1])
    this.leaf.push(leaf)
    this.fx.push(fx.wax ?? 0, fx.glow ?? 0, fx.crystal ?? 0, fx.rough ?? 0)
    return i
  }

  tri(a: number, b: number, c: number): void {
    this.index.push(a, b, c)
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.index.push(a, b, c, a, c, d)
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('leaf', new THREE.Float32BufferAttribute(this.leaf, 1))
    g.setAttribute('fx', new THREE.Float32BufferAttribute(this.fx, 4))
    g.setIndex(this.index)
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }
}

const GOLDEN_ANGLE = 2.399963229728653

/** Spirally fluted, wind-twisted deadwood and live-ribbon trunk/limb builder for Bristlecones. */
function appendTwistedWood(
  out: GlacialMeshBuilder,
  pts: Vec[],
  radii: number[],
  sides: number,
  twistTurns: number,
  fluteAmt: number,
  colAt: (t: number, ang: number) => RGB,
  capTip = true,
): void {
  let acc = 0
  const cum = [0]
  for (let i = 1; i < pts.length; i++) {
    acc += len(sub(pts[i], pts[i - 1]))
    cum.push(acc)
  }
  const total = Math.max(1e-4, acc)
  let prevU = v3(1, 0, 0)
  const start = out.position.length / 3

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    const t = cum[i] / total
    const baseR = radii[i]
    const tang = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]))
    let u = sub(prevU, scaleV(tang, prevU.x * tang.x + prevU.y * tang.y + prevU.z * tang.z))
    if (len(u) < 1e-4) u = cross3(tang, Math.abs(tang.y) > 0.9 ? v3(1, 0, 0) : v3(0, 1, 0))
    u = norm(u)
    prevU = u
    const w = norm(cross3(tang, u))
    const vCoord = (cum[i] / 2.2) % 1

    for (let j = 0; j <= sides; j++) {
      const s = j / sides
      const ang = s * Math.PI * 2
      const spiral = ang * 3 + t * Math.PI * 2 * twistTurns
      const r = baseR * (1 + fluteAmt * Math.sin(spiral) + fluteAmt * 0.45 * Math.cos(spiral * 2))
      const n = norm(
        v3(
          u.x * Math.cos(ang) + w.x * Math.sin(ang),
          u.y * Math.cos(ang) + w.y * Math.sin(ang),
          u.z * Math.cos(ang) + w.z * Math.sin(ang),
        ),
      )
      out.vertex(
        add(p, n, r),
        n,
        colAt(t, ang),
        glacialSurfaceUV('bristleconeBark', (s + t * twistTurns * 0.2) % 1, vCoord),
        0,
        { wax: 0.22, rough: 0.06 },
      )
    }
  }
  const stride = sides + 1
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let j = 0; j < sides; j++) {
      const a = start + i * stride + j
      out.quad(a, a + stride, a + stride + 1, a + 1)
    }
  }
  if (capTip) {
    const tipP = pts[pts.length - 1]
    const tang = norm(sub(tipP, pts[pts.length - 2]))
    const tipIdx = out.vertex(
      add(tipP, tang, radii[radii.length - 1] * 1.4),
      tang,
      colAt(1, 0),
      glacialSurfaceUV('bristleconeBark', 0.5, 1),
      0,
      { wax: 0.28, rough: 0.04 },
    )
    const lastRing = start + (pts.length - 1) * stride
    for (let j = 0; j < sides; j++) out.tri(lastRing + j, tipIdx, lastRing + j + 1)
  }
}

/**
 * 1. Frost-Crowned Bristlecone (`glacial-bristlecone`):
 * Wind-sculpted 7.8 to 9.2 m ancient pine with spirally fluted silver-white deadwood trunk,
 * exposed bleached snag spires, gnarled flared roots, and snow-bowed frost-dusted needle pads.
 */
export function buildGlacialBristlecone(seed = 1, level: GlacialVegLOD = 'hero'): THREE.BufferGeometry {
  const random = rng(seed * 5297 + 13)
  const out = new GlacialMeshBuilder()
  const hero = level === 'hero'

  const silverBark = hexLin(0xe6eef4)
  const frostShadow = hexLin(0x98aab8)
  const needleTint = hexLin(0xd4ebf4)

  const height = lerp(7.8, 9.2, random())
  const windDirX = 0.88
  const windDirZ = (random() - 0.5) * 0.45

  const trunkPts: Vec[] = []
  const trunkRad: number[] = []
  const tSegs = hero ? 14 : 9
  for (let i = 0; i <= tSegs; i++) {
    const t = i / tSegs
    const y = lerp(-0.4, height, t)
    const sweep = Math.sin(t * Math.PI * 1.25) * 0.72 + Math.pow(t, 1.8) * 1.65
    const crossSway = Math.sin(t * Math.PI * 2.1) * 0.36
    trunkPts.push(v3(windDirX * sweep, y, windDirZ * sweep + crossSway))
    const flare = t < 0.16 ? lerp(1.55, 1.0, t / 0.16) : 1
    trunkRad.push(Math.max(0.035, lerp(0.62, 0.04, Math.pow(t, 0.82)) * flare))
  }
  appendTwistedWood(
    out,
    trunkPts,
    trunkRad,
    hero ? 11 : 7,
    1.15,
    0.16,
    t => mixRGB(frostShadow, silverBark, 0.38 + 0.56 * t),
    true,
  )

  const roots = hero ? 4 : 2
  for (let r = 0; r < roots; r++) {
    const az = (r / roots) * Math.PI * 2 + random() * 0.5
    const rLen = lerp(1.2, 2.0, random())
    const pts = [
      v3(Math.cos(az) * 0.25, 0.55, Math.sin(az) * 0.25),
      v3(Math.cos(az) * rLen * 0.55, 0.12, Math.sin(az) * rLen * 0.55),
      v3(Math.cos(az) * rLen, -0.35, Math.sin(az) * rLen),
    ]
    appendTwistedWood(out, pts, [0.24, 0.15, 0.05], hero ? 6 : 4, 0.4, 0.12, () => mixRGB(frostShadow, silverBark, 0.65), true)
  }

  const snags = hero ? 2 : 1
  for (let s = 0; s < snags; s++) {
    const idx = Math.floor(tSegs * lerp(0.45, 0.72, s / Math.max(1, snags)))
    const root = trunkPts[idx]
    const az = (s === 0 ? -1 : 1) * 1.35 + (random() - 0.5) * 0.5
    const sLen = lerp(2.2, 3.1, random())
    const pts = [
      root,
      add(root, v3(Math.cos(az) * sLen * 0.52, sLen * 0.28, Math.sin(az) * sLen * 0.52)),
      add(root, v3(Math.cos(az) * sLen * 0.82 + 0.35, sLen * 0.65, Math.sin(az) * sLen * 0.75)),
      add(root, v3(Math.cos(az) * sLen * 0.72 + 0.55, sLen * 0.95, Math.sin(az) * sLen * 0.65)),
    ]
    appendTwistedWood(out, pts, [0.22, 0.14, 0.08, 0.025], hero ? 6 : 4, 0.9, 0.14, t => mixRGB(frostShadow, silverBark, 0.6 + 0.4 * t), true)
  }

  const addNeedlePad = (center: Vec, rx: number, ry: number, rz: number) => {
    const padNormal = (p: Vec): Vec =>
      norm(
        v3(
          (p.x - center.x) / (rx * rx),
          (p.y - center.y) / (ry * ry) + 0.32,
          (p.z - center.z) / (rz * rz),
        ),
      )
    const padAO = (p: Vec): number => {
      const dy = clamp01((p.y - (center.y - ry)) / (2 * ry))
      const dr = clamp01(Math.hypot((p.x - center.x) / rx, (p.z - center.z) / rz))
      return lerp(0.44, 1.16, Math.pow(dy * 0.74 + dr * 0.26, 0.85))
    }

    const cards = hero ? 20 : 11
    for (let k = 0; k < cards; k++) {
      const a = k * GOLDEN_ANGLE + random() * 0.5
      const rad = Math.sqrt((k + 0.5) / cards) * 0.92
      const localX = Math.cos(a) * rad * rx
      const localZ = Math.sin(a) * rad * rz
      const localY = (Math.sqrt(Math.max(0, 1 - rad * rad)) - 0.32) * ry
      const p = v3(center.x + localX, center.y + localY, center.z + localZ)
      const dir = norm(v3(Math.cos(a) * 0.88 + windDirX * 0.28, lerp(-0.18, 0.34, random()), Math.sin(a) * 0.88))
      const cLen = lerp(1.15, 1.75, random()) * (hero ? 1 : 1.2)
      const cW = cLen * 0.56
      const roll = (random() - 0.5) * 0.7
      const ref = Math.abs(dir.y) > 0.92 ? v3(1, 0, 0) : v3(0, 1, 0)
      const side0 = norm(cross3(ref, dir))
      const up0 = cross3(dir, side0)
      const side = norm(add(scaleV(side0, Math.cos(roll)), up0, Math.sin(roll)))
      const up = norm(cross3(dir, side))
      const start = out.position.length / 3
      const tone = lerp(0.9, 1.14, random())

      for (let i = 0; i < 3; i++) {
        const t = i / 2
        const bp = add(add(p, dir, (t - 0.3) * cLen), v3(0, -1, 0), 0.16 * cLen * t * t)
        const w = cW * (0.62 + 0.38 * Math.sin(Math.PI * (0.15 + 0.85 * t)))
        for (let j = 0; j < 3; j++) {
          const across = j - 1
          const q = add(add(bp, side, across * w), up, -0.2 * w * Math.abs(across))
          const isTopFrost = clamp01((q.y - center.y) / ry + 0.35)
          const col = mixRGB(needleTint, hexLin(0xf4fbff), isTopFrost * 0.42)
          out.vertex(
            q,
            padNormal(q),
            scaleRGB(col, padAO(q) * tone),
            glacialSprayUV('bristleconeNeedle', t, (across + 1) * 0.5),
            1,
            { wax: 0.35 + isTopFrost * 0.35, rough: -0.05 },
          )
        }
      }
      for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 2; j++) {
          const id = start + i * 3 + j
          out.quad(id, id + 3, id + 4, id + 1)
        }
      }
    }

    // Inner snow-bowed pad volume shell so pads read solid from every angle (leaf = 0.92)
    const shSides = hero ? 7 : 5
    const shRings = 2
    const atEllip = (lat: number, lon: number): Vec =>
      v3(
        center.x + Math.cos(lat) * Math.cos(lon) * rx * 0.72,
        center.y + Math.sin(lat) * ry * 0.72,
        center.z + Math.cos(lat) * Math.sin(lon) * rz * 0.72,
      )
    for (let r = 0; r < shRings; r++) {
      const la0 = lerp(-0.35, 0.65, r / shRings)
      const la1 = lerp(-0.35, 0.65, (r + 1) / shRings)
      for (let s = 0; s < shSides; s++) {
        const lo0 = (s / shSides) * Math.PI * 2
        const lo1 = ((s + 1) / shSides) * Math.PI * 2
        const pts = [atEllip(la0, lo0), atEllip(la0, lo1), atEllip(la1, lo1), atEllip(la1, lo0)]
        const ids = pts.map((q, m) =>
          out.vertex(
            q,
            padNormal(q),
            scaleRGB(needleTint, padAO(q) * 0.82),
            glacialSprayUV('bristleconeNeedle', m === 1 || m === 2 ? 0.75 : 0.25, m >= 2 ? 0.75 : 0.25),
            0.92,
            { wax: 0.32 },
          ),
        )
        out.quad(ids[0], ids[3], ids[2], ids[1])
      }
    }
  }

  const limbs = hero ? 6 : 4
  for (let b = 0; b < limbs; b++) {
    const f = b / (limbs - 1)
    const idx = Math.floor(lerp(tSegs * 0.34, tSegs * 0.86, f))
    const root = trunkPts[idx]
    const az = (b % 2 === 0 ? 1 : -1) * lerp(0.45, 1.55, random()) + (f > 0.7 ? 0.1 : 0)
    const reach = lerp(3.4, 1.9, f) * lerp(0.9, 1.1, random())
    const dx = Math.cos(az) * 0.78 + windDirX * 0.36
    const dz = Math.sin(az) * 0.85
    const bPts: Vec[] = []
    const bRads: number[] = []
    const bSegs = 7
    for (let i = 0; i <= bSegs; i++) {
      const s = i / bSegs
      const rise = -reach * 0.18 * Math.sin(s * Math.PI * 0.88) + reach * 0.22 * Math.pow(s, 2.2)
      const curlZ = Math.sin(s * Math.PI) * 0.24 * (b % 2 === 0 ? 1 : -1)
      bPts.push(v3(root.x + dx * reach * s, root.y + rise, root.z + dz * reach * s + curlZ))
      bRads.push(lerp(lerp(0.24, 0.13, f), 0.04, Math.pow(s, 0.85)))
    }
    appendTwistedWood(
      out,
      bPts,
      bRads,
      hero ? 7 : 5,
      0.55,
      0.1,
      t => mixRGB(frostShadow, silverBark, 0.45 + 0.48 * t),
      false,
    )
    const midAnchor = bPts[Math.floor(bSegs * 0.62)]
    const endAnchor = bPts[bSegs]
    const padR = lerp(2.05, 1.38, f)
    addNeedlePad(add(midAnchor, v3(0, 0.18, 0)), padR * 0.74, padR * 0.42, padR * 0.68)
    addNeedlePad(add(endAnchor, v3(0, 0.2, 0)), padR, padR * 0.56, padR * 0.88)
  }

  const topAnchor = trunkPts[Math.floor(tSegs * 0.88)]
  addNeedlePad(add(topAnchor, v3(0.45, 0.28, 0)), 1.75, 0.92, 1.55)

  return out.build()
}

/**
 * 2. Crystalline Ice-Lotus (`glacial-ice-lotus`):
 * Sculpted 2.5 to 3.4 m translucent sapphire-and-alabaster crystalline lotus rosette
 * with faceted frost petals, glowing pale cyan-gold heart filaments, and flanking bud rosettes.
 */
export function buildCrystallineIceLotus(
  seed = 1,
  level: GlacialVegLOD = 'hero',
  clustered = true,
): THREE.BufferGeometry {
  const random = rng(seed * 7541 + 61)
  const out = new GlacialMeshBuilder()
  const hero = level === 'hero'

  const deepSapphire = hexLin(0x103c8a)
  const glacialAzure = hexLin(0x2876cc)
  const opalineBlue = hexLin(0x6ec6f5)
  const frostAlabaster = hexLin(0xdaf3ff)
  const cyanGoldHeart = hexLin(0x7beeff)
  const goldPearl = hexLin(0xffd662)

  const addLotusHead = (cx: number, cy: number, cz: number, scale: number, tiltX: number, tiltZ: number) => {
    const petals = hero ? (scale > 0.75 ? 42 : 24) : scale > 0.75 ? 24 : 14
    const segs = hero ? 7 : 4

    const baseR = 0.45 * scale
    const bSides = hero ? 10 : 6
    const bStart = out.position.length / 3
    for (let ring = 0; ring < 2; ring++) {
      const y = cy + (ring === 0 ? -0.14 : 0.18) * scale
      const r = baseR * (ring === 0 ? 0.75 : 1.05)
      for (let j = 0; j <= bSides; j++) {
        const a = (j / bSides) * Math.PI * 2
        const n = norm(v3(Math.cos(a), 0.2, Math.sin(a)))
        out.vertex(
          v3(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r),
          n,
          deepSapphire,
          glacialSurfaceUV('frostCrystal', j / bSides, ring),
          0.45,
          { crystal: 0.75, rough: -0.52 },
        )
      }
    }
    for (let j = 0; j < bSides; j++) {
      const a = bStart + j
      out.quad(a, a + bSides + 1, a + bSides + 2, a + 1)
    }

    for (let i = 0; i < petals; i++) {
      const f = i / (petals - 1)
      const az = i * GOLDEN_ANGLE + (random() - 0.5) * 0.1
      const dx = Math.cos(az)
      const dz = Math.sin(az)
      const sx = -dz
      const sz = dx

      const pLen = lerp(1.62, 0.72, Math.pow(f, 0.85)) * scale * lerp(0.94, 1.07, random())
      const maxW = lerp(0.56, 0.26, f) * scale
      const maxThick = lerp(0.11, 0.055, f) * scale
      const pitch0 = lerp(0.24, 1.22, Math.pow(f, 0.85))
      const lotusCurl = lerp(0.32, 0.54, f)
      const rootR = lerp(0.34, 0.08, f) * scale
      const rootY = lerp(0.05, 0.22, f) * scale

      const spine: Vec[] = []
      const tangs: Vec[] = []
      for (let s = 0; s <= segs; s++) {
        const t = s / segs
        const ang = pitch0 + lotusCurl * Math.sin(t * Math.PI * 0.78) - 0.26 * Math.pow(t, 2.4)
        const step = pLen / segs
        const prev = s === 0 ? v3(cx + dx * rootR, cy + rootY, cz + dz * rootR) : spine[s - 1]
        const next =
          s === 0
            ? prev
            : v3(
                prev.x + (dx * Math.cos(ang) + tiltX * 0.18) * step,
                prev.y + Math.sin(ang) * step,
                prev.z + (dz * Math.cos(ang) + tiltZ * 0.18) * step,
              )
        spine.push(next)
        tangs.push(v3(dx * Math.cos(ang), Math.sin(ang), dz * Math.cos(ang)))
      }

      const rings: number[][] = []
      for (let s = 0; s < segs; s++) {
        const t = s / segs
        const p = spine[s]
        const tang = norm(tangs[s])
        const side = v3(sx, 0, sz)
        const up = norm(cross3(side, tang))

        const wProf = Math.sin(Math.pow(t, 0.62) * Math.PI * 0.95) * 0.94 + 0.16 * (1 - t)
        const halfW = maxW * 0.5 * Math.max(0.06, wProf)
        const thick = maxThick * (1 - t * 0.76)
        const ridgeLift = halfW * 0.22

        const tierCol = mixRGB(
          mixRGB(deepSapphire, glacialAzure, clamp01(f * 0.72 + t * 0.55)),
          mixRGB(opalineBlue, frostAlabaster, clamp01(t * 0.92 + f * 0.35)),
          clamp01(Math.pow(t, 1.25) * 0.72 + Math.pow(f, 1.4) * 0.42),
        )
        const frostEdgeCol = mixRGB(opalineBlue, frostAlabaster, 0.58 + 0.42 * t)
        const baseGlow = (1 - t) * (0.06 + 0.26 * Math.pow(f, 1.6))

        const fxFace: FxFlags = {
          crystal: lerp(0.62, 0.92, 0.35 * f + 0.65 * t),
          glow: baseGlow,
          wax: 0.14,
          rough: -0.58,
        }
        const fxEdge: FxFlags = {
          crystal: 0.96,
          glow: baseGlow + 0.08 * t,
          wax: 0.28,
          rough: -0.62,
        }

        const pL = add(add(p, side, -halfW), up, ridgeLift)
        const pM = add(p, up, -ridgeLift * 0.25)
        const pR = add(add(p, side, halfW), up, ridgeLift)
        const pKeel = add(p, up, -thick * 1.25)
        const pBL = add(add(p, side, -halfW * 0.52), up, -thick * 0.72)
        const pBR = add(add(p, side, halfW * 0.52), up, -thick * 0.72)

        rings.push([
          out.vertex(pL, norm(add(up, side, -0.85)), frostEdgeCol, glacialSurfaceUV('frostCrystal', 0.05, t), 0.65, fxEdge),
          out.vertex(pM, up, tierCol, glacialSurfaceUV('frostCrystal', 0.5, t), 0.62, fxFace),
          out.vertex(pR, norm(add(up, side, 0.85)), frostEdgeCol, glacialSurfaceUV('frostCrystal', 0.95, t), 0.65, fxEdge),
          out.vertex(pBR, norm(add(scaleV(up, -1), side, 0.75)), scaleRGB(tierCol, 0.8), glacialSurfaceUV('frostCrystal', 0.78, t), 0.58, fxFace),
          out.vertex(pKeel, scaleV(up, -1), scaleRGB(deepSapphire, 0.88), glacialSurfaceUV('frostCrystal', 0.5, t), 0.55, fxFace),
          out.vertex(pBL, norm(add(scaleV(up, -1), side, -0.75)), scaleRGB(tierCol, 0.8), glacialSurfaceUV('frostCrystal', 0.22, t), 0.58, fxFace),
        ])
      }

      for (let s = 0; s + 1 < rings.length; s++) {
        for (let k = 0; k < 6; k++) {
          const kn = (k + 1) % 6
          out.quad(rings[s][k], rings[s + 1][k], rings[s + 1][kn], rings[s][kn])
        }
      }
      const last = rings[rings.length - 1]
      const tipP = add(spine[segs], norm(tangs[segs]), 0.14 * scale)
      const tipIdx = out.vertex(
        tipP,
        norm(tangs[segs]),
        frostAlabaster,
        glacialSurfaceUV('frostCrystal', 0.5, 1),
        0.72,
        { crystal: 0.98, glow: 0.14, wax: 0.25, rough: -0.62 },
      )
      for (let k = 0; k < 6; k++) out.tri(last[k], tipIdx, last[(k + 1) % 6])
    }

    const filaments = hero ? (scale > 0.75 ? 28 : 14) : 12
    for (let k = 0; k < filaments; k++) {
      const a = k * GOLDEN_ANGLE + random() * 0.25
      const ringFrac = (k + 0.5) / filaments
      const fLen = lerp(0.55, 0.96, 1 - ringFrac * 0.42) * scale
      const outR = lerp(0.08, 0.3, ringFrac) * scale
      const dx = Math.cos(a)
      const dz = Math.sin(a)
      const sx = -dz
      const sz = dx
      const wBase = 0.024 * scale
      const wTip = 0.009 * scale
      const fStart = out.position.length / 3
      const fSegs = 4

      let tipPos = v3(cx, cy + 0.25 * scale, cz)
      for (let s = 0; s <= fSegs; s++) {
        const t = s / fSegs
        const r = outR * (0.45 + 0.95 * Math.sin(t * Math.PI * 0.72))
        const y = cy + 0.24 * scale + fLen * Math.sin(t * Math.PI * 0.55)
        const p = v3(cx + dx * r, y, cz + dz * r)
        tipPos = p
        const w = lerp(wBase, wTip, t)
        const col = mixRGB(cyanGoldHeart, goldPearl, Math.pow(t, 1.15))
        const fxFil: FxFlags = { crystal: 0.75, glow: lerp(0.65, 1.15, t), rough: -0.6 }
        out.vertex(v3(p.x - sx * w, p.y, p.z - sz * w), norm(v3(dx, 0.5, dz)), col, glacialSurfaceUV('frostCrystal', 0.2, t), 0.72, fxFil)
        out.vertex(v3(p.x + sx * w, p.y, p.z + sz * w), norm(v3(dx, 0.5, dz)), col, glacialSurfaceUV('frostCrystal', 0.8, t), 0.72, fxFil)
      }
      for (let s = 0; s < fSegs; s++) {
        const id = fStart + s * 2
        out.quad(id, id + 2, id + 3, id + 1)
      }

      const pr = 0.044 * scale
      const fxPearl: FxFlags = { crystal: 0.85, glow: 1.35, rough: -0.62 }
      const pTop = out.vertex(v3(tipPos.x, tipPos.y + pr * 1.4, tipPos.z), v3(0, 1, 0), goldPearl, glacialSurfaceUV('frostCrystal', 0.5, 0.9), 0.8, fxPearl)
      const pBot = out.vertex(v3(tipPos.x, tipPos.y - pr * 1.1, tipPos.z), v3(0, -1, 0), cyanGoldHeart, glacialSurfaceUV('frostCrystal', 0.5, 0.1), 0.8, fxPearl)
      const pRing: number[] = []
      for (let m = 0; m < 4; m++) {
        const ma = (m / 4) * Math.PI * 2 + a
        pRing.push(
          out.vertex(
            v3(tipPos.x + Math.cos(ma) * pr, tipPos.y, tipPos.z + Math.sin(ma) * pr),
            v3(Math.cos(ma), 0, Math.sin(ma)),
            goldPearl,
            glacialSurfaceUV('frostCrystal', 0.5, 0.5),
            0.8,
            fxPearl,
          ),
        )
      }
      for (let m = 0; m < 4; m++) {
        const mn = (m + 1) % 4
        out.tri(pRing[m], pRing[mn], pTop)
        out.tri(pRing[mn], pRing[m], pBot)
      }
    }
  }

  addLotusHead(0, 0, 0, 1.0, 0, 0)

  if (clustered) {
    const buds = hero ? 2 : 1
    for (let b = 0; b < buds; b++) {
      const a = b * 2.4 + 0.65 + random() * 0.4
      const dist = lerp(1.38, 1.65, random())
      const sc = lerp(0.46, 0.58, random())
      addLotusHead(Math.cos(a) * dist, -0.06, Math.sin(a) * dist, sc, Math.cos(a) * 0.35, Math.sin(a) * 0.35)
    }
  }

  return out.build()
}

export interface GlacialVariantDef {
  readonly kind: GlacialSpeciesKind
  readonly seed: number
}

/** Six deterministic Glacial flora variants: 3 Bristlecones + 3 Crystalline Ice-Lotuses. */
export const GLACIAL_VARIANTS: readonly GlacialVariantDef[] = [
  { kind: 'glacial-bristlecone', seed: 11 },
  { kind: 'glacial-bristlecone', seed: 29 },
  { kind: 'glacial-bristlecone', seed: 47 },
  { kind: 'glacial-ice-lotus', seed: 17 },
  { kind: 'glacial-ice-lotus', seed: 37 },
  { kind: 'glacial-ice-lotus', seed: 61 },
]

export interface BuiltGlacialVariant {
  kind: GlacialSpeciesKind
  hero: THREE.BufferGeometry
  mid: THREE.BufferGeometry
  radius: number
  centerY: number
}

export function buildGlacialVariants(): BuiltGlacialVariant[] {
  return GLACIAL_VARIANTS.map(def => {
    const hero = def.kind === 'glacial-bristlecone'
      ? buildGlacialBristlecone(def.seed, 'hero')
      : buildCrystallineIceLotus(def.seed, 'hero', true)
    const mid = def.kind === 'glacial-bristlecone'
      ? buildGlacialBristlecone(def.seed, 'mid')
      : buildCrystallineIceLotus(def.seed, 'mid', true)
    hero.computeBoundingBox()
    mid.computeBoundingBox()
    const box = hero.boundingBox!.clone().union(mid.boundingBox!)
    const centerY = (box.min.y + box.max.y) / 2
    const radius = Math.hypot(
      Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z),
      (box.max.y - box.min.y) / 2,
    )
    return { kind: def.kind, hero, mid, radius, centerY }
  })
}
