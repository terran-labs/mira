/**
 * Procedural beach space crabs (#707).
 *
 * Generated bodies (crabShape.ts), two instanced draws (near and far shapes), no bitmaps, no models,
 * no physics bodies, and strict non-violence: nothing a player drives or fires ever reaches a crab
 * that is above the sand.
 *
 *   - Placed by a pure function of the world on gentle dry ocean beaches (`sea + 0.20 m` to
 *     `sea + 3.2 m`, gentle slope, clear of roads, pads, structures, caverns and inland water; none on
 *     the Moon or lava seas), in colonies of two to four, each with a route along its own beach.
 *   - Their walks and dances are a plan on the room's clock (crabPlan.ts): rests, ambles, dashes and
 *     long journeys along curves, and now and then a colony's square, line, circle or do-si-do dance on
 *     a shared beat, the same for every player. They always walk sideways.
 *   - What vehicles and beams do overrides the plan, as before:
 *       FORAGE (0) -> following the plan
 *       FEISTY (1) -> faces an approaching vehicle at mid range, raises its claws and sidesteps
 *       FLEE   (2) -> dashes sideways away from a close vehicle
 *       BURROW (3) -> dives into the sand in a fraction of a second when a vehicle comes close, lies on a
 *                     fast collision course (to 80 m/s and more) or a beam sweeps toward it, fully under
 *                     before anything arrives, leaving a shaded mark in the sand that fades
 *       PEEK   (4) -> its eyes come up out of the sand, lit at night, before it climbs out
 *   - At night their eyes and a seam round the shell glow, in the language of the world's other living
 *     light (bioGlow.ts).
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, cameraViewMatrix, cos, dot, float, max, mix, normalize, renderGroup, sin, smoothstep,
  uniform, vec3, vec4,
} from 'three/tsl'
import { defineParam, params } from '../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { GroundPatch } from './groundPatch'
import type { Game, System } from '../../core/Game'
import { registerPrePassSkip, skipInNormalsPrePass } from '../../core/prePassSkip'
import { levelNumber, qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { applyCurve } from '../curve'
import { seaLevel } from '../seaLevel'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { hasMarineEcosystem } from './worldTraits'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { lavaSurfaceAt } from './lava'
import { sameValue } from './groundTiles'
import { laidOnce } from './madeGround'
import { hash2, subSeed } from './noise'
import {
  CRAB_RADIUS, DANCE_WINDOW_S, FOLLOW_RATE, buildCrabRoute, crabPlace, danceAt, danceFloor, dancePose, limitCrabLead, walkPlan,
  type CrabPlanPoint, type CrabRoute,
} from './crabPlan'
import { CRAB_FAR, CRAB_NEAR, crabShape, type CrabDetail } from './crabShape'
import { nightVisNode } from './bioGlow'
import { warmGear } from '../../gear/warm'
import { FarGroup } from '../../core/farGroup'
import { CrabBurrows } from './CrabBurrows'
import { headlightsEnabled } from '../../vehicles/effects/headlights'
import { headlightLevel } from '../headlightDaylight'
import { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { seaFrozen } from './seaIce'
import { hasMarsOceans, worldSeaKind } from './settings'
import { springCavePoolSurfaceAt } from './springCaveLayout'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { registerWildlifeSource } from '../wildlifeRegistry'

/** Unified toggle for procedural beach space crabs (#707). */
export const worldSpaceCrabs = defineParam<number>({
  id: 'world.spaceCrabs',
  label: 'Beach space crabs',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

/** Maximum beach space crabs spawned across a world's beaches. */
export const MAX_SPACE_CRABS = 48
/** Camera draw and active-simulation range for beach crabs, metres. */
export const CRAB_DRAW_DIST = 160
/** Beach elevation window above sea level, metres. */
export const CRAB_BEACH_MIN_H = 0.20
export const CRAB_BEACH_MAX_H = 3.20
export const CRAB_MIN_NORMAL_Y = 0.86

/** Behavioral states for the space-crab state machine. */
export const CRAB_FORAGE = 0
export const CRAB_FEISTY = 1
export const CRAB_FLEE = 2
export const CRAB_BURROW = 3
export const CRAB_PEEK = 4

export type CrabBehaviorState =
  | typeof CRAB_FORAGE
  | typeof CRAB_FEISTY
  | typeof CRAB_FLEE
  | typeof CRAB_BURROW
  | typeof CRAB_PEEK

/** Threat detection and non-violence burrow tuning constants. */
export const CRAB_FEISTY_RANGE = 22
export const CRAB_FLEE_RANGE = 12
export const CRAB_CLOSE_BURROW_RANGE = 7.5
export const CRAB_VEHICLE_LOOKAHEAD_S = 0.55
export const CRAB_VEHICLE_CORRIDOR_R = 6.5
export const CRAB_LASER_LOOKAHEAD_S = 0.75
export const CRAB_LASER_SAFETY_R = 6.0
export const CRAB_BURROW_RATE = 5.5 // ~0.18 s baseline full burrow
export const CRAB_UNBURROW_RATE = 2.6
export const CRAB_HOLD_MIN_S = 2.0
export const CRAB_PEEK_DURATION_S = 2.25
export const CRAB_PEEK_LIFT = .74
const PEEK_DEPTH = .76
export const CRAB_SINK = 1.15

/** Only the stalks are above the rim during this turn. Keep the walking heading intact. */
export function crabDrawYaw(a: SpaceCrabAgent): number {
  if (a.state !== CRAB_PEEK) return a.yaw
  const t = 1 - a.stateTimer / CRAB_PEEK_DURATION_S
  return a.yaw + a.sideDir * .66 * a.peekAmount * Math.sin(2 * Math.PI * t)
}
export const CRAB_SAFE_CLEAR_R = 14.0
/** Fastest a crab walks to catch up with its plan (after hiding, or coming into a dance), m/s. */
export const CRAB_CATCH_UP_SPEED = 3.2

export interface CrabVehicleThreat {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
}

export interface CrabLaserThreat {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
}

export interface SpaceCrabSeed {
  homeX: number
  homeZ: number
  y: number
  /** Initial facing yaw (radians): +Z local forward faces `(sin(yaw), cos(yaw))`. */
  yaw: number
  scale: number
  hueIndex: number
  seed: number
  /** Which colony (index into the colonies' routes) and which member of it. */
  colony?: number
  member?: number
}

/** A world's crab colonies: every crab, and each colony's beach route, seed and size. */
export interface SpaceCrabColonies {
  seeds: SpaceCrabSeed[]
  routes: CrabRoute[]
  colonySeeds: number[]
  members: number[]
  /** Which of the places tried each colony settled at. */
  beaches?: readonly { i: number; crabs: readonly number[] }[]
}

export interface SpaceCrabAgent {
  homeX: number
  homeZ: number
  x: number
  y: number
  z: number
  /** Facing yaw in radians; forward = `(sin(yaw), cos(yaw))`, sideways right = `(cos(yaw), -sin(yaw))`. */
  yaw: number
  /** Last horizontal travel velocity (m/s), strictly perpendicular to facing forward when moving. */
  moveVx: number
  moveVz: number
  scale: number
  state: CrabBehaviorState
  /** +1 = scuttling right (+X local), -1 = scuttling left (-X local). */
  sideDir: 1 | -1
  scuttlePhase: number
  feistyAmount: number
  /** 0 = fully above sand, 1 = 100% safely buried underground. */
  burrowProgress: number
  /** 0 = hidden/normal, 1 = stalked eyes peeking out of the sand mound. */
  peekAmount: number
  stateTimer: number
  pauseTimer: number
  r: number
  g: number
  b: number
  seed: number
  /** Colony index (-1 for none) and place in it; the palette slot and tint the shader colours it by. */
  colony: number
  member: number
  hueIndex: number
  tint: number
  /** Whether the crab was simulated last frame (a crab coming back into range starts where its plan has it). */
  live: boolean
  /** Whether this dive has already left its burrow mark. */
  marked: boolean
}

interface PaletteRGB { r: number; g: number; b: number }
const rgbHex = (hex: number): PaletteRGB => {
  const c = new THREE.Color(hex)
  return { r: c.r, g: c.g, b: c.b }
}

/** Biome-matched alien beach crab carapace palettes keyed by `terrain.look`. */
const CRAB_BIOME_PALETTES: Record<number, readonly PaletteRGB[]> = {
  // Volcanic / Kalraith: obsidian-ember coral, glowing amethyst, volcanic gold
  0: [rgbHex(0xe86838), rgbHex(0xa86ee8), rgbHex(0xf0a63e)],
  // Desert: sunlit amber-gold, terracotta-coral, oasis-turquoise
  1: [rgbHex(0xf2b244), rgbHex(0xe86c48), rgbHex(0x46b8b0)],
  // Alpine: frost-pearl blue, glacier-teal, alpine-berry coral
  2: [rgbHex(0x88c8f2), rgbHex(0x4bc2c8), rgbHex(0xd87c9a)],
  // Archipelago: tropical coral-orange, lagoon-turquoise, sunset-tangerine
  3: [rgbHex(0xf26444), rgbHex(0x30c8be), rgbHex(0xf69842)],
  // Ice: diamond frost-pearl, aurora-cyan, pale-lilac
  4: [rgbHex(0x9ee0ff), rgbHex(0x5ad8e8), rgbHex(0xb4a4f5)],
  // Obsidian: royal amethyst, violet-rose, ember-coral
  5: [rgbHex(0xa468f0), rgbHex(0xe06a94), rgbHex(0xf0924a)],
  // Badlands: sunlit amber-gold, canyon-vermilion, desert-turquoise
  6: [rgbHex(0xf0aa40), rgbHex(0xe25d42), rgbHex(0x48b8ae)],
  // Mire: bioluminescent plum-jade, alien-orchid, lime-shell
  8: [rgbHex(0x50d894), rgbHex(0xb46ce8), rgbHex(0xa6da4c)],
}

const DEFAULT_CRAB_PALETTE: readonly PaletteRGB[] = CRAB_BIOME_PALETTES[3]
const unit = (bits: number): number => (bits >>> 0) / 4294967296

function normalizeAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2
  while (a < -Math.PI) a += Math.PI * 2
  return a
}

function approachAngle(cur: number, target: number, maxStep: number): number {
  const diff = normalizeAngle(target - cur)
  if (Math.abs(diff) <= maxStep) return normalizeAngle(target)
  return normalizeAngle(cur + Math.sign(diff) * maxStep)
}

/**
 * Deterministically place beach space-crab colonies strictly on gentle dry ocean beaches
 * (`sea + 0.20..3.20 m`, slope `ny >= 0.86`, clear of roads, pads, structures, caverns, and
 * inland lakes/rivers). Returns empty on barren/dry worlds (Moon, Mars) or lava seas.
 */
export function buildSpaceCrabLayout(
  data: TerrainData,
  sea: number,
  seaKind: number,
  maxCrabs: number = MAX_SPACE_CRABS,
): SpaceCrabSeed[] {
  return buildSpaceCrabColonies(data, sea, seaKind, maxCrabs).seeds
}

/** Route points each way from a colony's home (about `ROUTE_STEP` m apart): up to 60 m of beach. */
export const CRAB_ROUTE_STEPS = 20

/** The crabs and their colonies, with each colony's route along its own beach (#707). */
export function buildSpaceCrabColonies(
  data: TerrainData,
  sea: number,
  seaKind: number,
  maxCrabs: number = MAX_SPACE_CRABS,
  frozen = false,
  ground?: HeightSampler,
): SpaceCrabColonies {
  const none: SpaceCrabColonies = { seeds: [], routes: [], colonySeeds: [], members: [] }
  const ctx = resolveBiomeContext({ settings: data.settings, sea, seaKind, seaFrozen: frozen })
  if (
    !isFeaturePermitted(ctx, 'fauna:space-crabs') ||
    !hasMarineEcosystem(data) ||
    data.settings.dry > 0 ||
    hasMarsOceans(data.settings) ||
    seaKind !== 1 ||
    frozen ||
    !Number.isFinite(sea) ||
    maxCrabs <= 0
  ) {
    return none
  }

  const sampler = ground ?? new HeightSampler(data)
  const occupancy = structuralOccupancy(data)
  const seed = subSeed(data.seed, 707)
  const size = data.size
  const n = { x: 0, y: 1, z: 0 }
  const out: SpaceCrabSeed[] = []

  const isBeachSpot = (x: number, z: number): { y: number; yaw: number } | null => {
    const wx = wrapCoord(x, size), wz = wrapCoord(z, size)
    const y = sampler.heightAt(wx, wz)
    const above = y - sea
    if (above < CRAB_BEACH_MIN_H || above > CRAB_BEACH_MAX_H) return null
    if (sampler.normalAt(wx, wz, n).y < CRAB_MIN_NORMAL_Y) return null
    if (data.lava && lavaSurfaceAt(data.lava, wx, wz, sea) > sea) return null
    if (data.caves?.length && springCavePoolSurfaceAt(data.caves, wx, wz, sea) > sea) return null
    if (occupancy.overlaps(wx, wz, 2.5, 4.0)) return null
    if (nearCavern(data, wx, wz, 12)) return null
    // Check gradient to confirm open ocean water lies nearby downhill (true coastal beach, not inland hollow).
    const gx = (sampler.heightAt(wx + 8, wz) - sampler.heightAt(wx - 8, wz)) / 16
    const gz = (sampler.heightAt(wx, wz + 8) - sampler.heightAt(wx, wz - 8)) / 16
    const gLen = Math.hypot(gx, gz)
    if (gLen < 0.015) return null
    const seaDirX = -gx / gLen, seaDirZ = -gz / gLen
    // Must reach ocean water within 28 m downhill.
    const probe1 = sampler.heightAt(wx + seaDirX * 16, wz + seaDirZ * 16)
    const probe2 = sampler.heightAt(wx + seaDirX * 28, wz + seaDirZ * 28)
    if (probe1 > sea + 0.1 && probe2 > sea - 0.1) return null
    // Face outward toward the sea (`+Z` local = `(sin(yaw), cos(yaw))`), so sideways motion runs parallel to shore!
    const yaw = Math.atan2(seaDirX, seaDirZ)
    return { y, yaw }
  }

  const colonySpacingSq = 72 * 72
  const crabSpacingSq = 3.2 * 3.2
  const colonies: { x: number; z: number }[] = []
  const routes: CrabRoute[] = [], colonySeeds: number[] = [], members: number[] = []
  // A route point must be the same good beach a crab may be placed on; its seaward direction from the slope.
  const routeBeach = (x: number, z: number): { seaX: number; seaZ: number } | null => {
    const b = isBeachSpot(x, z)
    return b ? { seaX: Math.sin(b.yaw), seaZ: Math.cos(b.yaw) } : null
  }

  // Scan candidate shoreline coves deterministically across the world tile. On a shaped world the
  // coves are those the made world chose (madeGround.ts), each laid again on its beach as it now is:
  // a new beach dug on one shore would otherwise deal every colony after it afresh (#542). Each keeps
  // the crabs it had there: a crab lost on one shore leaves no room under the limit for one on another.
  const beaches: { i: number; crabs: number[] }[] = []
  const chosen = data.made && (laidOnce(sampler, `crabs ${sea} ${seaKind} ${maxCrabs}`, () => buildSpaceCrabColonies(data.made!, sea, seaKind, maxCrabs)).beaches ?? [])
  for (let k = 0; k < (chosen?.length ?? 3600) && out.length < maxCrabs; k++) {
    const i = chosen ? chosen[k].i : k
    const x = (unit(hash2(i, 0, seed)) - 0.5) * size
    const z = (unit(hash2(i, 1, seed)) - 0.5) * size
    const spot = isBeachSpot(x, z)
    if (!spot) continue

    let farEnough = true
    for (let c = 0; c < colonies.length; c++) {
      const dx = wrapDelta(x, colonies[c].x, size)
      const dz = wrapDelta(z, colonies[c].z, size)
      if (dx * dx + dz * dz < colonySpacingSq) { farEnough = false; break }
    }
    if (!farEnough) continue
    const tangentX = Math.cos(spot.yaw), tangentZ = -Math.sin(spot.yaw)
    const route = buildCrabRoute(wrapCoord(x, size), wrapCoord(z, size), tangentX, tangentZ, CRAB_ROUTE_STEPS, routeBeach)
    if (!route) continue
    const colony = colonies.length
    colonies.push({ x, z })
    routes.push(route)
    colonySeeds.push(subSeed(seed, 50000 + i))
    const crabs: number[] = []
    beaches.push({ i, crabs })
    members.push(0)

    const groupCount = 2 + (hash2(i, 2, seed) % 3) // 2..4 crabs per beach cove
    const mayStand = chosen && chosen[k].crabs
    for (let k = 0; k < groupCount && out.length < maxCrabs; k++) {
      if (mayStand && !mayStand.includes(k)) continue
      let cx: number
      let cz: number
      let subSpot: { y: number; yaw: number } | null
      if (k === 0) {
        cx = wrapCoord(x, size)
        cz = wrapCoord(z, size)
        subSpot = spot
      } else {
        const along = (k - (groupCount - 1) * 0.5) * (4.2 + 2.2 * unit(hash2(i, 10 + k, seed)))
        const cross = (unit(hash2(i, 20 + k, seed)) - 0.5) * 3.0
        cx = wrapCoord(x + tangentX * along - tangentZ * cross, size)
        cz = wrapCoord(z + tangentZ * along + tangentX * cross, size)
        subSpot = isBeachSpot(cx, cz)
      }
      if (!subSpot) continue

      let clash = false
      for (let prev = Math.max(0, out.length - 6); prev < out.length; prev++) {
        const dx = wrapDelta(cx, out[prev].homeX, size)
        const dz = wrapDelta(cz, out[prev].homeZ, size)
        if (dx * dx + dz * dz < crabSpacingSq) { clash = true; break }
      }
      if (clash) continue

      const crabSeed = subSeed(seed, i * 13 + k + 1)
      crabs.push(k)
      out.push({
        homeX: cx,
        homeZ: cz,
        y: subSpot.y,
        yaw: subSpot.yaw,
        scale: 0.58 + 0.28 * unit(hash2(i, 30 + k, seed)),
        hueIndex: hash2(i, 40 + k, seed) % 3,
        seed: crabSeed,
        colony,
        member: members[colony]++,
      })
    }
  }

  // Use the complete cast, including neighbours outside the camera's range or quality cap.
  for (const home of out) {
    const route = routes[home.colony!]
    route.places ??= []
    route.places.push(crabPlace(route, home, out, size))
  }
  return { seeds: out, routes, colonySeeds, members, beaches }
}

/** Create initialized mutable crab agents from a deterministic beach layout. */
export function createSpaceCrabAgents(seeds: readonly SpaceCrabSeed[], look: number): SpaceCrabAgent[] {
  const palette = CRAB_BIOME_PALETTES[look] ?? DEFAULT_CRAB_PALETTE
  const agents: SpaceCrabAgent[] = new Array(seeds.length)
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i]
    const col = palette[s.hueIndex % palette.length]
    const tint = 0.88 + 0.24 * unit(s.seed)
    agents[i] = {
      homeX: s.homeX,
      homeZ: s.homeZ,
      x: s.homeX,
      y: s.y,
      z: s.homeZ,
      yaw: s.yaw,
      moveVx: 0,
      moveVz: 0,
      scale: s.scale,
      state: CRAB_FORAGE,
      sideDir: (s.seed & 1) ? 1 : -1,
      scuttlePhase: unit(s.seed >>> 4) * Math.PI * 2,
      feistyAmount: 0,
      burrowProgress: 0,
      peekAmount: 0,
      stateTimer: 1.5 + unit(s.seed >>> 8) * 3.0,
      pauseTimer: 0,
      r: Math.min(1.15, col.r * tint),
      g: Math.min(1.15, col.g * tint),
      b: Math.min(1.15, col.b * tint),
      seed: s.seed,
      colony: s.colony ?? -1,
      member: s.member ?? 0,
      hueIndex: s.hueIndex % palette.length,
      tint,
      live: false,
      marked: false,
    }
  }
  return agents
}

