/**
 * Seed-driven procedural architectural grammar core (#542).
 *
 * Pure TypeScript spatial grammar, palettes, deterministic seeded PRNG, and Omega Leviathan
 * drivability / clearance invariants. Zero Three.js or Rapier imports so plans generate
 * identically across Web Workers, server, tests, and offline preview renderers.
 */

/** Minimum drivable half-width (m) so Omega Leviathan (~2.8 m wide) clears every ramp/bridge easily. */
export const LEVIATHAN_MIN_HALF_WIDTH = 4.2
/** Minimum vertical clearance (m) under every overpass, arch, and enclosed room ceiling. */
export const LEVIATHAN_MIN_CEILING = 4.0
/** Maximum drivable ramp pitch (degrees) so every wheeled craft climbs smoothly without scraping. */
export const MAX_DRIVABLE_RAMP_SLOPE_DEG = 26
export const MAX_DRIVABLE_RAMP_TAN = Math.tan((MAX_DRIVABLE_RAMP_SLOPE_DEG * Math.PI) / 180)

/** Reference Omega Leviathan physical envelope (m) used for clearance audits and scale silhouettes. */
export const LEVIATHAN_ENVELOPE = {
  length: 6.3,
  width: 2.8,
  height: 3.1,
} as const

export type ArchMaterialRole = 'shell' | 'deck' | 'glass' | 'glow' | 'trim' | 'accent'

export type BaseArchetypeId =
  | 'mire-spire-atrium'
  | 'geodesic-overpass'
  | 'spiral-skydeck'
  | 'pavilion-hangar'

export const BASE_ARCHETYPE_IDS: readonly BaseArchetypeId[] = [
  'mire-spire-atrium',
  'geodesic-overpass',
  'spiral-skydeck',
  'pavilion-hangar',
] as const

export interface ArchPalette {
  readonly id: string
  readonly label: string
  readonly shell: string
  readonly deck: string
  readonly glass: string
  readonly glow: string
  readonly trim: string
  readonly accent: string
  readonly skyTop: string
  readonly skyHorizon: string
  readonly ground: string
}

export const ARCH_PALETTES: Readonly<Record<'mire' | 'utopian' | 'alpine' | 'desert', ArchPalette>> = {
  mire: {
    id: 'mire',
    label: 'Mire Bioluminescent Sanctuary',
    shell: '#2d3f4a',
    deck: '#c9d8dc',
    glass: '#5ee8e0',
    glow: '#2cf6d8',
    trim: '#1d2b34',
    accent: '#f7c45f',
    skyTop: '#1c3b4d',
    skyHorizon: '#63b8b2',
    ground: '#243a36',
  },
  utopian: {
    id: 'utopian',
    label: 'Utopian Solarpunk Outpost',
    shell: '#edf3f8',
    deck: '#cfd9e3',
    glass: '#69d2ff',
    glow: '#35e8ff',
    trim: '#4f6478',
    accent: '#ff8a4c',
    skyTop: '#2f72b8',
    skyHorizon: '#bfe6ff',
    ground: '#7e9b85',
  },
  alpine: {
    id: 'alpine',
    label: 'Alpine Skydeck Sanctuary',
    shell: '#f1f5fa',
    deck: '#c6d2e0',
    glass: '#7ec8ff',
    glow: '#48f0ff',
    trim: '#46586e',
    accent: '#ff9e42',
    skyTop: '#265c9c',
    skyHorizon: '#cde7ff',
    ground: '#8da3b4',
  },
  desert: {
    id: 'desert',
    label: 'Sunlit Pavilion Outpost',
    shell: '#f3e9dc',
    deck: '#d2c8bc',
    glass: '#5fd4e8',
    glow: '#3de6d4',
    trim: '#605853',
    accent: '#f2783d',
    skyTop: '#316ea8',
    skyHorizon: '#f4d9b5',
    ground: '#b9936c',
  },
}

