/**
 * The shape of a hillside cavern, as plain functions of position: its plan outline (used to
 * carve the ground and to clear scenery) and its rock field (used to mesh it).
 *
 * A cavern is a tunnel that runs into a hill from a mouth on the slope, bends, and opens into
 * a domed chamber with one rock pillar. Local coordinates: `s` metres into the hill along the
 * tunnel's axis from the mouth, `t` metres across it.
 *
 * Pure TypeScript, deterministic (see ../noise.ts), shared by the terrain pass and the mesher.
 */
import { smoothstep } from '../noise'
import { fanBed, poolFloor, springSurface, springSurfaces } from './springBed'
import { wrapDelta } from '../../../../shared/wrap'
import { type DeepPlan, deepFloorAt, deepLaneDistance, deepMiddle, deepPlanDistance, deepReachBoxes } from './deep/deepPlan'
import { deepBed, deepCavity, deepTop } from './deep/deepRock'
import { fbm3, noise3, smoothMax, smoothMin } from './field'

/** A rectangle of the height grid as it was before the cavern was carved into it. */
export interface GroundPatch {
  /** Grid index of the patch's first sample, and its size in samples. */
  ix0: number
  iz0: number
  nx: number
  nz: number
  /** Pre-carve heights and volcanic mask, row major: `[(iz - iz0) * nx + (ix - ix0)]`. */
  heights: Float32Array
  volcanic: Float32Array
}

/** Archetype of a carved hillside cavern or through-mountain tunnel (#288, #662). */
export type CavernArchetype = 'cavern' | 'tight-tunnel' | 'grand-cathedral'

/** Seed-selected geological opening cross-section profile (#705). */
export type OpeningProfile = 'arch' | 'cleft' | 'karst-ledge' | 'terrace' | 'catenary' | 'burrow'

/** Semantic role of a carved cavern placement (#705). */
export type CavernKind = 'cavern' | 'through-tunnel' | 'volcano-chamber' | 'lava-tube' | 'burrow'

/**
 * Welded branching subterranean side gallery and turnaround pocket carved off a parent cavern's
 * main bore or chamber inside the same Surface Nets volume and Rapier trimesh collider (#705 Phase 4).
 */
export interface CavernBranch {
  /** Parent cavern-local `(s, t)` fork origin on the main bore or chamber flank. */
  startS: number
  startT: number
  /** Unit direction vector of the branch gallery axis in parent `(s, t)` space. */
  dirS: number
  dirT: number
  /** Gallery length from fork origin to turnaround pocket centre (metres). */
  length: number
  /** Gallery half-width and crown height above the shared floor (metres). */
  halfWidth: number
  height: number
  /** Back turnaround pocket plan radius and crown height (metres). */
  pocketRadius: number
  pocketHeight: number
  /** Optional index of the parent primary branch in `c.branches` when this is a secondary sub-branch (#805). */
  parentBranchIndex?: number
  /** True when the terminal pocket is enlarged into a vaulted cathedral dome (#805). */
  cathedral?: boolean
}

/** One node along an interconnecting subterranean loop corridor in parent cavern `(s, t)` space (#805). */
export interface CavernLoopNode {
  s: number
  t: number
}

/**
 * Interconnecting subterranean loop / shortcut ring joining two distant passages or chambers
 * inside the same cavern volume so drivers can traverse full circuits instead of hitting dead ends (#805).
 */
export interface CavernLoop {
  /** Ordered polyline nodes in parent cavern `(s, t)` space (`points.length >= 2`). */
  points: readonly CavernLoopNode[]
  /** Gallery half-width in metres (>= 4.8 for wide vehicle clearance). */
  halfWidth: number
  /** Vault crown height above the shared floor in metres. */
  height: number
}

/**
 * Extra vaulted cathedral or junction chamber carved inside a cavern network (#805).
 */
export interface CavernChamber {
  /** Cavern-local `(s, t)` centre of the dome. */
  s: number
  t: number
  radiusLong: number
  radiusWide: number
  /** Alias for `radiusLong` used by Track C `skyAccess.ts` enclosure bounds. */
  long?: number
  /** Alias for `radiusWide` used by Track C `skyAccess.ts` enclosure bounds. */
  wide?: number
  height: number
  /** True when this dome is a tall vaulted cathedral chamber (>= 18 m). */
  cathedral?: boolean
  /** Optional standing natural rock pillar placed safely clear of the clear lane and turnaround room. */
  pillar?: { s: number; t: number; radius: number }
}

/**
 * Natural skylight chimney / ceiling vent opening from a deep chamber or gallery up through
 * the hillside surface so sunlight and sky light stream directly into the cavern (#805).
 * Exposed on `CavernPlacement.skylights` for lighting, sun shafts, and interior formations.
 */
export interface CavernSkylight {
  /** Depth of the bell-shaped vault leading into the narrower smoke vent. */
  funnel?: number
  /** Side of the bore on which the upper flue must stay clear of the tunnel roof. */
  boreSide?: 1 | -1
  /** Cavern-local `(s, t)` centre of the chimney throat. */
  s: number
  t: number
  /** Canonical world-space `(x, z)` centre of the skylight opening (metres). */
  worldX: number
  worldZ: number
  /** World-space aliases read by Track C `skyAccess.ts` / `sunReach.ts` skylight pooling. */
  x?: number
  z?: number
  /** Clear throat radius at ceiling level (metres; flares wider toward the hillside rim). */
  radius: number
  /** Floor height directly below the skylight (metres). */
  floorY: number
  /** Pre-carve terrain surface height at the skylight rim (metres). */
  rimY: number
}

export const OPENING_PROFILES: readonly OpeningProfile[] = ['arch', 'cleft', 'karst-ledge', 'terrace', 'catenary', 'burrow']

export interface OpeningStyleParams {
  profile: OpeningProfile
  asymmetry: number
  strataAngle: number
  lipStep: number
  fractureRibs: number
}

/**
 * Deterministically derive a distinct geological opening profile and structural asymmetry
 * from `(seed, kind, look)` so every cavern mouth has a unique silhouette
 * aligned with its host biome geology (#705).
 */
export function deriveOpeningParams(seed: number, kind: CavernKind, look: number): OpeningStyleParams {
  const s = seed >>> 0
  let pool: readonly OpeningProfile[]
  if (kind === 'volcano-chamber' || kind === 'lava-tube') {
    // Deep volcano chambers and lava tubes use dramatic tall catenary basalt vaults and angular volcanic clefts (#705 Phase 3).
    pool = ['catenary', 'cleft']
  } else if (kind === 'burrow') {
    // Cozy hillside burrows and regolith tubes use organic burrow, terrace, and cleft mouths (#705 Phase 4).
    pool = look === 1 || look === 6 || look === 9
      ? ['terrace', 'burrow', 'cleft']
      : look === 0 || look === 4 || look === 5
        ? ['cleft', 'burrow', 'terrace']
        : ['burrow', 'burrow', 'terrace', 'cleft']
  } else if (kind === 'through-tunnel') {
    pool = look === 0 || look === 5 || look === 9
      ? ['catenary', 'cleft', 'terrace', 'karst-ledge']
      : look === 2 || look === 4
        ? ['cleft', 'terrace', 'catenary', 'karst-ledge']
        : ['karst-ledge', 'terrace', 'cleft', 'catenary', 'arch']
  } else {
    pool = look === 0 || look === 5 || look === 9
      ? ['catenary', 'cleft', 'terrace', 'karst-ledge']
      : look === 2 || look === 4
        ? ['cleft', 'karst-ledge', 'terrace', 'catenary']
        : ['karst-ledge', 'burrow', 'cleft', 'terrace', 'arch']
  }
  const profile = pool[(s + (s >>> 7)) % pool.length]
  const sign = (s & 1) ? 1 : -1
  const asymMag = 0.16 + (((s >>> 3) & 31) / 31) * 0.24
  const strataSign = ((s >>> 8) & 1) ? 1 : -1
  const strataAngle = strataSign * (0.08 + (((s >>> 9) & 31) / 31) * 0.24)
  const isVolcano = kind === 'volcano-chamber' || kind === 'lava-tube'
  const lipStep = isVolcano
    ? 1.1 + (((s >>> 14) & 31) / 31) * 1.3
    : 0.8 + (((s >>> 14) & 31) / 31) * 1.4
  const fractureRibs = isVolcano
    ? 0.68 + (((s >>> 19) & 31) / 31) * 0.32
    : 0.3 + (((s >>> 19) & 31) / 31) * 0.65
  return {
    profile,
    asymmetry: sign * asymMag,
    strataAngle,
    lipStep,
    fractureRibs,
  }
}

/**
 * Grand Glacial Yeti home cavern village metadata (#1272): anchors the Yeti civilization directly
 * to the largest dry Glacial cave opening, with an enlarged vaulted interior hall, a natural rock
 * convection chimney straight above the interior hearth, and an outdoor welcome terrace.
 */
export interface YetiCaveSanctuary {
  /** Cavern-local `(s, t)` centre of the grand vaulted Yeti village hall. */
  hallS: number
  hallT: number
  /** Hall plan radii along `s`, across `t`, and ceiling crown height above floor (m). */
  hallLong: number
  hallWide: number
  hallHeight: number
  exitHalf: number
  exitHeight: number
  /** Cavern-local `(s, t)` of the interior central campfire hearth beneath the chimney. */
  hearthS: number
  hearthT: number
  /** Canonical world-space position of the interior central campfire hearth on the cavern floor. */
  hearthX: number
  hearthY: number
  hearthZ: number
  /** Natural rock convection chimney throat radius (m) and pre-carve exterior ridge rim height (m). */
  chimneyRadius: number
  chimneyRimY: number
  /** Packed incline from the meadow to the sill. Heights live in the terrain grid. */
  snowApproach?: { startS: number; startT: number; halfWidth: number }
  /** Outdoor welcome terrace world position right outside the grand cave mouth. */
  terraceX: number
  terraceY: number
  terraceZ: number
  /** Unit direction pointing outward from the outdoor terrace toward approaching visitors. */
  outX: number
  outZ: number
  /** Side sign (+1 or -1) of the interior village plaza relative to the main cavern centreline. */
  side: 1 | -1
}

