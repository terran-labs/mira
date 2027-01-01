import { BufferGeometry, Color, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardNodeMaterial, Sphere, StreamDrawUsage } from 'three/webgpu'
import { drain } from '../../../core/sliced'
import { rng } from '../noise'
import { Tissue, v } from './tidalShapes'

const { sin, cos, PI } = Math

export const EYEWEAR_KINDS = ['none', 'round-goggles', 'cat-eye', 'star-visor', 'monocle'] as const
export const HEADWEAR_KINDS = ['none', 'mushroom-cap', 'coral-crown', 'leaf-plume', 'shell-beret', 'glow-antennae'] as const
export const ORNAMENT_KINDS = ['none', 'pearl-necklace', 'woven-scarf', 'glow-cuffs', 'lantern-satchel'] as const

export type EyewearKind = typeof EYEWEAR_KINDS[number]
export type HeadwearKind = typeof HEADWEAR_KINDS[number]
export type OrnamentKind = typeof ORNAMENT_KINDS[number]

export type AccessoryPiece =
  | Exclude<EyewearKind, 'none'>
  | Exclude<HeadwearKind, 'none'>
  | Exclude<OrnamentKind, 'none'>

export interface GeckoOutfit {
  readonly decorated: boolean
  readonly eyewear: EyewearKind
  readonly headwear: HeadwearKind
  readonly ornament: OrnamentKind
  readonly primaryColor: number
  readonly accentColor: number
}

const ACCENT_PALETTE = [
  0x2cfaff, // turquoise
  0xff6b8b, // sunset coral
  0xffc145, // amber gold
  0xb584ff, // orchid violet
  0x66ff9e, // seafoam lime
  0xff58c8, // magenta berry
  0x6ee2ff, // opal cyan
  0xff9454, // warm apricot
] as const

/** Canonical structural signature of a gecko's outfit. Two decorated geckos NEVER share one. */
export function outfitSignature(o: Pick<GeckoOutfit, 'eyewear' | 'headwear' | 'ornament'>): string {
  return `${o.eyewear}|${o.headwear}|${o.ornament}`
}

/**
 * Assign deterministic outfits across EVERY gecko in the venue (both hero rigged actors
 * and instanced crowd geckos) enforcing both owner invariants (#1690 Wave 3):
 * 1. A healthy mix (~30%) of geckos are completely UNADORNED (`decorated === false`,
 *    all three accessory slots `'none'`).
 * 2. NO TWO decorated geckos anywhere in the venue EVER share the same
 *    `(eyewear, headwear, ornament)` combination!
 */
export function assignVenueOutfits(totalCount: number, seed = 1690): GeckoOutfit[] {
  const random = rng((seed ^ 0x1690cafe) >>> 0)
  // Build the complete pool of 5 * 6 * 5 - 1 = 149 unique non-empty structural outfits.
  const pool: { eyewear: EyewearKind; headwear: HeadwearKind; ornament: OrnamentKind }[] = []
  for (const eyewear of EYEWEAR_KINDS) {
    for (const headwear of HEADWEAR_KINDS) {
      for (const ornament of ORNAMENT_KINDS) {
        if (eyewear === 'none' && headwear === 'none' && ornament === 'none') continue
        pool.push({ eyewear, headwear, ornament })
      }
    }
  }
  // Prioritize visually rich varied combos first (mix of 1-, 2-, and 3-piece outfits) via Fisher-Yates.
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp
  }
  // Ensure the first 25 slots lead with bold, immediately distinguishable silhouettes for close-ups.
  pool.sort((a, b) => {
    const piecesA = (a.eyewear !== 'none' ? 1 : 0) + (a.headwear !== 'none' ? 1 : 0) + (a.ornament !== 'none' ? 1 : 0)
    const piecesB = (b.eyewear !== 'none' ? 1 : 0) + (b.headwear !== 'none' ? 1 : 0) + (b.ornament !== 'none' ? 1 : 0)
    if (piecesA === piecesB) return 0
    return (piecesA === 2 ? -1 : piecesA === 3 ? 0 : 1) - (piecesB === 2 ? -1 : piecesB === 3 ? 0 : 1)
  })
  // Lightly shuffle within the top 60 so adjacent geckos wear dramatically different pieces.
  const topN = Math.min(pool.length, 64)
  for (let i = topN - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp
  }

  const out: GeckoOutfit[] = []
  let poolCursor = 0
  for (let i = 0; i < totalCount; i++) {
    // Keep ~30% completely unadorned (roughly 3 of every 10 geckos, including 1 DJ + 1 acro + crowd).
    const unadorned = (i % 10 === 2) || (i % 10 === 6) || (i % 10 === 9)
    if (unadorned || poolCursor >= pool.length) {
      out.push({
        decorated: false,
        eyewear: 'none',
        headwear: 'none',
        ornament: 'none',
        primaryColor: 0xffffff,
        accentColor: 0xffffff,
      })
      continue
    }
    const combo = pool[poolCursor++]
    const c1 = ACCENT_PALETTE[(poolCursor * 3 + Math.floor(random() * 2)) % ACCENT_PALETTE.length]
    const c2 = ACCENT_PALETTE[(poolCursor * 5 + 3) % ACCENT_PALETTE.length]
    out.push({
      decorated: true,
      eyewear: combo.eyewear,
      headwear: combo.headwear,
      ornament: combo.ornament,
      primaryColor: c1,
      accentColor: c2,
    })
  }
  return out
}

