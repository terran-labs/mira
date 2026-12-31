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

/**
 * The lane (m) a glasshouse leaves to the rail of the deck it stands on: longer than the longest truck (7.0 m). At 5.4 m,
 * a truck that slid along the rail could turn across the lane with its nose on the glass and its tail on the rail, and
 * neither reverse nor steering moved it (#1115). The owner, 25 December 2026, chose narrower glass over the same glass
 * raised on a foot (#1172). The decks keep their size, and the gardens keep every plant. Alpine's two were fitted by hand
 * (arrivalCourt.ts).
 */
export const DOME_LANE = 7.4

export type ArchMaterialRole =
  | 'shell'
  | 'deck'
  | 'glass'
  | 'glow'
  | 'trim'
  | 'accent'
  | 'foliage'
  | 'soil'
  | 'blossom'

export type BaseArchetypeId =
  | 'mire-spire-atrium'
  | 'geodesic-overpass'
  | 'spiral-skydeck'
  | 'pavilion-hangar'

export type DesertSanctuaryId =
  | 'celestial-onion-citadel'
  | 'oasis-colonnade-bridge'
  | 'star-pavilion-biosphere'

/** The featured base of Mars (aresRailhead.ts). Kept out of BASE_ARCHETYPE_IDS so no other planet draws it. */
export type AresBaseId = 'ares-railhead'
/** Kalraith's Shard Crown (#542). Featured only: kept out of `BASE_ARCHETYPE_IDS` so the random picks of existing worlds do not shift. */
export type ShardCrownId = 'shard-crown'

export type SpaceBaseArchetypeId = BaseArchetypeId | DesertSanctuaryId
  | AresBaseId
  | 'tropic-harbour'
  | ShardCrownId

export const BASE_ARCHETYPE_IDS: readonly BaseArchetypeId[] = [
  'mire-spire-atrium',
  'geodesic-overpass',
  'spiral-skydeck',
  'pavilion-hangar',
] as const

export const DESERT_SANCTUARY_IDS: readonly DesertSanctuaryId[] = [
  'celestial-onion-citadel',
  'oasis-colonnade-bridge',
  'star-pavilion-biosphere',
] as const

export const ARES_BASE_IDS: readonly AresBaseId[] = ['ares-railhead'] as const

export interface ArchPalette {
  readonly id: string
  readonly label: string
  readonly shell: string
  readonly deck: string
  readonly glass: string
  readonly glow: string
  readonly trim: string
  readonly accent: string
  readonly foliage: string
  readonly soil: string
  readonly blossom: string
  readonly mist: string
  readonly skyTop: string
  readonly skyHorizon: string
  readonly ground: string
}