export interface CavernPlacement {
  /** The entry mouth: where the tunnel's axis meets the slope, in canonical tile metres. */
  x: number
  z: number
  /** Floor height at the entry mouth. */
  y: number
  /** Unit vector into the hill/mountain, along the tunnel. */
  dirX: number
  dirZ: number
  /** Metres from entry mouth to chamber centre (single-mouth) or to exit mouth (through-tunnel). */
  length: number
  /** Sideways shift of the tunnel centreline: at the chamber (single-mouth) or mid-mountain (through-tunnel). */
  bend: number
  /** Tunnel half-width and crown height above its floor. */
  tunnelHalf: number
  tunnelHeight: number
  /** Chamber radii along and across the axis, and its crown height (0 for tight bores without a hall). */
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  /** How far the cut runs out in front of the entry mouth. */
  apron: number
  /** Distance along the axis where the hill first covers the tunnel's crown: the entry portal. */
  portal: number
  /** Centre and radius of everything the cavern touches, for clearing scenery. */
  centreX: number
  centreZ: number
  clearRadius: number
  seed: number
  /** Reversible real-hole trial (#705, caves/realHoles.ts): hill stays uncarved; cave owns its terrain cells. */
  realHole?: true
  /** True for the caves wholly under water, in a sea or a lake. */
  submerged?: boolean
  /** Semantic role of this carved placement (`'cavern'` when omitted, #705). */
  kind?: CavernKind
  /** Seed-selected geological mouth and gallery cross-section profile (`'arch'` when omitted, #705). */
  profile?: OpeningProfile
  /** Signed structural asymmetry (-1..1): leans cleft apexes, skews portal brows, shifts fracture ribs (#705). */
  asymmetry?: number
  /** Bedding/strata tilt angle in radians (-0.38..0.38) for stratified rock benches and overhang lintels (#705). */
  strataAngle?: number
  /** Stratified overhang / terrace step height in metres at the portal brow (#705). */
  lipStep?: number
  /** Intensity of vertical tectonic fracture ribs framing the portal cheeks (0..1, #705). */
  fractureRibs?: number
  /** The ground as it was before the carve, under and around the cavern. */
  ground: GroundPatch
  /** Archetype discriminator (`'cavern'` when omitted). */
  archetype?: CavernArchetype
  /** True for valley-to-valley through-mountain tunnels with open portals at both ends (#662). */
  through?: boolean
  /** Floor height at the exit mouth (`s = length`) for through-tunnels. */
  exitY?: number
  /** How far the cut runs out past the exit mouth into the far valley (defaults to `apron`). */
  exitApron?: number
  /** Distance along the axis where the mountain last covers the crown before the exit portal. */
  exitPortal?: number
  /** Axial position of the interior chamber centre along `[0, length]` (defaults to `length`). */
  chamberS?: number
  /** True when procedural crystal formations grow along the interior cave walls and vault (#662). */
  hasCrystals?: boolean
  /** Deterministic mineral palette index (0..3) for interior crystal clusters. */
  crystalTheme?: number
  /** A perched spring and its ceiling seep. Coordinates are canonical world metres. */
  mineralPool?: { x: number; z: number; radius: number; surface: number; fallX: number; fallZ: number }
  /** Recessed basalt basin on active volcanic worlds (#705). */
  magmaPool?: { x: number; z: number; radius: number; surface: number }
  /** Interior volcanic ember-basalt crack and magma bounce glow strength (0 for cold caverns, #705 Phase 3). */
  volcanicGlow?: number
  /**
   * A shallow rock shelter (#762, cliffShelter.ts): its roof reaches only a few metres past the
   * portal, so its rock darkens over that depth rather than a cavern's 16 m, and further.
   */
  shelter?: true
  /** Optional welded primary branching subterranean side galleries and turnaround pockets (#705, #805). */
  branches?: CavernBranch[]
  /** Optional secondary sub-branches forking off primary branches (#805). */
  subBranches?: CavernBranch[]
  /** Optional interconnecting subterranean loop / shortcut ring corridors (#805). */
  loops?: CavernLoop[]
  /** Optional extra vaulted cathedral/junction chambers with off-lane rock pillars (#805). */
  chambers?: CavernChamber[]
  /** The inland dome of a Mire tide grotto, also in chambers for rock, light and clearance. */
  tidalHall?: CavernChamber & { floorY: number; sea: number }
  /** Optional natural skylight chimneys punched upward through the hillside roof (#805). */
  skylights?: CavernSkylight[]
  /** Grand Glacial Yeti home cave sanctuary & natural rock convection chimney metadata (#1272). */
  yetiSanctuary?: YetiCaveSanctuary
  /** A great cave (#1999): passages, halls, ledges and pools as one plan with a floor of its own at every place. All its shape comes from here. */
  deep?: DeepPlan
  /** Rear extension of a single-mouth cave, sharing one heightfield floor with the original route (#748). */
  descent?: {
    startS: number
    levelS: number
    drop: number
    bend: number
    cathedral?: boolean
  }
}

/** True when this cavern is a deep volcano flank interior chamber or catenary lava tube (#705 Phase 3). */
export function isVolcanoChamber(c: CavernPlacement): boolean {
  return c.kind === 'volcano-chamber' || c.kind === 'lava-tube'
}

/** True when this cavern is an alpine or multi-biome hillside burrow / regolith tube (#705 Phase 4). */
export function isBurrow(c: CavernPlacement): boolean {
  return c.kind === 'burrow'
}

/**
 * Shallow recessed basalt basin drop (metres, >= 0) beneath `floorAt(c, s)` for an interior
 * volcanic magma pool (#705 Phase 3). Gentle sloped dish (<= 1.05 m deep, <= 16 deg rim slope)
 * so every vehicle drives straight back out onto the wide basalt shelf under its own power.
 */
export function magmaBasinDrop(c: CavernPlacement, x: number, z: number, size = 0): number {
  const mp = c.magmaPool
  if (!mp || !Number.isFinite(x + z)) return 0
  const dx = size > 0 ? wrapDelta(x, mp.x, size) : x - mp.x
  const dz = size > 0 ? wrapDelta(z, mp.z, size) : z - mp.z
  const outer = mp.radius + 2.6
  const d2 = dx * dx + dz * dz
  if (d2 >= outer * outer) return 0
  const r = Math.sqrt(d2)
  return 1.05 * smoothstep(outer, mp.radius * 0.42, r)
}

/**
 * Rest liquid surface of any interior volcano chamber magma pool covering `(x, z)`, or `fallback`
 * when outside (#705 Phase 3). Mirrors `springCavePoolSurfaceAt` so interior magma pools never
 * collide with outdoor `data.lava.pools` river/fall checks.
 */
export function cavernMagmaPoolSurfaceAt(
  caverns: readonly CavernPlacement[],
  x: number,
  z: number,
  fallback: number,
  size = 0,
): number {
  if (!Number.isFinite(x + z)) return fallback
  let y = fallback
  for (let i = 0; i < caverns.length; i++) {
    const mp = caverns[i].magmaPool
    if (!mp || mp.surface <= y) continue
    const dx = size > 0 ? wrapDelta(x, mp.x, size) : x - mp.x
    const dz = size > 0 ? wrapDelta(z, mp.z, size) : z - mp.z
    if (dx * dx + dz * dz < mp.radius * mp.radius) y = mp.surface
  }
  return y
}

/** A side pocket with its own solid floor. The main tunnel and small mineral
 * pools keep the original bed. The fall bearing already points at the wall. */
export function hasSpringFan(c: CavernPlacement): boolean {
  const p = c.mineralPool
  if (!p || !c.realHole || !c.branches?.length || c.magmaPool || c.yetiSanctuary || c.kind === 'burrow') return false
  if ((c.volcanicGlow ?? 0) > 0 || (c.through && c.chamberWide >= 19 && c.chamberLong >= 21)) return false
  return p.radius >= 8 && c.chamberLong >= 12 && c.chamberWide >= 10 && c.chamberHeight >= 10
}

export function keepSpringSurface(was: CavernPlacement, now: CavernPlacement) {
  if (hasSpringFan(now)) springSurfaces.set(now, springSurface(was))
}

// Shared by the rendered mesh, its Rapier triangles and the support query.
// The floor eases back to the authored grade before the gallery walls.
export function springBed(c: CavernPlacement, x: number, z: number, floor: number): number {
  const faces = springSurfaces.get(c)?.floor
  if (!faces) return springProfile(c, x, z, floor)
  const p = c.mineralPool!
  if ((x - p.x) ** 2 + (z - p.z) ** 2 >= (p.radius / 0.64) ** 2) return floor
  return poolFloor(c, faces, x, z) ?? Math.max(p.surface, springProfile(c, x, z, floor))
}

// Always mesh from the profile, even when a previous visit left a near
// floor ready for wheel and water queries on the page.
export function springProfile(c: CavernPlacement, x: number, z: number, floor: number): number {
  const p = c.mineralPool
  if (!p) return floor
  const dx = x - p.x, dz = z - p.z
  if (hasSpringFan(c)) {
    // placeSpring uses 64% of the side gallery radius. The original
    // floor continues through the pocket wall into the surrounding hill.
    const inside = p.radius / 0.64 - Math.hypot(dx, dz)
    if (inside <= 0) return floor
    const { s, t } = toLocal(c, x, z, { s: 0, t: 0 })
    const axisX = (p.fallX - p.x) / (0.56 * p.radius)
    const axisZ = (p.fallZ - p.z) / (0.56 * p.radius)
    const u = dx * axisX + dz * axisZ
    const v = dz * axisX - dx * axisZ
    const bed = p.surface + fanBed(c, u, v, clearLaneDistance(c, s, t) - CLEAR_LANE_HALF, floor - p.surface)
    return floor + (bed - floor) * smoothstep(0, 0.6, inside)
  }
  if (dx * dx + dz * dz >= p.radius ** 2) return floor
  const bankNoise = noise3(dx * 0.32, 1, dz * 0.32, c.seed)
  const d = Math.hypot(dx, dz) / (p.radius * (0.86 + bankNoise * 0.14))
  if (d >= 1) return floor
  const bank = smoothstep(0.18, 1, d)
  return (p.surface - 0.85) * (1 - bank) + floor * bank
}

/** Canonical coordinates. A single pass for both kinds on the wheel sampling path. */
export function cavernPoolAt(caverns: readonly CavernPlacement[], x: number, z: number, above: number) {
  let hit: CavernPlacement | undefined
  for (let i = 0; i < caverns.length; i++) {
    const c = caverns[i], p = c.magmaPool ?? c.mineralPool
    if (!p || p.surface <= above) continue
    const d2 = (x - p.x) ** 2 + (z - p.z) ** 2
    if (d2 >= (p.radius / 0.64) ** 2) continue
    if (hasSpringFan(c)) {
      const s = (x - c.x) * c.dirX + (z - c.z) * c.dirZ
      if (springBed(c, x, z, floorAt(c, s) + FLOOR_LIFT) >= p.surface) continue
    } else if (d2 >= p.radius ** 2) continue
    hit = c
    above = p.surface
  }
  return hit
}

/** Outside this plan distance from the cavity the ground is untouched. */
export const CAVERN_REACH = 26
/** The floor is cut level this far past the cavity's outline, so no ground cell shows inside the walls. */
export const FLOOR_MARGIN = 7
/** The carved pit's sides rise back toward the surface between FLOOR_MARGIN and here. */
export const PIT_EDGE = 14
/** In front of the portal the cavity's bottom lies this far under the ground, out of sight. */
export const UNDER_FLOOR = 1.2
/** Inside, the rock's own floor lies this far over the driven one and is what is seen. */
export const FLOOR_LIFT = 0.06

/**
 * How far the hill's surface is sunk where the hill is no higher than the cavern's floor: there
 * is nothing to roof over there, so the surface is put under the untouched ground, out of sight.
 * `burial` is the uncarved ground's height above the floor.
 */
export function openGroundSink(burial: number): number {
  return 2.5 * (1 - smoothstep(0.15, 1, burial))
}

