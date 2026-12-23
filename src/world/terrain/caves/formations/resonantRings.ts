/**
 * Pillar 5: Resonant Ancient Monolith Rings & Crystal Chime Arches (#805 Track B).
 *
 * Rare sculptural stone-and-crystal discovery arches tucked inside deep chambers, cathedrals,
 * and branch pockets. Uses `WONDER_MODE_RESONANT` on the shared `cave-finds` shader so the
 * inlaid crystal runes and floating central harmonic prism quietly glimmer from afar and
 * visibly brighten with a gentle standing-wave harmonic shimmer when the player drives within
 * ~18 m (100% GPU shader proximity, zero per-frame JS work, zero physics traps, 100% peaceful).
 */
import { rng } from '../../noise'
import { type CavernPlacement, isBurrow } from '../cavernShape'
import {
  type AlcoveSpot,
  type BiomeWonderPalette,
  WONDER_MODE_RESONANT,
  WONDER_MODE_STONE,
  type WonderBuilder,
  type WonderLod,
  lerpRGB,
  scaleRGB,
  verticesReachClearLane,
} from './types'

export interface ResonantRingSite {
  variant: 'monolith-ring' | 'chime-arch'
  x: number
  y: number
  z: number
  yaw: number
  /** Overall sculptural height (m), strictly clamped below local ceiling clearance. */
  height: number
  /** Overall arch/ring radius (m). */
  radius: number
  seed: number
}

export function planResonantRings(
  c: CavernPlacement,
  alcoves: readonly AlcoveSpot[],
  occupiedSpots?: { x: number; z: number; r: number }[],
): ResonantRingSite[] {
  if (alcoves.length === 0) return []
  const sites: ResonantRingSite[] = []

  // Deep chambers, grand cathedrals, and branched caverns host 1..3 rare sculptural monolith rings.
  const maxRings = isBurrow(c)
    ? (alcoves.length > 0 && (c.seed & 1) === 0 ? 1 : 0)
    : Math.min(3, Math.max(1, (c.archetype === 'grand-cathedral' ? 2 : 1) + Math.floor((c.branches?.length ?? 0) / 2)))
  if (maxRings <= 0) return sites

  // Prefer the deepest alcoves (largest local `s` or side-branch sanctums) as genuine discovery rewards.
  const ranked = [...alcoves]
    .filter(a => a.ceilingClearance >= 3.8 && a.radius >= 1.45)
    .sort((a, b) => (b.branchIndex >= 0 ? 1 : 0) - (a.branchIndex >= 0 ? 1 : 0) || b.s - a.s)

  for (const a of ranked) {
    if (sites.length >= maxRings) break
    if (occupiedSpots?.some(o => Math.hypot(o.x - a.x, o.z - a.z) < o.r + a.radius + 3.0)) continue
    if (sites.some(r => Math.hypot(r.x - a.x, r.z - a.z) < 12)) continue
    const height = Math.min(5.2, Math.max(3.2, a.ceilingClearance - 1.1))
    const radius = Math.min(2.1, Math.max(1.35, a.radius * 0.88))
    sites.push({
      variant: ((c.seed + sites.length) & 1) === 0 ? 'monolith-ring' : 'chime-arch',
      x: a.x,
      y: a.y,
      z: a.z,
      yaw: a.yaw,
      height,
      radius,
      seed: (c.seed ^ (sites.length * 0x3c6ef372) ^ 0x501) >>> 0,
    })
    occupiedSpots?.push({ x: a.x, z: a.z, r: radius + 0.6 })
  }

  return sites
}