export interface CrabGroundQuery {
  size: number
  heightAt(x: number, z: number): number
  normalYAt?(x: number, z: number): number
}

/**
 * Pure zero-allocation step function for one space crab agent (#707).
 *
 * Guarantees:
 *   1. Strict sideways locomotion: whenever the crab walks (`FORAGE`, `FEISTY`, `FLEE`), its
 *      horizontal velocity `(moveVx, moveVz)` lies strictly along its local `±X` right axis,
 *      perpendicular to its forward facing `(sin(yaw), cos(yaw))`.
 *   2. Strict non-violence dodge: any close vehicle (`< 7.5 m`), high-speed predictive vehicle
 *      corridor (`t in [0, 0.55 s]`, radius `6.5 m`), or sweeping laser/tag beam (`t in [0, 0.75 s]`,
 *      radius `6.0 m`) immediately triggers `CRAB_BURROW` with dynamic reflex speed so
 *      `burrowProgress` reaches `1.0` strictly BEFORE arrival.
 */
export function stepSpaceCrabAgent(
  agent: SpaceCrabAgent,
  dt: number,
  sea: number,
  ground: CrabGroundQuery,
  vehicles: readonly CrabVehicleThreat[],
  lasers: readonly CrabLaserThreat[],
  plan: CrabPlanPoint | null = null,
): void {
  if (!(dt > 0) || !Number.isFinite(dt)) return
  const stepDt = dt > 0.1 ? 0.1 : dt
  const size = ground.size

  // 1. Evaluate laser / tag beam threats (highest priority: instant non-violent burrow!).
  let laserThreat = false
  let minLaserTime = Infinity
  for (let i = 0; i < lasers.length; i++) {
    const l = lasers[i]
    const lx = size > 0 ? nearestImage(l.x, agent.x, size) : l.x
    const lz = size > 0 ? nearestImage(l.z, agent.z, size) : l.z
    const rx = lx - agent.x
    const ry = l.y - (agent.y + 0.35)
    const rz = lz - agent.z
    const velSq = l.vx * l.vx + l.vy * l.vy + l.vz * l.vz
    let tClosest = 0
    if (velSq > 1e-4) {
      tClosest = -(rx * l.vx + ry * l.vy + rz * l.vz) / velSq
      if (tClosest < 0) tClosest = 0
      else if (tClosest > CRAB_LASER_LOOKAHEAD_S) tClosest = CRAB_LASER_LOOKAHEAD_S
    }
    const cx = rx + l.vx * tClosest
    const cy = ry + l.vy * tClosest
    const cz = rz + l.vz * tClosest
    const dSq = cx * cx + cy * cy + cz * cz
    if (dSq <= CRAB_LASER_SAFETY_R * CRAB_LASER_SAFETY_R) {
      laserThreat = true
      if (tClosest < minLaserTime) minLaserTime = tClosest
    }
  }

  // 2. Evaluate vehicle proximity and predictive high-speed arrival corridors.
  let nearestDist = Infinity
  let nearestDx = 0
  let nearestDz = 0
  let vehicleBurrowThreat = false
  let minVehicleTime = Infinity
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i]
    const vxPos = size > 0 ? nearestImage(v.x, agent.x, size) : v.x
    const vzPos = size > 0 ? nearestImage(v.z, agent.z, size) : v.z
    const rx = vxPos - agent.x
    const rz = vzPos - agent.z
    const dy = v.y - agent.y
    const hDistSq = rx * rx + rz * rz
    const hDist = Math.sqrt(hDistSq)
    if (hDist < nearestDist && Math.abs(dy) < 18) {
      nearestDist = hDist
      nearestDx = rx
      nearestDz = rz
    }
    if (hDist < CRAB_CLOSE_BURROW_RANGE && Math.abs(dy) < 10) {
      vehicleBurrowThreat = true
      const speed = Math.hypot(v.vx, v.vz)
      const eta = speed > 1 ? Math.max(0.01, (hDist - 3.5) / speed) : 0.25
      if (eta < minVehicleTime) minVehicleTime = eta
      continue
    }
    const velSq = v.vx * v.vx + v.vz * v.vz
    if (velSq >= 4 && Math.abs(dy) < 14) {
      let tClosest = -(rx * v.vx + rz * v.vz) / velSq
      if (tClosest >= 0 && tClosest <= CRAB_VEHICLE_LOOKAHEAD_S) {
        const cx = rx + v.vx * tClosest
        const cz = rz + v.vz * tClosest
        if (cx * cx + cz * cz <= CRAB_VEHICLE_CORRIDOR_R * CRAB_VEHICLE_CORRIDOR_R) {
          vehicleBurrowThreat = true
          const bumperEta = Math.max(0.01, tClosest - 3.5 / Math.sqrt(velSq))
          if (bumperEta < minVehicleTime) minVehicleTime = bumperEta
        }
      }
    }
  }

  const urgentBurrow = laserThreat || vehicleBurrowThreat
  const threatNear = urgentBurrow || nearestDist < CRAB_SAFE_CLEAR_R

  // 3. State transitions.
  if (urgentBurrow) {
    if (agent.state !== CRAB_BURROW) {
      agent.state = CRAB_BURROW
      agent.stateTimer = CRAB_HOLD_MIN_S
      agent.peekAmount = 0
    } else if (agent.stateTimer < CRAB_HOLD_MIN_S * 0.5) {
      agent.stateTimer = CRAB_HOLD_MIN_S * 0.5
    }
  } else if (agent.state === CRAB_BURROW) {
    if (agent.burrowProgress >= 0.999) {
      if (!threatNear) {
        agent.stateTimer -= stepDt
        if (agent.stateTimer <= 0) {
          agent.state = CRAB_PEEK
          agent.stateTimer = CRAB_PEEK_DURATION_S
        }
      } else {
        agent.stateTimer = Math.max(agent.stateTimer, 0.8)
      }
    }
  } else if (agent.state === CRAB_PEEK) {
    if (threatNear) {
      agent.state = CRAB_BURROW
      agent.stateTimer = CRAB_HOLD_MIN_S
      agent.peekAmount = 0
    } else {
      agent.stateTimer -= stepDt
      if (agent.stateTimer <= 0) {
        agent.state = CRAB_FORAGE
        agent.stateTimer = 2.0 + unit((agent.seed + Math.floor(agent.scuttlePhase * 10)) >>> 0) * 3.0
      }
    }
  } else {
    // Above ground: select FLEE, FEISTY, or FORAGE.
    if (nearestDist < CRAB_FLEE_RANGE) {
      agent.state = CRAB_FLEE
    } else if (nearestDist < CRAB_FEISTY_RANGE) {
      agent.state = CRAB_FEISTY
    } else {
      agent.state = CRAB_FORAGE
    }
  }

  // 4. Execute state motion, claw pose, and burrow animation.
  agent.moveVx = 0
  agent.moveVz = 0

  if (agent.state === CRAB_BURROW) {
    // Compute reflex dive rate so burrowProgress hits 1.0 strictly BEFORE the incoming vehicle or laser arrives.
    let rate = CRAB_BURROW_RATE
    if (laserThreat) {
      const targetTime = Math.max(stepDt * 0.5, minLaserTime * 0.55)
      rate = Math.max(rate, 8.0, (1 - agent.burrowProgress) / targetTime)
    }
    if (vehicleBurrowThreat) {
      const targetTime = Math.max(stepDt * 0.5, minVehicleTime * 0.55)
      rate = Math.max(rate, 6.5, (1 - agent.burrowProgress) / targetTime)
    }
    agent.burrowProgress = Math.min(1, agent.burrowProgress + rate * stepDt)
    agent.feistyAmount = Math.max(0, agent.feistyAmount - 8 * stepDt)
    agent.peekAmount = Math.max(0, agent.peekAmount - 10 * stepDt)
    agent.scuttlePhase += stepDt * 18 * (1 - agent.burrowProgress)
    return
  }

  if (agent.state === CRAB_PEEK) {
    // Ease up once, then stay extended through both looks and into the climb.
    const rise = Math.min(1, (CRAB_PEEK_DURATION_S - agent.stateTimer) / .35)
    agent.peekAmount = rise * rise * (3 - 2 * rise)
    agent.burrowProgress = 1 - (1 - PEEK_DEPTH) * agent.peekAmount
    agent.feistyAmount = Math.max(0, agent.feistyAmount - 4 * stepDt)
    return
  }

  // The agent's world XZ is the dive anchor. Keep it through the first
  // fully surfaced frame, even when the colony's plan has moved far away.
  if (agent.burrowProgress > 0) {
    agent.burrowProgress = Math.max(0, agent.burrowProgress - CRAB_UNBURROW_RATE * stepDt)
    agent.peekAmount = agent.burrowProgress / PEEK_DEPTH
    agent.y = ground.heightAt(agent.x, agent.z)
    return
  }

  let speed = 0
  let followingPlan = false
  if (agent.state === CRAB_FORAGE && plan) {
    // Walk to where the plan has the crab now: toward the planned point, at the planned pace plus a
    // catch-up, always sideways. The crab turns so its right or left side leads along the way it must
    // go and only ever moves along that sideways axis (the sideways invariant holds while it turns).
    followingPlan = true
    const px = size > 0 ? nearestImage(plan.x, agent.x, size) : plan.x
    const pz = size > 0 ? nearestImage(plan.z, agent.z, size) : plan.z
    const dx = px - agent.x, dz = pz - agent.z
    const wantX = plan.vx + dx * FOLLOW_RATE, wantZ = plan.vz + dz * FOLLOW_RATE
    const want = Math.min(CRAB_CATCH_UP_SPEED, Math.hypot(wantX, wantZ))
    // In a dance the claws pump on the shared beat; on a walk they rest.
    const clawTarget = plan.dance > 0.01 ? plan.dance * (0.3 + 0.45 * (1 - plan.beat) * (1 - plan.beat)) : 0
    agent.feistyAmount += (clawTarget - agent.feistyAmount) * Math.min(1, 10 * stepDt)
    if (want > 0.04) {
      const dirX = wantX / Math.hypot(wantX, wantZ), dirZ = wantZ / Math.hypot(wantX, wantZ)
      const rightX = Math.cos(agent.yaw), rightZ = -Math.sin(agent.yaw)
      // Lead with whichever side already points nearer the way to go.
      if (rightX * dirX + rightZ * dirZ < -0.2) agent.sideDir = -1
      else if (rightX * dirX + rightZ * dirZ > 0.2) agent.sideDir = 1
      const targetYaw = normalizeAngle(Math.atan2(dirX, dirZ) - agent.sideDir * (Math.PI * 0.5))
      agent.yaw = approachAngle(agent.yaw, targetYaw, 4.5 * stepDt)
      const r2x = Math.cos(agent.yaw) * agent.sideDir, r2z = -Math.sin(agent.yaw) * agent.sideDir
      speed = want * Math.max(0, r2x * dirX + r2z * dirZ)
    } else if (Number.isFinite(plan.danceYaw)) {
      agent.yaw = approachAngle(agent.yaw, plan.danceYaw, 3 * stepDt)
    }
    // Dancers step together: their legs keep the shared beat.
    if (plan.dance > 0.5) agent.scuttlePhase = plan.beat * Math.PI * 2
  } else if (agent.state === CRAB_FORAGE) {
    agent.feistyAmount = Math.max(0, agent.feistyAmount - 3.5 * stepDt)
    agent.stateTimer -= stepDt
    if (agent.pauseTimer > 0) {
      agent.pauseTimer -= stepDt
      // Cute idle claw wave during brief forage pauses.
      agent.feistyAmount = Math.min(0.35, agent.feistyAmount + 1.4 * stepDt)
    } else {
      speed = 1.45
      if (agent.stateTimer <= 0) {
        const flipRoll = unit((agent.seed + Math.floor(agent.scuttlePhase * 13)) >>> 0)
        if (flipRoll < 0.35) agent.pauseTimer = 0.7 + flipRoll * 2.0
        else agent.sideDir = agent.sideDir === 1 ? -1 : 1
        agent.stateTimer = 1.8 + flipRoll * 3.4
      }
    }
  } else if (agent.state === CRAB_FEISTY) {
    // Face the player/vehicle directly (`+Z` forward toward threat), raise claws high, and sidestep!
    const faceYaw = Math.atan2(nearestDx, nearestDz)
    agent.yaw = approachAngle(agent.yaw, faceYaw, 6.5 * stepDt)
    agent.feistyAmount = Math.min(1, agent.feistyAmount + 5.5 * stepDt)
    agent.stateTimer -= stepDt
    if (agent.stateTimer <= 0) {
      agent.sideDir = agent.sideDir === 1 ? -1 : 1
      agent.stateTimer = 0.8 + unit((agent.seed + Math.floor(agent.scuttlePhase * 7)) >>> 0) * 1.1
    }
    speed = 1.25
  } else {
    // CRAB_FLEE: orient facing perpendicular to escape line so sideways scuttle dashes straight away from threat!
    const awayYaw = Math.atan2(-nearestDx, -nearestDz)
    // Right axis is `(cos(yaw), -sin(yaw))` = `(sin(yaw + PI/2), cos(yaw + PI/2))`.
    // Setting `yaw = awayYaw - sideDir * PI/2` points `sideDir * right` straight along `awayYaw`!
    const fleeYaw = normalizeAngle(awayYaw - agent.sideDir * (Math.PI * 0.5))
    agent.yaw = approachAngle(agent.yaw, fleeYaw, 10.0 * stepDt)
    agent.feistyAmount = Math.min(0.65, agent.feistyAmount + 3.0 * stepDt)
    speed = 4.6
  }

  if (speed > 0 && agent.burrowProgress === 0) {
    // STRICT SIDEWAYS LOCOMOTION: travel strictly along `sideDir * right`, perpendicular to `forward = (sin(yaw), cos(yaw))`.
    const rightX = Math.cos(agent.yaw)
    const rightZ = -Math.sin(agent.yaw)
    const vx = rightX * agent.sideDir * speed
    const vz = rightZ * agent.sideDir * speed
    const nextX = size > 0 ? wrapCoord(agent.x + vx * stepDt, size) : agent.x + vx * stepDt
    const nextZ = size > 0 ? wrapCoord(agent.z + vz * stepDt, size) : agent.z + vz * stepDt
    const nextY = ground.heightAt(nextX, nextZ)
    const nextNy = ground.normalYAt ? ground.normalYAt(nextX, nextZ) : 1
    const homeDx = size > 0 ? wrapDelta(nextX, agent.homeX, size) : nextX - agent.homeX
    const homeDz = size > 0 ? wrapDelta(nextZ, agent.homeZ, size) : nextZ - agent.homeZ
    // A planned walk keeps to its route, which is checked beach end to end; a free forage keeps near home.
    const withinCove = agent.state === CRAB_FLEE || followingPlan || (homeDx * homeDx + homeDz * homeDz <= 18 * 18)
    const validSand = nextY >= sea + 0.14 && nextY <= sea + 3.6 && nextNy >= 0.82 && withinCove

    if (validSand) {
      agent.x = nextX
      agent.y = nextY
      agent.z = nextZ
      agent.moveVx = vx
      agent.moveVz = vz
      if (!(followingPlan && plan && plan.dance > 0.5)) agent.scuttlePhase += stepDt * (speed * 7.5)
    } else if (followingPlan) {
      // The plan's point is good beach but this step is not (a curve's edge): wait for the plan to move on.
      agent.y = ground.heightAt(agent.x, agent.z)
    } else if (agent.state === CRAB_FLEE) {
      // Cornered near surf or cliff while fleeing: burrow straight into the sand immediately!
      agent.state = CRAB_BURROW
      agent.stateTimer = CRAB_HOLD_MIN_S
      agent.burrowProgress = Math.min(1, agent.burrowProgress + CRAB_BURROW_RATE * stepDt)
    } else {
      agent.sideDir = agent.sideDir === 1 ? -1 : 1
      agent.stateTimer = 1.4
    }
  } else {
    // Keep grounded height synced even when paused.
    agent.y = ground.heightAt(agent.x, agent.z)
    agent.scuttlePhase += stepDt * (agent.state === CRAB_FEISTY ? 7.0 : 2.0)
  }
}


