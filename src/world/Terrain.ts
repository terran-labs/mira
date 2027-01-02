/**
 * Terrain contract, plus a placeholder implementation.
 *
 * Vehicles, spawning, the camera and game modes depend only on the `Terrain` interface.
 * The real procedural world replaces `createPlaceholderTerrain` without touching them.
 *
 * Determinism rule: a terrain must be a pure function of its seed and its world parameters,
 * so every player in a room generates the identical world locally and nothing is downloaded.
 */
import type { SpaceBasePlacement } from './architecture/spaceBaseLayout'
import type { BaseArrivalCue, Occupant } from './architecture/SpaceBaseSystem'
import type { Passage } from '../build/builtPassage'
import * as THREE from 'three/webgpu'
import type { BaseMap } from './architecture/baseMap'
import type { Game } from '../core/Game'
import type { SliceStep } from '../core/sliced'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../core/physics'
import type { SpringCavePlacement } from './terrain/springCaveLayout'
import type { CavernKind, CavernPlacement } from './terrain/caves/cavernShape'
import type { MapSurface } from './terrain/mapColours'
import type { SurfaceKind } from './terrain/surface'
import type { TerrainSettings } from './terrain/settings'
import type { SculptStamp } from './terrain/sculpt'
import type { PlayerPaths } from './terrain/playerPaths'
import type { SurfBreak } from '../../shared/water/surfBreaks'
import type { FloeView } from './terrain/floes/Floes'
import type { IcePlace, IcePose, IceSeat, Quat, Vec3 } from './terrain/floes/place'
import type { Vehicle } from '../vehicles/Vehicle'
import type { LandmarkKind, LandmarkTier } from '../../shared/mapParams'
import type { LiquidBody } from './water/liquidWaves'
import type { LeadPlan } from './terrain/seaLeads'
import type { GeographyPlace } from './guide/geography'

export type { LandmarkKind, LandmarkTier, LiquidBody }

/** One world landmark or local feature shown on the minimap (#557). */
export interface TerrainLandmark {
  x: number
  z: number
  /** Optional '#rrggbb' tint override; defaults to the subtype's palette colour. */
  color?: string
  /** Landmark subtype for 3-tier iconography and layer filtering. Defaults to 'monument' (Tier 2). */
  kind?: LandmarkKind
  /** Personal map layer for places sharing a host category and icon. */
  feature?: 'arch' | 'inland' | 'sea' | 'grotto' | Exclude<CavernKind, 'cavern'>
  /** Search distinguishes the alien court while both bases share the map layer. */
  baseKind?: 'alien' | 'spoketown'
  /** The home shares the grove icon, but has a name of its own in Search. */
  redwoodHome?: boolean
  /** Local references only. The map reads the same plans that carved these entrances. */
  passage?: CavernPlacement | SpringCavePlacement
  /** A space base's roads and ways in, so the map can show how to drive into it. */
  base?: BaseMap
  /** Players built it. */
  built?: boolean
  /** Optional world heading (radians about +Y, 0 facing -Z) for directional features such as launch ramps. */
  heading?: number
}

export interface SpawnPoint {
  position: THREE.Vector3
  /** Radians about +Y. 0 faces -Z. */
  heading: number
}

/**
 * A lens of its own for a link's first picture (`?meet=`, creatures/meet.ts): where it stands, the heading it looks along, how
 * far that line is tipped (radians, up positive) and its near plane, metres. Ordinary play never meets one.
 */
export interface MeetPose {
  x: number; y: number; z: number; yaw: number; pitch: number; near: number
  /** Vertical field of view in degrees while holding a wide-screen visit, and while holding one on an upright screen. */
  fov?: number; uprightFov?: number
  /** How many times as far from the animal the lens stands where motion is reduced. */
  still?: number
  /** True when the lens stays anchored over a stationary site (such as a sand circle) instead of sliding with the animal (#1259). */
  fixed?: boolean
  /** The lens is in the water with its animal, and stays in it when that comes up to breathe or a wave passes under it. */
  under?: true
  /**
   * The way the animal faced when the lens was placed, a unit vector over the ground, for a lens that turns with it: it keeps its
   * place beside the animal round every bend, so one that swims or flies in circles never shows only its tail, or leaves.
   */
  turn?: { hx: number; hz: number; /** It goes along with it and keeps looking the same way: for one that bends round every second or two. */ level?: true; /** Its vehicle waits beside it, not on a far shore: the lens keeps out of that on its way round. */ car?: true }
}

