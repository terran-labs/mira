/**
 * Shared contracts for the Protopian Solarpunk Mars Metropolis (#2086).
 *
 * Designed as the stable seam across all 5 parallel lanes:
 *  - Lane 1: Masterplan, Roadway Shield, Spiral Citadel & Canyon Arches
 *  - Lane 2: Grand Conservatory Heart, Helical Bio-Towers & Terraced Canyon Arcologies
 *  - Lane 3: Green Belt Canals, Hydroponic Agro-Domes & Solarpunk Supertrees
 *  - Lane 4: Outer Sintered-Regolith Crescents, Heliostat Arrays & Sky-Boulevard Trim
 *  - Lane 5: Grounded Starship Spaceport & Canyon Approach Link
 *
 * All player-facing labels stay free of disallowed public words (`tools/lib/public-words.mjs`).
 */
import type * as THREE from 'three/webgpu'
import type { RAPIER } from '../../../core/physics'
import type { TerrainData } from '../../terrain/generate'
import type { Road, RoadKind } from '../../terrain/roads'
import type { AcrossWaterMode } from '../../water/acrossSurface'

export type MetropolisLod = 0 | 1 | 2 | 3

export interface MetropolisPoint2 {
  readonly x: number
  readonly z: number
}

export interface MetropolisPoint3 {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** Shared Warm Martian Sandstone + Alabaster Titanium + Emerald + Amber/Teal palette. */
export interface MetropolisPalette {
  readonly id: string
  readonly label: string
  /** Terraced Martian ochre-sandstone masonry & cliff-hugging plinths. */
  readonly warmSandstone: number
  /** Deeper terracotta-ochre shadow masonry & canyon abutment courses. */
  readonly sandstoneShadow: number
  /** Calatrava alabaster-ivory titanium structural ribs & soaring arches. */
  readonly alabasterTitanium: number
  /** Brushed warm champagne-titanium mullions, trims & handrail caps. */
  readonly titaniumTrim: number
  /** Structural dark volcanic sintered-basalt piers, decks & anchor shoes. */
  readonly sinteredBasalt: number
  /** Sunlit emerald terrace foliage, living green roofs & Supertree crowns. */
  readonly emeraldCanopy: number
  /** Deep shaded canopy understory for layered solarpunk greenery. */
  readonly emeraldShade: number
  /** Bright young terrace shoots & moss edge highlights. */
  readonly emeraldHighlight: number
  /** Welcoming warm golden-amber residential & conservatory interior glow. */
  readonly warmAmberGlow: number
  /** Restrained crisp teal-cyan skyway, arch soffit & transit rail accent. */
  readonly restrainedCyanRail: number
  /** Crystalline warm-aqua conservatory & skylight architectural glazing. */
  readonly conservatoryGlass: number
  /** Deep slate-indigo photovoltaic & heliostat collector panels. */
  readonly solarCollector: number
  /** Serene emerald-teal bio-canal water surface tint. */
  readonly canalWater: number
}

/** Minimal terrain surface & roadway data contract accepted by the Metropolis planner. */
export interface MetropolisTerrainLike {
  heightAt(x: number, z: number): number
  normalAt?<T extends { x: number; y: number; z: number }>(x: number, z: number, out: T): T
  readonly data: Pick<TerrainData, 'size' | 'seed'> & Partial<Pick<
    TerrainData,
    'resolution' | 'cell' | 'roads' | 'roadDist' | 'riftStart' | 'riftTraffic' | 'marsRocks'
  >>
}

/** Placement anchor & runtime handles for mounting a Mars Metropolis citadel. */
export interface MetropolisSite {
  /** World-space hub centre of the Canyon Citadel (x, ground y, z). */
  readonly center: MetropolisPoint3
  /** Primary orientation yaw in radians. */
  readonly yaw: number
  /** Optional unit forward axis on the XZ plane; derived from `yaw` when omitted. */
  readonly axis?: MetropolisPoint2
  /** Deterministic world seed driving every lot, rib, and variation. */
  readonly seed: number
  /** Outer radius of the dense ~550 m Canyon Citadel (defaults to 275 m, clamped 265..285 m). */
  readonly radius?: number
  /** Terrain height sampler and roadway data. */
  readonly ground: MetropolisTerrainLike
  /** Optional Rapier physics world (when omitted, mounts visuals only). */
  readonly world?: RAPIER.World | null
  /** Optional Three.js scene (if provided, orchestrator attaches its root group). */
  readonly scene?: THREE.Scene | null
  /** Optional custom palette override (defaults to `MARS_METROPOLIS_PALETTE`). */
  readonly palette?: MetropolisPalette
  /** Keep meshes hidden and colliders disabled until revealed under cover. */
  readonly staged?: boolean
  /** Optional extra reserved circular exclusion pads (spaceport, landing pads, etc.). */
  readonly reservedPads?: readonly { readonly x: number; readonly z: number; readonly radius: number }[]
  /** Optional extra elevated or ground polylines to keep clear of structures. */
  readonly extraRoads?: readonly { readonly points: readonly MetropolisPoint2[]; readonly halfWidth: number; readonly closed?: boolean }[]
}

/** Detailed roadway proximity reading at a world XZ position. */
export interface RoadClearanceSample {
  /** Shortest clearance distance (m) to any roadway centreline across all sources. */
  readonly minDist: number
  /** Distance (m) to the nearest `ground.data.roads` polyline segment. */
  readonly polylineDist: number
  /** Conservative `ground.data.roadDist` grid reading (m), 64 when far/absent. */
  readonly roadDistGrid: number
  /** Distance (m) to the nearest `ground.data.riftTraffic.points` segment. */
  readonly trafficDist: number
  /** Road surface elevation (m) at the nearest roadway point. */
  readonly nearestRoadY: number
  /** Unit tangent along the nearest roadway (XZ). */
  readonly nearestRoadTangent: MetropolisPoint2
  /** Kind of nearest roadway (`'riftTraffic'` or a `RoadKind` or `'none'`). */
  readonly nearestRoadKind: RoadKind | 'riftTraffic' | 'extra' | 'none'
  /** Nearest point on the roadway centreline (world XZ). */
  readonly nearestPoint: MetropolisPoint2
}

/** Result of checking >= 9 m vertical headroom above every roadway beneath an arch or bridge. */
export interface BridgeClearanceResult {
  readonly ok: boolean
  readonly minHeadroom: number
  readonly requiredHeadroom: number
  readonly roadY: number
  readonly worstPoint: MetropolisPoint2
}

/** Discovered roadway crossing suitable for a Calatrava gateway arch or sculpted canyon tunnel vault. */
export interface RoadCrossingCandidate {
  readonly center: MetropolisPoint3
  readonly tangent: MetropolisPoint2
  readonly right: MetropolisPoint2
  readonly roadHalfWidth: number
  readonly roadKind: RoadKind | 'riftTraffic' | 'extra'
  readonly distanceFromHub: number
  readonly flankRiseLeft: number
  readonly flankRiseRight: number
  readonly isCanyonCut: boolean
}

/** Hard roadway & vertical headroom shield guarding all planet roads, roadDist, and riftTraffic. */
export interface RoadClearanceChecker {
  /** World tile wrap size (m). */
  readonly worldSize: number
  /** Minimum legal vertical clearance (m) above any roadway under an arch or bridge (>= 9 m). */
  readonly minBridgeHeadroom: number
  /** True only when the entire disk `(x, z, radius + extraMargin)` clears ALL roads, roadDist, and riftTraffic. */
  isFootprintClear(x: number, z: number, radius: number, extraMargin?: number): boolean
  /** True only when the entire corridor from `(ax, az)` to `(bx, bz)` of `halfWidth` clears ALL roadways. */
  isSegmentClear(ax: number, az: number, bx: number, bz: number, halfWidth: number): boolean
  /** Conservative toroidal sample of `ground.data.roadDist` at `(x, z)`. */
  sampleRoadDistGrid(x: number, z: number): number
  /** Detailed distance, tangent, and elevation lookup to the nearest roadway across all sources. */
  distanceToRoad(x: number, z: number): RoadClearanceSample
  /** Verify `soffitY - roadY >= minHeadroom` (default >= 9 m) over all roads in disk `(x, z, radius)`. */
  checkBridgeHeadroom(x: number, z: number, radius: number, soffitY: number, minHeadroom?: number): BridgeClearanceResult
  /** Verify `soffitY - roadY >= minHeadroom` (default >= 9 m) along a bridge/arch span `(a -> b)`. */
  checkSpanHeadroom(a: MetropolisPoint2, b: MetropolisPoint2, halfWidth: number, soffitY: number, minHeadroom?: number): BridgeClearanceResult
  /** Discover clean roadway crossings inside `[minRadius, maxRadius]` from `(centerX, centerZ)` for gateway arches & canyon vaults. */
  findRoadCrossings(centerX: number, centerZ: number, minRadius: number, maxRadius: number): RoadCrossingCandidate[]
  /** Readonly list of road polylines guarded (for diagnostics & invariant tests). */
  readonly guardedRoadCount: number
  /** Readonly list of Rift traffic segments guarded. */
  readonly guardedTrafficSegments: number
}

/** Zoning categories in the Grand Synthesis ~550 m Canyon Citadel masterplan. */
export type MetropolisZoneKind =
  | 'conservatory-core'
  | 'spiral-boulevard'
  | 'green-belt-canal'
  | 'agro-dome'
  | 'supertree'
  | 'canyon-arcology'
  | 'helical-tower'
  | 'regolith-crescent'
  | 'heliostat-array'
  | 'overlook-belvedere'

/** One road-cleared, terrain-seated architectural lot in the Metropolis masterplan. */
export interface MetropolisZoneLot {
  readonly id: string
  readonly zone: MetropolisZoneKind
  /** Local coordinates relative to `plan.center` (x, base y relative to hub, z). */
  readonly local: MetropolisPoint3
  /** World coordinates on the canonical tile (x, seated y, z). */
  readonly world: MetropolisPoint3
  /** Lowest terrain height under the outer foundation ring (world Y) so piers anchor deep without floating. */
  readonly footY: number
  /** Highest terrain height under the footprint (world Y). */
  readonly highY: number
  /** Footprint radius (m) verified strictly road-clear by `RoadClearanceChecker`. */
  readonly radius: number
  /** Target architectural elevation/height above `world.y` (m). */
  readonly height: number
  /** Orientation yaw (radians, facing inward toward the Conservatory or along canyon contour). */
  readonly yaw: number
  /** Radial ring index (0 = core, 1 = green belt, 2 = canyon terraces, 3 = outer crescent). */
  readonly ring: number
  /** Deterministic per-lot seed for Lanes 2–4 procedural variation. */
  readonly seed: number
  /** Optional terrace tier count or architectural variant hint. */
  readonly tiers: number
}

/** One station along the preserved scenic Inner Spiral Sky-Boulevard & Overlook. */
export interface MetropolisSpiralPoint {
  readonly local: MetropolisPoint3
  readonly world: MetropolisPoint3
  readonly out: MetropolisPoint2
  readonly tangent: MetropolisPoint2
  readonly halfWidth: number
  readonly bankSlope: number
  readonly normalizedT: number
}

/** One Santiago Calatrava ribbed alabaster-titanium over-road gateway arch site. */
export interface MetropolisArchSite {
  readonly id: string
  readonly label: string
  /** Centre of the road directly beneath the arch apex (world space). */
  readonly center: MetropolisPoint3
  /** Local centre relative to `plan.center`. */
  readonly local: MetropolisPoint3
  /** Unit vector along the road direction (XZ). */
  readonly tangent: MetropolisPoint2
  /** Unit vector across the road from left abutment to right abutment (XZ). */
  readonly spanAxis: MetropolisPoint2
  /** Full clear horizontal span between pier inner faces (m). */
  readonly clearSpan: number
  /** Half-distance from road centreline to each pier centre (m). */
  readonly pierOffset: number
  /** Foundation pier radius (m), strictly verified road-clear. */
  readonly pierRadius: number
  /** Left pier world centre & deep anchored foot elevation. */
  readonly leftPier: MetropolisPoint3 & { readonly footY: number }
  /** Right pier world centre & deep anchored foot elevation. */
  readonly rightPier: MetropolisPoint3 & { readonly footY: number }
  /** Crown soffit elevation above road surface (m), always >= 10.5 m (exceeding >= 9 m invariant). */
  readonly headroom: number
  /** Total exterior apex height above road surface (m). */
  readonly apexHeight: number
  /** Arch structural depth along road axis (m). */
  readonly depth: number
  /** Deterministic per-arch seed. */
  readonly seed: number
}

/** One sculpted illuminated canyon tunnel vault framing a roadway cut. */
export interface MetropolisPortalSite {
  readonly id: string
  readonly label: string
  /** Centre of the road at the canyon vault midpoint (world space). */
  readonly center: MetropolisPoint3
  /** Local centre relative to `plan.center`. */
  readonly local: MetropolisPoint3
  /** Unit vector along the road direction (XZ). */
  readonly tangent: MetropolisPoint2
  /** Unit vector across the road (XZ). */
  readonly spanAxis: MetropolisPoint2
  /** Clear interior horizontal width (m). */
  readonly clearWidth: number
  /** Vault length along the road (m). */
  readonly length: number
  /** Foundation cheek-wall pier offset from road centreline (m). */
  readonly wallOffset: number
  /** Cheek-wall footing radius (m), strictly verified road-clear. */
  readonly wallRadius: number
  /** Left abutment world anchor & buried foot elevation. */
  readonly leftWall: MetropolisPoint3 & { readonly footY: number }
  /** Right abutment world anchor & buried foot elevation. */
  readonly rightWall: MetropolisPoint3 & { readonly footY: number }
  /** Interior vault soffit clearance above road surface (m), always >= 10.5 m. */
  readonly headroom: number
  /** Exterior ribbed crown height above road surface (m). */
  readonly crownHeight: number
  /** Deterministic per-vault seed. */
  readonly seed: number
}

/** Complete deterministic ~550 m Grand Synthesis Canyon Citadel masterplan. */
export interface MetropolisPlan {
  readonly seed: number
  readonly worldSize: number
  readonly center: MetropolisPoint3
  readonly yaw: number
  readonly axis: MetropolisPoint2
  readonly right: MetropolisPoint2
  /** Outer citadel radius in metres (~265..285 m, ~550 m diameter). */
  readonly outerRadius: number
  /** Central Civic Conservatory heart anchor lot. */
  readonly conservatoryCore: MetropolisZoneLot
  /** Scenic terraced Inner Spiral Sky-Boulevard & Overlook (no floating rocket pad at summit). */
  readonly spiralBoulevard: readonly MetropolisSpiralPoint[]
  /** Summit overlook belvedere plaza at the top of the spiral sky-boulevard. */
  readonly overlookBelvedere: MetropolisZoneLot
  /** All zoned architectural lots across Green Belt, Canyon Arcologies, Helical Towers, and Outer Crescents. */
  readonly lots: readonly MetropolisZoneLot[]
  /** Convenience filtered slices by zone for Lanes 2–4. */
  readonly greenBeltLots: readonly MetropolisZoneLot[]
  readonly arcologyLots: readonly MetropolisZoneLot[]
  readonly helicalTowerLots: readonly MetropolisZoneLot[]
  readonly outerCrescentLots: readonly MetropolisZoneLot[]
  /** Santiago Calatrava over-road gateway arch sites (road-clear piers, >= 10.5 m headroom). */
  readonly arches: readonly MetropolisArchSite[]
  /** Sculpted illuminated canyon tunnel vault sites (road-clear flanks, >= 10.5 m headroom). */
  readonly portals: readonly MetropolisPortalSite[]
  /** Diagnostic counts of rejected candidate lots kept off roads. */
  readonly rejectedForRoads: number
}

/** Shared procedural TSL materials owned by Lane 1 and reused across Lanes 1–5 (0 bitmaps, 0 extra samplers). */
export interface MetropolisSharedMaterials {
  readonly palette: MetropolisPalette
  /** Shared opaque architecture PBR + night-gated window/accent material (`color` + `aSurface`). */
  readonly solid: THREE.MeshStandardNodeMaterial
  /** Shared Santiago Calatrava alabaster-titanium & canyon sandstone arch/vault material. */
  readonly arch: THREE.MeshStandardNodeMaterial
  /** Shared transparent Fresnel conservatory & skylight glazing (must register meshes via `registerTransparent`). */
  readonly glass: THREE.MeshStandardNodeMaterial
  /** Shared solarpunk emerald terrace foliage material. */
  readonly foliage: THREE.MeshStandardNodeMaterial
  /** Shared transparent emerald-teal bio-canal reflection material (must register meshes via `registerTransparent`). */
  readonly water: THREE.MeshStandardNodeMaterial
  /** Shared night intensity uniform (`0` day -> `1` night). */
  readonly nightUniform: { value: number }
  /** Shared room clock uniform in seconds for gentle night shimmer & canal ripples. */
  readonly clockUniform: { value: number }
  /** Register any transparent Metropolis mesh with the global water draw-order sorter (`registerAcrossWater`). */
  registerTransparent(mesh: THREE.Object3D, mode?: AcrossWaterMode): void
  /** Unregister a transparent mesh on removal/disposal (`unregisterAcrossWater`). */
  unregisterTransparent(mesh: THREE.Object3D): void
  /** Update shared time & night uniforms once per frame (zero shader builds). */
  update(dt: number, night: number, roomTimeSec: number): void
  /** Dispose all shared GPU materials and unregister any still-tracked transparent meshes. */
  dispose(): void
}

/** Uniform mount handle returned by Lane 1 orchestrator and every plug-in district lane (Lanes 2–5). */
export interface MetropolisDistrictMount {
  readonly group: THREE.Group
  readonly colliders: readonly RAPIER.Collider[]
  draw(dt: number, camPos: THREE.Vector3, night: number, roomTimeSec: number): void
  fixedUpdate(playerPos: THREE.Vector3): void
  occupied?(p: { x: number; y: number; z: number; radius?: number }): boolean
  dispose(): void
}

/** Context passed into modular Lane 2–5 builder hooks by `mountMarsMetropolis`. */
export interface MetropolisLaneContext {
  readonly site: MetropolisSite
  readonly plan: MetropolisPlan
  readonly clearance: RoadClearanceChecker
  readonly materials: MetropolisSharedMaterials
  /**
   * Road-clear + core-clear + inter-district footprint clearance predicate shared across hooks.
   * Returns `true` only when `(x, z, radius)` clears all roadways, the Grand Conservatory heart,
   * and every footprint previously reserved by earlier lanes.
   */
  readonly isSiteClear?: (x: number, z: number, radius: number) => boolean
  /** Record a placed solid structure footprint so subsequent lanes avoid overlapping it. */
  readonly reserveFootprint?: (x: number, z: number, radius: number) => void
}

export type MetropolisLaneHook = (ctx: MetropolisLaneContext) => MetropolisDistrictMount | null | undefined

/** Modular plug-in slots so Lanes 2–5 attach to Lane 1 in 5 lines during integration. */
export interface MetropolisLaneHooks {
  /** Lane 2: Grand Conservatory Heart, Helical Bio-Towers & Terraced Canyon Arcologies. */
  readonly mountCoreAndArcologies?: MetropolisLaneHook
  /** Lane 3: Green Belt Canals, Hydroponic Agro-Domes & Solarpunk Supertrees. */
  readonly mountGreenBelt?: MetropolisLaneHook
  /** Lane 4: Outer Sintered-Regolith Crescents, Heliostat Arrays & Spiral Sky-Boulevard Trim. */
  readonly mountOuterCrescents?: MetropolisLaneHook
  /** Lane 5: Grounded Starship Spaceport & Canyon Approach Link. */
  readonly mountSpaceportLink?: MetropolisLaneHook
}

export type { Road, RoadKind }