/**
 * Half width (m) of the lane every cave keeps clear from its mouth to its far end (#705, the owner,
 * 14 December 2026: "You put a rock right in the middle of this tunnel"): the widest vehicle, the
 * Cyber Leviathan at 2.5 m across its belt, plus a margin either side. Held by
 * tests/world/cave-clear-lane-705.test.ts, which measures the vehicle from its drawn shape.
 */
export const CLEAR_LANE_HALF = 1.65
/** Height (m) of that lane above the floor: the Leviathan's roof, 2.81 m over the ground, and a margin. */
export const CLEAR_LANE_TOP = 3.15

/**
 * Plan distance (m) from (s, t) to the nearest clear-lane centre line: the main bore from the outer
 * end of its apron to the outer end of its exit apron, or to a single-mouth chamber's centre, whose
 * whole turnaround room counts as lane; and each side gallery from its fork to its pocket's centre.
 */
export function clearLaneDistance(c: CavernPlacement, s: number, t: number): number {
  if (c.deep) return deepLaneDistance(c.deep, s, t, CLEAR_LANE_HALF)
  const end = c.through || c.descent ? tunnelEndS(c) : hasChamber(c) ? chamberCentreS(c) : c.length
  const sc = s < -c.apron ? -c.apron : s > end ? end : s
  let d = Math.hypot(s - sc, t - centreline(c, sc))
  // A dead-end chamber's turnaround room is lane too: inside it this reads under CLEAR_LANE_HALF.
  const room = chamberTurnRoom(c)
  if (room) {
    const rd = Math.hypot(s - room.s, t - room.t) - TURN_ROOM_RADIUS + CLEAR_LANE_HALF
    if (rd < d) d = rd
  }
  const branches = c.branches
  if (branches) {
    for (let i = 0; i < branches.length; i++) {
      const b = branches[i]
      const u = (s - b.startS) * b.dirS + (t - b.startT) * b.dirT
      const uc = u < 0 ? 0 : u > b.length ? b.length : u
      const bd = Math.hypot(s - b.startS - uc * b.dirS, t - b.startT - uc * b.dirT)
      if (bd < d) d = bd
      if (b.pocketRadius >= TURN_ROOM_RADIUS + 2) {
        const roomDistance = Math.hypot(s - b.startS - b.length * b.dirS, t - b.startT - b.length * b.dirT)
          - TURN_ROOM_RADIUS + CLEAR_LANE_HALF
        if (roomDistance < d) d = roomDistance
      }
    }
  }
  const subBranches = c.subBranches
  if (subBranches) {
    for (let i = 0; i < subBranches.length; i++) {
      const b = subBranches[i]
      const u = (s - b.startS) * b.dirS + (t - b.startT) * b.dirT
      const uc = u < 0 ? 0 : u > b.length ? b.length : u
      const bd = Math.hypot(s - b.startS - uc * b.dirS, t - b.startT - uc * b.dirT)
      if (bd < d) d = bd
      if (b.pocketRadius >= TURN_ROOM_RADIUS + 2) {
        const roomDistance = Math.hypot(s - b.startS - b.length * b.dirS, t - b.startT - b.length * b.dirT)
          - TURN_ROOM_RADIUS + CLEAR_LANE_HALF
        if (roomDistance < d) d = roomDistance
      }
    }
  }
  const loops = c.loops
  if (loops) {
    for (let i = 0; i < loops.length; i++) {
      const pts = loops[i].points
      for (let j = 0; j + 1 < pts.length; j++) {
        const p = pts[j], q = pts[j + 1]
        const ds = q.s - p.s, dt = q.t - p.t, len2 = ds * ds + dt * dt
        const k = len2 > 0 ? Math.max(0, Math.min(1, ((s - p.s) * ds + (t - p.t) * dt) / len2)) : 0
        const ld = Math.hypot(s - p.s - k * ds, t - p.t - k * dt)
        if (ld < d) d = ld
      }
    }
  }
  const chambers = c.chambers
  if (chambers) {
    for (let i = 0; i < chambers.length; i++) {
      const ch = chambers[i]
      const rd = Math.hypot(s - ch.s, t - ch.t) - TURN_ROOM_RADIUS + CLEAR_LANE_HALF
      if (rd < d) d = rd
    }
  }
  return d
}

/** Plan radius (m) of a chamber pillar's flared foot at the floor, with its noise and rounding. */
export const PILLAR_FOOT = 5.5

/**
 * Radius (m) of the turnaround room every dead-end chamber keeps clear round its centre (#705: a
 * driver who goes into a dead end gets back out facing forward, in the widest vehicle). The Cyber
 * Leviathan turns round in a few full-lock moves inside a clear circle of 6.5 m at its roof height;
 * 1.5 m more allows for the wall's relief. Held by tests/world/cave-clear-lane-705.test.ts.
 */
export const TURN_ROOM_RADIUS = 8

/** Centre (local s, t) of a chamber's turnaround room: every single-mouth chamber has one. */
export function chamberTurnRoom(c: CavernPlacement): { s: number; t: number } | null {
  if (c.through || !hasChamber(c)) return null
  const cs = chamberCentreS(c)
  return { s: cs, t: centreline(c, cs) }
}

/**
 * Where something of plan radius `radius` can stand in a single-mouth chamber outside its turnaround
 * room and `wallGap` inside its wall: the first spot on a ring round the room, from the flank on
 * side `sideSign` round to the back. Null where the chamber is too small. Depends only on the
 * chamber's own size, so branches attached later do not move it.
 */
export function besideTurnRoom(c: CavernPlacement, radius: number, wallGap: number, sideSign: number, margin = 0): { s: number; t: number } | null {
  const room = chamberTurnRoom(c)
  if (!room) return null
  const d = TURN_ROOM_RADIUS + radius + margin
  for (let k = 0; k <= 9; k++) {
    const a = (Math.PI / 2) * (1 - k / 9)
    const s = room.s + d * Math.cos(a), t = room.t + sideSign * d * Math.sin(a)
    const es = (s - room.s) / c.chamberLong, et = (t - room.t) / c.chamberWide
    const chamberDist = (Math.sqrt(es * es + et * et) - 1) * Math.min(c.chamberLong, c.chamberWide)
    if (chamberDist <= -(radius + wallGap)) return { s, t }
  }
  return null
}

/** Per placement, with the fields the spot depends on: finders reuse one candidate object. */
const pillarCache = new WeakMap<CavernPlacement, { key: string; at: { s: number; t: number } | null }>()

/**
 * Local (s, t) of a chamber's standing rock pillar, or null where the chamber has none.
 *
 * A single-mouth chamber keeps a pillar only where it stands free: its flared foot outside the
 * turnaround room and a metre inside the wall (besideTurnRoom). No chamber built today is big
 * enough, so none has one (#705: the pillar was the "rock right in the middle" of the owner's
 * complaint, and then the thing a vehicle could not turn round past). A burrow never has one. A
 * through-cave's pillars stand on its flanks, clear of the lane by construction.
 */
export function chamberPillarLocal(c: CavernPlacement): { s: number; t: number } | null {
  if (!hasChamber(c) || isBurrow(c) || c.yetiSanctuary) return null
  if (c.through) {
    const cs = chamberCentreS(c)
    const sideSign = Math.sign(c.bend || 1)
    return { s: cs + c.chamberLong * 0.18, t: centreline(c, cs) - sideSign * Math.max(c.tunnelHalf + 4.8, c.chamberWide * 0.56) }
  }
  const key = `${c.length}|${c.chamberS}|${c.bend}|${c.chamberLong}|${c.chamberWide}`
  const hit = pillarCache.get(c)
  if (hit && hit.key === key) return hit.at
  const at = besideTurnRoom(c, PILLAR_FOOT, 1, -Math.sign(c.bend || 1))
  pillarCache.set(c, { key, at })
  return at
}

/** Axial end of the cut tunnel spine (`length` for single-mouth, `length + exitApron` for through-tunnels). */
export function tunnelEndS(c: CavernPlacement): number {
  return c.through ? c.length + (c.exitApron ?? c.apron) : c.length
}

/** Axial position of the interior chamber centre (`chamberS` when set, else `length`). */
export function chamberCentreS(c: CavernPlacement): number {
  return c.chamberS ?? c.length
}

/** True when this cavern carves a widened interior chamber (false for tight through-bores). */
export function hasChamber(c: CavernPlacement): boolean {
  return c.chamberLong > 0.5 && c.chamberWide > 0.5 && c.chamberHeight > 0.5
}

/**
 * True when this cavern builds its own lifted rock floor inside the chamber (active volcanic
 * chambers with glowing floor fissures or a recessed magma pool). Cold caverns and cliff shelters
 * extend their walls UNDER_FLOOR below the driven terrain heightfield so the terrain clipmap
 * itself is one continuous seamless floor with zero 6 cm ledge or material seam at the mouth.
 */
export function hasLiftedRockFloor(c: CavernPlacement): boolean {
  return Boolean(c.magmaPool || (c.volcanicGlow !== undefined && c.volcanicGlow > 0) || isVolcanoChamber(c))
}

/** Depth of the cavity's bottom under the driven floor at `s`: hidden under the terrain everywhere on cold caverns/shelters, or lifting gently deep inside glowing volcano chambers. */
function bottomAt(c: CavernPlacement, s: number): number {
  // A real-hole trial cavern (realHoles.ts) has no lowered heightfield under it: its rock floor sits
  // right at the drivable floor from the outer end of each apron in.
  if (c.realHole) return -FLOOR_LIFT
  if (!hasLiftedRockFloor(c)) return UNDER_FLOOR
  const entryOpen = smoothstep(c.portal + 10, c.portal + 3, s)
  const exitOpen = c.through && c.exitPortal !== undefined
    ? smoothstep(c.exitPortal - 10, c.exitPortal - 3, s)
    : 0
  const open = entryOpen > exitOpen ? entryOpen : exitOpen
  return -FLOOR_LIFT + (UNDER_FLOOR + FLOOR_LIFT) * open
}
/** Rock kept between the highest crown and the top of the meshed volume. */
export const VOLUME_HEADROOM = 12

/** What the two below read of a cave: where its toe is, and the unit vector into the hill. */
export type CaveFrame = Pick<CavernPlacement, 'x' | 'z' | 'dirX' | 'dirZ'>
/** Local coordinates of a world position: `s` into the hill, `t` across. */
export function toLocal(c: CaveFrame, x: number, z: number, out: { s: number; t: number }): { s: number; t: number } {
  const dx = x - c.x, dz = z - c.z
  out.s = dx * c.dirX + dz * c.dirZ
  out.t = -dx * c.dirZ + dz * c.dirX
  return out
}

/** Room taken by a cave, or left free behind a spring (springCaveLayout.ts): its middle and its radius, metres. */
export type CaveRoom = Pick<CavernPlacement, 'centreX' | 'centreZ' | 'clearRadius'>