// ---------------------------------------------------------------------------------------------
// Body, light and drawing (#707, rebuilt 15 December 2026)
// ---------------------------------------------------------------------------------------------
//
// What went wrong the first time, so it does not happen to the next creature:
//   - The first crab was an InstancedMesh whose material moved its parts from `positionLocal`.
//     Three applies the instance matrix to `positionLocal` before a material's positionNode runs,
//     so every "local" offset worked on world coordinates: `p.x += p.x * puff` flung the burrow's
//     sand pellets hundreds of metres (the long rods the owner saw while a crab burrowed), and every
//     other offset ignored the crab's turn and size. Here the crab is a plain mesh over instanced
//     geometry, as the mantas are, and its shader builds the world position itself from the
//     untransformed vertex and the crab's own position, yaw and scale.
//   - An InstancedMesh with instance colours also has its colour node multiplied by them, so a
//     colour node that used the instance colour too applied it twice (the burrow's salmon disc).
//     Here the crab's colour comes from its own instance data and nothing else.
//   - The burrow was sand built into the crab. It is now a mark on the ground, drawn the way a
//     laser scorch is: a shaded dent in the sand that fades.

/** Metres from the camera past which a crab is drawn with its far shape. */
export const CRAB_FAR_FROM = 30
/** Seconds a burrow mark lasts, fading over its last half. */
export const CRAB_MARK_LIFE_S = 9
/** A burrow mark's width, in crab sizes (its shaded middle is about 0.42 of that). */
export const CRAB_MARK_SIZE = 3.4

