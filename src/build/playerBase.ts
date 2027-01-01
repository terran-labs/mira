/**
 * Bases a player builds (#542).
 *
 * A player's base is a list of pieces chosen from a curated library and set down in the world.
 * Nothing here draws. Each piece expands into the same primitives the world's own bases are made
 * of (grammar.ts), so a player's deck, dome or ramp gets the same mesh, the same rails, the same
 * collider and the same materials as one the game generated, and costs no new shader.
 *
 * Pieces are grouped into islands: a piece standing on the ground, everything stacked on it, and
 * the ramps that reach it. Each island becomes one SpaceBasePlacement with its own plan, which
 * SpaceBaseSystem.setPlayerBases draws and collides.
 *
 * The save is small plain JSON: kind, position, turn and size for each piece.
 */
import { generateWorldSpaceBase } from '../world/architecture/archetypes'
import {
  ARCH_PALETTES, MAX_DRIVABLE_RAMP_TAN, buildArcRampPoints, buildStraightRampPoints, paletteForLook,
  type ArchPalette, type ArchPrimitive, type BiosphereSpec, type RailGap, type SpaceBaseArchetypeId, type SpaceBasePlan,
} from '../world/architecture/grammar'
import type { SpaceBasePlacement } from '../world/architecture/spaceBaseLayout'
import { defineParam } from '../../shared/params'
import { seabedDome, type DryPocket } from '../world/water/dryPocket'
import { BUILD_SPAN_LEAST, BUILD_SPAN_MOST, buildWeight } from '../../shared/buildState'
import { MAX_SAVED_COORD, buildTileSize, intoTile, tileDelta } from './tile'

/**
 * Level decks that overlap are drawn as one floor with one outer rim (#542). Off draws each deck
 * with its own whole top and rim, as build mode first did. It is a player's own setting and
 * changes only the picture: the collider is the fused floor either way, so a host and a guest
 * with different settings drive the same surface. The same on beta and production.
 */
export const buildFuse = defineParam({
  id: 'build.fuse', label: 'Overlapping decks join into one floor', group: 'Build', scope: 'client', default: true,
})

/** Every raised floor in the library sits a whole number of these above its base, so pieces stack and join. */
export const STOREY = 9
/** The steepest ramp a player may lay, a little inside what every vehicle climbs. */
export const BUILD_RAMP_TAN = Math.min(MAX_DRIVABLE_RAMP_TAN, Math.tan((20 * Math.PI) / 180))
export const MAX_PIECES = 240
/** What pieces count against MAX_PIECES: most of them one each, and the heavier ones more (shared/buildState.ts pieceWeight). */
export const piecesCount = (pieces: readonly BuildPiece[]): number => pieces.reduce((n, p) => n + buildWeight('p', p), 0)
export const MIN_SCALE = 0.6
export const MAX_SCALE = 1.8

export type FinishId = keyof typeof ARCH_PALETTES

export interface BuildPiece {
  readonly id: number
  /** Library kind (PIECE_KINDS). */
  readonly k: string
  /** World position of the piece's base. */
  readonly x: number
  readonly y: number
  readonly z: number
  /** Turn about the vertical, radians. */
  readonly r: number
  /** Size, 1 = as designed. */
  readonly s: number
  /** 1 when the piece stands on the ground or the water, 0 when it stands on another piece. */
  readonly g: 0 | 1
  /** A ramp's far end, in world coordinates, and whether that end is on the ground. */
  readonly x2?: number
  readonly y2?: number
  readonly z2?: number
  readonly g2?: 0 | 1
  /** Seed for a whole generated base. */
  readonly seed?: number
  /** Finish. Absent means the world's own. An island takes the finish of its lowest piece. */
  readonly c?: FinishId
}

export interface BuildSave {
  readonly v: 1
  /** Next piece id. */
  readonly n: number
  readonly pieces: readonly BuildPiece[]
}

export const EMPTY_SAVE: BuildSave = { v: 1, n: 1, pieces: [] }

export type PieceGroup = 'Foundations' | 'Structures' | 'Landmarks' | 'Details' | 'Ramps' | 'Course' | 'Whole bases'
export const PIECE_GROUPS: readonly PieceGroup[] = ['Foundations', 'Structures', 'Landmarks', 'Details', 'Ramps', 'Course', 'Whole bases']

/** A level surface on a piece that another piece can stand on. */
export interface PieceTop { readonly y: number; readonly r: number; readonly inner?: number }

interface MakeContext {
  readonly s: number
  readonly seed: number
  readonly palette: ArchPalette
  /** How far the ground falls away under the piece, m. 0 for a piece standing on another. */
  readonly depth: number
  readonly grounded: boolean
}

export interface PieceKind {
  readonly id: string
  readonly name: string
  readonly group: PieceGroup
  /** One line for the library card. */
  readonly blurb: string
  /** A 24 px stroked icon path. */
  readonly icon: string
  /** Footprint radius at size 1, m. */
  readonly radius: number
  readonly tops?: readonly PieceTop[]
  /** 'span' pieces are laid between two points. 'base' pieces are whole generated bases. */
  readonly form?: 'span' | 'base'
  readonly archetype?: SpaceBaseArchetypeId
  /** Size is fixed for pieces whose proportions carry clearances. */
  readonly fixedSize?: boolean
  /** Stands on columns, which come down to the next floor under it or to the ground, however far that is. */
  readonly columns?: boolean
  /** Stands on the sea floor, under the water, rather than on its surface. */
  readonly seabed?: boolean
  make?(c: MakeContext): ArchPrimitive[]
}

/**
 * A grounded piece's foundation skirt, which collides: it starts SKIRT_LIP past the piece, spreads
 * SKIRT_SPREAD out for every metre it falls, and falls the drop under the piece plus SKIRT_EXTRA,
 * between SKIRT_MIN_DEPTH and SKIRT_MAX_DEPTH. The vehicle guard (vehicleGuard.ts) reads these.
 */
export const SKIRT_LIP = 1.6
export const SKIRT_SPREAD = 0.85
export const SKIRT_EXTRA = 2.5
export const SKIRT_MIN_DEPTH = 3
export const SKIRT_MAX_DEPTH = 42
/** The skirt's depth under a piece standing `drop` metres above its lowest ground. */
export function skirtDepth(drop: number): number { return Math.max(SKIRT_MIN_DEPTH, Math.min(SKIRT_MAX_DEPTH, drop + SKIRT_EXTRA)) }