/** Whether a cave of this size keeps `pad` metres from every cave that stands, and from the room the springs keep. */
export function clearOfCaves(
  { size, springRooms }: { size: number; springRooms?: readonly CaveRoom[] }, existing: readonly CaveRoom[], x: number, z: number, clearRadius: number, pad: number,
): boolean {
  for (const rooms of [existing, springRooms ?? []]) {
    for (let i = 0; i < rooms.length; i++) {
      const dx = wrapDelta(x, rooms[i].centreX, size), dz = wrapDelta(z, rooms[i].centreZ, size), reach = rooms[i].clearRadius + clearRadius + pad
      if (dx * dx + dz * dz < reach * reach) return false
    }
  }
  return true
}

/** World position of local coordinates. */
export function toWorld(c: CaveFrame, s: number, t: number, out: { x: number; z: number }): { x: number; z: number } {
  out.x = c.x + s * c.dirX - t * c.dirZ
  out.z = c.z + s * c.dirZ + t * c.dirX
  return out
}

/** Sideways position of the tunnel's centreline at `s`. */
export function centreline(c: CavernPlacement, s: number): number {
  if (c.deep) return deepMiddle(c.deep, s)
  if (c.through) {
    if (s <= 0 || s >= c.length) return 0
    const bell = Math.sin((s / Math.max(1, c.length)) * Math.PI)
    return c.bend * bell * bell
  }
  const descent = c.descent
  const end = descent ? chamberCentreS(c) : c.length
  const original = c.bend * smoothstep(end * 0.2, end * 0.9, s)
  return descent ? original + descent.bend * smoothstep(descent.startS, descent.levelS, s) : original
}

function roundedRise(distance: number): number {
  // Round both grade changes over 16 m. On a 4 m grid even a diagonal
  // triangle then interpolates the floor to within a centimetre.
  const halfBlend = 8
  if (distance <= -halfBlend) return 0
  if (distance >= halfBlend) return distance
  return (distance + halfBlend) ** 2 / (4 * halfBlend)
}

/**
 * Shared floor profile for the heightfield, rock mesh and collider. A great cave (`deep`) has a floor of its own at every place, so it
 * needs `t` too; without it the caller gets the middle of its first passage.
 */
export function floorAt(c: CavernPlacement, s: number, t?: number): number {
  if (c.deep) return deepFloorAt(c.deep, s, t ?? deepMiddle(c.deep, s))
  const descent = c.descent
  const originalEnd = descent ? chamberCentreS(c) : c.length
  const along = roundedRise(s) - roundedRise(s - originalEnd)
  if (c.through && c.exitY !== undefined) {
    const grade = (c.exitY - c.y) / Math.max(1, c.length)
    return c.y + grade * along
  }
  const slope = isVolcanoChamber(c) ? -0.015 : isBurrow(c) ? -0.012 : -0.02
  const drop = descent ? descent.drop * smoothstep(descent.startS, descent.levelS, s) : 0
  return c.y + slope * along - drop
}

/** A through cave keeps the original far passage. Ease the enlarged
 * entrance back to that bore behind the hearth. */
function towardExit(c: CavernPlacement, s: number): number {
  const a = c.yetiSanctuary
  return a && c.through ? smoothstep(a.hallS, a.hallS + a.hallLong, s) : 0
}

function tunnelHeightAt(c: CavernPlacement, s: number) {
  const a = c.yetiSanctuary
  return a ? c.tunnelHeight + (a.exitHeight - c.tunnelHeight) * towardExit(c, s) : c.tunnelHeight
}

/** Tunnel half-width at `s`: flared a quarter wider at each open mouth. */
function tunnelHalfAt(c: CavernPlacement, s: number): number {
  const entryFlare = smoothstep(10, -4, s)
  const exitFlare = c.through ? smoothstep(c.length - 10, c.length + 4, s) : 0
  const flare = entryFlare > exitFlare ? entryFlare : exitFlare
  const a = c.yetiSanctuary
  const half = a ? c.tunnelHalf + (a.exitHalf - c.tunnelHalf) * towardExit(c, s) : c.tunnelHalf
  return half * (1 + 0.25 * flare)
}

/** Plan distance (metres) from `(s, t)` to a single branching side gallery and its back turnaround pocket. */
export function branchPlanDistance(b: CavernBranch, s: number, t: number): number {
  const ds = s - b.startS, dt = t - b.startT
  const u = ds * b.dirS + dt * b.dirT
  const v = -ds * b.dirT + dt * b.dirS
  const uc = u < 0 ? 0 : u > b.length ? b.length : u
  const du = u - uc
  const tube = Math.sqrt(du * du + v * v) - b.halfWidth
  const pu = u - b.length
  const pocket = Math.sqrt(pu * pu + v * v) - b.pocketRadius
  return tube < pocket ? tube : pocket
}

/** Plan distance (metres) from `(s, t)` to an interconnecting loop polyline gallery. */
export function loopPlanDistance(loop: CavernLoop, s: number, t: number): number {
  const pts = loop.points
  let minDist2 = Infinity
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i], q = pts[i + 1]
    const ds = q.s - p.s, dt = q.t - p.t
    const len2 = ds * ds + dt * dt
    const k = len2 > 0 ? Math.max(0, Math.min(1, ((s - p.s) * ds + (t - p.t) * dt) / len2)) : 0
    const dx = s - (p.s + k * ds), dz = t - (p.t + k * dt)
    const d2 = dx * dx + dz * dz
    if (d2 < minDist2) minDist2 = d2
  }
  return Math.sqrt(minDist2) - loop.halfWidth
}

/** Plan distance (metres) from `(s, t)` to an extra vaulted chamber dome. */
export function chamberPlanDistance(ch: CavernChamber, s: number, t: number): number {
  const es = (s - ch.s) / ch.radiusLong
  const et = (t - ch.t) / ch.radiusWide
  return (Math.sqrt(es * es + et * et) - 1) * Math.min(ch.radiusLong, ch.radiusWide)
}

/** Total subterranean passage length (main bore + chamber + primary branches + sub-branches + loops), metres. */
export function cavernTotalLength(c: CavernPlacement): number {
  let total = c.length + (hasChamber(c) ? c.chamberLong : 0)
  for (const b of c.branches ?? []) total += b.length + b.pocketRadius
  for (const b of c.subBranches ?? []) total += b.length + b.pocketRadius
  for (const loop of c.loops ?? []) {
    for (let i = 0; i + 1 < loop.points.length; i++) {
      const a = loop.points[i], b = loop.points[i + 1]
      total += Math.hypot(b.s - a.s, b.t - a.t)
    }
  }
  return total
}

/**
 * Plan distance to the cavity's outline in metres: negative inside the tunnel, chamber, or any
 * welded side branch, sub-branch, loop corridor, or vaulted dome, positive outside. Without the
 * rock's relief, so it is cheap and smooth.
 */
export function planDistance(c: CavernPlacement, s: number, t: number): number {
  if (c.deep) return deepPlanDistance(c.deep, s, t)
  const endS = tunnelEndS(c)
  const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
  const ds = s - sc
  const dt = t - centreline(c, sc)
  let d = Math.sqrt(ds * ds + dt * dt) - tunnelHalfAt(c, sc)
  if (hasChamber(c)) {
    const cs = chamberCentreS(c)
    const ct = centreline(c, cs)
    const es = (s - cs) / c.chamberLong, et = (t - ct) / c.chamberWide
    const chamber = (Math.sqrt(es * es + et * et) - 1) * Math.min(c.chamberLong, c.chamberWide)
    if (chamber < d) d = chamber
  }
  const branches = c.branches
  if (branches && branches.length > 0) {
    for (let i = 0; i < branches.length; i++) {
      const bd = branchPlanDistance(branches[i], s, t)
      if (bd < d) d = bd
    }
  }
  const subBranches = c.subBranches
  if (subBranches && subBranches.length > 0) {
    for (let i = 0; i < subBranches.length; i++) {
      const bd = branchPlanDistance(subBranches[i], s, t)
      if (bd < d) d = bd
    }
  }
  const loops = c.loops
  if (loops && loops.length > 0) {
    for (let i = 0; i < loops.length; i++) {
      const ld = loopPlanDistance(loops[i], s, t)
      if (ld < d) d = ld
    }
  }
  const chambers = c.chambers
  if (chambers && chambers.length > 0) {
    for (let i = 0; i < chambers.length; i++) {
      const cd = chamberPlanDistance(chambers[i], s, t)
      if (cd < d) d = cd
    }
  }
  return d
}

/** Slack added to a reach before boxing it, far above any rounding in `planDistance` (#840). */
const PLAN_REACH_PAD = 1e-6
let planReachFilter = true

/**
 * Tests only: turn the `planReachBoxes` filter off so a world can be built the slow way and compared
 * with the fast one (#840). The filter never changes a result, so nothing else should call this.
 */
export function setPlanReachFilter(on: boolean): void { planReachFilter = on }

/**
 * Boxes in the cavern's own frame, `[s0, t0, s1, t1]` each, that together hold every point whose
 * `planDistance` is under `reach` (#840). The grid scans that place and cut a cavern ask the full
 * distance of every cell in a square round the whole network, and nearly all of those cells are far
 * from any of it; `outsidePlanReach` answers those without the distance. The result of a scan is the
 * same with or without it: a point outside every box is at `reach` or further by construction, each
 * part of the cavity being a true distance to a segment, a circle or a scaled ellipse.
 * Anything not finite yields a box that holds every point, so such a cavern is scanned in full.
 */
export function planReachBoxes(c: CavernPlacement, reach: number): number[] {
  const r = reach + PLAN_REACH_PAD
  if (c.deep) return deepReachBoxes(c.deep, r)
  const out: number[] = []
  const everything = () => { out.push(-Infinity, -Infinity, Infinity, Infinity) }
  // The bore: within tunnelHalfAt's widest flare of a centreline that stays between 0 and its bends.
  const endS = tunnelEndS(c)
  const h = Math.abs(c.tunnelHalf) * 1.25 + r
  const descentBend = c.through ? 0 : c.descent?.bend ?? 0
  const lo = Math.min(0, c.bend) + Math.min(0, descentBend), hi = Math.max(0, c.bend) + Math.max(0, descentBend)
  out.push(-c.apron - h, lo - h, endS + h, hi + h)
  const ellipse = (cs: number, ct: number, long: number, wide: number) => {
    const m = Math.min(long, wide)
    if (!(m > 0)) return everything()
    const k = 1 + r / m
    out.push(cs - long * k, ct - wide * k, cs + long * k, ct + wide * k)
  }
  if (hasChamber(c)) {
    const cs = chamberCentreS(c)
    ellipse(cs, centreline(c, cs), c.chamberLong, c.chamberWide)
  }
  const branch = (b: CavernBranch) => {
    // branchPlanDistance measures in (u, v), the offset turned and scaled by the direction's length.
    const k = b.dirS * b.dirS + b.dirT * b.dirT
    if (!(k > 0)) return everything()
    const es = b.startS + b.dirS * b.length / k, et = b.startT + b.dirT * b.length / k
    const pad = (Math.max(b.halfWidth, b.pocketRadius) + r) / Math.sqrt(k)
    out.push(Math.min(b.startS, es) - pad, Math.min(b.startT, et) - pad, Math.max(b.startS, es) + pad, Math.max(b.startT, et) + pad)
  }
  for (const b of c.branches ?? []) branch(b)
  for (const b of c.subBranches ?? []) branch(b)
  for (const loop of c.loops ?? []) {
    if (loop.points.length < 2) continue
    let s0 = Infinity, t0 = Infinity, s1 = -Infinity, t1 = -Infinity
    for (const p of loop.points) {
      if (!(p.s === p.s) || !(p.t === p.t)) { s0 = t0 = -Infinity; s1 = t1 = Infinity; break }
      if (p.s < s0) s0 = p.s
      if (p.s > s1) s1 = p.s
      if (p.t < t0) t0 = p.t
      if (p.t > t1) t1 = p.t
    }
    const pad = loop.halfWidth + r
    out.push(s0 - pad, t0 - pad, s1 + pad, t1 + pad)
  }
  for (const ch of c.chambers ?? []) ellipse(ch.s, ch.t, ch.radiusLong, ch.radiusWide)
  return out
}