/** How brightly the crabs glow at night: their eyes and the seam round the shell. */
export const worldCrabGlow = defineParam<number>({
  id: 'world.crabGlow', label: 'Beach crabs: glow at night', group: 'World', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * A small bright catchlight in each eye, the highlight a wet eye throws back in a photograph, so a crab
 * looks alive by day as well as at night. 0 leaves the eyes plain dark glass.
 */
export const worldCrabCatchlight = defineParam<number>({
  id: 'world.crabCatchlight', label: 'Beach crabs: catchlight in the eyes', group: 'World', scope: 'client', default: 1, min: 0, max: 1.5, step: 0.05,
})
/** How dark a burrow mark is in the sand. */
export const worldCrabBurrowMark = defineParam<number>({
  id: 'world.crabBurrowMark', label: 'Beach crabs: burrow mark darkness', group: 'World', scope: 'client', default: 0.9, min: 0, max: 1, step: 0.05,
})

/** The crab's light, one colour for the whole kind: sea-glass green, warmed a little by the colony's shell. */
const CRAB_LIGHT = new THREE.Color(0.12, 0.85, 0.55)

/**
 * The crab's instanced geometry at one level of detail (`crabShape.ts`), with its three
 * instance attributes: `crabAt` (x, y, z, yaw), `crabState` (gait phase, feisty, burrow, peek)
 * and `crabLook` (palette slot, tint, glow, scale). With `position`, `normal` and `crabPart` that
 * is six vertex buffers.
 */
export function buildSpaceCrabGeometry(detail: CrabDetail = CRAB_NEAR, capacity = MAX_SPACE_CRABS): THREE.InstancedBufferGeometry {
  const s = crabShape(detail)
  const g = new THREE.InstancedBufferGeometry()
  g.name = detail === CRAB_FAR ? 'space-crab-far' : 'space-crab'
  g.setAttribute('position', new THREE.Float32BufferAttribute(s.position, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(s.normal, 3))
  g.setAttribute('crabPart', new THREE.Float32BufferAttribute(s.part, 4))
  g.setIndex(s.index)
  for (const name of ['crabAt', 'crabState', 'crabLook']) {
    g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.StreamDrawUsage))
  }
  g.instanceCount = 0
  g.computeBoundingSphere()
  return g
}

/** The crabs' one material: shape, colour and light from each crab's own instance data. */
export function createSpaceCrabMaterial(): {
  material: THREE.MeshStandardNodeMaterial
  palette: THREE.Vector3[]
} {
  const palette = [new THREE.Vector3(1, 0.4, 0.3), new THREE.Vector3(0.2, 0.8, 0.75), new THREE.Vector3(1, 0.6, 0.25)]
  const pal = palette.map(v => uniform(v).setGroup(renderGroup))
  const glowScale = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2, worldCrabGlow.value)))
  const catchScale = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(1.5, worldCrabCatchlight.value)))
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.4, metalness: 0.04 })
  mat.name = 'space-crabs'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.85)

  const cPart = attribute('crabPart', 'vec4') // (part, side, detail, flex)
  const at = attribute('crabAt', 'vec4') // (x, y, z, yaw)
  const st = attribute('crabState', 'vec4') // (gait phase, feisty, burrow, peek)
  const look = attribute('crabLook', 'vec4') // (palette slot, tint, glow, scale)
  const local = attribute('position', 'vec3')

  // Part masks: whole numbers per part, so a mask is exact.
  const isEye = smoothstep(0.5, 0.9, cPart.x).mul(float(1).sub(smoothstep(1.1, 1.5, cPart.x)))
  const isClaw = smoothstep(1.5, 1.9, cPart.x).mul(float(1).sub(smoothstep(2.1, 2.5, cPart.x)))
  const isLeg = smoothstep(2.5, 2.9, cPart.x)
  const isShell = float(1).sub(smoothstep(0.1, 0.5, cPart.x))
  const isBall = isEye.mul(smoothstep(0.65, 0.85, cPart.w))

  // Shape, in the crab's own frame and size: legs step, claws lift, eyes bob and peek, the body sinks
  // into the sand as it burrows. Then turned by its yaw, sized and placed: nothing here reads a
  // position three has already placed.
  const yaw = at.w, cy = cos(yaw), sy = sin(yaw), size = look.w
  mat.positionNode = Fn(() => {
    const phase = st.x, feisty = st.y, burrow = st.z, peek = st.w, flex = cPart.w, side = cPart.y
    const legCycle = phase.add(cPart.z)
    const stride = sin(legCycle).mul(0.09).mul(flex).mul(isLeg)
    const lift = max(float(0), cos(legCycle)).mul(0.12).mul(flex).mul(isLeg)
    const clawLift = feisty.mul(0.3).add(sin(phase.mul(0.5).add(side)).mul(0.03)).mul(flex).mul(isClaw)
    const clawSpread = feisty.mul(0.08).mul(side).mul(flex).mul(isClaw)
    const bob = abs(sin(phase)).mul(0.035).add(feisty.mul(0.04))
    const eyeBob = sin(phase.mul(0.37).add(cPart.z.mul(3))).mul(0.025).mul(flex).mul(isEye)
    // Under the sand: the whole crab sinks by more than its height; while peeking only the eyes come back up.
    // Stretch from the buried root. The top ring and eye move together.
    const stalk = smoothstep(.2, .5, flex).mul(isEye)
    const sink = burrow.mul(CRAB_SINK).sub(peek.mul(CRAB_PEEK_LIFT).mul(stalk))
    // Fold the claws and walking legs in before they reach the lip.
    const tuck = float(1).sub(smoothstep(0, .24, burrow).mul(isLeg.add(isClaw)).mul(.46))
    const lx = local.x.add(stride).add(clawSpread).mul(tuck)
    const ly = local.y.add(lift).add(clawLift).add(bob).add(eyeBob).sub(sink)
    const lz = local.z.mul(tuck)
    return vec3(
      at.x.add(lx.mul(cy).add(lz.mul(sy)).mul(size)),
      at.y.add(ly.mul(size)),
      at.z.add(lz.mul(cy).sub(lx.mul(sy)).mul(size)),
    )
  })()
  // The normal turned by the same yaw, handed to the lighting in view space.
  const n = attribute('normal', 'vec3')
  const worldNormal = vec3(n.x.mul(cy).add(n.z.mul(sy)), n.y, n.z.mul(cy).sub(n.x.mul(sy))).toVarying('vCrabNormal')
  const viewNormal = normalize(cameraViewMatrix.mul(vec4(worldNormal, 0)).xyz)
  mat.normalNode = viewNormal

  // Colour: the colony palette's slot, tinted. The shell is darker toward its rim and pale underneath,
  // as a crab's is; claws a shade brighter with dark tips; legs a shade darker; eyes dark and wet.
  const slot = look.x
  const base = mix(mix(pal[0], pal[1], smoothstep(0.5, 0.6, slot)), pal[2], smoothstep(1.5, 1.6, slot)).mul(look.y).toVarying('vCrabBase')
  const vLook = vec4(look.z, st.z, st.w, 0).toVarying('vCrabLife')
  mat.colorNode = skipInNormalsPrePass(Fn(() => {
    const lat = cPart.z
    const belly = float(1).sub(smoothstep(-0.7, 0.0, lat)).mul(isShell)
    const shell = mix(base.mul(float(0.78).add(lat.max(0).mul(0.3))), vec3(0.92, 0.86, 0.74), belly.mul(0.55))
    const claw = mix(base.mul(1.1), base.mul(0.32), smoothstep(0.93, 1.0, cPart.w))
    const leg = mix(base.mul(0.72), base.mul(0.4), smoothstep(0.85, 1.0, cPart.w))
    const eye = mix(base.mul(0.85), vec3(0.025, 0.03, 0.04), smoothstep(0.65, 0.85, cPart.w))
    let col = shell
    col = mix(col, eye, isEye)
    col = mix(col, claw, isClaw)
    col = mix(col, leg, isLeg)
    return col
  })(), vec3(0.5))
  mat.roughnessNode = skipInNormalsPrePass(Fn(() => {
    let r = mix(float(0.34), float(0.55), float(1).sub(smoothstep(-0.7, 0.0, cPart.z)).mul(isShell))
    r = mix(r, mix(float(0.4), float(0.07), smoothstep(0.65, 0.85, cPart.w)), isEye)
    r = mix(r, float(0.3), isClaw)
    r = mix(r, float(0.52), isLeg)
    return r
  })(), float(0.5))

  // Light at night, in the bioluminescent language of the world's living things (bioGlow.ts): faint by
  // day, alive from dusk. The eyes are the crab's lamp; a thin seam round the shell's rim breathes with
  // them. Each crab's glow (vCrabLife.x) is worked out on the CPU from its own tempo, what it is doing
  // and the dance's beat. Under the sand the seam goes out; the eyes keep their light while they peek.
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const glow = vLook.x, burrow = vLook.y, peek = vLook.z
    const light = mix(vec3(CRAB_LIGHT.r, CRAB_LIGHT.g, CRAB_LIGHT.b), base, 0.15)
    // A thin line of light round the shell's rim, just above its widest point.
    const seam = float(1).sub(smoothstep(0.0, 0.07, abs(cPart.z.sub(0.06)))).mul(isShell)
    // The eye is a soft orb: brightest where it faces the camera, dimmer toward its rim, never a flat disc.
    const facing = viewNormal.z.clamp(0, 1)
    const orb = facing.mul(facing).mul(0.75).add(0.25)
    const eyes = isBall.mul(float(1).sub(burrow).max(peek)).mul(orb)
    // Night alone (no extra bloom gain): a little light goes a long way in the dark.
    const night = nightVisNode
    // A glint of the light even by day in the eyes, so a crab looks back at you.
    const day = isBall.mul(orb).mul(0.03)
    // The catchlight: a small crisp highlight high on the eye, toward the camera and up, fixed in view space
    // as a photographer's key light reflects. Strongest by day; at night it yields to the eye's own light.
    const keyDir = vec3(-0.36, 0.48, 0.8).normalize()
    const spot = smoothstep(0.962, 0.985, dot(viewNormal, keyDir)).mul(isBall).mul(float(1).sub(burrow).max(peek))
    const catchlight = vec3(1, 0.97, 0.92).mul(spot).mul(catchScale).mul(float(1).sub(night.mul(0.7))).mul(2.2)
    return light.mul(eyes.mul(0.42).add(seam.mul(float(1).sub(burrow)).mul(0.16)).mul(glow).mul(night).mul(glowScale).add(day)).add(catchlight)
  })(), vec3(0))

  applyCurve(mat)
  return { material: mat, palette }
}