export const ARCH_PALETTES: Readonly<Record<'mire' | 'utopian' | 'alpine' | 'desert' | 'volcanic' | 'moon', ArchPalette>> = {
  moon: {
    id: 'moon',
    label: 'Lunar Silver',
    shell: '#eaf2fc',
    deck: '#bacce2',
    glass: '#8fb6ef',
    glow: '#91bcff',
    trim: '#465670',
    accent: '#b8d4f8',
    foliage: '#7493be',
    soil: '#434e62',
    blossom: '#d6e6ff',
    mist: '#a4c7fa',
    skyTop: '#121925',
    skyHorizon: '#415373',
    ground: '#616b79',
  },
  mire: {
    id: 'mire',
    label: 'Mire Bioluminescent Sanctuary',
    shell: '#2d3f4a',
    deck: '#c9d8dc',
    glass: '#5ee8e0',
    glow: '#2cf6d8',
    trim: '#1d2b34',
    accent: '#f7c45f',
    foliage: '#28c98e',
    soil: '#3c3128',
    blossom: '#ff7ee6',
    mist: '#62f8e4',
    skyTop: '#1c3b4d',
    skyHorizon: '#63b8b2',
    ground: '#243a36',
  },
  utopian: {
    id: 'utopian',
    label: 'Utopian Solarpunk Outpost',
    shell: '#edf3f8',
    deck: '#cfd9e3',
    glass: '#72d8ff',
    glow: '#35e8ff',
    trim: '#4f6478',
    accent: '#ff8a4c',
    foliage: '#36bd6e',
    soil: '#5b4432',
    blossom: '#ffd15c',
    mist: '#94ecff',
    skyTop: '#2f72b8',
    skyHorizon: '#bfe6ff',
    ground: '#7e9b85',
  },
  alpine: {
    id: 'alpine',
    label: 'Alpine Skydeck Sanctuary',
    shell: '#f1f5fa',
    deck: '#c6d2e0',
    glass: '#82ceff',
    glow: '#48f0ff',
    trim: '#46586e',
    accent: '#ff9e42',
    foliage: '#2eb87e',
    soil: '#524034',
    blossom: '#ff87b8',
    mist: '#a8e8ff',
    skyTop: '#265c9c',
    skyHorizon: '#cde7ff',
    ground: '#8da3b4',
  },
  desert: {
    id: 'desert',
    label: 'Sunlit Pavilion Outpost',
    shell: '#f3e9dc',
    deck: '#d2c8bc',
    glass: '#62d6e8',
    glow: '#3de6d4',
    trim: '#605853',
    accent: '#f2783d',
    foliage: '#44b86a',
    soil: '#6d4b34',
    blossom: '#ffb84d',
    mist: '#9df0e8',
    skyTop: '#316ea8',
    skyHorizon: '#f4d9b5',
    ground: '#b9936c',
  },
  volcanic: {
    id: 'volcanic',
    label: 'Obsidian Horizon Station',
    shell: '#dce3eb',
    deck: '#aebbc9',
    glass: '#76d4ff',
    glow: '#44f2ff',
    trim: '#3a4654',
    accent: '#ff7a3c',
    foliage: '#34c978',
    soil: '#4a3b34',
    blossom: '#ff9a52',
    mist: '#8ce8ff',
    skyTop: '#1a2233',
    skyHorizon: '#c26b4a',
    ground: '#3a3230',
  },
}

/** Pick an architectural palette harmonised with a Mira biome look index (0..9). */
export function paletteForLook(look: number): ArchPalette {
  switch (Math.round(look)) {
    case 7: return ARCH_PALETTES.moon
    case 8: return ARCH_PALETTES.mire
    case 2:
    case 4: return ARCH_PALETTES.alpine
    case 3: return ARCH_PALETTES.utopian
    case 1:
    case 6:
    case 9: return ARCH_PALETTES.desert
    default: return ARCH_PALETTES.volcanic
  }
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

/** Ground plinth foundation skirt that tapers below local y = 0 so stations never float on slopes. */
export interface PlinthSkirtSpec {
  readonly kind: 'plinth'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly topRadius: number
  readonly bottomRadius: number
  readonly depth: number
  readonly sides: number
  readonly yaw?: number
}

/** Circular XZ exclusion zone where guard railings & raised curbs open cleanly for a ramp or skybridge junction. */
export interface RailGap {
  readonly x: number
  readonly z: number
  readonly radius: number
}

/** Elevated or ground-level polygonal/circular drivable deck with glowing trim, optional columns, and guard rails. */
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
  /** Give it the sloped rim to drive on by, however high it stands in its base. Without this only a floor at the base's own level has one. */
  readonly apron?: boolean
  readonly glowRim?: boolean
  /** Add futuristic stanchion + glowing top rail along exposed elevated deck perimeters. */
  readonly guardRails?: boolean
  readonly railHeight?: number
  /** Angles (radians) along the deck perimeter left open where ramps/skybridges connect. */
  readonly railOpenings?: readonly { readonly angle: number; readonly halfArc: number }[]
  /** XZ circular zones where outer guardrails open cleanly for connecting ramps/skybridges. */
  readonly railGaps?: readonly RailGap[]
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
  /** Explicit entry on uneven terrain, where the toe may sit above the base origin. */
  readonly groundEntry?: boolean
  /**
   * Its foot stands on the ground, so its sides go down into it there however high that is in its base. False: it starts
   * on a floor, so it is never led on down to the ground, however low that floor lies.
   */
  readonly terrainFooting?: boolean
  /** This approach already follows the sampled terrain and needs no extra apron or grading. */
  readonly terrainSeated?: boolean
  readonly glowRails?: boolean
  /** Sleek futuristic stanchion + handrail guard rails along both ramp sides. */
  readonly guardRails?: boolean
  readonly railHeight?: number
  /** Keep the final lip open (e.g. jump kickers) instead of closing off with rails. */
  readonly openTip?: boolean
  /** XZ circular zones where side guardrails/curbs open cleanly for side decks or junctions. */
  readonly railGaps?: readonly RailGap[]
  /** Override automatic inward curve banking (false disables, number sets max bank angle in radians). */
  readonly bank?: boolean | number
  /** Override automatic organic junction flaring (false disables, number scales flare reach). */
  readonly flare?: boolean | number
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
  readonly guardRails?: boolean
  readonly railHeight?: number
  /** XZ circular zones where overpass guardrails/curbs open cleanly for ramps and skybridges. */
  readonly railGaps?: readonly RailGap[]
  /** Override automatic inward curve banking (false disables, number sets max bank angle in radians). */
  readonly bank?: boolean | number
  /** Override automatic organic junction flaring (false disables, number scales flare reach). */
  readonly flare?: boolean | number
}

