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
import { wrapDelta } from '../../../../shared/wrap'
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
export type CavernKind = 'cavern' | 'through-tunnel' | 'spring-outlet' | 'volcano-chamber' | 'lava-tube' | 'burrow'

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
 * from `(seed, kind, look)` so every cavern mouth and spring opening has a unique silhouette
 * aligned with its host biome geology (#705).
 */
export function deriveOpeningParams(seed: number, kind: CavernKind, look: number): OpeningStyleParams {
  const s = seed >>> 0
  let pool: readonly OpeningProfile[]
  if (kind === 'spring-outlet') {
    // Carved cliff spring outlets retire uniform round arches completely: strictly geological clefts, ledges, terraces, catenaries.
    pool = look === 0 || look === 5 || look === 9
      ? ['cleft', 'catenary', 'terrace', 'karst-ledge']
      : ['cleft', 'karst-ledge', 'terrace', 'catenary']
  } else if (kind === 'volcano-chamber' || kind === 'lava-tube') {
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
  /** Surveyed Alpine 373048 cliff spring outlet (#572); exclusively set on that surveyed pilot. */
  outletPilot?: true
  /** Reversible real-hole trial (#705, caves/realHoles.ts): hill stays uncarved; cave owns its terrain cells. */
  realHole?: true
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
  /** Optional recessed shallow magma pool inside the rear chamber on active volcanic worlds (#705 Phase 3). */
  magmaPool?: { x: number; z: number; radius: number; surface: number }
  /** Interior volcanic ember-basalt crack and magma bounce glow strength (0 for cold caverns, #705 Phase 3). */
  volcanicGlow?: number
  /**
   * A shallow rock shelter (#762, cliffShelter.ts): its roof reaches only a few metres past the
   * portal, so its rock darkens over that depth rather than a cavern's 16 m, and further.
   */
  shelter?: true
  /** Optional 1 to 2 welded branching subterranean side galleries and turnaround pockets (#705 Phase 4). */
  branches?: CavernBranch[]
  /** Rear extension of a single-mouth cave, sharing one heightfield floor with the original route (#748). */
  descent?: {
    startS: number
    levelS: number
    drop: number
    bend: number
    cathedral?: boolean
  }
}

/** True when this cavern is a cliff-carved spring outlet (either the #572 pilot or planet-wide #705). */
export function isSpringOutlet(c: CavernPlacement): boolean {
  return Boolean(c.outletPilot || c.kind === 'spring-outlet')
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
      if (c.descent && i === branches.length - 1) {
        const roomDistance = Math.hypot(s - b.startS - b.length * b.dirS, t - b.startT - b.length * b.dirT)
          - TURN_ROOM_RADIUS + CLEAR_LANE_HALF
        if (roomDistance < d) d = roomDistance
      }
    }
  }
  return d
}

/** Plan radius (m) of a chamber pillar's flared foot at the floor, with its noise and rounding. */
const PILLAR_FOOT = 5.5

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
  if (!hasChamber(c) || isBurrow(c)) return null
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

/** Local coordinates of a world position: `s` into the hill, `t` across. */
export function toLocal(c: CavernPlacement, x: number, z: number, out: { s: number; t: number }): { s: number; t: number } {
  const dx = x - c.x, dz = z - c.z
  out.s = dx * c.dirX + dz * c.dirZ
  out.t = -dx * c.dirZ + dz * c.dirX
  return out
}

/** World position of local coordinates. */
export function toWorld(c: CavernPlacement, s: number, t: number, out: { x: number; z: number }): { x: number; z: number } {
  out.x = c.x + s * c.dirX - t * c.dirZ
  out.z = c.z + s * c.dirZ + t * c.dirX
  return out
}