export interface SpaceCrabsTerrain {
  readonly data?: TerrainData
  readonly size?: number
  heightAt(x: number, z: number): number
  setBurrows?(sites: readonly { x: number; z: number; radius: number }[]): void
  renderHeightAt?(x: number, z: number): number
  updateGroundPatch?(x: number, z: number, radius: number, patch: GroundPatch): boolean
  liquidHeightAt?(x: number, z: number): number
  meetClear?(x: number, z: number, radius: number): boolean
  normalAt?(x: number, z: number, out?: THREE.Vector3): THREE.Vector3
  onRegenerate?(cb: () => void): () => void
  regeneratedByReshape?(): boolean
}

export interface SpaceCrabsLaserSource {
  forEachActiveShot(visit: (x: number, y: number, z: number, vx: number, vy: number, vz: number) => void): void
}

export interface SpaceCrabsHooks {
  /** Zero-alloc vehicle threat feeder (player + bots + remote vehicles). */
  fillVehicles(out: CrabVehicleThreat[]): void
  /** Optional read-only laser source (`Lasers`) so active tag/thunder beams make crabs burrow instantly. */
  lasers?(): SpaceCrabsLaserSource | undefined
  /**
   * The room's clock in seconds, once synced (`Network.onRoomClock`), so every player sees the same
   * walks and dances. Undefined until then and in single player: the crabs run on their own time.
   */
  roomTime?(): number | undefined
}