/** Elevated railed skybridge connecting a main hub structure to a satellite dome, pad, or deck. */
export interface SkybridgeSpec {
  readonly kind: 'skybridge'
  readonly from: readonly [number, number, number]
  readonly to: readonly [number, number, number]
  /** Drivable half-width (m), strictly >= LEVIATHAN_MIN_HALF_WIDTH. */
  readonly halfWidth: number
  readonly thickness: number
  readonly pylons?: number
  readonly guardRails?: boolean
  readonly railHeight?: number
  readonly glowRails?: boolean
  /** XZ circular zones where the bridge's rails open for a route that joins it (routeJoins.ts). */
  readonly railGaps?: readonly RailGap[]
  /** Override automatic organic junction flaring (false disables, number scales flare reach). */
  readonly flare?: boolean | number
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
  /** XZ circular zones where rooftop side guardrails open cleanly for ramps and flanking skybridges. */
  readonly railGaps?: readonly RailGap[]
}

/** Living greenhouse ecosystem housed inside a sealed Buckminster Fuller geodesic showcase dome. */
export interface BiosphereSpec {
  readonly seed: number
  /** Number of tiered circular garden terrace levels inside the dome. */
  readonly terraces: number
  /** Number of lush arching procedural fern clusters. */
  readonly ferns: number
  /** Number of sculptural Fibonacci agave / succulent rosettes. */
  readonly succulents: number
  /** Number of glowing alien botanical blossom / spore clusters. */
  readonly blossoms: number
  /** Number of animated fluttering glowing butterflies orbiting inside the sunlit dome. */
  readonly butterflies: number
  /** Optional custom swirling interior atmosphere mist colour hex. */
  readonly mistColor?: string
}

/** Triangulated Buckminster Fuller icosahedral geodesic dome (open drive-through OR sealed living Biosphere). */
export interface DomeSpec {
  readonly kind: 'dome'
  readonly x: number
  readonly y: number
  readonly z: number
  /** Turn about its own middle (radians), as a player may turn it. */
  readonly yaw?: number
  readonly radius: number
  /** Geodesic icosahedral frequency (1, 2, or 3). Higher gives finer Buckminster triangles. */
  readonly subdivisions: 1 | 2 | 3
  /** Optional drive-through ground portal height & half-width cut out along 2 or 4 axes (omitted for sealed Biosphere domes). */
  readonly portalHalfWidth?: number
  readonly portalHeight?: number
  readonly portalAxes?: 2 | 4
  readonly haloRing?: boolean
  /** When present, turns the dome into a sealed showcase Biosphere Greenhouse with interior flora, mist & butterflies. */
  readonly biosphere?: BiosphereSpec
  /**
   * A vehicle can be inside it (the seabed dome, entered from below, #542): its glass collides from
   * both sides. Otherwise the glass is one-sided outward, which suits a sealed dome: whatever is
   * outside is held out, and anything that somehow got in is pushed out rather than trapped.
   */
  readonly enterable?: boolean
}