const INK = 0x18152e
const ICE = 0xf2ffff

/** Build one smooth sculpted procedural geometry per accessory piece in local socket coordinates:
 * - Eyewear & Headwear are authored in skull-local space (nose along +X, crown +Y, sides +-Z).
 * - Ornaments are authored in torso/chest-local space (forward +X, up +Y, sides +-Z).
 * Note: `band = 0` tints with per-instance `raveTint.xyz`, `band = 1` keeps literal colour, `band = 2` shimmers. */
function buildPieceGeometry(piece: AccessoryPiece, near: boolean, mobile: boolean): BufferGeometry {
  const t = new Tissue(near, mobile)
  const ring = (cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, col: number, glow: number, band: number) => {
    const segs = t.sample(10, 6)
    const rows = t.sample(5, 3)
    t.rings(segs, rows + 1, (j, a) => {
      const u = (PI * j) / rows
      const s = j === rows ? 0 : sin(u)
      t.vertex(v(cx + rx * cos(a) * s, cy - ry * cos(u), cz + rz * sin(a) * s), col, glow, band)
    }, true)
  }

  switch (piece) {
    case 'round-goggles':
      t.stem([v(0.18, 0.04, -0.15), v(0.24, 0.05, 0), v(0.18, 0.04, 0.15)], 0.018, INK, INK, 0.12, 1, 0, 1, 1)
      for (const s of [-1, 1]) {
        ring(0.17, 0.035, s * 0.165, 0.042, 0.095, 0.098, 0xc7a356, 0.45, 1)
        ring(0.195, 0.038, s * 0.182, 0.028, 0.072, 0.074, 0xffffff, 1.35, 0)
        ring(0.21, 0.055, s * 0.192, 0.012, 0.024, 0.018, ICE, 2.2, 2)
      }
      break

    case 'cat-eye':
      t.stem([v(0.20, 0.05, -0.16), v(0.25, 0.06, 0), v(0.20, 0.05, 0.16)], 0.02, INK, INK, 0.12, 1, 0, 1, 1)
      for (const s of [-1, 1]) {
        // Swept pointed wing frame + bright tinted lens.
        t.stem([v(0.22, 0.04, s * 0.07), v(0.18, 0.09, s * 0.21), v(0.12, 0.14, s * 0.26)], 0.026, 0xffffff, 0xffffff, 1.2, 0, 0, 1, 0.45)
        ring(0.185, 0.045, s * 0.165, 0.032, 0.078, 0.118, 0x261a5c, 0.85, 1)
        ring(0.205, 0.062, s * 0.18, 0.016, 0.018, 0.088, 0xffffff, 1.9, 0)
      }
      break

    case 'star-visor': {
      // Futuristic wraparound glowing neon band across both eyes.
      const arc: ReturnType<typeof v>[] = []
      for (let i = -4; i <= 4; i++) {
        const a = i * 0.24
        arc.push(v(0.06 + 0.19 * cos(a), 0.052 + 0.012 * cos(a * 2), 0.215 * sin(a)))
      }
      t.stem(arc, 0.046, 0xffffff, 0xffffff, 1.85, 0, 0, 1, 0.92)
      const rim = arc.map(p => p.clone().add(v(0.018, 0.024, 0)))
      t.stem(rim, 0.015, ICE, ICE, 2.4, 2, 0, 1, 0.95)
      break
    }

    case 'monocle':
      // Jaunty single-eye golden monocle on the right eye + delicate curving cheek chain.
      ring(0.18, 0.04, 0.175, 0.034, 0.088, 0.088, 0xffd268, 1.05, 1)
      ring(0.196, 0.042, 0.188, 0.022, 0.065, 0.065, 0xffffff, 1.65, 0)
      t.stem([
        v(0.15, -0.02, 0.20),
        v(0.06, -0.09, 0.21),
        v(-0.04, -0.07, 0.17),
      ], 0.011, 0xffd268, 0xfff0a8, 1.2, 1, 0, 1, 0.9)
      break

    case 'mushroom-cap': {
      // Adorable spotted glowing toadstool hat perched snugly on the gecko's crown.
      const sides = t.sample(14, 8)
      const prof = [
        [0.01, 0.068, 0xf2e4c8, 0.35, 1],
        [0.14, 0.074, 0xffe4b8, 0.55, 1],
        [0.24, 0.105, 0xffffff, 1.15, 0],
        [0.22, 0.172, 0xffffff, 1.35, 0],
        [0.12, 0.220, 0xffffff, 1.55, 0],
        [0.008, 0.236, 0xffffff, 1.75, 0],
      ]
      t.rings(sides, prof.length, (j, a) => {
        const [r, y, col, glow, band] = prof[j]
        const w = r * (1 + 0.07 * sin(5 * a))
        t.vertex(v(0.01 + w * cos(a), y + 0.018 * cos(a), w * sin(a)), col, glow, band)
      })
      for (let k = 0; k < 5; k++) {
        const a = k * ((2 * PI) / 5) + 0.3
        ring(0.01 + 0.15 * cos(a), 0.178, 0.15 * sin(a), 0.036, 0.028, 0.036, ICE, 2.2, 2)
      }
      break
    }

    case 'coral-crown':
      // Branching luminous coastal coral tiara curving snugly around the gecko's brow.
      for (let k = -2; k <= 2; k++) {
        const a = k * 0.44
        const h = 0.21 - 0.03 * Math.abs(k)
        const base = v(0.04 + 0.12 * cos(a), 0.074, 0.13 * sin(a))
        const mid = v(0.06 + 0.15 * cos(a), 0.074 + h * 0.55, 0.16 * sin(a))
        const tip = v(0.05 + 0.18 * cos(a), 0.074 + h, 0.18 * sin(a))
        t.stem([base, mid, tip], 0.026, 0xffffff, 0xffffff, 1.55, 0, 0, 1, 0.42)
        t.pearl(tip, 0.032, ICE, 2.1, 2)
      }
      break

    case 'leaf-plume':
      // Three sweeping glowing jungle-leaf feathers arching gracefully back from the crown.
      for (const s of [-1, 0, 1]) {
        const path = [
          v(0.06, 0.078, s * 0.045),
          v(-0.04, 0.185, s * 0.10),
          v(-0.18, 0.235 - 0.03 * Math.abs(s), s * 0.14),
          v(-0.30, 0.185 - 0.03 * Math.abs(s), s * 0.16),
        ]
        t.stem(path, s === 0 ? 0.042 : 0.032, 0xffffff, 0xffffff, 1.45, 0, 0, 1, 0.22)
      }
      break

    case 'shell-beret': {
      // Jaunty spiral nautilus shell cap tilted playfully to one side.
      const pts: ReturnType<typeof v>[] = []
      for (let i = 0; i <= 10; i++) {
        const u = i / 10
        const a = u * PI * 2.2
        const r = 0.04 + 0.14 * u
        pts.push(v(0.02 + r * cos(a), 0.108 + 0.068 * sin(u * PI), 0.04 + r * sin(a)))
      }
      t.stem(pts, 0.058, 0xffffff, 0xffefc5, 1.25, 0, 0, 1, 0.32)
      break
    }

    case 'glow-antennae':
      // Twin bouncy bioluminescent firefly stalks with glowing pearl lanterns at the tips.
      for (const s of [-1, 1]) {
        const stalk = [
          v(0.08, 0.074, s * 0.07),
          v(0.12, 0.20, s * 0.13),
          v(0.18, 0.29, s * 0.18),
        ]
        t.stem(stalk, 0.016, 0x2d3a46, 0xffffff, 1.15, 0, 0, 1, 0.65)
        t.pearl(stalk[2], 0.052, 0xffffff, 2.5, 0)
      }
      break

    case 'pearl-necklace':
      // Ring of glowing coastal pearls draped smoothly around the neck/collar.
      for (let k = 0; k < 9; k++) {
        const a = (k * 2 * PI) / 9
        const p = v(0.14 + 0.15 * cos(a), 0.04 - 0.04 * cos(a), 0.175 * sin(a))
        t.pearl(p, k % 2 ? 0.036 : 0.044, k % 2 ? ICE : 0xffffff, 1.85, k % 2 ? 2 : 0)
      }
      break

    case 'woven-scarf': {
      // Draped bioluminescent shawl looping around the shoulders with a trailing tail end.
      const collar: ReturnType<typeof v>[] = []
      for (let i = 0; i <= 10; i++) {
        const a = (i / 10) * 2 * PI
        collar.push(v(0.12 + 0.16 * cos(a), 0.045 - 0.03 * cos(a), 0.19 * sin(a)))
      }
      t.stem(collar, 0.044, 0xffffff, 0xffffff, 1.2, 0, 0, 1, 0.96)
      t.stem([v(0.02, 0.03, 0.18), v(-0.14, -0.02, 0.20), v(-0.28, -0.06, 0.17)], 0.042, 0xffffff, ICE, 1.45, 0, 0, 1, 0.55)
      break
    }

    case 'glow-cuffs':
      // Twin vibrant luminous rave cuffs perched over the fore-wrists.
      for (const s of [-1, 1]) {
        ring(0.10, -0.04, s * 0.26, 0.048, 0.056, 0.058, 0xffffff, 2.35, 0)
        ring(0.10, -0.04, s * 0.26, 0.054, 0.022, 0.064, ICE, 2.5, 2)
      }
      break

    case 'lantern-satchel':
      // Cute glowing spore/crystal lantern slung on a shoulder band at the gecko's flank.
      t.stem([
        v(0.10, 0.08, -0.15),
        v(-0.02, 0.11, 0.0),
        v(-0.14, 0.02, 0.19),
      ], 0.02, 0x6b4e38, 0x8f6b4e, 0.35, 1, 0, 1, 0.9)
      t.pearl(v(-0.16, -0.02, 0.21), 0.078, 0xffffff, 2.45, 0)
      break
  }

  return drain(t.geometry())
}