const QUALITY_CAPS: readonly number[] = [0, 24, 24, 48, 48, 48]
/** Burrow marks kept at once per quality level. */
const MARK_CAPS: readonly number[] = [0, 6, 8, 12, 16, 16]

type CrabBatch = THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardNodeMaterial>

/**
 * Single-material instanced beach crabs (#707): two draws (near and far shapes), no colliders and
 * no allocation per frame. Seamless across the world's wrap.
 */
export class SpaceCrabs implements System {
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly palette: THREE.Vector3[]
  private readonly near: CrabBatch
  private readonly far: CrabBatch
  private readonly marks: CrabBurrows
  /** Where the layout itself finds no place for a crab, such as a frozen sea, lava or the Moon, nobody asks for their shader (#1477). */
  private readonly late = new FarGroup('Space crabs', () => [this.near, this.far], () => this.agents.length || this.marks.burrowsPrepared ? 0 : Infinity, () => false, 'there')
  private readonly unwarm: () => void
  private readonly unregisterPrepassSkip: (() => void)[] = []
  private readonly unsubscribeTerrain: (() => void) | undefined
  private readonly unsubscribeParam: () => void
  private readonly unregisterWildlife: () => void
  private readonly dummyNormal = new THREE.Vector3()
  private readonly vehicleThreats: CrabVehicleThreat[] = []
  private readonly laserThreats: CrabLaserThreat[] = []
  private readonly laserPool: CrabLaserThreat[] = []
  private readonly pushLaser = (x: number, y: number, z: number, vx: number, vy: number, vz: number): void => {
    const idx = this.laserThreats.length
    let slot = this.laserPool[idx]
    if (!slot) {
      slot = { x, y, z, vx, vy, vz }
      this.laserPool[idx] = slot
    } else {
      slot.x = x; slot.y = y; slot.z = z
      slot.vx = vx; slot.vy = vy; slot.vz = vz
    }
    this.laserThreats.push(slot)
  }
  private readonly groundQuery: CrabGroundQuery
  private readonly plan: CrabPlanPoint = { x: 0, z: 0, vx: 0, vz: 0, dance: 0, figure: -1, beat: 0, danceYaw: NaN }
  private readonly dancer: CrabPlanPoint = { x: 0, z: 0, vx: 0, vz: 0, dance: 0, figure: -1, beat: 0, danceYaw: NaN }
  private agents: SpaceCrabAgent[] = []
  private memberSeeds: number[][] = []
  /** Each colony's dance floor for the current window. */
  private floors: ({ window: number; ok: boolean; x: number; z: number } | undefined)[] = []
  private colonies: SpaceCrabColonies = { seeds: [], routes: [], colonySeeds: [], members: [] }
  private builtSeaKind = -1
  private builtSeaFrozen = false
  private builtEnabled = -1
  /** The crabs' own time, used until the room's clock is shared, and the burrow marks' clock. */
  private ownTime = 0