function emitMonolithRing(
  bd: WonderBuilder,
  s: ResonantRingSite,
  pal: BiomeWonderPalette,
  lod: WonderLod,
): void {
  const rand = rng(s.seed)
  const phase = rand()
  const cosY = Math.cos(s.yaw), sinY = Math.sin(s.yaw)
  const stoneDark = scaleRGB(pal.resonantStone, 0.82)
  const stoneMid = pal.resonantStone
  const runeCol = pal.resonantCore
  const accentCol = pal.resonantAccent
  const brightTip = lerpRGB(runeCol, { r: 0.98, g: 0.99, b: 1.0 }, 0.42)

  // Local to cavern-local coordinate helper (local +Z faces toward the approaching lane).
  const pt = (lx: number, ly: number, lz: number): [number, number, number] => [
    s.x + lx * cosY + lz * sinY,
    s.y + ly,
    s.z - lx * sinY + lz * cosY,
  ]

  // Stepped circular carved dais plinth flush into the floor.
  bd.addTaperedAxisMesh(
    s.x, s.y - 0.14, s.z, 0, 1, 0,
    [
      { r: s.radius * 1.15, h: 0, col: stoneDark, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.25 },
      { r: s.radius * 1.02, h: 0.24, col: stoneMid, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.4 },
      { r: s.radius * 0.78, h: 0.34, col: lerpRGB(stoneMid, runeCol, 0.18), mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.48 },
    ],
    lod === 0 ? 12 : 8, phase, 0, 0, s.yaw, false, true,
  )

  // Standing sculpted stone portal ring (segments arranged along a 240-degree horseshoe arch).
  const ringR = Math.min(s.radius * 0.88, (s.height - 0.6) * 0.48)
  const ringCenterY = 0.24 + ringR * 1.05
  const segs = lod === 0 ? 11 : lod === 1 ? 8 : 6
  const startA = -Math.PI * 0.18
  const endA = Math.PI * 1.18

  for (let i = 0; i < segs; i++) {
    const t0 = i / segs
    const t1 = (i + 1) / segs
    const a0 = startA + (endA - startA) * t0
    const a1 = startA + (endA - startA) * t1
    const aMid = (a0 + a1) * 0.5
    const x0 = Math.cos(a0) * ringR, y0 = ringCenterY + Math.sin(a0) * ringR
    const x1 = Math.cos(a1) * ringR, y1 = ringCenterY + Math.sin(a1) * ringR
    const p0 = pt(x0, y0, 0)
    const p1 = pt(x1, y1, 0)
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2]
    const segLen = Math.hypot(dx, dy, dz)
    if (segLen < 0.05) continue
    const thick = 0.22 + 0.06 * Math.sin(aMid)

    // Carved monolith arch voussoir stone segment with subtle luminous inner seam fillet
    // so the complete portal ring silhouette reads crisply in dark chambers.
    bd.addTaperedAxisMesh(
      p0[0], p0[1], p0[2], dx, dy, dz,
      [
        { r: thick * 0.96, h: 0, col: lerpRGB(stoneDark, accentCol, 0.22), mode: WONDER_MODE_RESONANT, inner: 0.24, sparkle: 0.45 },
        { r: thick, h: segLen * 0.14, col: stoneMid, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.42 },
        { r: thick * 1.02, h: segLen * 0.5, col: lerpRGB(stoneMid, runeCol, 0.14), mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.48 },
        { r: thick, h: segLen * 0.86, col: stoneMid, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.42 },
        { r: thick * 0.96, h: segLen, col: lerpRGB(stoneDark, accentCol, 0.22), mode: WONDER_MODE_RESONANT, inner: 0.24, sparkle: 0.45 },
      ],
      lod === 0 ? 6 : 5, (phase + i * 0.08) % 1, 0, 0, s.yaw, true, true,
    )

    // Luminous proximity-reactive harmonic crystal rune inlay on the inner face of every second stone.
    if (i % 2 === 1 && lod < 2) {
      const ix = Math.cos(aMid) * (ringR - thick * 0.95)
      const iy = ringCenterY + Math.sin(aMid) * (ringR - thick * 0.95)
      const ip = pt(ix, iy, 0)
      const inx = -Math.cos(aMid) * cosY
      const iny = -Math.sin(aMid)
      const inz = Math.cos(aMid) * sinY
      bd.addCrystalPrism(
        ip[0], ip[1], ip[2],
        inx, iny, inz,
        0.34, 0.08, 4,
        accentCol, brightTip,
        WONDER_MODE_RESONANT, 0.55, 1.0,
        (phase + i * 0.14) % 1, rand() * Math.PI * 2,
      )
    }
  }

  // Hovering central harmonic crystal octahedron suspended inside the stone ring.
  const centerPos = pt(0, ringCenterY, 0)
  bd.addOctaCrystal(
    centerPos[0], centerPos[1], centerPos[2],
    ringR * 0.22, ringR * 0.46, ringR * 0.22,
    lod === 0 ? 6 : 4,
    runeCol, brightTip,
    WONDER_MODE_RESONANT, 0.72, 1.0,
    phase, s.yaw + 0.4,
  )

  // Pair of small orbiting harmonic crystal shards flanking the core on Desktop LOD0.
  if (lod === 0) {
    for (const side of [-1, 1]) {
      const sp = pt(side * ringR * 0.48, ringCenterY + side * 0.18, 0.08 * side)
      bd.addOctaCrystal(
        sp[0], sp[1], sp[2],
        0.09, 0.22, 0.09,
        4, accentCol, brightTip,
        WONDER_MODE_RESONANT, 0.65, 1.0,
        (phase + (side > 0 ? 0.35 : 0.7)) % 1, s.yaw,
      )
    }
  }
}