const ALL_PIECES: readonly AccessoryPiece[] = [
  'round-goggles', 'cat-eye', 'star-visor', 'monocle',
  'mushroom-cap', 'coral-crown', 'leaf-plume', 'shell-beret', 'glow-antennae',
  'pearl-necklace', 'woven-scarf', 'glow-cuffs', 'lantern-satchel',
]

export interface AccessoryWardrobe {
  readonly meshes: InstancedMesh[]
  reset(): void
  stamp(piece: AccessoryPiece, matrix: Matrix4, colorHex: number, phase: number): void
  commit(): void
}

/** Create one compact instanced wardrobe sharing `skinMaterial` (zero extra shader pipelines!). */
export function createAccessoryWardrobe(
  near: boolean,
  mobile: boolean,
  skinMaterial: MeshStandardNodeMaterial,
  maxPerPiece = 48,
): AccessoryWardrobe {
  const byPiece = new Map<AccessoryPiece, { mesh: InstancedMesh; tint: InstancedBufferAttribute }>()
  const meshes: InstancedMesh[] = []
  for (const piece of ALL_PIECES) {
    const geom = buildPieceGeometry(piece, near, mobile)
    const tint = new InstancedBufferAttribute(new Float32Array(maxPerPiece * 4), 4)
    tint.setUsage(StreamDrawUsage)
    geom.setAttribute('raveTint', tint)
    const mesh = new InstancedMesh(geom, skinMaterial, maxPerPiece)
    mesh.instanceMatrix.setUsage(StreamDrawUsage)
    mesh.boundingSphere = new Sphere(v(0, 3, 0), 38)
    mesh.name = `Tidal accessory ${piece}`
    mesh.count = 0
    byPiece.set(piece, { mesh, tint })
    meshes.push(mesh)
  }

  const col = new Color()
  return {
    meshes,
    reset() {
      for (const entry of byPiece.values()) entry.mesh.count = 0
    },
    stamp(piece: AccessoryPiece, matrix: Matrix4, colorHex: number, phase: number) {
      const entry = byPiece.get(piece)
      if (!entry || entry.mesh.count >= maxPerPiece) return
      const i = entry.mesh.count++
      col.setHex(colorHex)
      entry.tint.setXYZW(i, col.r, col.g, col.b, phase)
      entry.mesh.setMatrixAt(i, matrix)
    },
    commit() {
      for (const { mesh, tint } of byPiece.values()) {
        mesh.instanceMatrix.clearUpdateRanges()
        tint.clearUpdateRanges()
        if (mesh.count > 0) {
          mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
          mesh.instanceMatrix.needsUpdate = true
          tint.addUpdateRange(0, mesh.count * 4)
          tint.needsUpdate = true
        }
      }
    },
  }
}