  constructor(
    private readonly game: Game,
    private readonly terrain: SpaceCrabsTerrain,
    private readonly hooks: SpaceCrabsHooks,
  ) {
    const bundle = createSpaceCrabMaterial()
    this.material = bundle.material
    this.palette = bundle.palette
    const mobile = resolvedQualityProfile() === 'mobile'
    const batch = (detail: CrabDetail, name: string): CrabBatch => {
      const mesh = new THREE.Mesh(buildSpaceCrabGeometry(detail), this.material) as CrabBatch
      mesh.name = name
      // Placed by the shader anywhere round the camera: no fixed box to cull by.
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.castShadow = !mobile
      mesh.receiveShadow = !mobile
      mesh.visible = false
      game.scene.add(mesh)
      this.unregisterPrepassSkip.push(registerPrePassSkip(game.scene, mesh))
      return mesh
    }
    this.near = batch(CRAB_NEAR, 'space-crabs')
    this.far = batch(CRAB_FAR, 'space-crabs-far')
    // `ScorchMarks` already attaches `marks.beyond` as a child of `marks.mesh` via `attachWaterHalf`.
    // Adding only `marks.mesh` keeps `marks.beyond` parented cleanly so hiding `marks.mesh` hides both.
    this.marks = new CrabBurrows(worldCrabBurrowMark, CRAB_MARK_LIFE_S, game.scene)
    game.scene.add(this.marks.mesh)
    // Pre-warm both water halves behind the loading and quality veils so the first mid-play burrow
    // never compiles the `crab burrow` shader or its `fx-beyond-water` pipeline during play (#1203).
    this.unwarm = warmGear(game, [], undefined, () => this.marks.burrowsPrepared ? [this.marks.mesh] : [], () => this.marks.materialId)

    this.groundQuery = {
      size: terrain.data?.size ?? terrain.size ?? 2048,
      heightAt: (x, z) => terrain.heightAt(x, z),
      normalYAt: (x, z) => (terrain.normalAt ? terrain.normalAt(x, z, this.dummyNormal).y : 1),
    }

    this.unsubscribeTerrain = terrain.onRegenerate?.(() => this.rebuild(terrain.regeneratedByReshape?.()))
    this.unsubscribeParam = params.onChange((id) => {
      if (id === worldSpaceCrabs.def.id) this.rebuild()
    })
    this.unregisterWildlife = registerWildlifeSource((visit, refX, refZ, queryRadius, wrapSize) => {
      if (!this.builtEnabled || this.agents.length === 0 || seaFrozen()) return
      const bounded = refX != null && refZ != null && queryRadius != null
      const wrap = wrapSize ?? this.groundQuery.size
      const agents = this.agents
      for (let i = 0; i < agents.length; i++) {
        const a = agents[i]
        const r = CRAB_RADIUS * a.scale
        if (bounded) {
          const wx = wrap > 0 ? nearestImage(a.x, refX, wrap) : a.x
          const wz = wrap > 0 ? nearestImage(a.z, refZ, wrap) : a.z
          const maxR = queryRadius + 3.6
          const dx = wx - refX, dz = wz - refZ
          if (dx * dx + dz * dz > maxR * maxR) continue
        }
        visit(a.x, a.y, a.z, r, 3.6, `space-crab:${a.colony >= 0 ? a.colony : i}`, 'beach crabs', a.burrowProgress < 0.25, 0)
      }
    })
    this.rebuild()
  }

  /** Active beach crab agents (for diagnostics and tests). */
  get crabs(): readonly SpaceCrabAgent[] {
    return this.agents
  }

  /** The two crab draws, near shape and far (for diagnostics and tests). */
  get meshes(): readonly CrabBatch[] {
    return [this.near, this.far]
  }

  /** `sameWorld`: a brush stroke moved some of its ground. A crab whose home and beach did not change goes on with what it was doing (#1508). */
  rebuild(sameWorld = false): void {
    const data = this.terrain.data
    const sea = seaLevel()
    const seaKind = Math.round(worldSeaKind.value)
    const frozen = seaFrozen()
    const enabled = worldSpaceCrabs.value > 0.5 ? 1 : 0
    this.builtSeaKind = seaKind
    this.builtSeaFrozen = frozen
    this.builtEnabled = enabled
    this.near.geometry.instanceCount = 0
    this.far.geometry.instanceCount = 0
    // Expire any previous world's burrow marks immediately so old beach dents never appear on a new planet.
    if (!sameWorld) {
      this.marks.clear()
      this.terrain.setBurrows?.([])
    }
    if (!data || !enabled || frozen) {
      this.agents = []
      this.colonies = { seeds: [], routes: [], colonySeeds: [], members: [] }
      this.memberSeeds = []
      this.floors = []
      this.near.visible = this.far.visible = false
      return
    }
    this.groundQuery.size = data.size
    const look = data.settings.look
    const pal = CRAB_BIOME_PALETTES[look] ?? DEFAULT_CRAB_PALETTE
    // The colour the owner was shown and liked ("super cute") was the palette's linear colour squared: the
    // first material applied it twice by accident. Kept on purpose, applied once.
    for (let i = 0; i < 3; i++) { const c = pal[i % pal.length]; this.palette[i].set(c.r * c.r, c.g * c.g, c.b * c.b) }
    const was = sameWorld ? this.colonies : null, living = new Map(was?.seeds.map((s, i) => [s.seed, i]))
    const colonies = this.colonies = buildSpaceCrabColonies(data, sea, seaKind, MAX_SPACE_CRABS, frozen), agents = this.agents
    const stays = (s: SpaceCrabSeed, i: number | undefined): i is number => i !== undefined && !!was
      && sameValue({ ...was.seeds[i], colony: s.colony }, s) && sameValue(was.routes[was.seeds[i].colony!], colonies.routes[s.colony!])
    this.agents = createSpaceCrabAgents(colonies.seeds, look).map((fresh, k) => {
      const s = colonies.seeds[k], i = living.get(s.seed)
      return stays(s, i) ? Object.assign(agents[i], { colony: fresh.colony }) : fresh
    })
    // Each colony's members' seeds in member order, for the dance floor.
    this.memberSeeds = this.colonies.members.map(() => [])
    for (const sd of this.colonies.seeds) if (sd.colony != null && sd.colony >= 0) this.memberSeeds[sd.colony][sd.member ?? 0] = sd.seed
    this.floors = []
  }

  prepareEntryMaterials(): void {
    if (this.builtSeaKind !== Math.round(worldSeaKind.value) || this.builtSeaFrozen !== seaFrozen()) this.rebuild()
    // A live enable needs the first dive ready without replacing the gear material.
    // Reuse the colony survey if available, otherwise stop at the first viable site.
    const data = this.terrain.data
    const habitat = !seaFrozen() && (this.builtEnabled
      ? this.agents.length > 0
      : !!data && buildSpaceCrabLayout(data, seaLevel(), this.builtSeaKind, 1).length > 0)
    this.marks.setCrabHabitat(habitat)
  }