/** Playful sky-reaching glowing beacon spire with tapered ribs and floating luminous rings. */
export interface SpireSpec {
  readonly kind: 'spire'
  readonly x: number
  readonly y: number
  readonly z: number
  /** Turn about its own middle (radians), as a player may turn it. */
  readonly yaw?: number
  readonly baseRadius: number
  readonly height: number
  readonly fins: number
  readonly haloRings: number
  /** Scale of the orbital sculpture carried by a lunar mast, in metres. */
  readonly orreryRadius?: number
  readonly leanX?: number
  readonly leanZ?: number
  /** It stands on the ground, so it goes down into it however high it stands in its base. */
  readonly terrainFooting?: boolean
}

/**
 * Leaning monolith blade of black volcanic glass with a lit seam up its inner ridge (#542).
 * It collides, stands on the terrain, and is placed clear of every route.
 */
export interface ShardSpec {
  readonly kind: 'shard'
  readonly x: number
  readonly y: number
  readonly z: number
  /** Bearing (radians) of the broad face's outward normal; the lit ridge faces the other way. */
  readonly yaw: number
  /** Breadth across the broad face at the ground (m). */
  readonly width: number
  /** Depth through the blade at the ground (m). */
  readonly depth: number
  readonly height: number
  /** Horizontal offset of the tip from the foot (m). */
  readonly leanX: number
  readonly leanZ: number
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
  /** Seat freestanding terrain gateways even when the local terrain is high above the base. */
  readonly terrainFooting?: boolean
  /** Segments along the arc at the nearest level of detail only, for an arch a player drives under (default 24). */
  readonly arcSegments?: number
}

/** Ribbed / faceted Arabian Nights bulbous onion dome with fenestrated drum & lotus finial (#546). */
export interface OnionDomeSpec {
  readonly kind: 'onion-dome'
  readonly x: number
  readonly y: number
  readonly z: number
  /** Optional rotation around +Y (radians) so drive-through portals align with rotated bases. */
  readonly yaw?: number
  /** Base drum radius (m); the bulbous belly swells cleanly beyond this before sweeping to a pointed apex. */
  readonly radius: number
  /** Height of the bulbous onion dome above its drum (m). */
  readonly domeHeight: number
  /** Height of the cylindrical/octagonal drum supporting the dome (m). */
  readonly drumHeight: number
  /** Number of sculpted vertical ceramic/gold ribs around the dome circumference. */
  readonly ribs: number
  /** Bulbous belly swell factor relative to base radius (e.g. 1.14..1.24). */
  readonly swell?: number
  /** Height of the slender golden/luminous alam finial spire crowning the lotus apex (m). */
  readonly finialHeight?: number
  /** Material role of the dome body panels (`'shell'` alabaster, `'trim'` turquoise/lapis, or `'accent'` gold). */
  readonly domeRole?: 'shell' | 'trim' | 'accent'
  /** Material role of the raised vertical ribs. */
  readonly ribRole?: 'accent' | 'trim' | 'glow'
  /** Optional ground-level pointed ogee drive-through portals (must satisfy Omega Leviathan clearance). */
  readonly portalHalfWidth?: number
  readonly portalHeight?: number
  readonly portalAxes?: 2 | 4
  readonly glowClerestory?: boolean
}

/** Monumental pointed ogee / horseshoe drive-through arch with pishtaq frame, girih spandrels & lantern (#546). */
export interface OgeeArchSpec {
  readonly kind: 'ogee-arch'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  /** Clear interior half-span (m), >= LEVIATHAN_MIN_HALF_WIDTH. */
  readonly halfSpan: number
  /** Clear pointed crown height (m), >= LEVIATHAN_MIN_CEILING. */
  readonly height: number
  readonly depth: number
  readonly frameWidth: number
  /** Include monumental rectangular pishtaq frame with inlaid girih star rosettes. */
  readonly pishtaq?: boolean
  /** Hang a glowing twilight geometric lantern inside the pointed crown. */
  readonly lantern?: boolean
  /** Optional slight horseshoe pinch near the springline. */
  readonly horseshoe?: boolean
  /** It stands on the ground, so its piers go down into it however high it stands in its base. */
  readonly terrainFooting?: boolean
}