/** True when `(s, t)` lies outside every box of `planReachBoxes`, so its `planDistance` is at least that reach. */
export function outsidePlanReach(boxes: readonly number[], s: number, t: number): boolean {
  if (!planReachFilter) return false
  for (let i = 0; i < boxes.length; i += 4) {
    // Written so that a coordinate or bound that is not a number counts as inside.
    if (!(s < boxes[i] || s > boxes[i + 2] || t < boxes[i + 1] || t > boxes[i + 3])) return false
  }
  return true
}

/**
 * The grid columns and rows that can hold a cell inside `boxes`, as `[ix0, iz0, ix1, iz1]` clipped to
 * the scan's own window (#840). A cell outside it is outside every box, so a scan may start and stop
 * here instead of walking its whole square. One cell of slack each way covers the rounding.
 */
export function planReachWindow(
  c: CavernPlacement, boxes: readonly number[], cell: number, half: number,
  ix0: number, iz0: number, ix1: number, iz1: number,
): [number, number, number, number] {
  if (!planReachFilter) return [ix0, iz0, ix1, iz1]
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < boxes.length; i += 4) {
    for (let k = 0; k < 4; k++) {
      const s = boxes[i + (k & 1 ? 2 : 0)], t = boxes[i + (k & 2 ? 3 : 1)]
      const x = c.x + s * c.dirX - t * c.dirZ, z = c.z + s * c.dirZ + t * c.dirX
      // A corner that is not a finite point leaves the window as it was.
      if (!Number.isFinite(x) || !Number.isFinite(z)) return [ix0, iz0, ix1, iz1]
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (z < z0) z0 = z
      if (z > z1) z1 = z
    }
  }
  return [
    Math.max(ix0, Math.floor((x0 + half) / cell) - 1), Math.max(iz0, Math.floor((z0 + half) / cell) - 1),
    Math.min(ix1, Math.ceil((x1 + half) / cell) + 1), Math.min(iz1, Math.ceil((z1 + half) / cell) + 1),
  ]
}

/**
 * The span of `t` the boxes cover on the line `s`, as `[lo, hi]`; `lo > hi` when none reaches it (#840).
 * A point on that line outside the span is outside every box. Given the cavern and the reach the
 * boxes were made for, the bore's own box (the first) is replaced by the bore on that line exactly:
 * its centreline there, give or take its half width and the reach, as planDistance measures it.
 */
export function planReachSpan(
  boxes: readonly number[], s: number, out: [number, number], c?: CavernPlacement, reach = 0,
): [number, number] {
  out[0] = Infinity
  out[1] = -Infinity
  if (!planReachFilter) { out[0] = -Infinity; out[1] = Infinity; return out }
  let first = 0
  if (c && !c.deep) {
    first = 4
    const endS = tunnelEndS(c)
    const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
    const mid = centreline(c, sc), h = tunnelHalfAt(c, sc) + reach + PLAN_REACH_PAD
    // Past the bore's end it is a disc round that end; a value that is not a number keeps everything.
    if (!(Math.abs(s - sc) > h)) {
      const lo = mid - h, hi = mid + h
      out[0] = lo === lo ? lo : -Infinity
      out[1] = hi === hi ? hi : Infinity
    }
  }
  for (let i = first; i < boxes.length; i += 4) {
    if (s < boxes[i] || s > boxes[i + 2]) continue
    // A bound that is not a number widens the span to everything.
    const lo = boxes[i + 1], hi = boxes[i + 3]
    if (!(lo >= out[0])) out[0] = lo === lo ? lo : -Infinity
    if (!(hi <= out[1])) out[1] = hi === hi ? hi : Infinity
  }
  return out
}

/** Height of the pre-carve ground at a world position, on the collider's own triangles. */
export function groundBefore(c: CavernPlacement, cell: number, half: number, x: number, z: number): number {
  return samplePatch(c.ground, c.ground.heights, cell, half, x, z, true)
}

/** Read a patch layer at a world position: on the collider's triangles, or bilinear. Clamped to the patch. */
export function samplePatch(g: GroundPatch, layer: Float32Array, cell: number, half: number, x: number, z: number, triangles: boolean): number {
  let gx = (x + half) / cell - g.ix0
  let gz = (z + half) / cell - g.iz0
  gx = !Number.isFinite(gx) || gx < 0 ? 0 : gx > g.nx - 1.0001 ? g.nx - 1.0001 : gx
  gz = !Number.isFinite(gz) || gz < 0 ? 0 : gz > g.nz - 1.0001 ? g.nz - 1.0001 : gz
  const ix = Math.floor(gx), iz = Math.floor(gz)
  const fx = gx - ix, fz = gz - iz
  const i = iz * g.nx + ix
  const h00 = layer[i], h10 = layer[i + 1], h01 = layer[i + g.nx], h11 = layer[i + g.nx + 1]
  if (!triangles) {
    const a = h00 + (h10 - h00) * fx, b = h01 + (h11 - h01) * fx
    return a + (b - a) * fz
  }
  // The same anti-diagonal split as HeightSampler.heightAt and the Rapier heightfield.
  return fx + fz <= 1
    ? h00 + (h10 - h00) * fx + (h01 - h00) * fz
    : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
}

/** What the rock field found at a point, for shading: see `rockField`. */
export interface RockSample {
  /** The field: positive in rock, negative in air, metres near the surface. */
  value: number
  /** 1 where the surface here is the hill's own skin, 0 where it is cave wall, lip or pillar. */
  skin: number
}

/**
 * Evaluate the cross-section SDF for a profiled tunnel opening above `tubeBase` (#705).
 * Shared verbatim by `rockField()` and `rockFieldColumn()` so Surface Nets meshing and per-vertex
 * skin/normal queries match to floating-point precision.
 */
function profiledTubeAbove(
  profile: OpeningProfile | undefined,
  asym: number,
  strataSin: number,
  lipStep: number,
  ds: number,
  dt: number,
  across: number,
  half: number,
  dy: number,
  tubeH: number,
  tubeScale: number,
): number {
  const v = dy / tubeH
  if (!profile || profile === 'arch') {
    if (asym === 0) {
      const ea = across / half
      return (Math.sqrt(ea * ea + v * v) - 1) * tubeScale
    }
    const dtEff = dt - asym * 0.22 * smoothstep(0.2, 1.0, v) * half
    const ea = Math.sqrt(ds * ds + dtEff * dtEff) / half
    return (Math.sqrt(ea * ea + v * v) - 1) * tubeScale
  }
  if (profile === 'cleft') {
    // Angular tilted cliff fissure: keeps lower vehicle corridor wide while tapering upward into an off-centre apex.
    const shear = asym * 0.44 * smoothstep(0.32, 1.0, v) * half
    const dtEff = dt - shear
    const ea = Math.sqrt(ds * ds + dtEff * dtEff) / half
    const apexBoost = 1 + Math.min(0.14, 0.85 / Math.max(1, tubeH)) * (1 - smoothstep(0, 0.72, Math.abs(dtEff) / half))
    const ey = dy / (tubeH * apexBoost)
    return (Math.pow(Math.pow(ea, 1.72) + Math.pow(ey, 1.72), 1 / 1.72) - 1) * tubeScale
  }
  if (profile === 'karst-ledge') {
    // Stratified flat-lintel overhang: square-shouldered horizontal limestone slab tilted gently by strataAngle.
    const ea = across / half
    const uClamped = Math.max(-1, Math.min(1, dt / half))
    const tilt = 1 + strataSin * 0.14 * uClamped
    const ey = dy / (tubeH * tilt)
    return (Math.pow(Math.pow(ea, 3.4) + Math.pow(ey, 3.4), 1 / 3.4) - 1) * tubeScale
  }
  if (profile === 'terrace') {
    // Stepped bedrock shelf: asymmetric cantilevered capstone on one cheek, lower undercut ledge on the other.
    const ea = across / half
    const side = asym >= 0 ? 1 : -1
    const step = 1 + Math.min(0.18, lipStep * 0.08) * smoothstep(-0.25, 0.45, (dt / half) * side)
    const ey = dy / (tubeH * step)
    return (Math.pow(Math.pow(ea, 2.75) + Math.pow(ey, 2.75), 1 / 2.75) - 1) * tubeScale
  }
  if (profile === 'catenary') {
    // Tall basalt/lava-tube pointed vault with wide stable base and subtly leaned gothic crest.
    const dtEff = dt - asym * 0.22 * smoothstep(0.25, 1.0, v) * half
    const ea = Math.sqrt(ds * ds + dtEff * dtEff) / half
    const crownH = tubeH + Math.min(0.8, tubeH * 0.08)
    const ey = dy / crownH
    return (Math.pow(Math.pow(ea, 1.85) + Math.pow(ey, 1.42), 1 / 1.62) - 1) * tubeScale
  }
  // 'burrow': organic wider-haunched hillside hollow with scalloped asymmetric brow.
  const uClamped = Math.max(-1, Math.min(1, dt / half))
  const haunch = 1 + 0.09 * Math.sin(Math.PI * Math.min(1, v))
  const ea = across / (half * haunch)
  const ey = dy / (tubeH * (1 + asym * 0.14 * uClamped))
  return (Math.pow(Math.pow(ea, 2.35) + Math.pow(ey, 2.35), 1 / 2.35) - 1) * tubeScale
}

/**
 * Stratified bedding planes and portal-cheek fracture ribs added to cavern walls above the floor (#705).
 * Returns 0 for legacy placements that omit `profile`/`strataAngle`/`fractureRibs`.
 */