  farGroups(): Iterable<FarGroup> { return [this.late] }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    yield this.near
    yield this.far
    if (this.marks.burrowsPrepared) yield this.marks.mesh
  }

  /** Where a crab means to be now: its walk, and its colony's dance when one is on (eased). */
  private planFor(a: SpaceCrabAgent, t: number): CrabPlanPoint | null {
    const c = a.colony
    if (c < 0 || c >= this.colonies.routes.length) return null
    const route = this.colonies.routes[c], p = this.plan
    walkPlan(route, a.seed, a.member, t, p)
    const members = this.colonies.members[c]
    const dance = danceAt(this.colonies.colonySeeds[c], members, t)
    // The floor: the middle of the members as the window opened, if they were all close enough to gather.
    const window = Math.floor(t / DANCE_WINDOW_S)
    let floor = this.floors[c]
    if (dance && (!floor || floor.window !== window)) {
      floor = { window, ok: false, x: 0, z: 0 }
      floor.ok = danceFloor(route, this.memberSeeds[c], t, floor)
      this.floors[c] = floor
    }
    if (dance && dance.share > 0 && floor?.ok) {
      // The seaward normal gives a full dance floor even on a one-point route.
      const sx = route.seaX[route.home], sz = route.seaZ[route.home]
      const place = route.places?.[a.member]
      const d = this.dancer
      dancePose(dance.figure, place?.slot ?? a.member, members, dance.into, floor.x, floor.z, sz, -sx, sx, sz, d, place)
      // The figure holds its first pose while the dancers gather.
      if (dance.into === 0) d.vx = d.vz = 0
      const s = dance.share
      p.x += (d.x - p.x) * s; p.z += (d.z - p.z) * s
      p.vx += (d.vx - p.vx) * s; p.vz += (d.vz - p.vz) * s
      p.dance = s; p.figure = d.figure; p.beat = d.beat; p.danceYaw = d.danceYaw
    }
    limitCrabLead(route, a.member, p)
    return p
  }

  /** A crab's light this frame, 0..1: its own slow breath, quicker when alarmed, on the beat in a dance. */
  private glowFor(a: SpaceCrabAgent, t: number, plan: CrabPlanPoint | null): number {
    const own = (a.seed >>> 3) % 1000 / 1000
    const breath = 0.5 + 0.5 * Math.sin(t * (0.55 + own * 0.5) + own * 40)
    let g = 0.35 + 0.45 * breath * breath
    if (a.state === CRAB_FEISTY || a.state === CRAB_FLEE) g = 0.75 + 0.25 * Math.sin(t * 9 + own * 13)
    if (plan && plan.dance > 0.01) g += (0.35 + 0.65 * (1 - plan.beat) * (1 - plan.beat) - g) * plan.dance
    return Math.max(0, Math.min(1, g))
  }

  update(dt: number): void {
    if (this.game.isPaused) return
    const seaKind = Math.round(worldSeaKind.value)
    const frozen = seaFrozen()
    const enabled = worldSpaceCrabs.value > 0.5 ? 1 : 0
    if (seaKind !== this.builtSeaKind || frozen !== this.builtSeaFrozen || enabled !== this.builtEnabled) this.rebuild()

    const level = levelNumber(qualityLevel.value)
    const cap = QUALITY_CAPS[level] ?? 0
    const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(0.25, dt)) : 0
    this.ownTime += safeDt
    this.marks.limit = MARK_CAPS[level] ?? 0
    this.marks.update(this.ownTime)
    if (!enabled || cap <= 0 || this.agents.length === 0 || seaFrozen() || !this.late.mayDraw(this.game.camera.position)) {
      this.near.geometry.instanceCount = 0
      this.far.geometry.instanceCount = 0
      this.near.visible = this.far.visible = false
      for (const a of this.agents) { a.live = false; a.marked = false }
      if (this.marks.mesh.count) {
        this.marks.clear()
        this.terrain.setBurrows?.([])
      }
      return
    }

    const t = this.hooks.roomTime?.() ?? this.ownTime
    const cam = this.game.camera.position
    if (!Number.isFinite(cam.x + cam.y + cam.z) || !Number.isFinite(t)) return
    const sea = seaLevel()
    const size = this.groundQuery.size
    const drawDistSq = CRAB_DRAW_DIST * CRAB_DRAW_DIST
    const farSq = CRAB_FAR_FROM * CRAB_FAR_FROM

    // Collect vehicles and active lasers once per frame (zero allocations via reused pools).
    this.vehicleThreats.length = 0
    this.hooks.fillVehicles(this.vehicleThreats)
    this.laserThreats.length = 0
    const laserSrc = this.hooks.lasers?.()
    if (laserSrc) laserSrc.forEachActiveShot(this.pushLaser)

    const nearAt = this.near.geometry.getAttribute('crabAt').array as Float32Array
    const nearState = this.near.geometry.getAttribute('crabState').array as Float32Array
    const nearLook = this.near.geometry.getAttribute('crabLook').array as Float32Array
    const farAt = this.far.geometry.getAttribute('crabAt').array as Float32Array
    const farState = this.far.geometry.getAttribute('crabState').array as Float32Array
    const farLook = this.far.geometry.getAttribute('crabLook').array as Float32Array
    let nNear = 0, nFar = 0
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i]
      const wx = size > 0 ? nearestImage(a.x, cam.x, size) : a.x
      const wz = size > 0 ? nearestImage(a.z, cam.z, size) : a.z
      const dx = wx - cam.x
      const dz = wz - cam.z
      const d2 = dx * dx + dz * dz
      if (d2 > drawDistSq || nNear + nFar >= cap) { a.live = false; a.marked = false; continue }

      const plan = this.planFor(a, t)
      // A crab coming into range is already where its plan has it, unless it is hiding or busy.
      if (!a.live && plan && a.state === CRAB_FORAGE && a.burrowProgress === 0) {
        a.x = size > 0 ? wrapCoord(plan.x, size) : plan.x
        a.z = size > 0 ? wrapCoord(plan.z, size) : plan.z
        a.y = this.groundQuery.heightAt(a.x, a.z)
      }
      a.live = true
      stepSpaceCrabAgent(a, safeDt, sea, this.groundQuery, this.vehicleThreats, this.laserThreats, plan)

      const drawX = size > 0 ? nearestImage(a.x, cam.x, size) : a.x
      const drawZ = size > 0 ? nearestImage(a.z, cam.z, size) : a.z
      if (a.burrowProgress > 0 && this.marks.burrowsPrepared) {
        if (a.marked || (this.groundQuery.normalYAt?.(a.x, a.z) ?? 1) >= CRAB_MIN_NORMAL_Y) {
          this.marks.dive(a, a.x, a.z, CRAB_MARK_SIZE * a.scale, this.terrain, sea)
        }
      } else a.marked = false

      const farShape = (drawX - cam.x) ** 2 + (drawZ - cam.z) ** 2 > farSq
      const at = farShape ? farAt : nearAt, st = farShape ? farState : nearState, lk = farShape ? farLook : nearLook
      const o = (farShape ? nFar++ : nNear++) * 4
      at[o] = drawX; at[o + 1] = a.y; at[o + 2] = drawZ; at[o + 3] = crabDrawYaw(a)
      st[o] = a.scuttlePhase; st[o + 1] = a.feistyAmount; st[o + 2] = a.burrowProgress; st[o + 3] = a.peekAmount
      lk[o] = a.hueIndex; lk[o + 1] = a.tint; lk[o + 2] = this.glowFor(a, t, plan); lk[o + 3] = a.scale
    }

    this.marks.seat(this.terrain, this.vehicleThreats[0], headlightsEnabled.value ? headlightLevel(this.game.scene) : 0, cam)
    for (const [mesh, count] of [[this.near, nNear], [this.far, nFar]] as const) {
      const g = mesh.geometry
      g.instanceCount = count
      mesh.visible = count > 0
      if (count > 0) {
        for (const name of ['crabAt', 'crabState', 'crabLook']) {
          const attr = g.getAttribute(name) as THREE.InstancedBufferAttribute
          attr.clearUpdateRanges()
          attr.addUpdateRange(0, count * 4)
          attr.needsUpdate = true
        }
      }
    }
  }

  dispose(): void {
    this.late.dispose()
    this.unregisterWildlife()
    this.unsubscribeTerrain?.()
    this.unsubscribeParam()
    for (const u of this.unregisterPrepassSkip) u()
    this.unregisterPrepassSkip.length = 0
    for (const mesh of [this.near, this.far]) {
      this.game.scene.remove(mesh)
      mesh.geometry.dispose()
    }
    this.unwarm()
    this.terrain.setBurrows?.([])
    this.marks.dispose()
    this.material.dispose()
    this.agents = []
    this.colonies = { seeds: [], routes: [], colonySeeds: [], members: [] }
    this.memberSeeds = []
    this.floors = []
    this.vehicleThreats.length = 0
    this.laserThreats.length = 0
    this.laserPool.length = 0
  }
}