/** Tall, slender fluted Arabian Nights minaret sky-spire with cantilevered lantern balconies & onion cupola (#546). */
export interface MinaretSpireSpec {
  readonly kind: 'minaret'
  readonly x: number
  readonly y: number
  readonly z: number
  /** Turn about its own middle (radians), as a player may turn it. */
  readonly yaw?: number
  readonly baseRadius: number
  readonly height: number
  readonly flutes: number
  readonly balconies: number
  readonly haloRings: number
  readonly finialHeight?: number
  /** It stands on the ground, so it goes down into it however high it stands in its base. */
  readonly terrainFooting?: boolean
}

/** Procedural 8-fold or 12-fold Islamic girih geometric star filigree rosette (zero bitmaps, #546). */
export interface GirihRosetteSpec {
  readonly kind: 'girih-rosette'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  readonly points: 8 | 12
  /** Orientation: `'horizontal'` for courtyard inlay / skylight, `'vertical'` for wall / portal relief. */
  readonly orientation: 'horizontal' | 'vertical'
  readonly yaw?: number
  readonly glowCenter?: boolean
}

/** Reflective geometric octagonal / 8-pointed star desert oasis court basin (#546). */
export interface OasisPoolSpec {
  readonly kind: 'oasis-pool'
  readonly x: number
  readonly y: number
  readonly z: number
  /** Turn about its own middle (radians), as a player may turn it. */
  readonly yaw?: number
  readonly radius: number
  readonly sides: 8 | 12
  readonly fountain?: boolean
}

/** Paving and inlaid lights over a drivable heightfield. The terrain remains the wheel surface. */
export interface AvenueSpec {
  readonly kind: 'avenue'
  readonly points: readonly (readonly [number, number, number])[]
  readonly halfWidth: number
}

/** Transform from base-local XZ to the terrain's row-major grid, in metres from its first sample. */
export interface AvenueTerrainGrid {
  readonly baseX: number
  readonly baseZ: number
  readonly yaw: number
  readonly cell: number
}

/** Raked mast carrying one bellied, opaque membrane high over the road beneath it (Tropic, #542). */
export interface SailSpec {
  readonly kind: 'sail'
  readonly x: number
  readonly y: number
  readonly z: number
  /** Bearing (radians, from +x toward +z) in which the boom, and the mast's rake, point. */
  readonly heading: number
  readonly height: number
  readonly mastRadius: number
  /** Height (m) above `y` of the membrane's lower edge: its headroom over any road below. */
  readonly foot: number
  readonly reach: number
  readonly belly: number
  readonly rake: number
}

export type ArchPrimitive =
  | SailSpec
  | PlinthSkirtSpec
  | DeckSpec
  | RampSpec
  | AvenueSpec
  | OverpassSpec
  | SkybridgeSpec
  | RoomSpec
  | DomeSpec
  | SpireSpec
  | SweepingArchSpec
  | OnionDomeSpec
  | OgeeArchSpec
  | MinaretSpireSpec
  | GirihRosetteSpec
  | OasisPoolSpec
  | ShardSpec