function geologicalWallRelief(
  c: CavernPlacement,
  s: number,
  t: number,
  y: number,
  strataCos: number,
  strataSin: number,
  ribStrength: number,
  portalProx: number,
): number {
  if (!c.profile && !c.fractureRibs && !c.strataAngle) return 0
  // Tilted horizontal strata ledges (subtle stepped sedimentary/granite bands).
  const strataCoord = (y * strataCos + t * strataSin) * 0.42
  const strataWave = Math.sin(strataCoord * Math.PI * 2 + (c.seed & 63) * 0.1)
  const strataAmp = c.profile === 'karst-ledge' || c.profile === 'terrace' ? 0.34 : 0.2
  // Vertical tectonic fracture ribs framing the portal cheeks.
  const ribWave = ribStrength > 0 && portalProx > 0
    ? ribStrength * portalProx * 0.42 * Math.sin(t * 0.72 + s * 0.22 + (c.seed & 31) * 0.2)
    : 0
  if (isVolcanoChamber(c)) {
    // Fluted ribbed lava-tube walls and cooled basalt flow ledges running throughout the vault (#705 Phase 3).
    const flute = 0.42 * Math.sin(s * 0.36 + t * 0.22 + (c.seed & 31) * 0.2)
    const columnJoint = 0.22 * Math.sin(t * 0.92 + (c.seed & 15) * 0.35)
    const lavaBench = 0.26 * Math.sin(y * 1.15 + s * 0.06 + (c.seed & 7) * 0.4)
    return strataAmp * strataWave + ribWave + flute + columnJoint + lavaBench
  }
  if (isBurrow(c)) {
    // Organic earthen/karst burrow scallops and root/strata ribbing along cozy hillside walls (#705 Phase 4).
    const scallop = 0.24 * Math.sin(s * 0.44 + y * 0.52 + (c.seed & 31) * 0.17)
    return strataAmp * strataWave + ribWave + scallop
  }
  if (c.loops?.length && !c.yetiSanctuary) {
    // Bedding breaks along larger vertical joints. Keep the modulation
    // in the shared field so the drawn ledges and the collider agree.
    const bed = noise3(s * 0.19, y * 0.7, t * 0.19, c.seed + 33)
    const block = noise3(s * 0.24, y * 0.07, t * 0.24, c.seed + 18)
    return strataAmp * strataWave + ribWave + bed * 0.58 + block * 0.54
  }
  return strataAmp * strataWave + ribWave
}

/**
 * How far a wall's ledges and ribs stand out, 0 to 1, `hill` metres under the hill's surface. At the mouth of a cave
 * under water, and of a chamber with a magma pool, they fade out toward the lip. The rock is meshed at a metre and
 * its ledges lie 2.4 m apart, so where they met the hill at a low angle the lip was drawn as a row of teeth, on Fire
 * as pale slivers half in the sun (#1383).
 */
function ledgesUnder(c: CavernPlacement, hill: number): number {
  return c.submerged || c.magmaPool ? smoothstep(0.5, 4.5, hill) : 1
}

/** Air kept round the clear lane beyond its own size, m: the rock is meshed on a grid as wide as a metre, which rounds a corner off. */
const LANE_AIR = 0.5

/**
 * The cavity after its relief. Scallops, ledges and ribs together can swell two metres into a bore, and now and then
 * they met in the driving lane: a knob of rock at a truck's window height in a burrow's mouth (#542). The lane is air.
 * `bare`: the cavity before the relief. `across`, `up`: metres from the lane's centre line and above the floor.
 */
function besideLane(bare: number, cavity: number, across: number, up: number): number {
  const side = across - CLEAR_LANE_HALF - LANE_AIR, over = up - CLEAR_LANE_TOP - LANE_AIR
  const lane = side > over ? side : over
  return cavity > lane && cavity > bare ? (bare > lane ? bare : lane) : cavity
}

function carveBranch(b: CavernBranch, s: number, t: number, y: number, tubeTopBase: number, cavity: number): number {
  const bds = s - b.startS, bdt = t - b.startT
  const u = bds * b.dirS + bdt * b.dirT
  const v = -bds * b.dirT + bdt * b.dirS
  const uc = u < 0 ? 0 : u > b.length ? b.length : u
  const acrossB = Math.hypot(u - uc, v)
  const bTubeH = b.height - FLOOR_LIFT
  const bTubeScale = Math.min(b.halfWidth, b.height)
  let bTube: number
  if (y >= tubeTopBase) {
    const ea = acrossB / b.halfWidth
    const ey = (y - tubeTopBase) / bTubeH
    bTube = (Math.pow(Math.pow(ea, 2.2) + Math.pow(ey, 2.2), 1 / 2.2) - 1) * bTubeScale
  } else bTube = acrossB - b.halfWidth
  const pr = Math.hypot(u - b.length, v)
  const pNorm = pr / b.pocketRadius
  const pScale = Math.min(b.pocketRadius, b.pocketHeight)
  let bPocket: number
  if (y >= tubeTopBase) {
    const eyP = (y - tubeTopBase) / b.pocketHeight
    bPocket = (Math.sqrt(pNorm * pNorm + eyP * eyP) - 1) * pScale
  } else bPocket = pr - b.pocketRadius
  const bCav = smoothMin(bTube, bPocket, 2.2)
  return smoothMin(cavity, bCav, 2.4)
}

/**
 * The rock field at a world position. `ground` is the hill's surface height there (already
 * lowered wherever the caller wants the skin to dive under the terrain). The hill with the
 * tunnel, chamber and their relief cut out and a pillar left standing: every join is rounded,
 * so the surface has no crease anywhere.
 */
export function rockField(c: CavernPlacement, s: number, t: number, y: number, ground: number, out: RockSample): RockSample {
  const hill = ground - y
  // High in the air nothing below can reach the surface.
  if (hill < -6) { out.value = hill; out.skin = 0; return out }
  if (c.deep) {
    const cavity = deepCavity(c.deep, c.seed, s, t, y - FLOOR_LIFT)
    out.value = smoothMin(hill, cavity, 1.4)
    out.skin = smoothstep(0.4, 2.2, cavity - hill)
    return out
  }

  // Tunnel: profiled opening on the floor, with upright walls below floor level and round ends.
  const endS = tunnelEndS(c)
  const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
  const ds = s - sc
  const dt = t - centreline(c, sc)
  const across = Math.sqrt(ds * ds + dt * dt)
  const half = tunnelHalfAt(c, sc)
  const floor = floorAt(c, sc)
  const asym = c.asymmetry ?? 0
  const strataAngle = c.strataAngle ?? 0
  const strataCos = Math.cos(strataAngle)
  const strataSin = Math.sin(strataAngle)
  const lipStep = c.lipStep ?? 1.2
  const ribStrength = c.fractureRibs ?? 0
  const tubeBase = floor - bottomAt(c, sc)
  const tubeTopBase = floor + FLOOR_LIFT
  const height = tunnelHeightAt(c, sc)
  const tubeH = height - FLOOR_LIFT
  const tubeScale = Math.min(half, height)
  const tube = y >= tubeTopBase
    ? profiledTubeAbove(c.profile, asym, strataSin, lipStep, ds, dt, across, half, y - tubeTopBase, tubeH, tubeScale)
    : across - half

  // Chamber: half an ellipsoid on the floor (present for single-mouth caverns and grand cathedrals;
  // omitted for tight exploratory through-bores).
  let cavity = tube
  const withChamber = hasChamber(c)
  const cs = chamberCentreS(c)
  const ct = withChamber ? centreline(c, cs) : 0
  if (withChamber) {
    const chamberFloor = floor
    const es = (s - cs) / c.chamberLong, et = (t - ct) / c.chamberWide
    const plan2 = es * es + et * et
    const planScale = Math.min(c.chamberLong, c.chamberWide)
    let chamber: number
    if (y >= chamberFloor + FLOOR_LIFT) {
      const ey = (y - chamberFloor - FLOOR_LIFT) / c.chamberHeight
      chamber = (Math.sqrt(plan2 + ey * ey) - 1) * Math.min(planScale, c.chamberHeight)
    } else chamber = (Math.sqrt(plan2) - 1) * planScale
    // One floor under both, cut after they are joined: rounding two floors together would dig a
    // trench across the chamber's doorway.
    cavity = smoothMin(tube, chamber, 3)
  }
  const branches = c.branches
  if (branches && branches.length > 0) {
    for (let bi = 0; bi < branches.length; bi++) cavity = carveBranch(branches[bi], s, t, y, tubeTopBase, cavity)
  }
  const subBranches = c.subBranches
  if (subBranches && subBranches.length > 0) {
    for (let bi = 0; bi < subBranches.length; bi++) cavity = carveBranch(subBranches[bi], s, t, y, tubeTopBase, cavity)
  }
  const loops = c.loops
  if (loops && loops.length > 0) {
    for (let li = 0; li < loops.length; li++) {
      const loop = loops[li]
      const acrossL = loopPlanDistance(loop, s, t) + loop.halfWidth
      const lH = loop.height - FLOOR_LIFT
      const lScale = Math.min(loop.halfWidth, loop.height)
      const lTube = y >= tubeTopBase
        ? (Math.pow(Math.pow(acrossL / loop.halfWidth, 2.2) + Math.pow((y - tubeTopBase) / lH, 2.2), 1 / 2.2) - 1) * lScale
        : acrossL - loop.halfWidth
      cavity = smoothMin(cavity, lTube, 2.4)
    }
  }
  const extraChambers = c.chambers
  if (extraChambers && extraChambers.length > 0) {
    const chFloorTop = floor + FLOOR_LIFT
    for (let ci = 0; ci < extraChambers.length; ci++) {
      const ch = extraChambers[ci]
      const esC = (s - ch.s) / ch.radiusLong, etC = (t - ch.t) / ch.radiusWide
      const p2 = esC * esC + etC * etC
      const pScale = Math.min(ch.radiusLong, ch.radiusWide)
      const chSdf = y >= chFloorTop
        ? (Math.sqrt(p2 + ((y - chFloorTop) / ch.height) ** 2) - 1) * Math.min(pScale, ch.height)
        : (Math.sqrt(p2) - 1) * pScale
      cavity = smoothMin(cavity, chSdf, 2.8)
    }
  }
  const skylights = c.skylights
  if (skylights && skylights.length > 0) {
    const capY = floor + 3.5
    for (let si = 0; si < skylights.length; si++) {
      const sk = skylights[si]
      const r = Math.hypot(s - sk.s, t - sk.t)
      if (r > sk.radius * 1.6 + 8) continue
      const span = Math.max(4, sk.rimY - capY)
      const frac = y <= capY ? 0 : y >= sk.rimY ? 1 : (y - capY) / span
      const effR = ventRadius(sk.radius, frac, sk.funnel ?? 0, s - sk.s, t - sk.t)
      const chimney = smoothMax(ventWall(sk, frac, dt, r - effR), capY - y, 1.5)
      cavity = smoothMin(cavity, chimney, 2.0)
    }
  }
  const under = tubeBase - y
  if (under > cavity) cavity = under
  // Deep in the rock the surface is out of reach: skip the relief.
  if (cavity > 6 && hill > 6) { out.value = cavity < hill ? cavity : hill; out.skin = 0; return out }
  // Relief: broad scallops, strata ledges, portal fracture ribs and hand-sized pitting. Only
  // where it can move the surface: it is most of the cost of a sample.
  // It fades out at the floor, which stays the level plane the wheels are on.
  const lift = smoothstep(0.2, 2.6, y - floor)
  if (lift > 0 && cavity < 4.5 && cavity > -4.5) {
    const entryProx = 1 - smoothstep(2, 14, Math.abs(s - c.portal))
    const exitProx = c.through && c.exitPortal !== undefined ? 1 - smoothstep(2, 14, Math.abs(s - c.exitPortal)) : 0
    const portalProx = entryProx > exitProx ? entryProx : exitProx
    cavity = besideLane(cavity, cavity + lift * (c.yetiSanctuary ? .5 : 1) * (
      1.15 * fbm3(s * 0.085, y * 0.11, t * 0.085, c.seed, 3)
      + 0.3 * noise3(s * 0.31, y * 0.31, t * 0.31, c.seed + 977)
      + ledgesUnder(c, hill) * geologicalWallRelief(c, s, t, y, strataCos, strataSin, ribStrength, portalProx)
    ), across, y - floor)
  }

  // Natural rock pillar(s) left standing inside the chamber, offset cleanly away from the driving centreline.
  if (withChamber) {
    const sideSign = Math.sign(c.bend || 1)
    // The pillar stands clear of the drive lane (chamberPillarLocal); a grand cathedral's stand on
    // the side flanks of the vaulted hall so the through-mountain drive lane stays wide open.
    const pillarAt = chamberPillarLocal(c)
    const ps = pillarAt ? s - pillarAt.s : 100
    const pt = pillarAt ? t - pillarAt.t : 100
    const pr2 = ps * ps + pt * pt
    if (pr2 < 81) {
      const pr = Math.sqrt(pr2)
      let pu = (y - floor) / c.chamberHeight
      pu = pu < -0.1 ? -0.1 : pu > 1.1 ? 1.1 : pu
      const flare = (2 * pu - 1) * (2 * pu - 1)
      const pillar = 1.9 + 2.6 * flare * flare + 0.5 * noise3(s * 0.2, y * 0.16, t * 0.2, c.seed + 311) - pr
      cavity = smoothMax(cavity, pillar, 2)
    }
    if (c.through && !c.yetiSanctuary && c.chamberWide >= 14) {
      const ps2 = s - (cs - c.chamberLong * 0.20)
      const pt2 = t - (ct + sideSign * Math.max(c.tunnelHalf + 4.8, c.chamberWide * 0.58))
      const pr2b = ps2 * ps2 + pt2 * pt2
      if (pr2b < 81) {
        const pr = Math.sqrt(pr2b)
        let pu = (y - floor) / c.chamberHeight
        pu = pu < -0.1 ? -0.1 : pu > 1.1 ? 1.1 : pu
        const flare = (2 * pu - 1) * (2 * pu - 1)
        const pillar = 1.7 + 2.4 * flare * flare + 0.5 * noise3(s * 0.2, y * 0.16, t * 0.2, c.seed + 547) - pr
        cavity = smoothMax(cavity, pillar, 2)
      }
    }
  }
  if (extraChambers && extraChambers.length > 0) {
    for (let ci = 0; ci < extraChambers.length; ci++) {
      const ch = extraChambers[ci]
      const pil = ch.pillar
      if (!pil) continue
      const psC = s - pil.s, ptC = t - pil.t
      const pr2c = psC * psC + ptC * ptC
      if (pr2c < 81) {
        const pr = Math.sqrt(pr2c)
        let pu = (y - floor) / ch.height
        pu = pu < -0.1 ? -0.1 : pu > 1.1 ? 1.1 : pu
        const flare = (2 * pu - 1) * (2 * pu - 1)
        const pillar = pil.radius + 1.8 * flare * flare + 0.45 * noise3(s * 0.2, y * 0.16, t * 0.2, c.seed + 719 + ci * 31) - pr
        cavity = smoothMax(cavity, pillar, 2)
      }
    }
  }

  // The hill is cut where the tunnel leaves it and nothing is added round the mouth: the uncarved cliff runs right
  // up to the lip, and smoothMin carves an inward bevel into it. Until #1383 the caves under water, the tide grottos
  // and the magma chambers still wore a band of rock here, a shell standing clear of its own hillside.
  out.value = smoothMin(hill, cavity, c.yetiSanctuary ? 1.4 + 2.6 * smoothstep(.5, 3, y - floor) : 1.4)
  // Skin where the cavity is not near the surface.
  out.skin = smoothstep(0.4, c.yetiSanctuary ? 5 : 2.2, cavity - hill)
  return out
}