/** An animal a link asked for: where it is, where its home is, east, and the hour by the sun there it is best seen at, if it has one. */
export interface MeetAnswer {
  animal: { x: number; y: number; z: number }
  home: number
  hour?: number
}
/** A start beside it: the line the chase camera is given, a lens of its own, and whether that lens goes with the animal. */
export interface MeetStart extends MeetAnswer, SpawnPoint {
  /** Surface at this start only, when a raised deck spans the ground. */
  deckY?: number
  look: number
  /** Optional camera vertical tilt (radians, negative tilts up toward tall structures such as Starship). */
  tip?: number
  /** Optional chase camera arm distance (metres) held until the player looks, zooms, or drives. */
  arm?: number
  pose?: MeetPose
  follow?: string
  /** Where others who open the same link are put while somebody stands at the start, nearest first. */
  beside: readonly { x: number; z: number }[]
  /** What was found, for the console line. */
  note: string
}

/** What a look for a start tells as it begins, for a visitor whose time is up before it is over. */
export interface MeetSoFar {
  /** As in the answer: where its home is, east, and the hour it is best seen at. */
  readonly home: number
  readonly hour?: number
  /** Another of its kind may be met in its place, whose home is elsewhere. */
  readonly wanders: boolean
  /** A place with a picture of it has been found. */
  readonly found: boolean
  /** The best start there is at this moment: the best found, or else a plain place beside it. Undefined where no vehicle can stand near it. */
  start(): MeetStart | undefined
}

/** One road centreline. Points are about 4 m apart; y is the road surface height. */
export interface TerrainRoadPath {
  /** 'volcano' climbs to the rim, 'rim' circles the caldera, 'plain' crosses open ground, 'hill' winds through highlands and canyons. */
  kind: string
  /** True when the last point connects back to the first. */
  closed: boolean
  /** Paved width in metres. */
  width: number
  points: readonly { x: number; y: number; z: number }[]
  /**
   * Stretches of this road under shallow water where a river fords it: `start` and `end` are
   * indices into `points`, `depth` the deepest water over the road in metres (built to
   * 0.35). Drivable. Empty or absent unless the world has fords.
   */
  fords?: readonly { start: number; end: number; depth: number }[]
}

/** A place where fire, embers or smoke rise: for effects and for sound. */
export interface TerrainVent {
  x: number
  y: number
  z: number
  kind: 'flame' | 'embers' | 'smoke'
  size: number
}

/** Nearest/best springy plant selected inside a cone (Yoink grab). */
export interface FloraPick {
  handle: number
  x: number
  y: number
  z: number
  local: { x: number; y: number; z: number }
}

/** The top of the main volcano: where King of the Hill is fought. */
export interface TerrainSummit {
  /** Drivable shoulder where the preview switchbacks meet the overlook. */
  landing?: { x: number; y: number; z: number }
  /** Centre of the caldera. */
  x: number
  z: number
  /** Radius and mean height of the ring road around the caldera rim. */
  rimRadius: number
  rimHeight: number
  /** The lava lake inside the caldera, if there is one. */
  lake: { radius: number; surface: number } | null
}

/** Static landmark/pier obstacle footprint used for ground steering and aircraft clearance. */
export interface TerrainStaticObstacle {
  x: number
  z: number
  radius: number
  topY: number
  airOnly?: boolean
  /** One part of the `airOnly` mark listed before it, at its own height. Wheels keep clear of it; aircraft read the whole, or its parts once they go in among them. With `airOnly` too, a part held out over open ground: wheels pass under it. */
  groundOnly?: boolean
}

/** Render detail request from the graphics level system. Never changes heights or physics. */
export interface TerrainRenderQuality {
  /** 0 weakest phone, 1 mobile, 2 desktop. */
  level: number
  /** Full graphics quality rung (0 Minimal .. 5 Ultra) when provided by QualityGovernor. */
  quality?: number
  /** Metres the level wants drawn at all. */
  drawDistance: number
  /** 0..1 share of full detail. */
  detail: number
}

/** The top line of a guard rail in world space: x, y, z per point. A closed rail repeats no point. */
export interface RailLine {
  readonly points: ArrayLike<number>
  readonly closed: boolean
}

/** Fixed social sites whose centres are separate from map markers. */
export interface GatheringSite {
  kind: 'hearth' | 'town' | 'port' | 'choir'
  x: number
  y: number
  z: number
}