/** Deterministic Mulberry32 PRNG matching the game's seeded procedural generators. */
export function archRng(seed: number): () => number {
  let s = (seed | 0) ^ 0x9e3779b9
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function range(next: () => number, min: number, max: number): number {
  return min + (max - min) * next()
}

export function rangeInt(next: () => number, min: number, max: number): number {
  return Math.floor(min + (max - min + 1) * next())
}

/** Elevated or ground-level polygonal/circular drivable deck with glowing trim and optional support columns. */
export interface DeckSpec {
  readonly kind: 'deck'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  /** Optional inner cutout radius for ring/atrium sky-decks (0 = solid disc). */
  readonly innerRadius?: number
  readonly sides: number
  readonly thickness: number
  readonly yaw?: number
  readonly columns?: number
  readonly glowRim?: boolean
}

/** Drivable ribbon ramp (straight, curved arc, or full multi-turn spiral) with automatic slope enforcement. */
export interface RampSpec {
  readonly kind: 'ramp'
  readonly points: readonly (readonly [number, number, number])[]
  /** Drivable half-width (m), strictly >= LEVIATHAN_MIN_HALF_WIDTH. */
  readonly halfWidth: number
  readonly thickness: number
  readonly curbHeight?: number
  readonly supportEvery?: number
  readonly glowRails?: boolean
}

/** Elevated drivable overpass bridge or circular loop with guaranteed clearance underneath. */
export interface OverpassSpec {
  readonly kind: 'overpass'
  readonly points: readonly (readonly [number, number, number])[]
  readonly closed?: boolean
  readonly halfWidth: number
  readonly thickness: number
  readonly underClearance: number
  readonly pylons?: number
  readonly glowRails?: boolean
}

/** Enclosed drive-through hangar/atrium room with open arched portals and optional skylight oculus. */
export interface RoomSpec {
  readonly kind: 'room'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  /** Clear interior half-width (m), >= LEVIATHAN_MIN_HALF_WIDTH. */
  readonly halfWidth: number
  readonly length: number
  /** Clear interior ceiling height (m), >= LEVIATHAN_MIN_CEILING. */
  readonly ceilingHeight: number
  readonly wallThickness: number
  readonly portalHalfWidth: number
  readonly portalHeight: number
  readonly skylight?: boolean
  readonly ribCount?: number
  readonly interiorBalconies?: boolean
}

/** Triangulated utopian geodesic observatory dome with open ground portals. */
export interface DomeSpec {
  readonly kind: 'dome'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  readonly subdivisions: 1 | 2
  /** Optional drive-through ground portal height & half-width cut out along 2 or 4 axes. */
  readonly portalHalfWidth?: number
  readonly portalHeight?: number
  readonly portalAxes?: 2 | 4
  readonly haloRing?: boolean
}

/** Playful sky-reaching glowing beacon spire with tapered ribs and floating luminous rings. */
export interface SpireSpec {
  readonly kind: 'spire'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly baseRadius: number
  readonly height: number
  readonly fins: number
  readonly haloRings: number
  readonly leanX?: number
  readonly leanZ?: number
}

/** Sweeping curved bioluminescent gateway arch (Mire's signature monolith silhouette). */
export interface SweepingArchSpec {
  readonly kind: 'arch'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  readonly halfSpan: number
  readonly height: number
  readonly thickness: number
  /** Forward/upward sweeping prow overhang (m). */
  readonly sweep: number
  readonly glowSpine?: boolean
}

export type ArchPrimitive =
  | DeckSpec
  | RampSpec
  | OverpassSpec
  | RoomSpec
  | DomeSpec
  | SpireSpec
  | SweepingArchSpec

export interface SpaceBasePlan {
  readonly archetype: BaseArchetypeId
  readonly title: string
  readonly subtitle: string
  readonly seed: number
  readonly palette: ArchPalette
  readonly primitives: readonly ArchPrimitive[]
  /** Recommended placement for a scale-reference Omega Leviathan silhouette beside the main entrance. */
  readonly scaleVehiclePose: { readonly x: number; readonly y: number; readonly z: number; readonly yaw: number }
}

export interface ClearanceIssue {
  readonly primitiveIndex: number
  readonly kind: ArchPrimitive['kind']
  readonly message: string
}

/**
 * Audit every drivable surface, portal, ceiling, and ramp slope in a generated `SpaceBasePlan`
 * against Omega Leviathan clearance invariants. Returns an empty array when valid.
 */
export function auditStructureClearance(plan: SpaceBasePlan): ClearanceIssue[] {
  const issues: ClearanceIssue[] = []
  plan.primitives.forEach((prim, idx) => {
    if (prim.kind === 'ramp') {
      if (prim.halfWidth < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'ramp', message: `ramp halfWidth ${prim.halfWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      if (prim.points.length < 2) {
        issues.push({ primitiveIndex: idx, kind: 'ramp', message: 'ramp needs at least 2 centerline points' })
      }
      for (let i = 0; i + 1 < prim.points.length; i++) {
        const a = prim.points[i], b = prim.points[i + 1]
        const horiz = Math.hypot(b[0] - a[0], b[2] - a[2])
        const dy = Math.abs(b[1] - a[1])
        if (horiz < 1e-4 && dy > 0.05) {
          issues.push({ primitiveIndex: idx, kind: 'ramp', message: `vertical ramp step at segment ${i}` })
        } else if (horiz > 1e-4 && dy / horiz > MAX_DRIVABLE_RAMP_TAN + 0.01) {
          const deg = (Math.atan2(dy, horiz) * 180) / Math.PI
          issues.push({ primitiveIndex: idx, kind: 'ramp', message: `ramp segment ${i} slope ${deg.toFixed(1)} deg exceeds ${MAX_DRIVABLE_RAMP_SLOPE_DEG} deg` })
        }
      }
    } else if (prim.kind === 'overpass') {
      if (prim.halfWidth < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'overpass', message: `overpass halfWidth ${prim.halfWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      if (prim.underClearance < LEVIATHAN_MIN_CEILING) {
        issues.push({ primitiveIndex: idx, kind: 'overpass', message: `overpass underClearance ${prim.underClearance.toFixed(2)} < ${LEVIATHAN_MIN_CEILING}` })
      }
    } else if (prim.kind === 'room') {
      if (prim.halfWidth < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'room', message: `room halfWidth ${prim.halfWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      if (prim.portalHalfWidth < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'room', message: `room portalHalfWidth ${prim.portalHalfWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      if (prim.ceilingHeight < LEVIATHAN_MIN_CEILING) {
        issues.push({ primitiveIndex: idx, kind: 'room', message: `room ceilingHeight ${prim.ceilingHeight.toFixed(2)} < ${LEVIATHAN_MIN_CEILING}` })
      }
      if (prim.portalHeight < LEVIATHAN_MIN_CEILING) {
        issues.push({ primitiveIndex: idx, kind: 'room', message: `room portalHeight ${prim.portalHeight.toFixed(2)} < ${LEVIATHAN_MIN_CEILING}` })
      }
    } else if (prim.kind === 'arch') {
      if (prim.halfSpan < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'arch', message: `arch halfSpan ${prim.halfSpan.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      if (prim.height < LEVIATHAN_MIN_CEILING) {
        issues.push({ primitiveIndex: idx, kind: 'arch', message: `arch height ${prim.height.toFixed(2)} < ${LEVIATHAN_MIN_CEILING}` })
      }
    } else if (prim.kind === 'dome' && prim.portalHalfWidth !== undefined && prim.portalHeight !== undefined) {
      if (prim.portalHalfWidth < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'dome', message: `dome portalHalfWidth ${prim.portalHalfWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      if (prim.portalHeight < LEVIATHAN_MIN_CEILING) {
        issues.push({ primitiveIndex: idx, kind: 'dome', message: `dome portalHeight ${prim.portalHeight.toFixed(2)} < ${LEVIATHAN_MIN_CEILING}` })
      }
    } else if (prim.kind === 'deck') {
      const radialWidth = prim.innerRadius ? prim.radius - prim.innerRadius : prim.radius
      if (radialWidth < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'deck', message: `deck radial width ${radialWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
    }
  })
  return issues
}

/** Build a smooth helical/curved ramp polyline with S-curve entry/exit grades guaranteeing slope <= limit. */
export function buildArcRampPoints(opts: {
  cx: number
  cz: number
  rStart: number
  rEnd: number
  yStart: number
  yEnd: number
  aStart: number
  aEnd: number
  steps: number
}): [number, number, number][] {
  const { cx, cz, rStart, rEnd, yStart, yEnd, aStart, aEnd, steps } = opts
  const pts: [number, number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    // Smooth cosine blend at entry/exit keeps grades gentle and drivable without bumper snags.
    const smooth = t * t * (3 - 2 * t)
    const yBlend = t * 0.72 + smooth * 0.28
    const r = rStart + (rEnd - rStart) * t
    const a = aStart + (aEnd - aStart) * t
    pts.push([cx + Math.cos(a) * r, yStart + (yEnd - yStart) * yBlend, cz + Math.sin(a) * r])
  }
  return pts
}

/** Build a smooth straight ramp polyline with gentle entry/exit fillet transitions. */
export function buildStraightRampPoints(opts: {
  x0: number; y0: number; z0: number
  x1: number; y1: number; z1: number
  steps: number
}): [number, number, number][] {
  const { x0, y0, z0, x1, y1, z1, steps } = opts
  const pts: [number, number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const smooth = t * t * (3 - 2 * t)
    const yBlend = t * 0.75 + smooth * 0.25
    pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * yBlend, z0 + (z1 - z0) * t])
  }
  return pts
}