const COL_MAX_BR = 16
const colBrEa = new Float64Array(COL_MAX_BR)
const colBrInvH = new Float64Array(COL_MAX_BR)
const colBrTubeScale = new Float64Array(COL_MAX_BR)
const colBrTubeBelow = new Float64Array(COL_MAX_BR)
const colBrPNorm2 = new Float64Array(COL_MAX_BR)
const colBrInvPH = new Float64Array(COL_MAX_BR)
const colBrPScale = new Float64Array(COL_MAX_BR)
const colBrPBelow = new Float64Array(COL_MAX_BR)

const COL_MAX_LP = 8
const colLpEa = new Float64Array(COL_MAX_LP)
const colLpInvH = new Float64Array(COL_MAX_LP)
const colLpScale = new Float64Array(COL_MAX_LP)
const colLpBelow = new Float64Array(COL_MAX_LP)

const COL_MAX_CH = 8
const colChP2 = new Float64Array(COL_MAX_CH)
const colChInvH = new Float64Array(COL_MAX_CH)
const colChScale = new Float64Array(COL_MAX_CH)
const colChBelow = new Float64Array(COL_MAX_CH)
const colChPilR = new Float64Array(COL_MAX_CH)
const colChPilPr = new Float64Array(COL_MAX_CH)
const colChPilSeed = new Int32Array(COL_MAX_CH)
const colChHasPil = new Uint8Array(COL_MAX_CH)

const COL_MAX_SK = 8
// Share one profile between point queries and the mesher's column sampler.
function ventRadius(radius: number, frac: number, flare: number, ds: number, dt: number) {
  if (!flare) return radius * (1 + .24 * frac * frac)
  const rim = Math.atan2(dt, ds)
  const wear = .44 * Math.sin(3 * rim + frac) + .21 * Math.cos(7 * rim - frac * 4)
  return radius + wear + flare * (1 - smoothstep(.08, .5, frac)) + 1.25 * smoothstep(.82, 1, frac)
}

// Leave the bell open over the fire. As it narrows, round the near wall
// away from the bore so the 4 m snow bevel and wall relief cannot cut
// into the ridge above the centreline, even where the tunnel bends.
function ventWall(sk: CavernSkylight, frac: number, across: number, wall: number) {
  if (!sk.boreSide || frac <= .35) return wall
  const shoulder = 4.5 - sk.boreSide * across
  return wall + (smoothMax(wall, shoulder, 3) - wall) * smoothstep(.35, .78, frac)
}

const colSkIndex = new Uint8Array(COL_MAX_SK)
const colSkR = new Float64Array(COL_MAX_SK)
const colSkRadius = new Float64Array(COL_MAX_SK)
const colSkRimY = new Float64Array(COL_MAX_SK)
const colSkSpan = new Float64Array(COL_MAX_SK)

/**
 * Sample an entire vertical voxel column of `rockField` at fixed `(s, t)`, hoisting all
 * column-invariant geometry (centreline, floor, tunnel/chamber plan terms, pillar distance)
 * out of the `y` loop and skipping unused `skin` smoothsteps.
 */