export interface Terrain {
  /**
   * Candidates whose horizontal bounds overlap the search, in a reused read-only list. A rail
   * keeps its identity until its collider moves or the base is replaced.
   */
  railsNear?(x: number, z: number, radius: number): readonly RailLine[]
  /** Side length in metres. The terrain is centred on the origin. */
  readonly size: number
  /** Increments when procedural terrain is rebuilt in place. */
  readonly version?: number
  /**
   * Ground height in metres at a world position. Must match the physics collider. On a
   * wrapping terrain any x and z are accepted and the result repeats every `wrapSize`.
   */
  heightAt(x: number, z: number): number
  /** Visible mesh height before the common planet bend; respects the current render LOD. */
  renderHeightAt?(x: number, z: number): number
  /** Extra drawn vehicles without a physics body, such as a traffic fleet. */
  vehicleShadeSources?(): readonly import('./vehicleShade').ShadeSource[]
  /** Live grid spacing and relief across a ground effect, including moving LOD boundaries. */
  updateGroundPatch?(x: number, z: number, radius: number, out: import('./terrain/groundPatch').GroundPatch): boolean
  /**
   * The ground a camera at height `y` must stay above at (x, z). Differs from `heightAt` only
   * over a cavern, whose floor is the height grid: from above, the ground is the hill's surface.
   */
  viewHeightAt?(x: number, z: number, y: number): number
  /**
   * The ground a body at height `y` stands on at (x, z): `heightAt` everywhere except on a world with
   * real holes (the #705 trial, caves/realHoles.ts), where a tunnel's floor under its roof counts.
   */
  supportBelow?(x: number, y: number, z: number): number
  /** Swept chassis check. A missing support in open air must never lift a vehicle. */
  guardSupport?(x: number, y: number, z: number): { y: number; kind: 'exterior' | 'cave' | 'none' }
  /**
   * The cave a lamp at (x, y, z) is in, or whose mouth it is by or faces along (dirX, dirZ) within `reach` metres
   * (caves/lampCave.ts, #1227): the floor its light falls on, which `heightAt` cannot name under a whole
   * hill. Null for every other lamp. Reused: good until the next call.
   */
  lampCave?(x: number, y: number, z: number, dirX: number, dirZ: number, reach: number): import('./terrain/caves/lampCave').LampCave | null
  /**
   * The ice of a frozen sea for a lamp at (x, y, z) that is under it or has an edge of it within `reach` metres
   * (terrain/lampIce.ts, #1233): what its light falls on and where that ends at open water. Null for every other
   * lamp. Reused: good until the next call.
   */
  lampIce?(x: number, y: number, z: number, reach: number): import('./terrain/lampIce').LampIce | null
  /** True inside a roofed cavern, including where the hillside wraps across a world seam. */
  isInsideCavernAt?(x: number, y: number, z: number): boolean
  /** The water at (x, z) and what it can hold (#563 water/waterProperties.ts), written into `out`; null where none or not yet known. */
  waterPropertiesAt?(x: number, z: number, out?: import('./water/waterProperties').WaterBodyProperties): import('./water/waterProperties').WaterBodyProperties | null
  /** Base grid spacing for exact visual segment/triangle intersection samples. */
  readonly renderCellSize?: number
  /** Unit ground normal at a world position. */
  normalAt(x: number, z: number, out: THREE.Vector3): THREE.Vector3
  /** True when the current world can contain lava anywhere (volcanic planet or lava sea). */
  hasLava?(): boolean
  /** Compact Space Base proxy boxes for 2-cascade toroidal DDGI (#1339). */
  ddgiSpaceBases?(): readonly import('../fx/gi/ToroidalDDGI').DdgiSpaceBaseProxy[]
  /** Biome look index (`0..9`) and whether the ocean is molten lava, for DDGI proxy tracing (#1339). */
  ddgiLook?(): number
  ddgiLavaSea?(): boolean
  /** The planet's single designated entry/materialization point (Pad 0). */
  materializationPoint?(): SpawnPoint
  /** First arrivals share the same centre and nearby places, even before other cars report positions. */
  canyonStart?(): (SpawnPoint & { beside: readonly { x: number; z: number }[] }) | undefined
  /** Optional first camera bearing from this driver's seat on Rift. */
  canyonPortraitYaw?(x: number, z: number): number | undefined
  /** The clear places round that point, nearest first, where a base stands beside it. */
  arrivalPlaces?(): readonly { readonly x: number; readonly z: number }[] | undefined
  /** Brightest active arrival on the deck, zero when the deck is idle. */
  setPadArrivalGlow?(strength: number): void
  /** Make the ground solid at the final link, save or pad position before revealing it. */
  prepareArrivalColliders?(x: number, z: number): void
  /** Prepare the cave behind a portal while the player is still at the other end. */
  preparePortalCave?(x: number, y: number, z: number): void
  /** Wait under cover only when the landing or current vehicle can see a great hall. */
  settleHalls?(at?: { x: number; z: number }): Promise<void> | undefined
  /** A safe place to spawn player `index`. Deterministic for a given seed. */
  spawnPoint(index: number): SpawnPoint
  /**
   * A start beside one of the world's animals, facing it (`?meet=`, creatures/meet.ts). Undefined when none lives here, and
   * without a position when one does and nowhere near it will do. `aspect` is the screen's width over its height;
   * `others` are the people who stand somewhere already, `slot` the visitor's own number in the room, and `mine` where their
   * vehicle stands when it is asked once more: it stays there while the place is clear.
   */
  meetStart?(animal: string, aspect?: number, others?: readonly { x: number; y: number; z: number }[], slot?: number, mine?: { x: number; z: number }): MeetStart | (MeetAnswer & { position?: undefined }) | undefined
  /** The same, a view at a time, so that no frame waits for it. */
  meetSteps?(animal: string, aspect?: number, others?: readonly { x: number; y: number; z: number }[], slot?: number, mine?: { x: number; z: number }, soFar?: (one: MeetSoFar) => void): Iterator<SliceStep, MeetStart | (MeetAnswer & { position?: undefined }) | undefined>
  /** A plain start beside it, at once: for a visitor whose time was up before the look had begun. */
  meetPlain?(animal: string, aspect?: number, others?: readonly { x: number; y: number; z: number }[], slot?: number): MeetStart | undefined
  /** Cue imminent solo/room-opener Spaceport launch countdown, or clear any local cue when joining an occupied room (#2154). */
  cueSpaceportLaunch?(opens: boolean): void
  /** Re-anchor a solo `/spaceport` countdown right as the cover lifts so shader warm-up never consumes liftoff (#2154). */
  reanchorSpaceportLaunch?(): void
  /** How many questions the looks have asked the ground so far, for the console. */
  readonly meetAsked?: number
  /** Where that animal is now, by the plan that draws it: for a lens that goes with it. Moves nothing. */
  meetWhere?(animal: string): { x: number; y: number; z: number } | undefined
  /** False where a trunk, a rock or a pier stands within `r` metres of the place: for the same lens. */
  meetClear?(x: number, z: number, r: number): boolean
  /**
   * Height of the lava (or sea) surface at a world position, or -Infinity where there is
   * none. Vehicles use it for buoyancy. `y`, when given, is the height of the point asking:
   * inside a seabed dome's air pocket (water/dryPocket.ts) it reads the moonpool's surface
   * below it, so the point is dry. Callers that decide whether something is in the liquid pass it.
   */
  liquidHeightAt?(x: number, z: number, y?: number): number
  /**
   * The same surface without the moving waves: where the water stands at rest. For route
   * planning, which caches it per cell, and cheaper than liquidHeightAt.
   */
  liquidLevelAt?(x: number, z: number, y?: number): number
  /** What none of its waves stands over at (x, z), in any weather, or -Infinity where there is none. */
  liquidCrestAt?(x: number, z: number): number
  /** Vertical speed of the liquid surface (its waves) at (x, z), m/s; 0 where it is still. */
  liquidVerticalSpeedAt?(x: number, z: number): number
  /** Unit upward normal of the active liquid wave surface at (x, z), written into `out`. */
  liquidNormalAt?(x: number, z: number, out: THREE.Vector3): THREE.Vector3
  /** Active localized deep-water surf break zones in the current world, if any. */
  surfBreaks?(): readonly SurfBreak[]
  /**
   * The world's colour seen from straight above at (x, z), as 0xRRGGBB, for maps: its own
   * ground palette by height and slope, snow above its snow line, its sea, lake and rivers as
   * water or lava, and ice where the sea is frozen. O(1) per call after a one-off bake.
   */
  mapColourAt?(x: number, z: number, layers?: MapSurface): number
  /**
   * The ice floes adrift in a frozen sea's open water (#1019), as this client shows them now, for
   * maps: pooled arrays in a stable order, nothing allocated on a read. Null with none. Outlines are
   * `floeOutline(shape)` in terrain/floes/shape.ts, scaled by radius and turned by heading.
   */
  seaFloes?(): FloeView | null
  /** The top of the ice floe over (x, z) as it lies now, or -Infinity: solid footing that `heightAt` does not count. */
  floeTopAt?(x: number, z: number): number
  /** Where on an ice floe a vehicle rests, or null when it rests on none: a spot that outlasts a pause or a reload, since a floe drifts on (floes/place.ts). */
  icePlace?(vehicle: Vehicle): IcePlace | null
  /** Where such a place is now, or null when its slab is not in this world. `room`: as a paused game tells it to the room (WireState.onIce). */
  icePose?(place: IcePlace, room?: boolean): IcePose | null
  /** Where the ice has a vehicle now whose paused game gave this pose on it at room time `t` (WireState.onIce), or null when its slab is not in this world. */
  iceSince?(p: Vec3, q: Quat, t: number): IcePose | null
  /** The seat on the ice of a vehicle that player `who` had in this pose at room time `t`, standing `rest` high, or null when it was on none (Floes.seatOf). */
  iceSeat?(who: number, pose: IcePose, rest: number, t: number, last?: IceSeat | null): IceSeat | null
  /** A vehicle in that seat as the ice lies now, `carried` seconds after the last word of it; `pose` is where it would be shown off the ice. Null: there. */
  iceShown?(seat: IceSeat, pose: IcePose, carried: number): IcePose | null
  /** Live terrain and water state. Animals must react even while the sea is moving. */
  mapColourKey?(): string
  /** The last complete map, held while the water moves. Falls back to mapColourKey on simpler terrain. */
  mapPictureKey?(): string
  /** The worker that generates grounds and paints planet maps; null where none can run. */
  terrainWorker?(): Worker | null
  /** Horizontal water velocity in metres per second; writes into out. */
  liquidFlowAt?(x: number, z: number, out: { x: number; z: number }): { x: number; z: number }
  /**
   * What the liquid at a world position is: 'lava' is thick and sticky, 'water' floats a
   * vehicle. Null where the
   * ground stands above the liquid.
   */
  liquidKindAt?(x: number, z: number): 'lava' | 'water' | null
  /** Open leads in a frozen sea (#892): the current plan (seaLeads.ts LeadPlan), empty where there are none. */
  seaLeads?(): LeadPlan
  /** Bumped whenever the leads are planned anew; anything drawn from seaLeads() rebuilds when it changes. */
  seaLeadRevision?(): number
  /**
   * The liquid body at (x, z), distinguishing open-ocean water ('sea') from inland lakes,
   * summit tarns, oases, rivers, and spring pools ('inland'), or null on dry ground.
   */
  liquidBodyAt?(x: number, z: number): LiquidBody | null
  /** Visible inland sheets in their current wrapped image, for the near-plane cut. */
  visitLensWater?(visit: (mesh: THREE.Mesh, iceLine: number) => void): void
  /** A lake can use the ocean wave surface without supporting marine life. */
  isFreshwaterSea?(): boolean
  /**
   * What the ground is made of at a world position (see terrain/surface.ts): mud, sand, snow,
   * rock, a road and so on. Tyre marks choose their look from it. Cheap enough to call per
   * wheel per mark; a stand-in terrain may leave it undefined.
   */
  surfaceAt?(x: number, z: number): SurfaceKind
  /**
   * What the ground is made of at a point with its height (#724): 'rock' inside any cave (cavern of
   * every kind), or the bed below an ice sheet. For tyre marks, sound, grip, impacts and dust.
   */
  groundAt?(x: number, y: number, z: number): SurfaceKind
  /**
   * Tyre grip on a drifting ice slab (#1019) at a contact, as a share of level slab grip (`surface.grip.iceSlab`):
   * 1 on a level slab, less at extreme lean, and 0 where no slab is under the point.
   */
  slabGripAt?(x: number, y: number, z: number): number
  /**
   * True on the fixed frozen sea at contact height, excluding land ice and drifting slabs.
   */
  isSeaIceAt?(x: number, z: number, y?: number): boolean
  /** Level of the frozen sea, including over submerged contacts hidden from liquid queries. */
  readonly iceSurfaceLevel?: number
  /** True inside any enclosed space at (x, y, z): a cavern of any kind (#724). */
  isInsideEnclosureAt?(x: number, y: number, z: number): boolean
  /**
   * Index of this world's look into the ground palettes (terrain/palettes.ts), so wheel
   * effects can colour marks and dust like the ground. A stand-in terrain may leave it out.
   */
  lookIndex?(): number
  /**
   * Called after the terrain regenerated in place (seed or a terrain parameter changed),
   * once the new heights and collider exist. Use it to re-seat vehicles. Returns unsubscribe.
   * During a staged rebuild the drawn meshes, sea and plants follow over the next frames.
   */
  /**
   * `picture`: the listener only draws a picture of the ground (a fog or weather map). A stroke of a
   * build brush tells it a few frames later than the rest, on a frame of its own (#542). The work it
   * returns is then done in slices; a listener that is told of another world does its own.
   */
  onRegenerate?(listener: () => void | Iterable<undefined>, picture?: boolean): () => void
  /** Build mode (#542): the architectural look, and the bases a player built in this world. */
  baseLook?(): number
  /** `occupants`: the vehicles no change of a base may come down on. One that would waits until they have driven clear (#1507). */
  setPlayerBases?(placements: readonly SpaceBasePlacement[], arrive?: BaseArrivalCue, occupants?: () => readonly Occupant[]): void
  basesWait?(): boolean
  /** Whether a vehicle with its body centre here, `rest` above its wheels, is in the solid parts of what players built (#542, builtSolid.ts). */
  builtSolidAt?(x: number, y: number, z: number, rest: number): boolean
  /** Floors and walls of everything built here, for finding a way past it; null where nothing stands. */
  builtPassage?(): Passage | null
  setBasePreview?(placement: SpaceBasePlacement | null): void
  moveBasePreview?(x: number, y: number, z: number, yaw: number): void
  /** Whether the ground now standing is this world's, at its settings now, with exactly this hand shaping and these paths (#542). */
  madeWith?(sculpt: readonly SculptStamp[], paths: PlayerPaths): boolean
  /** Regenerate the ground in place after the player shaped it by hand (sculpt.ts). */
  reshape?(): void
  /**
   * True when the regeneration the `onRegenerate` listeners are being told of (or the last one)
   * was a reshape of the same world: a player's brush, road, river, plants or pieces. It is not
   * a rebuild of the world: nothing is seated, reset or cleared for it (AGENTS.md, "nothing but
   * physics moves a player for where they drove").
   */
  regeneratedByReshape?(): boolean
  /**
   * How far the bare ground at (x, z) rose in that reshape, m (negative where it fell). Known
   * only while the listeners run; 0 otherwise.
   */
  groundRiseAt?(x: number, z: number): number
  /** Whether that reshape moved ground within `reach` metres of (x, z). True for all of it while nobody is being told of one. */
  groundMovedNear?(x: number, z: number, reach: number): boolean
  /** During onRegenerate, request one clearance check per body once this rebuild's rocks stand. */
  afterRockRebuild?(body: RAPIER.RigidBody, check: () => void): void
  /**
   * For whoever stands something on the ground: `steps` is made and run in every rebuild once the scenery is in, a
   * piece a frame while the rebuild is staged. An `onRegenerate` listener does its work in the one step that brings
   * the ground, where the longest frame of a change of world already is. Returns unsubscribe.
   */
  buildsWithGround?(name: string, steps: () => Iterator<unknown>): () => void
  /**
   * While true, a change of world rebuilds in slices across frames (heights from a worker)
   * instead of in one frame. Only for while the world is covered; see `whenReady`.
   */
  staged?: boolean
  /** Milliseconds of a staged rebuild's work a frame, where the usual few are too slow. A function is asked every frame. */
  stagedBudgetMs?: number | (() => number) | undefined
  /**
   * False from the moment a new world's rebuild is queued until it has finished. A place judged
   * or taken before then belongs to the ground about to be replaced (#968).
   */
  readonly ready?: boolean
  /** Resolves when the current staged rebuild (if any) has finished. */
  whenReady?(): Promise<void>
  /** What an entry's first step would build at once, a piece at a time ahead of it (ProceduralTerrain). */
  aheadSteps?(eye: { x: number; z: number }, vehicle: { x: number; z: number }): Generator<SliceStep, void>
  /**
   * A player has asked to enter the world these settings describe (without them, the one in the
   * parameters), built or not: downloads kept out of the lobby start now, alongside the build.
   */
  beginEntry?(settings?: TerrainSettings): void
  /** Let the photographs catch up for at most a second. A later file fades in during play. */
  entryGround?(): Promise<void>
  /**
   * Road centrelines of the current world, identical on every client. The arrays are
   * replaced on regeneration, so read them again in an `onRegenerate` listener.
   */
  roadPaths?(): readonly TerrainRoadPath[]
  /**
   * Flame, ember and smoke emitter anchors on the lava and the ground, identical on every
   * client. `size` is a rough emitter radius in metres. Replaced on regeneration.
   */
  vents?(): readonly TerrainVent[]
  /** Seabed fissures with a rising water column above the mineral chimney. */
  thermalVentSites?(): readonly {x:number; y:number; z:number; height:number}[]
  /** The main volcano's summit, identical on every client. Null if the world has none. */
  summit?(): TerrainSummit | null
  /**
   * Canonical (x, z) positions of world bases, exploration landmarks, and local features.
   * Each entry carries an optional subtype (`kind`) and `#rrggbb` tint for 3-tier minimap rendering.
   */
  landmarks?(): readonly TerrainLandmark[]
  /** Where the whales' sky floor has its centre stone (#1089), or null for a world without one. `landmarks()` lists it, for the map and Search. */
  setSkyFloor?(at: { x: number; z: number } | null): void
  /** The Yetis' ice harp (#1437), for Search. Null in a world without one. */
  yetiHarp?(): { readonly x: number; readonly y: number; readonly z: number } | null
  /** Named mountains, lakes, islands and falls (#1155), the same on every client. Cached until regeneration. */
  geography?(): readonly GeographyPlace[]
  prepareGeckoVisit?(): Promise<void>
  showGeckoVisit?(): void
  gatheringSites?(): readonly GatheringSite[]
  readonly geckoRaves?: readonly { x: number; y: number; z: number; kind: 'reef' | 'cave' }[]
  /** Exact chamber landmark, queried only for a room-confirmed creator. */
  mapSanctum?(cave: CavernPlacement): { x: number; z: number } | null
  /** Static obstacle cylinders (monuments, caves, arch piers/crowns, bases) for bot pathing. */
  staticObstacles?(): readonly TerrainStaticObstacle[]
  /** Told when what a player built here changed, and with it `staticObstacles`, on ground that stayed the same (#542). Returns unsubscribe. */
  onBuilt?(listener: () => void): () => void
  /**
   * Zero-allocation O(1) spatial query over nearby solid ground obstacles (colliding tree trunks
   * and solid boulders/rocks) for local bot steering. Invokes `visit(ox, oz, radius)` with each
   * obstacle's nearest wrapped image `(ox, oz)` within `queryRadius + radius` of `(x, z)`.
   */
  forEachSolidObstacleNear?(
    x: number,
    z: number,
    queryRadius: number,
    visit: (ox: number, oz: number, radius: number, core?: number) => void,
  ): void
  /**
   * Every solid a tree within `reach` of (x, z) puts in the physics world (trunks, a giant's foot,
   * fallen logs, stumps), read from the planted trees at the sizes their colliders have
   * (terrain/trees.ts `treeSolidsOf`). `visit` gets one shared object. A pass over every tree: for a
   * saved spot at entry (terrain/treeClearance.ts), not for each frame.
   */
  forEachTreeSolidNear?(x: number, z: number, reach: number, visit: (solid: Readonly<import('./terrain/trees').TreeSolid>) => void): void
  /**
   * Every solid granite rock with stone within `reach` of (x, z) (cliffs, meadow rocks and their
   * loose blocks), able to say what its own surface holds. For a saved spot at entry
   * (terrain/rockClearance.ts), not for each frame.
   */
  rocksNear?(x: number, z: number, reach: number): readonly import('./terrain/graniteBoulders/rockShell').RockShell[]
  /** Reduce or restore render detail (level of detail distances). Visual only. */
  setRenderQuality?(quality: TerrainRenderQuality): void
  /**
   * Side of the wrapping tile in metres: leaving by one edge arrives at the opposite one.
   * Every procedural world wraps; there is no switch. Only a stand-in terrain (tests, demo
   * pages) leaves this undefined. Positions are canonical in
   * [-wrapSize / 2, wrapSize / 2); compare positions with shared/wrap.ts.
   */
  readonly wrapSize?: number
  /** Bring p into the canonical range in place. Returns true if it moved (by whole tiles). */
  wrapPosition?(p: { x: number; z: number }): boolean
  /** The image of (x, z) nearest to (refX, refZ), written to `out`. */
  nearestTo?(x: number, z: number, refX: number, refZ: number, out: { x: number; z: number }): { x: number; z: number }
  /** World-driven physical acceleration (m/s^2) at (x, y, z), written to `out` (geysers, landmark fields). */
  worldForceAt?(x: number, y: number, z: number, out: { x: number; y: number; z: number }, vx?: number, vz?: number): void
  /** Proximity [0, 1] to the nearest cascading waterfall drop, for ambient audio. */
  waterfallProximity?(p: { x: number; y: number; z: number }): number
  /** How near a space base is and whether the point is under one of its domes, for its hum (#850). */
  spaceBaseHum?(p: { x: number; y: number; z: number }, out: { near: number; dome: number; x: number; z: number }): { near: number; dome: number; x: number; z: number }
  /** Proximity [0, 1] to the planet monolith landmark, for resonant ambient audio. */
  monumentProximity?(p: { x: number; y: number; z: number }): number
  /** Normalized [0, 1] Venturi tunnel intensity when driving or flying through a natural arch. */
  archDraftIntensity?(p: { x: number; y: number; z: number }, v: { x: number; z: number }): number
  /** True when `bodyHandle` belongs to an active springy plant (mushroom, shrub, seabed flora). */
  hasFloraBody?(bodyHandle: number): boolean
  /** Inject a directional velocity-scale impulse into the springy plant owned by `bodyHandle`. */
  impulseFloraByBody?(bodyHandle: number, ix: number, iy: number, iz: number, hitY?: number): boolean
  /** Point impulse into field-driven flora (e.g. underwater kelp/seagrass wake on laser hit or quench). */
  impulseFloraAt?(point: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, strength: number): void
  /** Record a world point as a rest-frame offset on `bodyHandle` for moving grapple/yoink anchors. */
  floraLocalOffset?(bodyHandle: number, worldPoint: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }): boolean
  /** Write the live bent world position of `localOffset` on `bodyHandle` into `out`. */
  floraAnchorWorld?(bodyHandle: number, localOffset: { x: number; y: number; z: number }, out: THREE.Vector3): boolean
  /** Push all nearby springy plants radially outward and ripple ground cover around `at`. */
  blastFlora?(at: { x: number; y: number; z: number }, radius: number, strength: number): number
  /** Push springy plants inside a forward cone and ripple ground cover along the gust. */
  gustFlora?(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number, strength: number): number
  /** Best active springy plant inside a cone (for Yoink grabbing flora when no vehicle is in cone). */
  pickFloraInCone?(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number): FloraPick | null
  dispose(): void
}