function foundation(c: MakeContext, radius: number, y = 0.25): ArchPrimitive[] {
  if (!c.grounded) return []
  const depth = skirtDepth(c.depth)
  return [{ kind: 'plinth', x: 0, y, z: 0, topRadius: radius + SKIRT_LIP, bottomRadius: radius + SKIRT_LIP + depth * SKIRT_SPREAD, depth, sides: 16 }]
}

/** A paved floor under a structure that would otherwise stand on bare ground. */
function floor(c: MakeContext, radius: number): ArchPrimitive[] {
  if (!c.grounded) return []
  return [...foundation(c, radius), { kind: 'deck', x: 0, y: 0.25, z: 0, radius, sides: 16, thickness: 0.5, apron: true, glowRim: true }]
}

function garden(c: MakeContext, radius: number): BiosphereSpec {
  const scale = Math.max(0.65, radius / 9.5)
  return {
    seed: (c.seed ^ 0x51a7c3) >>> 0,
    terraces: radius >= 8.5 ? 3 : 2,
    ferns: Math.max(6, Math.round(12 * scale)),
    succulents: Math.max(5, Math.round(10 * scale)),
    blossoms: Math.max(5, Math.round(9 * scale)),
    butterflies: Math.max(10, Math.round(22 * scale)),
    mistColor: c.palette.mist,
  }
}

const RAMP = { halfWidth: 4.8, thickness: 0.95, curbHeight: 0.4, supportEvery: 4, glowRails: true, guardRails: true } as const
/** Run of the one-click straight ramp: one storey at a comfortable grade. */
export const STRAIGHT_RAMP_RUN = 30
const SPIRAL_R = 17

/**
 * The seabed dome (#542): a sealed glass dome on a ring floor raised on legs off the sea floor, with
 * a moonpool in the middle of the floor. A ramp runs from the sea floor, under the floor's edge and
 * up through the moonpool onto the floor. Inside the glass is air (water/dryPocket.ts): the
 * moonpool's water stands `waterDrop` below the floor, so a vehicle climbing the ramp comes out of
 * the water inside the dome and leaves by driving back down. Fixed size: the ramp's grade and the
 * headroom under the floor's edge are the clearances.
 *
 *  - Floor top `floor` above the sea floor, 1 m thick; its edge `wellR` from the centre.
 *  - The ramp climbs at about 0.31 (inside BUILD_RAMP_TAN) from its toe `toeZ` out beyond the floor
 *    to floor height at `topZ`, where the moonpool's edge is at the ramp's own edges, then runs
 *    flat onto the floor. Headroom under the floor's edge where the ramp passes it: about 4.3 m.
 */
export const SEABED = {
  floor: STOREY, deckR: 18, wellR: 10, domeR: 17, waterDrop: 1.2,
  rampHalf: 4.8, toeZ: 20.4, topZ: -8.4, endZ: -10.8,
  /** Clear water kept over the top of the glass, besides the waves. */
  clearAbove: 2,
} as const

export { seabedDome } from '../world/water/dryPocket'

function seabedDomePrimitives(): ArchPrimitive[] {
  const climb = buildStraightRampPoints({ x0: 0, y0: 0.1, z0: SEABED.toeZ, x1: 0, y1: SEABED.floor + 0.02, z1: SEABED.topZ, steps: 12 })
  return [
    // Six legs, turned so none stands in the ramp's lane along the z axis.
    { kind: 'deck', x: 0, y: SEABED.floor, z: 0, radius: SEABED.deckR, innerRadius: SEABED.wellR, sides: 24, thickness: 1.0, columns: 6, yaw: Math.PI / 6, glowRim: true },
    { kind: 'dome', x: 0, y: SEABED.floor, z: 0, radius: SEABED.domeR, subdivisions: 2, haloRing: true, enterable: true },
    {
      kind: 'ramp', points: [...climb, [0, SEABED.floor + 0.02, SEABED.endZ]], halfWidth: SEABED.rampHalf, thickness: 0.95, curbHeight: 0.4,
      supportEvery: 4, glowRails: true, guardRails: false, groundEntry: true,
    },
  ]
}

/**
 * Names of the vehicles that can visit a seabed dome, by the same rule the vehicle swap refuses
 * by inside one (vehicles/buoyancy.ts canLeaveAirPocket). main.ts supplies it; this module stays
 * free of the vehicles.
 */
let seabedVisitors: () => readonly string[] = () => []
export function setSeabedVisitors(source: () => readonly string[]): void { seabedVisitors = source }