/** Sideways position of the tunnel's centreline at `s`. */
export function centreline(c: CavernPlacement, s: number): number {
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

/** Shared floor profile for the heightfield, rock mesh and collider. */
export function floorAt(c: CavernPlacement, s: number): number {
  // Round both grade changes over 16 m. On a 4 m grid even a diagonal
  // triangle then interpolates the floor to within a centimetre.
  const halfBlend = 8
  const roundedRise = (distance: number) => {
    if (distance <= -halfBlend) return 0
    if (distance >= halfBlend) return distance
    return (distance + halfBlend) ** 2 / (4 * halfBlend)
  }
  const descent = c.descent
  const originalEnd = descent ? chamberCentreS(c) : c.length
  const along = roundedRise(s) - roundedRise(s - originalEnd)
  if (c.through && c.exitY !== undefined) {
    const grade = (c.exitY - c.y) / Math.max(1, c.length)
    return c.y + grade * along
  }
  const slope = isSpringOutlet(c) ? 0.025 : isVolcanoChamber(c) ? -0.015 : isBurrow(c) ? -0.012 : -0.02
  const drop = descent ? descent.drop * smoothstep(descent.startS, descent.levelS, s) : 0
  return c.y + slope * along - drop
}

/** Tunnel half-width at `s`: flared a quarter wider at each open mouth. */
function tunnelHalfAt(c: CavernPlacement, s: number): number {
  const entryFlare = smoothstep(10, -4, s)
  const exitFlare = c.through ? smoothstep(c.length - 10, c.length + 4, s) : 0
  const flare = entryFlare > exitFlare ? entryFlare : exitFlare
  return c.tunnelHalf * (1 + 0.25 * flare)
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

/**
 * Plan distance to the cavity's outline in metres: negative inside the tunnel, chamber, or any
 * welded side branch, positive outside. Without the rock's relief, so it is cheap and smooth.
 */
export function planDistance(c: CavernPlacement, s: number, t: number): number {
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
  return d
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
  return strataAmp * strataWave + ribWave
}

/** Portal collar band at `(s, dt)` with seeded asymmetric brow skew so portals never read as stamped hoops. */
function portalCollarBand(c: CavernPlacement, s: number, dt: number, asym: number, lipStep: number): number {
  if (isSpringOutlet(c) || c.realHole) return -4
  const skew = asym * 0.42 * Math.max(-c.tunnelHalf, Math.min(c.tunnelHalf, dt))
  const browBias = (lipStep - 1.2) * 0.35
  const bandEntry = 2.2 - Math.abs(s - (c.portal - 1.5 + skew + browBias)) * 0.75
  const bandExit = c.through && c.exitPortal !== undefined
    ? 2.2 - Math.abs(s - (c.exitPortal + 1.5 - skew - browBias)) * 0.75
    : -4
  return bandEntry > bandExit ? bandEntry : bandExit
}

/**
 * The rock field at a world position. `ground` is the hill's surface height there (already
 * lowered wherever the caller wants the skin to dive under the terrain). The hill, thickened
 * by a collar of rock round the portal, with the tunnel, chamber and their relief cut out and
 * a pillar left standing: every join is rounded, so the surface has no crease anywhere.
 */
export function rockField(c: CavernPlacement, s: number, t: number, y: number, ground: number, out: RockSample): RockSample {
  const hill = ground - y
  // High in the air nothing below can reach the surface.
  if (hill < -6) { out.value = hill; out.skin = 0; return out }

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
  const tubeH = c.tunnelHeight - FLOOR_LIFT
  const tubeScale = Math.min(half, c.tunnelHeight)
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
    const branchFloorTop = floor + FLOOR_LIFT
    for (let bi = 0; bi < branches.length; bi++) {
      const b = branches[bi]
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
      if (y >= branchFloorTop) {
        const eyP = (y - branchFloorTop) / b.pocketHeight
        bPocket = (Math.sqrt(pNorm * pNorm + eyP * eyP) - 1) * pScale
      } else bPocket = pr - b.pocketRadius
      const bCav = smoothMin(bTube, bPocket, 2.2)
      cavity = smoothMin(cavity, bCav, 2.4)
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
    cavity += lift * (
      1.15 * fbm3(s * 0.085, y * 0.11, t * 0.085, c.seed, 3)
      + 0.3 * noise3(s * 0.31, y * 0.31, t * 0.31, c.seed + 977)
      + geologicalWallRelief(c, s, t, y, strataCos, strataSin, ribStrength, portalProx)
    )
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
    if (c.through && c.chamberWide >= 14) {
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

  // The collar: a band of rock round the tunnel where it leaves the hill, the portal's brow (at both mouths for through-tunnels).
  // Real-hole caverns (#705) keep the uncarved HoleSkin cliff right up to the 12-step bisected
  // cavity lip, so smoothMin(hill, cavity, 1.4) carves a clean inward bevel into the hillside
  // without bulging a proud voxel skirt in front of the cliff face.
  let body = hill
  if (!c.realHole) {
    const band = portalCollarBand(c, s, dt, asym, lipStep)
    const shell = 2.1 - Math.abs(tube)
    const rawCollar = shell < band ? shell : band
    const floorFade = smoothstep(floor - 0.9, floor + 1.1, y)
    const collar = -4 + (rawCollar + 4) * floorFade
    body = smoothMax(hill, collar, 3)
  }

  out.value = smoothMin(body, cavity, 1.4)
  // Skin where neither the cavity nor the collar is near the surface.
  // (measured, for the collar, by how far the join still holds the rock off the hill).
  out.skin = smoothstep(0.4, 2.2, cavity - hill) * (1 - smoothstep(0.03, 0.5, body - hill))
  return out
}

/**
 * Sample an entire vertical voxel column of `rockField` at fixed `(s, t)`, hoisting all
 * column-invariant geometry (centreline, floor, tunnel/chamber plan terms, pillar distance,
 * portal collar band) out of the `y` loop and skipping unused `skin` smoothsteps.
 */
export function rockFieldColumn(
  c: CavernPlacement, s: number, t: number, y0: number, voxel: number, ny: number,
  ground: number, out: Float32Array, start: number, stride: number,
): void {
  const endS = tunnelEndS(c)
  const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
  const ds = s - sc
  const dt = t - centreline(c, sc)
  const across = Math.sqrt(ds * ds + dt * dt)
  const half = tunnelHalfAt(c, sc)
  const floor = floorAt(c, sc)
  const tubeBase = floor - bottomAt(c, sc)
  const tubeTopBase = floor + FLOOR_LIFT
  const tubeH = c.tunnelHeight - FLOOR_LIFT
  const tubeScale = Math.min(half, c.tunnelHeight)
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

  // Hoist column-invariant branch geometry out of the y loop so `rockFieldColumn` matches `rockField` exactly.
  const branches = c.branches
  const branchCount = branches ? branches.length : 0
  let bAcross0 = 0, bEa0 = 0, bInvH0 = 0, bTubeScale0 = 0, bTubeBelow0 = 0, bPNorm20 = 0, bInvPH0 = 0, bPScale0 = 0, bPBelow0 = 0
  let bAcross1 = 0, bEa1 = 0, bInvH1 = 0, bTubeScale1 = 0, bTubeBelow1 = 0, bPNorm21 = 0, bInvPH1 = 0, bPScale1 = 0, bPBelow1 = 0
  if (branchCount > 0) {
    const b0 = branches![0]
    const bds0 = s - b0.startS, bdt0 = t - b0.startT
    const u0 = bds0 * b0.dirS + bdt0 * b0.dirT
    const v0 = -bds0 * b0.dirT + bdt0 * b0.dirS
    const uc0 = u0 < 0 ? 0 : u0 > b0.length ? b0.length : u0
    bAcross0 = Math.hypot(u0 - uc0, v0)
    bEa0 = Math.pow(bAcross0 / b0.halfWidth, 2.2)
    bInvH0 = 1 / (b0.height - FLOOR_LIFT)
    bTubeScale0 = Math.min(b0.halfWidth, b0.height)
    bTubeBelow0 = bAcross0 - b0.halfWidth
    const pr0 = Math.hypot(u0 - b0.length, v0)
    const pn0 = pr0 / b0.pocketRadius
    bPNorm20 = pn0 * pn0
    bInvPH0 = 1 / b0.pocketHeight
    bPScale0 = Math.min(b0.pocketRadius, b0.pocketHeight)
    bPBelow0 = pr0 - b0.pocketRadius
  }
  if (branchCount > 1) {
    const b1 = branches![1]
    const bds1 = s - b1.startS, bdt1 = t - b1.startT
    const u1 = bds1 * b1.dirS + bdt1 * b1.dirT
    const v1 = -bds1 * b1.dirT + bdt1 * b1.dirS
    const uc1 = u1 < 0 ? 0 : u1 > b1.length ? b1.length : u1
    bAcross1 = Math.hypot(u1 - uc1, v1)
    bEa1 = Math.pow(bAcross1 / b1.halfWidth, 2.2)
    bInvH1 = 1 / (b1.height - FLOOR_LIFT)
    bTubeScale1 = Math.min(b1.halfWidth, b1.height)
    bTubeBelow1 = bAcross1 - b1.halfWidth
    const pr1 = Math.hypot(u1 - b1.length, v1)
    const pn1 = pr1 / b1.pocketRadius
    bPNorm21 = pn1 * pn1
    bInvPH1 = 1 / b1.pocketHeight
    bPScale1 = Math.min(b1.pocketRadius, b1.pocketHeight)
    bPBelow1 = pr1 - b1.pocketRadius
  }

  const sideSign = Math.sign(c.bend || 1)
  const pillarAt = withChamber ? chamberPillarLocal(c) : null
  const ps = pillarAt ? s - pillarAt.s : 100
  const pt = pillarAt ? t - pillarAt.t : 100
  const pr2 = ps * ps + pt * pt
  const nearPillar = withChamber && pr2 < 81
  const pr = nearPillar ? Math.sqrt(pr2) : 0

  const hasSecondPillar = withChamber && !!c.through && c.chamberWide >= 14
  const ps2 = hasSecondPillar ? s - (cs - c.chamberLong * 0.20) : 100
  const pt2 = hasSecondPillar ? t - (ct + sideSign * Math.max(c.tunnelHalf + 4.8, c.chamberWide * 0.58)) : 100
  const pr2b = ps2 * ps2 + pt2 * pt2
  const nearPillar2 = hasSecondPillar && pr2b < 81
  const prB = nearPillar2 ? Math.sqrt(pr2b) : 0

  const band = portalCollarBand(c, s, dt, asym, lipStep)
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
      // y increases monotonically with j, so every remaining voxel above this height also has hill < -6.
      for (; j < ny; j++, fi += stride) out[fi] = ground - (y0 + j * voxel)
      break
    }
    const tube = y >= tubeTopBase
      ? profiledTubeAbove(profile, asym, strataSin, lipStep, ds, dt, across, half, y - tubeTopBase, tubeH, tubeScale)
      : tubeBelow
    let cavity = tube
    if (withChamber) {
      let chamber: number
      if (y >= chamberFloorTop) {
        const ey = (y - chamberFloorTop) * invChamberH
        chamber = (Math.sqrt(plan2 + ey * ey) - 1) * chamberScale
      } else chamber = chamberBelow
      cavity = smoothMin(tube, chamber, 3)
    }
    if (branchCount > 0) {
      const bTube0 = y >= tubeTopBase
        ? (Math.pow(bEa0 + Math.pow((y - tubeTopBase) * bInvH0, 2.2), 1 / 2.2) - 1) * bTubeScale0
        : bTubeBelow0
      const bPocket0 = y >= chamberFloorTop
        ? (Math.sqrt(bPNorm20 + ((y - chamberFloorTop) * bInvPH0) ** 2) - 1) * bPScale0
        : bPBelow0
      cavity = smoothMin(cavity, smoothMin(bTube0, bPocket0, 2.2), 2.4)
      if (branchCount > 1) {
        const bTube1 = y >= tubeTopBase
          ? (Math.pow(bEa1 + Math.pow((y - tubeTopBase) * bInvH1, 2.2), 1 / 2.2) - 1) * bTubeScale1
          : bTubeBelow1
        const bPocket1 = y >= chamberFloorTop
          ? (Math.sqrt(bPNorm21 + ((y - chamberFloorTop) * bInvPH1) ** 2) - 1) * bPScale1
          : bPBelow1
        cavity = smoothMin(cavity, smoothMin(bTube1, bPocket1, 2.2), 2.4)
      }
      for (let bi = 2; bi < branchCount; bi++) {
        const b = branches![bi]
        const bds = s - b.startS, bdt = t - b.startT
        const u = bds * b.dirS + bdt * b.dirT
        const v = -bds * b.dirT + bdt * b.dirS
        const uc = u < 0 ? 0 : u > b.length ? b.length : u
        const acrossB = Math.hypot(u - uc, v)
        const bTubeH = b.height - FLOOR_LIFT
        const bTubeScale = Math.min(b.halfWidth, b.height)
        const bTube = y >= tubeTopBase
          ? (Math.pow(Math.pow(acrossB / b.halfWidth, 2.2) + Math.pow((y - tubeTopBase) / bTubeH, 2.2), 1 / 2.2) - 1) * bTubeScale
          : acrossB - b.halfWidth
        const pr = Math.hypot(u - b.length, v)
        const pn = pr / b.pocketRadius
        const bPocket = y >= chamberFloorTop
          ? (Math.sqrt(pn * pn + ((y - chamberFloorTop) / b.pocketHeight) ** 2) - 1) * Math.min(b.pocketRadius, b.pocketHeight)
          : pr - b.pocketRadius
        cavity = smoothMin(cavity, smoothMin(bTube, bPocket, 2.2), 2.4)
      }
    }
    const under = tubeBase - y
    if (under > cavity) cavity = under
    if (cavity > 6 && hill > 6) { out[fi] = cavity < hill ? cavity : hill; continue }
    if (y > floorRelief && cavity < 4.5 && cavity > -4.5) {
      const lift = smoothstep(0.2, 2.6, y - floor)
      cavity += lift * (
        1.15 * fbm3(s085, y * 0.11, t085, c.seed, 3)
        + 0.3 * noise3(s31, y * 0.31, t31, c.seed + 977)
        + geologicalWallRelief(c, s, t, y, strataCos, strataSin, ribStrength, portalProx)
      )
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
    let body = hill
    if (!c.realHole) {
      const shell = 2.1 - Math.abs(tube)
      const rawCollar = shell < band ? shell : band
      const floorFade = smoothstep(floor - 0.9, floor + 1.1, y)
      const collar = -4 + (rawCollar + 4) * floorFade
      body = smoothMax(hill, collar, 3)
    }
    out[fi] = smoothMin(body, cavity, 1.4)
  }
}