export interface SpaceBasePlan {
  /** The Moon's freestanding banked course uses a continuous ribbon mesh. */
  readonly perilune?: boolean
  readonly archetype: SpaceBaseArchetypeId
  readonly title: string
  readonly subtitle: string
  readonly seed: number
  readonly palette: ArchPalette
  readonly primitives: readonly ArchPrimitive[]
  /** Grid used to split avenue paving along the rendered terrain and collider triangles. */
  readonly avenueTerrainGrid?: AvenueTerrainGrid
  /** Local footprint reserved for a vehicle arriving beside a ground ramp. */
  readonly arrivalDisc?: { x: number; y: number; z: number; radius: number }
  /** Approximate outer footprint radius (m) used for world placement clearance and plinth grading. */
  readonly footprintRadius: number
  /** Recommended placement for a scale-reference Omega Leviathan silhouette beside the main entrance. */
  readonly scaleVehiclePose: { readonly x: number; readonly y: number; readonly z: number; readonly yaw: number }
  /**
   * Join level, overlapping decks into one floor (deckFuse.ts). Set only on bases a player
   * builds: a plan without it is meshed exactly as it always was. With it, the collider always
   * has the one fused floor, so every player in a room drives the same surface.
   */
  readonly fuseDecks?: boolean
  /**
   * Whether the fused floor and its single outer rim are also what is drawn. A player's own
   * setting (build.fuse): false draws each deck whole, and changes nothing a wheel can feel.
   */
  readonly fuseDrawn?: boolean
}

export interface ClearanceIssue {
  readonly primitiveIndex: number
  readonly kind: ArchPrimitive['kind']
  readonly message: string
}

/**
 * Audit every drivable surface, portal, ceiling, skybridge, biosphere dome, and ramp slope in a
 * generated `SpaceBasePlan` against Omega Leviathan clearance invariants. Returns an empty array when valid.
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
    } else if (prim.kind === 'skybridge') {
      if (prim.halfWidth < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'skybridge', message: `skybridge halfWidth ${prim.halfWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      const horiz = Math.hypot(prim.to[0] - prim.from[0], prim.to[2] - prim.from[2])
      const dy = Math.abs(prim.to[1] - prim.from[1])
      if (horiz < 1e-4) {
        issues.push({ primitiveIndex: idx, kind: 'skybridge', message: 'skybridge has zero horizontal span' })
      } else if (dy / horiz > MAX_DRIVABLE_RAMP_TAN + 0.01) {
        const deg = (Math.atan2(dy, horiz) * 180) / Math.PI
        issues.push({ primitiveIndex: idx, kind: 'skybridge', message: `skybridge slope ${deg.toFixed(1)} deg exceeds ${MAX_DRIVABLE_RAMP_SLOPE_DEG} deg` })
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
    } else if (prim.kind === 'ogee-arch') {
      if (prim.halfSpan < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'ogee-arch', message: `ogee-arch halfSpan ${prim.halfSpan.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      if (prim.height < LEVIATHAN_MIN_CEILING) {
        issues.push({ primitiveIndex: idx, kind: 'ogee-arch', message: `ogee-arch height ${prim.height.toFixed(2)} < ${LEVIATHAN_MIN_CEILING}` })
      }
    } else if (prim.kind === 'onion-dome' && prim.portalHalfWidth !== undefined && prim.portalHeight !== undefined) {
      if (prim.portalHalfWidth < LEVIATHAN_MIN_HALF_WIDTH) {
        issues.push({ primitiveIndex: idx, kind: 'onion-dome', message: `onion-dome portalHalfWidth ${prim.portalHalfWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
      }
      if (prim.portalHeight < LEVIATHAN_MIN_CEILING) {
        issues.push({ primitiveIndex: idx, kind: 'onion-dome', message: `onion-dome portalHeight ${prim.portalHeight.toFixed(2)} < ${LEVIATHAN_MIN_CEILING}` })
      }
    } else if (prim.kind === 'dome') {
      if (prim.biosphere && (prim.portalHalfWidth || prim.portalHeight)) {
        issues.push({ primitiveIndex: idx, kind: 'dome', message: 'biosphere showcase dome must stay sealed (no portal cutouts)' })
      }
      if (prim.portalHalfWidth !== undefined && prim.portalHeight !== undefined) {
        if (prim.portalHalfWidth < LEVIATHAN_MIN_HALF_WIDTH) {
          issues.push({ primitiveIndex: idx, kind: 'dome', message: `dome portalHalfWidth ${prim.portalHalfWidth.toFixed(2)} < ${LEVIATHAN_MIN_HALF_WIDTH}` })
        }
        if (prim.portalHeight < LEVIATHAN_MIN_CEILING) {
          issues.push({ primitiveIndex: idx, kind: 'dome', message: `dome portalHeight ${prim.portalHeight.toFixed(2)} < ${LEVIATHAN_MIN_CEILING}` })
        }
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

/**
 * Build a sweeping curved ramp that climbs strictly outside an upper circular/ring deck (`rClear`)
 * so the rising ramp never passes underneath or through the upper deck slab (#552), then levels
 * out at exact `yEnd` and sweeps flush onto the deck rim (`rLand`).
 */