export function rockFieldColumn(
  c: CavernPlacement, s: number, t: number, y0: number, voxel: number, ny: number,
  ground: number, out: Float32Array, start: number, stride: number,
): void {
  if (c.deep) {
    const top = deepTop(c.deep, c.seed, s, t) + FLOOR_LIFT, bed = deepBed(c.deep, c.seed, s, t) + FLOOR_LIFT
    for (let j = 0, fi = start; j < ny; j++, fi += stride) {
      const y = y0 + j * voxel, hill = ground - y
      out[fi] = hill < -6 || y > top ? hill : smoothMin(hill, y < bed ? bed + 12 - y : deepCavity(c.deep, c.seed, s, t, y - FLOOR_LIFT), 1.4)
    }
    return
  }
  const endS = tunnelEndS(c)
  const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
  const ds = s - sc
  const dt = t - centreline(c, sc)
  const across = Math.sqrt(ds * ds + dt * dt)
  const half = tunnelHalfAt(c, sc)
  const floor = floorAt(c, sc)
  const tubeBase = floor - bottomAt(c, sc)
  const tubeTopBase = floor + FLOOR_LIFT
  const height = tunnelHeightAt(c, sc)
  const tubeH = height - FLOOR_LIFT
  const tubeScale = Math.min(half, height)
  const tubeBelow = across - half
  const asym = c.asymmetry ?? 0
  const strataAngle = c.strataAngle ?? 0
  const strataCos = Math.cos(strataAngle)
  const strataSin = Math.sin(strataAngle)
  const lipStep = c.lipStep ?? 1.2
  const ribStrength = c.fractureRibs ?? 0
  const profile = c.profile

  const withChamber = hasChamber(c)
  const cs = chamberCentreS(c)
  const ct = withChamber ? centreline(c, cs) : 0
  const es = withChamber ? (s - cs) / c.chamberLong : 0
  const et = withChamber ? (t - ct) / c.chamberWide : 0
  const plan2 = es * es + et * et
  const planScale = withChamber ? Math.min(c.chamberLong, c.chamberWide) : 1
  const chamberScale = withChamber ? Math.min(planScale, c.chamberHeight) : 1
  const chamberBelow = withChamber ? (Math.sqrt(plan2) - 1) * planScale : 1e6
  const chamberFloorTop = floor + FLOOR_LIFT
  const invChamberH = withChamber ? 1 / c.chamberHeight : 0

  // Hoist column-invariant branch, sub-branch, loop, extra-chamber, and skylight geometry into
  // module-level scratch arrays (zero per-column heap allocations across 20k+ columns).
  let maxColTop = tubeBelow <= 12 ? tubeTopBase + tubeH + 9 : -1e9
  if (withChamber && chamberBelow <= 12) {
    const chTop = chamberFloorTop + c.chamberHeight + 9
    if (chTop > maxColTop) maxColTop = chTop
  }
  let nBr = 0
  const pushColBranch = (b: CavernBranch) => {
    const bds = s - b.startS, bdt = t - b.startT
    const u = bds * b.dirS + bdt * b.dirT
    const v = -bds * b.dirT + bdt * b.dirS
    const uc = u < 0 ? 0 : u > b.length ? b.length : u
    const acrossB = Math.hypot(u - uc, v)
    const pr = Math.hypot(u - b.length, v)
    const tubeBelowB = acrossB - b.halfWidth
    const pBelow = pr - b.pocketRadius
    // Columns more than 12 m outside both gallery and pocket cannot move the smoothMin surface.
    if (tubeBelowB > 12 && pBelow > 12) return
    if (nBr >= COL_MAX_BR) return
    const pn = pr / b.pocketRadius
    colBrEa[nBr] = Math.pow(acrossB / b.halfWidth, 2.2)
    colBrInvH[nBr] = 1 / (b.height - FLOOR_LIFT)
    colBrTubeScale[nBr] = Math.min(b.halfWidth, b.height)
    colBrTubeBelow[nBr] = tubeBelowB
    colBrPNorm2[nBr] = pn * pn
    colBrInvPH[nBr] = 1 / b.pocketHeight
    colBrPScale[nBr] = Math.min(b.pocketRadius, b.pocketHeight)
    colBrPBelow[nBr] = pBelow
    if (tubeBelowB <= 12) {
      const bt = tubeTopBase + (b.height - FLOOR_LIFT) + 9
      if (bt > maxColTop) maxColTop = bt
    }
    if (pBelow <= 12) {
      const pt = chamberFloorTop + b.pocketHeight + 9
      if (pt > maxColTop) maxColTop = pt
    }
    nBr++
  }
  if (c.branches) for (let i = 0; i < c.branches.length; i++) pushColBranch(c.branches[i])
  if (c.subBranches) for (let i = 0; i < c.subBranches.length; i++) pushColBranch(c.subBranches[i])

  let nLp = 0
  if (c.loops) {
    for (let i = 0; i < c.loops.length && nLp < COL_MAX_LP; i++) {
      const loop = c.loops[i]
      const below = loopPlanDistance(loop, s, t)
      if (below > 12) continue
      const acrossL = below + loop.halfWidth
      colLpEa[nLp] = Math.pow(acrossL / loop.halfWidth, 2.2)
      colLpInvH[nLp] = 1 / (loop.height - FLOOR_LIFT)
      colLpScale[nLp] = Math.min(loop.halfWidth, loop.height)
      colLpBelow[nLp] = below
      const lt = tubeTopBase + (loop.height - FLOOR_LIFT) + 9
      if (lt > maxColTop) maxColTop = lt
      nLp++
    }
  }

  let nCh = 0
  if (c.chambers) {
    for (let ci = 0; ci < c.chambers.length && nCh < COL_MAX_CH; ci++) {
      const ch = c.chambers[ci]
      const esC = (s - ch.s) / ch.radiusLong, etC = (t - ch.t) / ch.radiusWide
      const p2 = esC * esC + etC * etC
      const pScale = Math.min(ch.radiusLong, ch.radiusWide)
      const below = (Math.sqrt(p2) - 1) * pScale
      const pil = ch.pillar
      const pr2c = pil ? (s - pil.s) ** 2 + (t - pil.t) ** 2 : 100
      const hasPil = Boolean(pil && pr2c < 81)
      if (below > 12 && !hasPil) continue
      colChP2[nCh] = p2
      colChInvH[nCh] = 1 / ch.height
      colChScale[nCh] = Math.min(pScale, ch.height)
      colChBelow[nCh] = below
      colChPilR[nCh] = pil ? pil.radius : 0
      colChPilPr[nCh] = hasPil ? Math.sqrt(pr2c) : 0
      colChPilSeed[nCh] = c.seed + 719 + ci * 31
      colChHasPil[nCh] = hasPil ? 1 : 0
      const ct = chamberFloorTop + ch.height + 9
      if (ct > maxColTop) maxColTop = ct
      nCh++
    }
  }

  let nSk = 0
  const skyCapY = floor + 3.5
  if (c.skylights) {
    for (let si = 0; si < c.skylights.length && nSk < COL_MAX_SK; si++) {
      const sk = c.skylights[si]
      const r = Math.hypot(s - sk.s, t - sk.t)
      if (r > sk.radius * 1.6 + 8) continue
      colSkIndex[nSk] = si
      colSkR[nSk] = r
      colSkRadius[nSk] = sk.radius
      colSkRimY[nSk] = sk.rimY
      colSkSpan[nSk] = Math.max(4, sk.rimY - skyCapY)
      nSk++
    }
  }

  const nearMainTube = tubeBelow <= 12
  const nearMainChamber = withChamber && chamberBelow <= 12
  const sideSign = Math.sign(c.bend || 1)
  const pillarAt = withChamber ? chamberPillarLocal(c) : null
  const ps = pillarAt ? s - pillarAt.s : 100
  const pt = pillarAt ? t - pillarAt.t : 100
  const pr2 = ps * ps + pt * pt
  const nearPillar = withChamber && pr2 < 81
  const pr = nearPillar ? Math.sqrt(pr2) : 0

  const hasSecondPillar = withChamber && !!c.through && !c.yetiSanctuary && c.chamberWide >= 14
  const ps2 = hasSecondPillar ? s - (cs - c.chamberLong * 0.20) : 100
  const pt2 = hasSecondPillar ? t - (ct + sideSign * Math.max(c.tunnelHalf + 4.8, c.chamberWide * 0.58)) : 100
  const pr2b = ps2 * ps2 + pt2 * pt2
  const nearPillar2 = hasSecondPillar && pr2b < 81
  const prB = nearPillar2 ? Math.sqrt(pr2b) : 0

  const entryProx = 1 - smoothstep(2, 14, Math.abs(s - c.portal))
  const exitProx = c.through && c.exitPortal !== undefined ? 1 - smoothstep(2, 14, Math.abs(s - c.exitPortal)) : 0
  const portalProx = entryProx > exitProx ? entryProx : exitProx
  const s085 = s * 0.085, t085 = t * 0.085
  const s31 = s * 0.31, t31 = t * 0.31
  const s20 = s * 0.2, t20 = t * 0.2

  const floorRelief = floor + 0.2
  let fi = start
  for (let j = 0; j < ny; j++, fi += stride) {
    const y = y0 + j * voxel
    const hill = ground - y
    if (hill < -6) {
      for (; j < ny; j++, fi += stride) out[fi] = ground - (y0 + j * voxel)
      break
    }
    const tube = !nearMainTube
      ? tubeBelow
      : y >= tubeTopBase
        ? profiledTubeAbove(profile, asym, strataSin, lipStep, ds, dt, across, half, y - tubeTopBase, tubeH, tubeScale)
        : tubeBelow
    let cavity = tube
    if (nearMainChamber) {
      let chamber: number
      if (y >= chamberFloorTop) {
        const ey = (y - chamberFloorTop) * invChamberH
        chamber = (Math.sqrt(plan2 + ey * ey) - 1) * chamberScale
      } else chamber = chamberBelow
      cavity = smoothMin(tube, chamber, 3)
    }
    for (let bi = 0; bi < nBr; bi++) {
      const tb = colBrTubeBelow[bi]
      const pb = colBrPBelow[bi]
      const cut = cavity + 2.4
      if (tb >= cut && pb >= cut) continue
      let bMin = 1e6
      if (tb < cut) {
        const yOff = y - tubeTopBase
        if (yOff <= 0) bMin = tb
        else {
          const vn = yOff * colBrInvH[bi]
          if ((vn - 1) * colBrTubeScale[bi] < cut) {
            bMin = (Math.pow(colBrEa[bi] + Math.pow(vn, 2.2), 1 / 2.2) - 1) * colBrTubeScale[bi]
          }
        }
      }
      if (pb < cut) {
        const yOff = y - chamberFloorTop
        let bPocket: number
        if (yOff <= 0) bPocket = pb
        else {
          const vn = yOff * colBrInvPH[bi]
          bPocket = (vn - 1) * colBrPScale[bi] < cut
            ? (Math.sqrt(colBrPNorm2[bi] + vn * vn) - 1) * colBrPScale[bi]
            : 1e6
        }
        bMin = bMin < 1e5 ? smoothMin(bMin, bPocket, 2.2) : bPocket
      }
      if (bMin < cut) cavity = smoothMin(cavity, bMin, 2.4)
    }
    for (let li = 0; li < nLp; li++) {
      const lb = colLpBelow[li]
      const cut = cavity + 2.4
      if (lb >= cut) continue
      const yOff = y - tubeTopBase
      let lTube: number
      if (yOff <= 0) lTube = lb
      else {
        const vn = yOff * colLpInvH[li]
        if ((vn - 1) * colLpScale[li] >= cut) continue
        lTube = (Math.pow(colLpEa[li] + Math.pow(vn, 2.2), 1 / 2.2) - 1) * colLpScale[li]
      }
      if (lTube < cut) cavity = smoothMin(cavity, lTube, 2.4)
    }
    for (let ci = 0; ci < nCh; ci++) {
      const cb = colChBelow[ci]
      const cut = cavity + 2.8
      if (cb >= cut) continue
      const chSdf = y >= chamberFloorTop
        ? (Math.sqrt(colChP2[ci] + ((y - chamberFloorTop) * colChInvH[ci]) ** 2) - 1) * colChScale[ci]
        : cb
      if (chSdf < cut) cavity = smoothMin(cavity, chSdf, 2.8)
    }
    for (let si = 0; si < nSk; si++) {
      const rimY = colSkRimY[si]
      const frac = y <= skyCapY ? 0 : y >= rimY ? 1 : (y - skyCapY) / colSkSpan[si]
      const sk = c.skylights![colSkIndex[si]]
      const effR = ventRadius(colSkRadius[si], frac, sk.funnel ?? 0, s - sk.s, t - sk.t)
      const chimney = smoothMax(ventWall(sk, frac, dt, colSkR[si] - effR), skyCapY - y, 1.5)
      cavity = smoothMin(cavity, chimney, 2.0)
    }
    const under = tubeBase - y
    if (under > cavity) cavity = under
    if (cavity > 6 && hill > 6) { out[fi] = cavity < hill ? cavity : hill; continue }
    if (y > floorRelief && cavity < 4.5 && cavity > -4.5) {
      const lift = smoothstep(0.2, 2.6, y - floor)
      cavity = besideLane(cavity, cavity + lift * (c.yetiSanctuary ? .5 : 1) * (
        1.15 * fbm3(s085, y * 0.11, t085, c.seed, 3)
        + 0.3 * noise3(s31, y * 0.31, t31, c.seed + 977)
        + ledgesUnder(c, hill) * geologicalWallRelief(c, s, t, y, strataCos, strataSin, ribStrength, portalProx)
      ), across, y - floor)
    }
    if (nearPillar) {
      let pu = (y - floor) * invChamberH
      pu = pu < -0.1 ? -0.1 : pu > 1.1 ? 1.1 : pu
      const flare = (2 * pu - 1) * (2 * pu - 1)
      const pillar = 1.9 + 2.6 * flare * flare + 0.5 * noise3(s20, y * 0.16, t20, c.seed + 311) - pr
      cavity = smoothMax(cavity, pillar, 2)
    }
    if (nearPillar2) {
      let pu = (y - floor) * invChamberH
      pu = pu < -0.1 ? -0.1 : pu > 1.1 ? 1.1 : pu
      const flare = (2 * pu - 1) * (2 * pu - 1)
      const pillar = 1.7 + 2.4 * flare * flare + 0.5 * noise3(s20, y * 0.16, t20, c.seed + 547) - prB
      cavity = smoothMax(cavity, pillar, 2)
    }
    for (let ci = 0; ci < nCh; ci++) {
      if (!colChHasPil[ci]) continue
      let pu = (y - floor) * colChInvH[ci]
      pu = pu < -0.1 ? -0.1 : pu > 1.1 ? 1.1 : pu
      const flare = (2 * pu - 1) * (2 * pu - 1)
      const pillar = colChPilR[ci] + 1.8 * flare * flare + 0.45 * noise3(s20, y * 0.16, t20, colChPilSeed[ci]) - colChPilPr[ci]
      cavity = smoothMax(cavity, pillar, 2)
    }
    out[fi] = smoothMin(hill, cavity, c.yetiSanctuary ? 1.4 + 2.6 * smoothstep(.5, 3, y - floor) : 1.4)
  }
}
