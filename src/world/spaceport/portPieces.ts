/**
 * Keep Rift's Spaceport launch pads, blast aprons, and Spoketown shuttle pad clear of player
 * pieces (#2184). Every exclusion disc derives from the Rift TrafficPlan and Spaceport site layout
 * (`site.ts`, `shuttle.ts`) rather than duplicated coordinates.
 */
import { wrapDelta } from '../../../shared/wrap'
import {
  pieceClearReason, pointClearReason, standingClearOf,
  type ClearDisc, type ClearZone,
} from '../../build/clearZone'
import type { BuildPiece, BuildWorld } from '../../build/playerBase'
import type { TrafficPlan } from '../riftTraffic/plan'
import { PAD_EDGE } from './shuttle'
import {
  BLAST_APRON_EDGE,
  HLS_APRON_RADIUS,
  HLS_LOCAL_POS,
  PROPELLANT_FARM_OFFSETS,
  canonical,
  portSite,
} from './site'

/** The portion of Rift's TrafficPlan needed to locate the port pads, blast apron, and shuttle pad. */
export type SpaceportPlan = Pick<TrafficPlan, 'port' | 'solar' | 'townPad'>

/** What build mode says when the Spaceport launch pads or blast apron need this spot. */
export const SPACEPORT_PADS_CLEAR = 'The launch pads and blast apron stay clear for ships.'
/** What build mode says when the Spoketown shuttle landing pad needs this spot. */
export const SHUTTLE_PAD_CLEAR = 'The shuttle pad stays clear for ships.'

/** Catch-arm and tower footprint around each Orbital Launch Mount (matches `collision.ts`). */
const MOUNT_CLEAR_RADIUS = 39
/** Beveled outer rim past `HLS_APRON_RADIUS` (matches `hlsCargoShip.ts`). */
const HLS_APRON_BEVEL = 4.5
/** Propellant sphere farm plinth clearance (matches `collision.ts`). */
const PROPELLANT_FARM_CLEAR_RADIUS = 15
/** Graded shuttle pad radius covering `PAD_EDGE` (9.25 m) and the 10 m graded pad in `apron.ts`. */
export const SHUTTLE_PAD_CLEAR_RADIUS = Math.ceil(PAD_EDGE)

const cachedZones = new WeakMap<SpaceportPlan, Map<number, readonly ClearZone[]>>()

/** Derive the Spaceport and Spoketown shuttle pad exclusion zones directly from the Rift plan. */
export function spaceportClearZones(plan: SpaceportPlan, size: number): readonly ClearZone[] {
  let bySize = cachedZones.get(plan)
  if (!bySize) cachedZones.set(plan, bySize = new Map())
  let zones = bySize.get(size)
  if (zones) return zones

  const yaw = Math.atan2(wrapDelta(plan.solar.x, plan.port.x, size), wrapDelta(plan.solar.z, plan.port.z, size))
  const site = portSite(plan.port, yaw, size, plan.townPad, 0)

  const origin = canonical(site, { x: 0, y: 0, z: 0 })
  const hls = canonical(site, { x: HLS_LOCAL_POS.x, y: 0, z: HLS_LOCAL_POS.z })
  const portDiscs: ClearDisc[] = [
    { x: origin.x, z: origin.z, radius: BLAST_APRON_EDGE },
    ...site.mounts.map(m => {
      const p = canonical(site, m)
      return { x: p.x, z: p.z, radius: MOUNT_CLEAR_RADIUS }
    }),
    ...site.pads.map(pad => {
      const p = canonical(site, pad)
      return { x: p.x, z: p.z, radius: SHUTTLE_PAD_CLEAR_RADIUS }
    }),
    { x: hls.x, z: hls.z, radius: HLS_APRON_RADIUS + HLS_APRON_BEVEL },
    ...PROPELLANT_FARM_OFFSETS.map(f => {
      const p = canonical(site, { x: f.x, y: 0, z: f.z })
      return { x: p.x, z: p.z, radius: PROPELLANT_FARM_CLEAR_RADIUS }
    }),
  ]

  const townPad = canonical(site, site.town)
  const shuttleDiscs: ClearDisc[] = [
    { x: townPad.x, z: townPad.z, radius: SHUTTLE_PAD_CLEAR_RADIUS },
  ]

  zones = [
    { reason: SPACEPORT_PADS_CLEAR, discs: portDiscs },
    { reason: SHUTTLE_PAD_CLEAR, discs: shuttleDiscs },
  ]
  bySize.set(size, zones)
  return zones
}

/** Why a point (grown by `radius`) is refused on the Spaceport pads, blast apron, or Spoketown shuttle pad, or null. */
export function spaceportPointReason(plan: SpaceportPlan, x: number, z: number, size: number, radius = 0): string | null {
  return pointClearReason(spaceportClearZones(plan, size), x, z, size, radius)
}

/** Why a piece is refused on the Spaceport pads, blast apron, or Spoketown shuttle pad, or null. */
export function pieceInSpaceportClear(plan: SpaceportPlan, piece: BuildPiece, world: BuildWorld, size: number): string | null {
  return pieceClearReason(spaceportClearZones(plan, size), piece, world, size)
}

/** The pieces that may stand clear of Rift's Spaceport pads, blast aprons, and Spoketown shuttle pad. */
export function standingBySpaceport(plan: SpaceportPlan, pieces: readonly BuildPiece[], world: BuildWorld, size: number): readonly BuildPiece[] {
  return standingClearOf(spaceportClearZones(plan, size), pieces, world, size).standing
}