export function buildLandingArcRampPoints(opts: {
  cx: number
  cz: number
  rStart: number
  rClear: number
  rLand: number
  yStart: number
  yEnd: number
  aStart: number
  aEnd: number
  steps: number
}): [number, number, number][] {
  const { cx, cz, rStart, rClear, rLand, yStart, yEnd, aStart, aEnd, steps } = opts
  const climbFrac = 0.84
  const pts: [number, number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const a = aStart + (aEnd - aStart) * t
    let r: number
    let y: number
    if (t <= climbFrac) {
      const u = t / climbFrac
      const smooth = u * u * (3 - 2 * u)
      const yBlend = u * 0.72 + smooth * 0.28
      y = yStart + (yEnd - yStart) * yBlend
      r = rStart + (rClear - rStart) * smooth
    } else {
      const u = (t - climbFrac) / (1 - climbFrac)
      const smooth = u * u * (3 - 2 * u)
      y = yEnd
      r = rClear + (rLand - rClear) * smooth
    }
    pts.push([cx + Math.cos(a) * r, y, cz + Math.sin(a) * r])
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

function pointToSegmentDist2D(
  px: number, pz: number,
  ax: number, az: number,
  bx: number, bz: number,
): number {
  const dx = bx - ax, dz = bz - az
  const l2 = dx * dx + dz * dz
  if (l2 < 1e-6) return Math.hypot(px - ax, pz - az)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2))
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t))
}

/** True when `(x, z)` sits at least `clearance` metres clear of every ramp, overpass, and skybridge roadway. */
/**
 * Clearance (m) a ground-level companion terrace keeps from every route and approach, beyond its
 * own radius: its graded skirt (3 m flat, then up to MAX_CUT_FILL / SIDE_GRADE of taper in
 * siteGrading.ts) must not reach an approach lane. A Spiral Skydeck terrace's skirt dug a 3 m
 * hollow across the end of a lane on Alpine 3 (#542).
 */
export const TERRACE_SKIRT = 3 + 10 / 0.7 + 3

/** Open ground (m) kept clear beyond each ground-entry ramp's toe for its approach. */
export const RAMP_APPROACH = 30

export function isClearOfDrivables(
  x: number,
  z: number,
  clearance: number,
  primitives: readonly ArchPrimitive[],
  /** Height of the structure's base: an elevated deck only occupies the ground below it. */
  baseY = 0,
): boolean {
  for (let i = 0; i < primitives.length; i++) {
    const p = primitives[i]
    if (p.kind === 'ramp' || p.kind === 'overpass' || p.kind === 'avenue') {
      const pts = p.points
      const count = p.kind === 'overpass' && p.closed ? pts.length : pts.length - 1
      const minD = p.halfWidth + clearance
      for (let k = 0; k < count; k++) {
        const a = pts[k], b = pts[(k + 1) % pts.length]
        if (pointToSegmentDist2D(x, z, a[0], a[2], b[0], b[2]) < minD) return false
      }
      // A ground-entry ramp is reached across open ground: its approach lane, straight out from
      // the toe, is a route too (#542; a companion terrace stood on one on the Moon).
      if (p.kind === 'ramp' && !p.openTip && pts.length >= 2 && pts[0][1] <= 1.5) {
        const a = pts[0], b = pts[1], l = Math.hypot(a[0] - b[0], a[2] - b[2]) || 1
        const ex = a[0] + (a[0] - b[0]) / l * RAMP_APPROACH, ez = a[2] + (a[2] - b[2]) / l * RAMP_APPROACH
        if (pointToSegmentDist2D(x, z, a[0], a[2], ex, ez) < minD) return false
      }
    } else if (p.kind === 'skybridge') {
      const minD = p.halfWidth + clearance
      if (pointToSegmentDist2D(x, z, p.from[0], p.from[2], p.to[0], p.to[2]) < minD) return false
    } else if (p.kind === 'deck' && p.y > baseY + 1.5) {
      // An elevated deck stands on columns and carries its own routes; nothing is built beneath it.
      const d = Math.hypot(x - p.x, z - p.z)
      if (d < p.radius + clearance && d > (p.innerRadius ?? 0) - clearance) return false
    }
  }
  return true
}