/** The seabed dome's card line: what it is and who can get in. */
export function seabedBlurb(): string {
  const names = seabedVisitors()
  const who = names.length === 0 ? 'Only vehicles that sink or dive can visit.'
    : names.length === 1 ? `Only the ${names[0]} can visit: it sinks or dives.`
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} can visit: they sink or dive.`
  return `A dry glass dome on the sea floor, entered from below. ${who}`
}

/** How far below the water's rest level the sea floor must be for a seabed dome. */
export function seabedDepthNeeded(waveHeight: number): number {
  return SEABED.floor + SEABED.domeR + SEABED.clearAbove + Math.max(0, waveHeight)
}

/**
 * Whether no cave, arch or base stands where a seabed dome would, or in the run up to its ramp whichever way it is
 * turned. Set down in a sea cave, its ramp ended at a rock wall and nothing could drive in (27 December 2026).
 */
export function seabedOpen(x: number, z: number, held: (x: number, z: number) => boolean): boolean {
  if (held(x, z)) return false
  for (const r of [SEABED.wellR, SEABED.deckR, SEABED.toeZ + 14]) for (let k = 0; k < 24; k++) {
    if (held(x + r * Math.cos(k * Math.PI / 12), z + r * Math.sin(k * Math.PI / 12))) return false
  }
  return true
}

/** The air pocket inside each seabed dome in a save, in world coordinates. */
export function seabedPockets(pieces: readonly BuildPiece[]): DryPocket[] {
  const out: DryPocket[] = []
  for (const p of pieces) {
    if (p.k !== 'seabed') continue
    const baseY = p.y + SEABED.floor
    out.push({
      x: p.x, z: p.z, baseY, waterY: baseY - SEABED.waterDrop,
      // A little inside the glass, so the sea still meets its outside.
      radius: SEABED.domeR - 0.4, wellR: SEABED.wellR, bedY: p.y - 6,
    })
  }
  return out
}

export const PIECE_KINDS: readonly PieceKind[] = [
  // Foundations
  {
    id: 'pad', name: 'Landing pad', group: 'Foundations', radius: 14,
    blurb: 'A paved circle with a lit rim. Seats itself on any slope.',
    icon: 'M3 15c0-2.2 4-4 9-4s9 1.800 9 4-4 4-9 4-9-1.800-9-4zM12 11V5',
    tops: [{ y: 0.25, r: 14 }],
    make: c => [...foundation(c, 14 * c.s), { kind: 'deck', x: 0, y: 0.25, z: 0, radius: 14 * c.s, sides: 16, thickness: 0.5, apron: true, glowRim: true }],
  },
  {
    id: 'plaza', name: 'Grand plaza', group: 'Foundations', radius: 26,
    blurb: 'A wide court with a glowing star inlaid at its centre.',
    icon: 'M2 15c0-2.800 4.500-5 10-5s10 2.200 10 5-4.500 5-10 5-10-2.200-10-5zM12 12.500l1 2 2 .300-1.500 1.400.400 2-1.900-1-1.900 1 .400-2-1.500-1.400 2-.300z',
    tops: [{ y: 0.25, r: 26 }],
    make: c => [
      ...foundation(c, 26 * c.s),
      { kind: 'deck', x: 0, y: 0.25, z: 0, radius: 26 * c.s, sides: 24, thickness: 0.5, apron: true, glowRim: true },
      { kind: 'girih-rosette', x: 0, y: 0.34, z: 0, radius: 8 * c.s, points: 12, orientation: 'horizontal', glowCenter: true },
    ],
  },
  {
    id: 'terrace', name: 'Sky terrace', group: 'Foundations', radius: 13,
    blurb: 'A railed deck one storey up, on slender columns. Stack them.',
    icon: 'M3 9c0-1.700 4-3 9-3s9 1.300 9 3-4 3-9 3-9-1.300-9-3zM6 11.500V20M18 11.500V20M12 12v8',
    tops: [{ y: STOREY, r: 13 }], columns: true,
    make: c => [{
      kind: 'deck', x: 0, y: STOREY, z: 0, radius: 13 * c.s, sides: 20, thickness: 1.0, columns: 5, guardRails: true, glowRim: true,
    }],
  },
  {
    id: 'ring', name: 'Halo deck', group: 'Foundations', radius: 21,
    blurb: 'A railed ring road one storey up, open to the sky in the middle.',
    icon: 'M2 10c0-2.200 4.500-4 10-4s10 1.800 10 4-4.500 4-10 4-10-1.800-10-4zM8 10c0-.800 1.800-1.500 4-1.500s4 .700 4 1.500-1.800 1.500-4 1.500-4-.700-4-1.500zM5 13v7M19 13v7',
    tops: [{ y: STOREY, r: 21, inner: 12 }], columns: true,
    make: c => [{
      kind: 'deck', x: 0, y: STOREY, z: 0, radius: 21 * c.s, innerRadius: 12 * c.s, sides: 24, thickness: 1.0, columns: 8, guardRails: true, glowRim: true,
    }],
  },
  // Structures
  {
    id: 'seabed', name: 'Seabed dome', group: 'Structures', radius: SEABED.deckR, fixedSize: true, seabed: true,
    get blurb() { return seabedBlurb() },
    icon: 'M4 15a8 8 0 0 1 16 0zM2 15h7M15 15h7M9 15l3 5M2 20h20M2 5c2-1.500 4-1.500 6 0s4 1.500 6 0 4-1.500 6 0',
    make: () => seabedDomePrimitives(),
  },
  {
    id: 'dome', name: 'Geodesic dome', group: 'Structures', radius: 16,
    blurb: 'A glass dome with four doorways to drive through and a halo.',
    icon: 'M3 19a9 9 0 0 1 18 0zM12 10v9M7.500 11.500l4.500 3 4.500-3M3 19h18',
    make: c => [...floor(c, 16 * c.s), {
      kind: 'dome', x: 0, y: 0.35, z: 0, radius: 13 * c.s, subdivisions: 2,
      portalHalfWidth: 5.2, portalHeight: 6.2, portalAxes: 4, haloRing: true,
    }],
  },
  {
    id: 'garden', name: 'Biosphere garden', group: 'Structures', radius: 14,
    blurb: 'A sealed dome of ferns, blossoms, mist and butterflies.',
    icon: 'M3 19a9 9 0 0 1 18 0zM12 19v-5M12 14c-2.500 0-4-1.500-4-3.500 2.500 0 4 1.500 4 3.500zM12 14c2.500 0 4-1.500 4-3.500-2.500 0-4 1.500-4 3.500z',
    make: c => [...floor(c, 14 * c.s), {
      kind: 'dome', x: 0, y: 0.35, z: 0, radius: 11 * c.s, subdivisions: 2, haloRing: true, biosphere: garden(c, 11 * c.s),
    }],
  },
  {
    id: 'hangar', name: 'Pavilion hangar', group: 'Structures', radius: 22, fixedSize: true,
    blurb: 'A drive-through hall with a skylight. Its roof is a terrace.',
    icon: 'M3 19V11l9-5 9 5v8M8 19v-5a4 4 0 0 1 8 0v5M3 19h18',
    tops: [{ y: STOREY, r: 10 }],
    make: c => [
      ...floor(c, 22),
      {
        kind: 'room', x: 0, y: 0.35, z: 0, yaw: 0, halfWidth: 10.5, length: 30, ceilingHeight: STOREY - 1.35,
        wallThickness: 2.2, portalHalfWidth: 6.2, portalHeight: 6.4, skylight: true, ribCount: 5,
      },
    ],
  },
  {
    id: 'onion', name: 'Onion dome pavilion', group: 'Structures', radius: 15,
    blurb: 'A ribbed bulb dome on a lit drum, open on four sides.',
    icon: 'M12 2v3M12 5c5 3 6 6 3 9H9c-3-3-2-6 3-9zM8 14v6M16 14v6M6 20h12',
    make: c => [...floor(c, 15 * c.s), {
      kind: 'onion-dome', x: 0, y: 0.4, z: 0, radius: 10.5 * c.s, domeHeight: 12 * c.s, drumHeight: 8.5, ribs: 14,
      swell: 1.2, finialHeight: 7 * c.s, domeRole: 'trim', ribRole: 'accent',
      portalHalfWidth: 5.2, portalHeight: 6.8, portalAxes: 4, glowClerestory: true,
    }],
  },
  // Landmarks
  {
    id: 'spire', name: 'Beacon spire', group: 'Landmarks', radius: 6,
    blurb: 'A tall glowing needle with floating rings. Seen from far off.',
    icon: 'M12 2l2.500 18h-5zM8 9h8M9 14h6',
    make: c => [{ kind: 'spire', x: 0, y: c.grounded ? 0.3 : 0, z: 0, baseRadius: 3.2 * c.s, height: 48 * c.s, fins: 5, haloRings: 4, terrainFooting: c.grounded }],
  },
  {
    id: 'minaret', name: 'Lantern minaret', group: 'Landmarks', radius: 5,
    blurb: 'A slender fluted tower with lantern balconies.',
    icon: 'M12 2v3M10 5h4l1 15H9zM8.500 10h7M8 15h8',
    make: c => [{
      kind: 'minaret', x: 0, y: c.grounded ? 0.3 : 0, z: 0, baseRadius: 2.4 * c.s, height: 34 * c.s, flutes: 14, balconies: 2, haloRings: 2, finialHeight: 6 * c.s, terrainFooting: c.grounded,
    }],
  },
  {
    id: 'arch', name: 'Sweeping gate', group: 'Landmarks', radius: 10, fixedSize: true,
    blurb: 'A curved monolith arch with a glowing spine. Drive under it.',
    icon: 'M4 20c0-9 3-15 8-15s8 6 8 15M7.500 20c0-7 1.800-11 4.500-11s4.500 4 4.500 11',
    make: () => [{ kind: 'arch', x: 0, y: 0, z: 0, yaw: 0, halfSpan: 7.0, height: 15, thickness: 2.0, sweep: 4.0, glowSpine: true, terrainFooting: true }],
  },
  {
    id: 'ogee', name: 'Lantern gate', group: 'Landmarks', radius: 10, fixedSize: true,
    blurb: 'A pointed arch in a tall frame, with a lantern in its crown.',
    icon: 'M4 20V4h16v16M8 20v-7c0-3 2-5 4-7 2 2 4 4 4 7v7M12 9.500v2',
    make: c => [{
      kind: 'ogee-arch', x: 0, y: 0.3, z: 0, yaw: 0, halfSpan: 6.0, height: 10.4, depth: 3.2, frameWidth: 2.6, pishtaq: true, lantern: true, horseshoe: true, terrainFooting: c.grounded,
    }],
  },
  // Details
  {
    id: 'pool', name: 'Oasis pool', group: 'Details', radius: 9,
    blurb: 'A still eight-sided basin with a fountain.',
    icon: 'M7 6h10l5 6-5 6H7l-5-6zM12 9v6M9.500 12h5',
    make: c => [{ kind: 'oasis-pool', x: 0, y: c.grounded ? 0.32 : 0.07, z: 0, radius: 8 * c.s, sides: 8, fountain: true }],
  },
  {
    id: 'rosette', name: 'Star inlay', group: 'Details', radius: 6,
    blurb: 'A glowing twelve-point star to set into any floor.',
    icon: 'M12 3l2.200 5.300L20 9l-4.300 3.800L17 19l-5-3.200L7 19l1.300-6.200L4 9l5.800-.700z',
    make: c => [{ kind: 'girih-rosette', x: 0, y: c.grounded ? 0.34 : 0.09, z: 0, radius: 5.5 * c.s, points: 12, orientation: 'horizontal', glowCenter: true }],
  },
  // Ramps
  {
    id: 'span', name: 'Ramp or bridge', group: 'Ramps', radius: 6, form: 'span',
    blurb: 'Pick two points. Level ends make a bridge, uneven ends a ramp.',
    icon: 'M3 18L21 7M3 18v2M21 7v13M9 14.300V20M15 10.700V20',
  },
  {
    id: 'ramp', name: 'Storey ramp', group: 'Ramps', radius: 17, fixedSize: true,
    blurb: 'A straight railed ramp that climbs exactly one storey.',
    icon: 'M3 19h6l12-9v9M9 19h12',
    make: c => [{
      kind: 'ramp', ...RAMP, groundEntry: c.grounded, terrainFooting: c.grounded,
      points: buildStraightRampPoints({ x0: 0, y0: c.grounded ? 0.1 : 0.02, z0: STRAIGHT_RAMP_RUN / 2, x1: 0, y1: STOREY + 0.02, z1: -STRAIGHT_RAMP_RUN / 2, steps: 12 }),
    }],
  },
  {
    id: 'spiral', name: 'Spiral ramp', group: 'Ramps', radius: SPIRAL_R + 6, fixedSize: true,
    blurb: 'A sweeping curve that climbs one storey in three quarters of a turn.',
    icon: 'M19 8c0-2.200-3.100-4-7-4S5 5.800 5 8s3.100 4 7 4 7 1.800 7 4-3.100 4-7 4-7-1.800-7-4',
    make: c => [{
      kind: 'ramp', ...RAMP, groundEntry: c.grounded, terrainFooting: c.grounded,
      points: buildArcRampPoints({
        cx: 0, cz: 0, rStart: SPIRAL_R, rEnd: SPIRAL_R, yStart: c.grounded ? 0.1 : 0.02, yEnd: STOREY + 0.02,
        aStart: 0, aEnd: Math.PI * 1.5, steps: 28,
      }),
    }],
  },
  {
    id: 'gate', name: 'Race gate', group: 'Course', radius: 9, fixedSize: true,
    blurb: 'Two or more make a timed course, driven in the order you placed them.',
    icon: 'M5 20V7a7 7 0 0 1 14 0v13M9 20V8a3 3 0 0 1 6 0v12M3 20h18',
    // The opening matches GATE_HALF_SPAN in course.ts, which times the drive through it.
    make: () => [{ kind: 'arch', x: 0, y: 0, z: 0, yaw: 0, halfSpan: 7.0, height: 11, thickness: 1.3, sweep: 0.6, glowSpine: true, terrainFooting: true }],
  },
  {
    id: 'kicker', name: 'Jump kicker', group: 'Course', radius: 15, fixedSize: true,
    blurb: 'A short ramp with an open lip. Take it at speed.',
    icon: 'M3 19h7l9-7M19 12v3M10 19h4M17 6l3-2M14 5l1-3',
    make: c => [{
      kind: 'ramp', ...RAMP, supportEvery: 3, openTip: true, groundEntry: c.grounded, terrainFooting: c.grounded,
      points: buildStraightRampPoints({ x0: 0, y0: c.grounded ? 0.1 : 0.02, z0: 13, x1: 0, y1: 5.4, z1: -13, steps: 10 }),
    }],
  },
  {
    id: 'landing', name: 'Landing ramp', group: 'Course', radius: 21, fixedSize: true,
    blurb: 'A wide, gentle slope with no rails. Face it toward a kicker and come down on it.',
    icon: 'M3 19h18L6 9v10M10 6l-3 1 1-3',
    make: c => [{
      kind: 'ramp', halfWidth: 7.6, thickness: 0.95, curbHeight: 0.25, supportEvery: 3, glowRails: true, guardRails: false,
      openTip: true, groundEntry: c.grounded, terrainFooting: c.grounded,
      points: buildStraightRampPoints({ x0: 0, y0: c.grounded ? 0.1 : 0.02, z0: 19, x1: 0, y1: 5.6, z1: -19, steps: 12 }),
    }],
  },
  // Whole bases: the game's own generators, with a seed the player can reroll.
  {
    id: 'base-overpass', name: 'Geodesic overpass', group: 'Whole bases', radius: 74, form: 'base', archetype: 'geodesic-overpass',
    blurb: 'A dome under a looping overpass, ramps on both sides.',
    icon: 'M2 14c3-6 17-6 20 0M6 19a6 6 0 0 1 12 0zM2 14v5M22 14v5',
  },
  {
    id: 'base-skydeck', name: 'Spiral skydeck', group: 'Whole bases', radius: 101, form: 'base', archetype: 'spiral-skydeck',
    blurb: 'A helix road winding up to a high lookout deck.',
    icon: 'M4 7c0-1.700 3.600-3 8-3s8 1.300 8 3-3.600 3-8 3M20 12c0 1.700-3.600 3-8 3s-8-1.300-8-3M4 17c0 1.700 3.600 3 8 3s8-1.300 8-3M12 10v10',
  },
  {
    id: 'base-hangar', name: 'Hangar and greenhouse', group: 'Whole bases', radius: 90, form: 'base', archetype: 'pavilion-hangar',
    blurb: 'A great hall with roof ramps and a bridge to a garden dome.',
    icon: 'M2 19V10l6-4 6 4v9M5 19v-4a3 3 0 0 1 6 0v4M15 19a3.500 3.500 0 0 1 7 0zM14 12h4',
  },
  {
    id: 'base-atrium', name: 'Spire atrium', group: 'Whole bases', radius: 81, form: 'base', archetype: 'mire-spire-atrium',
    blurb: 'A ring of arches round a soaring beacon, with a garden wing.',
    icon: 'M12 2l1.500 12h-3zM3 17c0-1.700 4-3 9-3s9 1.300 9 3-4 3-9 3-9-1.300-9-3z',
  },
  {
    id: 'base-citadel', name: 'Onion citadel', group: 'Whole bases', radius: 80, form: 'base', archetype: 'celestial-onion-citadel',
    blurb: 'A great bulb dome ringed by gates, minarets and a pool.',
    icon: 'M12 2v2M12 4c5 3 6 6 3 9H9c-3-3-2-6 3-9zM4 20v-9M20 20v-9M3 20h18',
  },
  {
    id: 'base-colonnade', name: 'Oasis colonnade', group: 'Whole bases', radius: 80, form: 'base', archetype: 'oasis-colonnade-bridge',
    blurb: 'Twin onion domes joined by a bridge over a lagoon.',
    icon: 'M3 20v-8a3 3 0 0 1 6 0v8M15 20v-8a3 3 0 0 1 6 0v8M9 13h6M2 20h20',
  },
  {
    id: 'base-star', name: 'Star pavilion', group: 'Whole bases', radius: 80, form: 'base', archetype: 'star-pavilion-biosphere',
    blurb: 'A star court round a garden dome, with lantern gates.',
    icon: 'M12 3l2.200 5.300L20 9l-4.300 3.800L17 19l-5-3.200L7 19l1.300-6.200L4 9l5.800-.700zM9 13a3 3 0 0 1 6 0z',
  },
]

const KIND_BY_ID = new Map(PIECE_KINDS.map(k => [k.id, k]))
export const pieceKind = (id: string): PieceKind | undefined => KIND_BY_ID.get(id)

export function clampScale(s: number): number {
  return Number.isFinite(s) ? Math.max(MIN_SCALE, Math.min(MAX_SCALE, s)) : 1
}

export function pieceScale(p: BuildPiece): number {
  return pieceKind(p.k)?.fixedSize ? 1 : clampScale(p.s)
}

/** Footprint radius of a placed piece, m. A span reports half its length about its midpoint. */
export function pieceRadius(p: BuildPiece): number {
  const kind = pieceKind(p.k)
  if (!kind) return 0
  if (kind.form === 'span') return Math.hypot((p.x2 ?? p.x) - p.x, (p.z2 ?? p.z) - p.z) * 0.5 + RAMP.halfWidth
  return kind.radius * (kind.form === 'base' ? 1 : pieceScale(p))
}

/**
 * Ground a piece covers, for keeping painted plants off it (#542, scatter.ts): a capsule along a
 * ramp or bridge (its ends and half width), a disc of the piece's radius at anything else.
 */
export function pieceFootprint(p: BuildPiece): { x: number; z: number; x2: number; z2: number; r: number } | null {
  const kind = pieceKind(p.k)
  if (!kind) return null
  if (kind.form === 'span') return { x: p.x, z: p.z, x2: p.x2 ?? p.x, z2: p.z2 ?? p.z, r: RAMP.halfWidth }
  const c = pieceCenter(p)
  return { x: c.x, z: c.z, x2: c.x, z2: c.z, r: pieceRadius(p) }
}

export function pieceCenter(p: BuildPiece): { x: number; z: number } {
  return pieceKind(p.k)?.form === 'span'
    ? { x: (p.x + (p.x2 ?? p.x)) * 0.5, z: (p.z + (p.z2 ?? p.z)) * 0.5 }
    : { x: p.x, z: p.z }
}

/** The level surfaces of a placed piece, in world coordinates. */
export function pieceTops(p: BuildPiece): { x: number; y: number; z: number; r: number; inner: number }[] {
  const kind = pieceKind(p.k)
  if (!kind?.tops) return []
  const s = pieceScale(p)
  return kind.tops.map(t => ({ x: p.x, y: p.y + t.y, z: p.z, r: t.r * s, inner: (t.inner ?? 0) * s }))
}

/** Why a span between two points cannot be built, in the card's words, or null when it can. */
export function spanRefusal(x: number, y: number, z: number, x2: number, y2: number, z2: number): string | null {
  const run = Math.hypot(x2 - x, z2 - z)
  // Asked so that an end that is no number is refused too.
  return !(run >= BUILD_SPAN_LEAST) ? `Too short. A ramp is at least ${BUILD_SPAN_LEAST} m long.`
    : run > BUILD_SPAN_MOST ? `Too long. A ramp reaches ${BUILD_SPAN_MOST} m at most.`
    : !(Math.abs(y2 - y) <= run * BUILD_RAMP_TAN) ? 'Too steep to drive. Move the far end out, or nearer this height.'
    : null
}

/** Whether a span between two points is long enough, short enough and gentle enough to drive. */
export const spanAllowed = (...ends: Parameters<typeof spanRefusal>): boolean => spanRefusal(...ends) === null

/**
 * A span as far as one may reach. The cursor points up to 700 m away, and a red preview that long
 * took up to 57 ms to make, ten times a second, where the longest ramp takes 12 (#1821). The cut
 * end hangs in the air, so nothing is made to stand it on the ground.
 */
export function spanWithinReach(p: BuildPiece): BuildPiece {
  if (p.x2 === undefined) return p
  const dx = p.x2 - p.x, dz = p.z2! - p.z, part = BUILD_SPAN_MOST / Math.hypot(dx, dz)
  return part < 1 ? { ...p, x2: p.x + dx * part, y2: p.y + (p.y2! - p.y) * part, z2: p.z + dz * part, g2: 0 } : p
}

/**
 * What a piece's own variety is drawn from: its seed, or for one saved without it, where it stands.
 * Never its id, which is this screen's own: in a room everybody must make the same piece of it.
 */
function seedOf(p: BuildPiece): number {
  if (p.seed !== undefined) return p.seed
  let h = 2166136261
  for (const v of [p.x, p.y, p.z]) h = Math.imul(h ^ Math.round(v * 100), 16777619)
  return h >>> 0
}

// ---------------------------------------------------------------------------------------------
// Saving

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * Read a save from untrusted JSON. Unknown kinds, broken or absurd numbers, and spans no vehicle
 * could drive are dropped, never thrown on (#542 review, finding 7). Positions are brought into the
 * world tile (`size`, the current world's by default), a span by its first end so it stays whole.
 */
export function parseSave(raw: unknown, size = buildTileSize()): BuildSave {
  if (!raw || typeof raw !== 'object') return EMPTY_SAVE
  const list = (raw as { pieces?: unknown }).pieces
  if ((raw as { v?: unknown }).v !== 1 || !Array.isArray(list)) return EMPTY_SAVE
  const pieces: BuildPiece[] = []
  const seen = new Set<number>()
  let count = 0
  for (const item of list) {
    if (count >= MAX_PIECES) break
    if (!item || typeof item !== 'object') continue
    const p = item as Record<string, unknown>
    const kind = typeof p.k === 'string' ? pieceKind(p.k) : undefined
    const sane = (v: unknown): v is number => num(v) && Math.abs(v) <= MAX_SAVED_COORD
    if (!kind || !num(p.id) || seen.has(p.id) || !sane(p.x) || !sane(p.y) || !sane(p.z)) continue
    const span = kind.form === 'span'
    if (span && !(sane(p.x2) && sane(p.y2) && sane(p.z2) && spanAllowed(p.x, p.y, p.z, p.x2, p.y2, p.z2))) continue
    const adds = buildWeight('p', p)
    if (count + adds > MAX_PIECES) continue
    count += adds
    seen.add(p.id)
    const x = intoTile(p.x, size), z = intoTile(p.z, size)
    pieces.push({
      id: p.id, k: kind.id, x, y: p.y, z,
      r: num(p.r) ? p.r % (Math.PI * 2) : 0,
      s: num(p.s) ? clampScale(p.s) : 1,
      g: p.g === 0 ? 0 : 1,
      ...(span ? { x2: x + ((p.x2 as number) - p.x), y2: p.y2 as number, z2: z + ((p.z2 as number) - p.z), g2: p.g2 === 0 ? 0 : 1 } : {}),
      ...(num(p.seed) ? { seed: p.seed >>> 0 } : {}),
      ...(typeof p.c === 'string' && Object.hasOwn(ARCH_PALETTES, p.c) ? { c: p.c as FinishId } : {}),
    })
  }
  const top = pieces.reduce((m, p) => Math.max(m, p.id), 0)
  const n = (raw as { n?: unknown }).n
  return { v: 1, n: Math.max(top + 1, num(n) && n < 1e9 ? Math.floor(n) : 1), pieces }
}

const round = (v: number, places = 2): number => { const f = 10 ** places; return Math.round(v * f) / f }

function roundedPiece(p: BuildPiece): BuildPiece {
  return {
    id: p.id, k: p.k, x: round(p.x), y: round(p.y), z: round(p.z), r: round(p.r, 4), s: round(p.s, 3), g: p.g,
    ...(p.x2 !== undefined ? { x2: round(p.x2), y2: round(p.y2!), z2: round(p.z2!), g2: p.g2 ?? 1 } : {}),
    ...(p.seed !== undefined ? { seed: p.seed } : {}),
    ...(p.c ? { c: p.c } : {}),
  }
}

/** Use the same numbers on either side of a reload. parseSave wraps a yaw of one turn or more. */
export function pieceAsSaved(p: BuildPiece): BuildPiece {
  const saved = roundedPiece(p), turn = Math.PI * 2
  if (Math.abs(saved.r) < turn) return saved
  const r = round(saved.r % turn, 4)
  return { ...saved, r: Math.abs(r) < turn ? r : 0 }
}

/** The save as compact JSON, positions to the centimetre. */
export function serializeSave(save: BuildSave): string {
  return JSON.stringify({ v: 1, n: save.n, pieces: save.pieces.map(roundedPiece) })
}

// ---------------------------------------------------------------------------------------------
// From pieces to placements

export interface BuildWorld {
  /** The world's architectural look (terrain settings). */
  readonly look: number
  /** Ground height at a world position. */
  ground(x: number, z: number): number
}

type V3 = readonly [number, number, number]

/** Turn base-local XZ by `yaw` the way a placed base's root does (three.js rotation.y). */
function turn(x: number, z: number, yaw: number): [number, number] {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  return [x * c + z * s, -x * s + z * c]
}

/** Move a primitive authored about its own piece into its island's frame. */
function movePrimitive(p: ArchPrimitive, dx: number, dy: number, dz: number, yaw: number): ArchPrimitive {
  const point = (q: V3): [number, number, number] => {
    const [x, z] = turn(q[0], q[2], yaw)
    return [x + dx, q[1] + dy, z + dz]
  }
  switch (p.kind) {
    case 'ramp':
    case 'overpass':
    case 'avenue': return { ...p, points: p.points.map(point) }
    case 'skybridge': return { ...p, from: point(p.from), to: point(p.to) }
    default: {
      const [x, y, z] = point([p.x, p.y, p.z])
      // The corners and columns of a round floor are counted from x towards z (meshBuilder.ts emitDeck), the other way from a turn.
      const by = p.kind === 'deck' || p.kind === 'plinth' ? -yaw : yaw
      return { ...p, x, y, z, yaw: ((p as { yaw?: number }).yaw ?? 0) + by } as ArchPrimitive
    }
  }
}

/** How far the ground falls below a piece's base round its rim, m. */
function fall(world: BuildWorld, p: BuildPiece, radius: number): number {
  let low = world.ground(p.x, p.z)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    low = Math.min(low, world.ground(p.x + Math.cos(a) * radius, p.z + Math.sin(a) * radius))
  }
  return Math.max(0, p.y - low)
}

type Local = [x: number, y: number, z: number]
/** Of all the images of `at` on the wrapping world, the one nearest `to`, both in an island's own frame. */
type Nearest = (at: Readonly<Local>, to: { x: number; z: number }) => Readonly<Local>

function spanPrimitive(p: BuildPiece, toLocal: (x: number, y: number, z: number) => Local, nearest: Nearest): ArchPrimitive {
  // The lower end leads: a ramp's first point is its toe.
  const flip = (p.y2 ?? p.y) < p.y
  const a = flip ? { x: p.x2!, y: p.y2!, z: p.z2!, g: p.g2 ?? 1 } : { x: p.x, y: p.y, z: p.z, g: p.g }
  const b = flip ? { x: p.x, y: p.y, z: p.z, g: p.g } : { x: p.x2!, y: p.y2!, z: p.z2!, g: p.g2 ?? 1 }
  const from = toLocal(a.x, a.y + (a.g ? 0.1 : 0.02), a.z)
  // By its first end, not by the island's origin: with the origin half a planet away, the short way there differs for the two ends.
  const to = nearest(toLocal(b.x, b.y + (b.g ? 0.1 : 0.02), b.z), { x: from[0], z: from[2] })
  const run = Math.hypot(tileDelta(b.x, a.x), tileDelta(b.z, a.z))
  if (!a.g && !b.g && Math.abs(b.y - a.y) < 0.35) {
    return { kind: 'skybridge', from, to: [to[0], from[1], to[2]], halfWidth: RAMP.halfWidth, thickness: 0.95, pylons: Math.round(run / 30), guardRails: true, glowRails: true }
  }
  return {
    kind: 'ramp', ...RAMP, groundEntry: a.g === 1, terrainFooting: a.g === 1,
    points: buildStraightRampPoints({ x0: from[0], y0: from[1], z0: from[2], x1: to[0], y1: to[1], z1: to[2], steps: Math.max(8, Math.round(run / 3)) }),
  }
}

/** Where a ramp or a bridge starts and ends. Nothing for other shapes. */
const endsOf = (p: ArchPrimitive): readonly Readonly<Local>[] =>
  p.kind === 'ramp' ? [p.points[0], p.points[p.points.length - 1]] : p.kind === 'skybridge' ? [p.from, p.to] : []

/** Open the rails of every deck and roof where a route arrives, so a ramp never ends at a fence. */
function openRails(primitives: ArchPrimitive[], nearest: Nearest): ArchPrimitive[] {
  const ends = primitives.flatMap(endsOf)
  if (!ends.length) return primitives
  return primitives.map(p => {
    if (p.kind !== 'deck' && p.kind !== 'room') return p
    const reach = p.kind === 'deck' ? p.radius + 3 : Math.hypot(p.halfWidth, p.length * 0.5) + 3
    const top = p.kind === 'deck' ? p.y : p.y + p.ceilingHeight + 1.0
    const gaps: RailGap[] = ends
      .filter(e => Math.abs(e[1] - top) < 0.8).map(e => nearest(e, p))
      .filter(([x, , z]) => Math.hypot(x - p.x, z - p.z) < reach)
      .map(([x, , z]) => ({ x, z, radius: RAMP.halfWidth + 2.2 }))
    return gaps.length ? { ...p, railGaps: [...(p.railGaps ?? []), ...gaps] } : p
  })
}

/** Does the foot of a piece meet a level top? Use the same allowance for joining and for support. */
export function onPieceTop(tops: ReturnType<typeof pieceTops>, x: number, y: number, z: number, size: number, slack: number): boolean {
  return tops.some(t => Math.abs(y - t.y) < 0.8 && Math.hypot(tileDelta(x, t.x, size), tileDelta(z, t.z, size)) < t.r + slack)
}

/** Shelves whose pieces make a place worth finding again. A ramp, a race gate or a fountain by itself does not. */
const WORTH_FINDING: ReadonlySet<string> = new Set(['Foundations', 'Structures', 'Landmarks', 'Whole bases'])

/** Which pieces stand together: an island, and every other its bridges reach. For each piece, the index of the first of them. */
export const standingTogether = (pieces: readonly BuildPiece[]): number[] => islands(pieces, true)

/**
 * Which pieces belong together. Returns, for each piece index, the index of its island's root.
 * `bridged`: islands a ramp or bridge joins count as one, where otherwise it belongs to the one it lands on.
 */
function islands(pieces: readonly BuildPiece[], bridged = false): number[] {
  const parent = pieces.map((_, i) => i)
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i }
  const join = (a: number, b: number) => { a = find(a); b = find(b); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b) }
  const solid = (p: BuildPiece) => { const f = pieceKind(p.k)?.form; return f !== 'span' && f !== 'base' }
  const tops = pieces.map(p => solid(p) ? pieceTops(p) : [])
  const size = buildTileSize()
  const onTop = (x: number, y: number, z: number, j: number, slack: number) =>
    onPieceTop(tops[j], x, y, z, size, slack)

  for (let i = 0; i < pieces.length; i++) {
    const a = pieces[i]
    if (pieceKind(a.k)?.form === 'base') continue
    if (pieceKind(a.k)?.form === 'span') {
      // A span joins the piece its upper end lands on, else the one its lower end leaves.
      const high = (a.y2 ?? a.y) >= a.y ? [a.x2!, a.y2!, a.z2!] : [a.x, a.y, a.z]
      const low = (a.y2 ?? a.y) >= a.y ? [a.x, a.y, a.z] : [a.x2!, a.y2!, a.z2!]
      for (const end of [high, low]) {
        const j = pieces.findIndex((_, k) => k !== i && onTop(end[0], end[1], end[2], k, 3))
        if (j >= 0) { join(i, j); if (!bridged) break }
      }
      continue
    }
    for (let j = 0; j < pieces.length; j++) {
      if (j === i || !solid(pieces[j])) continue
      const b = pieces[j]
      // Standing on another piece.
      if (!a.g && onTop(a.x, a.y, a.z, j, 1)) { join(i, j); break }
      // Two ground pieces level with each other and touching share one foundation and one set of rails.
      if (a.g && b.g && j < i && Math.abs(a.y - b.y) <= 0.6 && Math.hypot(tileDelta(a.x, b.x, size), tileDelta(a.z, b.z, size)) < pieceRadius(a) + pieceRadius(b) + 1) join(i, j)
    }
  }
  return pieces.map((_, i) => find(i))
}

/**
 * Keeps a placement object for as long as the pieces behind it do not change, so the base system
 * rebuilds only the island a player just touched.
 */
export class PlacementCache {
  private known = new Map<string, SpaceBasePlacement>()

  placements(save: BuildSave, world: BuildWorld): SpaceBasePlacement[] {
    const next = new Map<string, SpaceBasePlacement>()
    const out: SpaceBasePlacement[] = []
    const pieces = save.pieces.filter(p => pieceKind(p.k) && (p.k !== 'seabed' || seabedDome.value))
    const root = islands(pieces)
    const groups = new Map<number, BuildPiece[]>()
    pieces.forEach((p, i) => { const g = groups.get(root[i]); if (g) g.push(p); else groups.set(root[i], [p]) })

    for (const members of groups.values()) {
      const built = this.island(members, world)
      if (!built) continue
      const placement = this.known.get(built.key) ?? next.get(built.key) ?? built.make()
      next.set(built.key, placement)
      out.push(placement)
    }
    this.known = next
    return out
  }

  /** Geometry for the room's arch clearance, including a dome this client does not draw. */
  static geometry(piece: BuildPiece, world: BuildWorld): SpaceBasePlacement | null {
    return new PlacementCache().island([piece], world)?.make() ?? null
  }

  private island(members: BuildPiece[], world: BuildWorld): { key: string; make(): SpaceBasePlacement } | null {
    const first = members[0]
    const kind = pieceKind(first.k)!
    if (kind.form === 'base') {
      const seed = seedOf(first)
      const key = `b|${first.k}|${first.x}|${first.y}|${first.z}|${first.r}|${seed}|${first.c ?? world.look}`
      return {
        key,
        make: () => {
          const generated = generateWorldSpaceBase(kind.archetype!, world.look, seed)
          const plan = first.c ? { ...generated, palette: ARCH_PALETTES[first.c] } : generated
          return {
            x: first.x, y: first.y, z: first.z, yaw: first.r, archetype: kind.archetype!, look: world.look, seed,
            footprintRadius: plan.footprintRadius, plinthRadius: 0, plan, landmark: true,
          }
        },
      }
    }
    // The lowest standing piece is the island's origin, the first built of two as low: its base is local y = 0, the ground.
    const solids = members.filter(p => pieceKind(p.k)!.form !== 'span')
    const origin = solids.length
      ? solids.reduce((a, b) => (b.y < a.y ? b : a))
      : first
    const spanOnly = !solids.length
    const ox = origin.x, oz = origin.z
    const oy = spanOnly ? Math.min(origin.y, origin.y2 ?? origin.y) : origin.y
    const oyaw = spanOnly ? 0 : origin.r
    const cos = Math.cos(oyaw), sin = Math.sin(oyaw), half = buildTileSize() / 2
    const toLocal = (x: number, y: number, z: number): Local => {
      const dx = tileDelta(x, ox), dz = tileDelta(z, oz)
      return [dx * cos - dz * sin, y - oy, dx * sin + dz * cos]
    }
    const nearest: Nearest = (at, to) => {
      const lx = at[0] - to.x, lz = at[2] - to.z
      if (Math.hypot(lx, lz) < half) return at
      // The world wraps along its own axes, not the island's.
      const dx = tileDelta(lx * cos + lz * sin, 0), dz = tileDelta(lz * cos - lx * sin, 0)
      return [to.x + dx * cos - dz * sin, at[1], to.z + dx * sin + dz * cos]
    }
    const depths = members.map(p => (p.g && pieceKind(p.k)!.make ? Math.round(fall(world, p, pieceRadius(p)) * 2) / 2 : 0))
    const fuse = !!buildFuse.value
    const key = `i|${fuse ? 'f' : 'p'}|${origin.c ?? world.look}|` + members.map((p, i) =>
      `${seedOf(p)},${p.k},${p.x},${p.y},${p.z},${p.r},${p.s},${p.g},${p.x2 ?? ''},${p.y2 ?? ''},${p.z2 ?? ''},${p.g2 ?? ''},${depths[i]}`).join('|')

    return {
      key,
      make: () => {
        const palette = origin.c ? ARCH_PALETTES[origin.c] : paletteForLook(world.look)
        let primitives: ArchPrimitive[] = []
        let reach = 8
        members.forEach((p, i) => {
          const k = pieceKind(p.k)!
          if (k.form === 'span') {
            const span = spanPrimitive(p, toLocal, nearest)
            primitives.push(span)
            for (const [x, , z] of endsOf(span)) reach = Math.max(reach, Math.hypot(x, z) + RAMP.halfWidth + 2)
            return
          }
          const s = pieceScale(p)
          const made = k.make!({ s, seed: Math.imul(seedOf(p) + 1, 2654435761) >>> 0, palette, depth: depths[i], grounded: p.g === 1 })
          const [lx, ly, lz] = toLocal(p.x, p.y, p.z)
          for (const prim of made) primitives.push(p === origin ? prim : movePrimitive(prim, lx, ly, lz, p.r - oyaw))
          reach = Math.max(reach, Math.hypot(tileDelta(p.x, ox), tileDelta(p.z, oz)) + k.radius * s + (p.g ? depths[i] * SKIRT_SPREAD + 2 : 0))
        })
        primitives = openRails(primitives, nearest)
        const plan: SpaceBasePlan = {
          archetype: 'geodesic-overpass',
          title: 'Player base', subtitle: '',
          seed: seedOf(origin), palette, primitives,
          footprintRadius: reach,
          scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
          // The collider is always the fused floor; the setting only chooses what is drawn.
          fuseDecks: true, fuseDrawn: fuse,
        }
        return {
          x: ox, y: oy, z: oz, yaw: oyaw, archetype: 'geodesic-overpass', look: world.look, seed: seedOf(origin),
          footprintRadius: reach, plinthRadius: 0, plan,
          ...(members.some(p => pieceKind(p.k)!.seabed) ? { underSea: true } : {}),
          ...(members.some(p => WORTH_FINDING.has(pieceKind(p.k)!.group)) ? { landmark: true } : {}),
        }
      },
    }
  }
}

/** A plan holding one piece about its own origin, for the preview a player moves before placing. */
export function previewPlan(piece: BuildPiece, world: BuildWorld): SpaceBasePlacement | null {
  return new PlacementCache().placements({ v: 1, n: piece.id + 1, pieces: [piece] }, world)[0] ?? null
}