function emitChimeArch(
  bd: WonderBuilder,
  s: ResonantRingSite,
  pal: BiomeWonderPalette,
  lod: WonderLod,
): void {
  const rand = rng(s.seed)
  const phase = rand()
  const cosY = Math.cos(s.yaw), sinY = Math.sin(s.yaw)
  const stoneDark = scaleRGB(pal.resonantStone, 0.8)
  const stoneMid = pal.resonantStone
  const coreCol = pal.resonantCore
  const accentCol = pal.resonantAccent
  const brightTip = lerpRGB(coreCol, { r: 0.98, g: 0.99, b: 1.0 }, 0.42)

  const pt = (lx: number, ly: number, lz: number): [number, number, number] => [
    s.x + lx * cosY + lz * sinY,
    s.y + ly,
    s.z - lx * sinY + lz * cosY,
  ]

  // Crescent shrine of standing tapered tuning monoliths framing a central suspended crystal chime.
  const pillars = lod === 0 ? 5 : 3
  for (let i = 0; i < pillars; i++) {
    const frac = (i / (pillars - 1)) * 2 - 1
    const arcAng = frac * Math.PI * 0.48
    const px = Math.sin(arcAng) * s.radius * 0.82
    const pz = -Math.cos(arcAng) * s.radius * 0.46
    const pH = s.height * (0.62 + (1 - Math.abs(frac)) * 0.36)
    const baseR = 0.22 + (1 - Math.abs(frac)) * 0.11
    const bp = pt(px, -0.15, pz)
    // Gentle inward cant toward the harmonic core.
    const tiltX = -px * 0.06
    const tiltZ = -pz * 0.06

    bd.addTaperedAxisMesh(
      bp[0], bp[1], bp[2],
      tiltX * cosY + tiltZ * sinY, 1, -tiltX * sinY + tiltZ * cosY,
      [
        { r: baseR * 1.25, h: 0, col: stoneDark, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.28 },
        { r: baseR * 0.94, h: pH * 0.55, col: stoneMid, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.42 },
        { r: baseR * 0.62, h: pH * 0.88, col: lerpRGB(stoneMid, coreCol, 0.25), mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.5 },
        { r: baseR * 0.22, h: pH, col: coreCol, mode: WONDER_MODE_RESONANT, inner: 0.85, sparkle: 0.8 },
      ],
      lod === 0 ? 6 : 5, (phase + i * 0.16) % 1, 0, 0, s.yaw + frac * 0.5, false, true,
    )

    // Glowing resonant crystal cap crown on each monolith pillar.
    const tipP = pt(px + tiltX * pH, pH * 0.86, pz + tiltZ * pH)
    bd.addCrystalPrism(
      tipP[0], tipP[1], tipP[2],
      0, 1, 0,
      0.52 + (1 - Math.abs(frac)) * 0.28, baseR * 0.55, lod === 0 ? 5 : 4,
      accentCol, brightTip,
      WONDER_MODE_RESONANT, 0.6, 1.0,
      (phase + i * 0.19) % 1, rand() * Math.PI * 2,
    )
  }

  // Central levitating harmonic crystal chime suspended above a low resonant stone seal.
  const coreY = Math.min(s.height * 0.54, 2.35)
  const coreP = pt(0, coreY, 0.1)
  bd.addOctaCrystal(
    coreP[0], coreP[1], coreP[2],
    0.26, 0.72, 0.26,
    lod === 0 ? 6 : 4,
    coreCol, brightTip,
    WONDER_MODE_RESONANT, 0.78, 1.0,
    phase, s.yaw,
  )

  // Low glowing floor seal ring under the levitating chime.
  const sealP = pt(0, 0.04, 0.1)
  bd.addTaperedAxisMesh(
    sealP[0], sealP[1] - 0.08, sealP[2], 0, 1, 0,
    [
      { r: s.radius * 0.62, h: 0, col: stoneDark, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.3 },
      { r: s.radius * 0.44, h: 0.12, col: accentCol, mode: WONDER_MODE_RESONANT, inner: 0.55, sparkle: 0.7 },
      { r: 0.04, h: 0.14, col: brightTip, mode: WONDER_MODE_RESONANT, inner: 0.85, sparkle: 0.85 },
    ],
    lod === 0 ? 10 : 6, phase, 0, 0, s.yaw, false, false,
  )
}

export function buildResonantRings(
  bd: WonderBuilder,
  c: CavernPlacement,
  sites: readonly ResonantRingSite[],
  pal: BiomeWonderPalette,
  lod: WonderLod,
): number {
  let built = 0
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i]
    const cp = bd.checkpoint()
    if (s.variant === 'monolith-ring') {
      emitMonolithRing(bd, s, pal, lod)
    } else {
      emitChimeArch(bd, s, pal, lod)
    }
    if (verticesReachClearLane(c, bd.pos, cp.pos)) {
      bd.rollback(cp)
      continue
    }
    built++
  }
  return built
}