/**
 * True when an arc of bearings from `from` to `to` keeps at least `margin` rad from every bearing in
 * `avoid`. Ramps that sweep round a deck use it to climb away from the bridges and jumps that leave
 * the same deck, instead of passing beneath them with no headroom (#542).
 */
export function arcAvoids(from: number, to: number, avoid: readonly number[], margin: number): boolean {
  const steps = Math.max(4, Math.ceil(Math.abs(to - from) / 0.05))
  for (let k = 0; k <= steps; k++) {
    const a = from + (to - from) * (k / steps)
    for (const b of avoid) if (Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < margin) return false
  }
  return true
}

type RampLike = { readonly points: readonly (readonly [number, number, number])[]; readonly halfWidth: number }

/** A ground-entry ramp's approach lane: open ground straight out from its toe, at y 0. */
function approachOf(r: RampLike): (readonly [number, number, number])[] {
  const a = r.points[0], b = r.points[1]
  if (!b || a[1] > 1.5) return []
  const l = Math.hypot(a[0] - b[0], a[2] - b[2]) || 1
  const out: [number, number, number][] = []
  for (let u = 2; u <= RAMP_APPROACH; u += 2) out.push([a[0] + (a[0] - b[0]) / l * u, 0, a[2] + (a[2] - b[2]) / l * u])
  return out
}

/**
 * True when a ramp and any of the others come within a lane of each other below 4 m (where one
 * would stand across the other), counting each ground ramp's approach lane as part of it (#542).
 */
export function rampsConflict(ramp: RampLike, others: readonly RampLike[]): boolean {
  const mine = [...ramp.points, ...approachOf(ramp)]
  for (const o of others) {
    const theirs = [...o.points, ...approachOf(o)]
    for (const p of mine) {
      if (p[1] > 4) continue
      for (const q of theirs) {
        if (q[1] > 4) continue
        if (Math.hypot(p[0] - q[0], p[2] - q[2]) < ramp.halfWidth + o.halfWidth + 1) return true
      }
    }
  }
  return false
}

/**
 * The nearest clear spot for a ground structure of the given clearance, searching round a circle
 * about (cx, cz) from the intended bearing a0, then one ring further out. Returns null when none
 * is clear. Used for companion domes, so a route in the way moves them instead of removing them (#542).
 */
export function findClearSpot(
  cx: number, cz: number, a0: number, dist: number, clearance: number, primitives: readonly ArchPrimitive[], baseY = 0,
): { x: number; z: number } | null {
  for (const d of [dist, dist + 6, dist + 12]) {
    for (let k = 0; k <= 26; k++) {
      for (const sign of k === 0 ? [1] : [1, -1]) {
        const a = a0 + sign * k * 0.12
        const x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d
        if (isClearOfDrivables(x, z, clearance, primitives, baseY)) return { x, z }
      }
    }
  }
  return null
}

/**
 * Where to put a structure meant for (x, z) about the base centre: there when clear of every
 * route, otherwise the nearest clear spot on the same bearing, or null when there is none. A
 * spire or tower in a lane moves rather than disappears (#542).
 */
export function placeClear(
  x: number, z: number, clearance: number, primitives: readonly ArchPrimitive[], baseY = 0,
): { x: number; z: number } | null {
  if (isClearOfDrivables(x, z, clearance, primitives, baseY)) return { x, z }
  return findClearSpot(0, 0, Math.atan2(z, x), Math.hypot(x, z), clearance, primitives, baseY)
}