/** Rolling hills from a few sines. Deterministic, cheap, and obviously temporary. */
export function createPlaceholderTerrain(game: Game, seed: number): Terrain {
  const size = 600
  const segments = 128
  const s = (Number.isFinite(seed) ? seed : 0) * 0.37
  const height = (x: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0
    return Math.sin(x * 0.02 + s) * 6 + Math.cos(z * 0.025 - s) * 5 + Math.sin((x + z) * 0.07) * 1.2
  }

  const geometry = new THREE.PlaneGeometry(size, size, segments, segments)
  geometry.rotateX(-Math.PI / 2)
  const pos = geometry.attributes.position as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)))
  geometry.computeVertexNormals()

  const material = new THREE.MeshStandardMaterial({ color: 0x9a4b2b, roughness: 1 })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.receiveShadow = true
  game.scene.add(mesh)

  const collider = game.world.createCollider(
    RAPIER.ColliderDesc.trimesh(
      new Float32Array(pos.array as ArrayLike<number>),
      new Uint32Array(geometry.index!.array as ArrayLike<number>),
    )
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(1),
  )

  return {
    size,
    heightAt: height,
    normalAt(x, z, out) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return out.set(0, 1, 0)
      const e = 0.5
      return out
        .set(height(x - e, z) - height(x + e, z), 2 * e, height(x, z - e) - height(x, z + e))
        .normalize()
    },
    spawnPoint(index) {
      const idx = Number.isFinite(index) ? index : 0
      const a = idx * 2.399963 // golden angle, so spawns spread without overlapping
      const r = 12 + idx * 3
      const x = Math.cos(a) * r
      const z = Math.sin(a) * r
      return { position: new THREE.Vector3(x, height(x, z) + 2, z), heading: 0 }
    },
    dispose() {
      game.scene.remove(mesh)
      geometry.dispose()
      material.dispose()
      game.world.removeCollider(collider, false)
    },
  }
}
