/**
 * Procedural Beach Space Crabs (#707).
 *
 * 100% procedural geometry, single-draw instancing, zero bitmaps, zero baked GLBs, zero Rapier
 * colliders, and strict non-violence:
 *   - Cute stylized alien beach crabs (rounded glossy carapace, glowing stalked eyes, oversized
 *     expressive claws, 6 articulated sideways-scuttling legs, and a built-in sand burrow dimple
 *     + radial sand-clod puff burst) all animated in one single `InstancedMesh` draw call using
 *     exactly 6 vertex buffers (`position`, `normal`, `crabPart`, `crabState`, `instanceMatrix`,
 *     `instanceColor`).
 *   - Deterministic beach colony placement strictly on gentle dry ocean beaches (`sea + 0.20 m`
 *     to `sea + 3.2 m`, gentle slope, clear of roads, pads, structures, caverns, inland water,
 *     barren Moon, and lava-only seas).
 *   - Expressive zero-allocation sideways state machine:
 *       FORAGE (0) -> sideways beach wander parallel to shoreline
 *       FEISTY (1) -> faces incoming vehicle at mid-range, raises claws in a cute defensive shimmy,
 *                     and sidesteps sideways
 *       FLEE   (2) -> dashes sideways away from close vehicles
 *       BURROW (3) -> instant fast dive straight down into the sand (~0.18..0.22 s, with emergency
 *                     predictive reflex speed) whenever a vehicle approaches closely, lies on a
 *                     high-speed collision corridor (up to 80+ m/s), or ANY laser/tag beam sweeps
 *                     toward the crab; guarantees `burrowProgress === 1` BEFORE arrival!
 *       PEEK   (4) -> cautiously pokes stalked eyes above the sand mound before popping back out.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, cameraPosition, cos, float, instanceColor, max, mix, normalView,
  positionLocal, positionViewDirection, positionWorld, pow, renderGroup, sin, smoothstep,
  time, uniform, vec3,
} from 'three/tsl'
import { defineParam, params } from '../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import { registerPrePassSkip, skipInNormalsPrePass } from '../../core/prePassSkip'
import { levelNumber, qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { applyCurve } from '../curve'
import { seaLevel } from '../seaLevel'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { lavaSurfaceAt } from './lava'
import { hash2, subSeed } from './noise'
import { paletteFor } from './palettes'
import { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { seaFrozen } from './seaIce'
import { worldSeaKind } from './settings'
import { springCavePoolSurfaceAt } from './springCaveLayout'
import { useAdaptiveRoughEnvironment } from './vegBlend'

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
export const CRAB_PEEK_DURATION_S = 1.1
export const CRAB_SAFE_CLEAR_R = 14.0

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
  if (
    data.settings.dry > 0 ||
    seaKind !== 1 ||
    !Number.isFinite(sea) ||
    maxCrabs <= 0
  ) {
    return []
  }

  const sampler = new HeightSampler(data)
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

  // Scan candidate shoreline coves deterministically across the world tile.
  for (let i = 0; i < 3600 && out.length < maxCrabs; i++) {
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
    colonies.push({ x, z })

    const groupCount = 2 + (hash2(i, 2, seed) % 3) // 2..4 crabs per beach cove
    const tangentX = Math.cos(spot.yaw), tangentZ = -Math.sin(spot.yaw)
    for (let k = 0; k < groupCount && out.length < maxCrabs; k++) {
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
      out.push({
        homeX: cx,
        homeZ: cz,
        y: subSpot.y,
        yaw: subSpot.yaw,
        scale: 0.58 + 0.28 * unit(hash2(i, 30 + k, seed)),
        hueIndex: hash2(i, 40 + k, seed) % 3,
        seed: crabSeed,
      })
    }
  }

  return out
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
    // Ease eyestalks up slightly while keeping body safely tucked under the sand mound.
    const peekWave = 1 - Math.abs((agent.stateTimer / CRAB_PEEK_DURATION_S) * 2 - 1)
    agent.peekAmount = Math.min(1, Math.max(0, peekWave * 1.4))
    agent.burrowProgress = Math.max(0.72, agent.burrowProgress - 1.5 * stepDt)
    agent.feistyAmount = Math.max(0, agent.feistyAmount - 4 * stepDt)
    return
  }

  // Pop back up cleanly above sand when returning from PEEK / BURROW.
  agent.peekAmount = Math.max(0, agent.peekAmount - 6 * stepDt)
  if (agent.burrowProgress > 0) {
    agent.burrowProgress = Math.max(0, agent.burrowProgress - CRAB_UNBURROW_RATE * stepDt)
  }

  let speed = 0
  if (agent.state === CRAB_FORAGE) {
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

  if (speed > 0 && agent.burrowProgress < 0.25) {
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
    const withinCove = agent.state === CRAB_FLEE || (homeDx * homeDx + homeDz * homeDz <= 18 * 18)
    const validSand = nextY >= sea + 0.14 && nextY <= sea + 3.6 && nextNy >= 0.82 && withinCove

    if (validSand) {
      agent.x = nextX
      agent.y = nextY
      agent.z = nextZ
      agent.moveVx = vx
      agent.moveVz = vz
      agent.scuttlePhase += stepDt * (speed * 7.5)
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

/**
 * Build the 100% procedural cute alien beach space-crab geometry:
 *   - Exactly 3 static geometry attributes (`position`, `normal`, `crabPart`), plus 3 instanced
 *     attributes (`crabState`, `instanceMatrix`, `instanceColor`) = 6 vertex buffers total (`<= 6`).
 *   - Local frame: `+Z` front (eyes & big claws), `±X` sideways scuttle legs, `+Y` up (`y = 0` sand).
 *   - `crabPart = vec4(partId, sideSign, phaseOrDetail, flexWeight)`:
 *       partId 0 = rounded alien carapace dome + dorsal bumps
 *       partId 1 = cute stalked periscope eyes (flexWeight > 0.65 = glossy glowing pupil)
 *       partId 2 = two oversized expressive front pincer claws
 *       partId 3 = 6 articulated sideways-scuttling walking legs (3 left, 3 right)
 *       partId 4 = built-in sand burrow dimple mound + radial sand-clod puff burst (zero extra draw!)
 */
export function buildSpaceCrabGeometry(): THREE.BufferGeometry {
  const pos: number[] = []
  const nor: number[] = []
  const part: number[] = []
  const idx: number[] = []

  const addTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    partId: number, side: number, phase: number,
    wA: number, wB: number, wC: number,
  ): void => {
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    let nx = e1y * e2z - e1z * e2y
    let ny = e1z * e2x - e1x * e2z
    let nz = e1x * e2y - e1y * e2x
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-8) return
    nx /= len; ny /= len; nz /= len
    const base = pos.length / 3
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz)
    nor.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
    part.push(partId, side, phase, wA, partId, side, phase, wB, partId, side, phase, wC)
    idx.push(base, base + 1, base + 2)
  }

  const addEllipsoid = (
    cx: number, cy: number, cz: number,
    rx: number, ry: number, rz: number,
    partId: number, side: number, phase: number, flex: number,
    segU = 10, segV = 6,
  ): void => {
    const pt = (u: number, v: number): [number, number, number] => {
      const phi = (v / segV) * Math.PI
      const theta = (u / segU) * Math.PI * 2
      const sp = Math.sin(phi), cp = Math.cos(phi)
      return [cx + Math.cos(theta) * sp * rx, cy + cp * ry, cz + Math.sin(theta) * sp * rz]
    }
    for (let v = 0; v < segV; v++) {
      for (let u = 0; u < segU; u++) {
        const p00 = pt(u, v)
        const p10 = pt(u + 1, v)
        const p11 = pt(u + 1, v + 1)
        const p01 = pt(u, v + 1)
        const w0 = flex * (0.4 + 0.6 * (1 - v / segV))
        const w1 = flex * (0.4 + 0.6 * (1 - (v + 1) / segV))
        if (v > 0) addTri(p00[0], p00[1], p00[2], p10[0], p10[1], p10[2], p11[0], p11[1], p11[2], partId, side, phase, w0, w0, w1)
        if (v < segV - 1) addTri(p00[0], p00[1], p00[2], p11[0], p11[1], p11[2], p01[0], p01[1], p01[2], partId, side, phase, w0, w1, w1)
      }
    }
  }

  const addLimbSegment = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    rA: number, rB: number,
    partId: number, side: number, phase: number, wA: number, wB: number,
    sides = 5,
  ): void => {
    const dx = bx - ax, dy = by - ay, dz = bz - az
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-5) return
    const ndx = dx / len, ndy = dy / len, ndz = dz / len
    let px = ndz, py = 0, pz = -ndx
    const pl = Math.hypot(px, py, pz)
    if (pl < 1e-4) { px = 1; py = 0; pz = 0 } else { px /= pl; pz /= pl }
    const ux = ndy * pz - ndz * py
    const uy = ndz * px - ndx * pz
    const uz = ndx * py - ndy * px
    const r0x = new Float64Array(sides), r0y = new Float64Array(sides), r0z = new Float64Array(sides)
    const r1x = new Float64Array(sides), r1y = new Float64Array(sides), r1z = new Float64Array(sides)
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2
      const ca = Math.cos(a), sa = Math.sin(a)
      const rx = px * ca + ux * sa, ry = py * ca + uy * sa, rz = pz * ca + uz * sa
      r0x[s] = ax + rx * rA; r0y[s] = ay + ry * rA; r0z[s] = az + rz * rA
      r1x[s] = bx + rx * rB; r1y[s] = by + ry * rB; r1z[s] = bz + rz * rB
    }
    for (let s = 0; s < sides; s++) {
      const sn = (s + 1) % sides
      addTri(r0x[s], r0y[s], r0z[s], r0x[sn], r0y[sn], r0z[sn], r1x[sn], r1y[sn], r1z[sn], partId, side, phase, wA, wA, wB)
      addTri(r0x[s], r0y[s], r0z[s], r1x[sn], r1y[sn], r1z[sn], r1x[s], r1y[s], r1z[s], partId, side, phase, wA, wB, wB)
    }
  }

  // 1. Cute rounded alien carapace (wider across X than Z for classic unmistakable crab silhouette).
  addEllipsoid(0, 0.30, -0.02, 0.56, 0.23, 0.40, 0, 0, 0, 0.9, 12, 7)
  // Cute dorsal shell crests / alien spots on top of the carapace.
  addEllipsoid(0, 0.49, -0.06, 0.24, 0.08, 0.18, 0, 0, 0.5, 1.0, 8, 4)
  addEllipsoid(-0.24, 0.44, 0.06, 0.12, 0.07, 0.11, 0, -1, 0.5, 1.0, 6, 4)
  addEllipsoid(0.24, 0.44, 0.06, 0.12, 0.07, 0.11, 0, 1, 0.5, 1.0, 6, 4)

  // 2. Two cute periscope stalked eyes on the front brow (+Z).
  for (const side of [-1, 1] as const) {
    addLimbSegment(side * 0.16, 0.44, 0.26, side * 0.21, 0.68, 0.31, 0.045, 0.038, 1, side, side * 0.4, 0.2, 0.5, 5)
    // Glossy bulbous alien eye orb (flexWeight = 0.92 triggers glossy pupil & subtle night eye sparkle).
    addEllipsoid(side * 0.22, 0.72, 0.33, 0.095, 0.095, 0.095, 1, side, side * 0.4, 0.92, 8, 5)
  }

  // 3. Two oversized expressive front claws (+Z, curved arms + chunky chelae + open pincer tips).
  for (const side of [-1, 1] as const) {
    // Upper arm extending forward-outward from carapace shoulder.
    addLimbSegment(side * 0.40, 0.28, 0.22, side * 0.62, 0.34, 0.48, 0.075, 0.068, 2, side, side * 0.7, 0.2, 0.55, 5)
    // Big rounded chunky crab claw palm.
    addEllipsoid(side * 0.56, 0.39, 0.64, 0.18, 0.14, 0.21, 2, side, side * 0.7, 0.85, 8, 5)
    // Upper & lower curved pincer jaws (angled inward so they frame the cute face!).
    addLimbSegment(side * 0.52, 0.43, 0.76, side * 0.32, 0.46, 0.92, 0.072, 0.025, 2, side, side * 0.7, 0.85, 1.0, 5)
    addLimbSegment(side * 0.52, 0.34, 0.76, side * 0.34, 0.31, 0.89, 0.062, 0.022, 2, side, side * 0.7, 0.85, 1.0, 5)
  }

  // 4. Six articulated walking legs (3 left -X, 3 right +X) with tripod phase offsets for crisp sideways scuttle!
  const legZ = [0.14, -0.06, -0.25] as const
  const legPhase = [0.0, 2.094, 4.189] as const
  for (const side of [-1, 1] as const) {
    for (let li = 0; li < 3; li++) {
      const z0 = legZ[li]
      const ph = legPhase[li] + (side < 0 ? Math.PI : 0)
      const hipX = side * 0.46
      const kneeX = side * 0.76
      const kneeY = 0.34
      const kneeZ = z0 + (li === 0 ? 0.08 : li === 2 ? -0.10 : 0)
      const footX = side * 0.94
      const footZ = kneeZ * 1.15
      addLimbSegment(hipX, 0.25, z0, kneeX, kneeY, kneeZ, 0.052, 0.042, 3, side, ph, 0.15, 0.62, 5)
      addLimbSegment(kneeX, kneeY, kneeZ, footX, 0.01, footZ, 0.042, 0.018, 3, side, ph, 0.62, 1.0, 5)
    }
  }

  // 5. Built-in sand burrow dimple mound (`flexWeight <= 0.4`) + 6 radial sand-clod puff pellets (`flexWeight >= 0.8`).
  // Stays tucked below sand when crab is walking (`burrow = 0`), bursts upward during burrow, settles into a cute mound!
  addEllipsoid(0, 0.02, 0, 0.78, 0.14, 0.72, 4, 0, 0, 0.3, 10, 4)
  for (let p = 0; p < 6; p++) {
    const a = (p / 6) * Math.PI * 2 + 0.3
    addEllipsoid(Math.cos(a) * 0.45, 0.04, Math.sin(a) * 0.45, 0.14, 0.12, 0.14, 4, p % 2 === 0 ? 1 : -1, a, 0.95, 5, 3)
  }

  const g = new THREE.BufferGeometry()
  g.name = 'space-crab'
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3))
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3))
  g.setAttribute('crabPart', new THREE.BufferAttribute(new Float32Array(part), 4))
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/**
 * Shared procedural TSL material for all beach space crabs (1 pipeline total, 6 vertex buffers).
 * Drives sideways leg scuttle, feisty raised-claw shimmy, eyestalk bob & peek, fast sand burrow
 * sink, and radial sand-clod burst directly in the vertex shader.
 */
export function createSpaceCrabMaterial(): {
  material: THREE.MeshStandardNodeMaterial
  shoreSandColor: { value: THREE.Color }
} {
  const shoreSandColor = uniform(new THREE.Color(0xc8b48c)).setGroup(renderGroup)
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.34, metalness: 0.08 })
  mat.name = 'space-crabs'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.85)

  const cPart = attribute('crabPart', 'vec4') // (partId, side, phase, flexWeight)
  const cState = attribute('crabState', 'vec4') // (scuttlePhase, feistyAmount, burrowProgress, peekAmount)
  const instCol = vec3(instanceColor)

  // Algebraic part masks (zero branching scope issues across WGSL f16/f32 and GLSL ES 3.00).
  const isEye = smoothstep(0.5, 0.9, cPart.x).mul(float(1).sub(smoothstep(1.1, 1.5, cPart.x)))
  const isClaw = smoothstep(1.5, 1.9, cPart.x).mul(float(1).sub(smoothstep(2.1, 2.5, cPart.x)))
  const isLeg = smoothstep(2.5, 2.9, cPart.x).mul(float(1).sub(smoothstep(3.1, 3.5, cPart.x)))
  const isSand = smoothstep(3.5, 3.9, cPart.x)
  const isCrab = float(1).sub(isSand)
  const isPuffClod = isSand.mul(smoothstep(0.55, 0.85, cPart.w))
  const isMound = isSand.mul(float(1).sub(isPuffClod))

  // Vertex animation: scuttle gait, feisty claw wave, burrow vertical dive, eye peek, and sand puff burst!
  mat.positionNode = Fn(() => {
    const p = positionLocal.toVar()
    const phase = cState.x
    const feisty = cState.y
    const burrow = cState.z
    const peek = cState.w
    const flex = cPart.w
    const side = cPart.y
    const partPhase = cPart.z

    // 1. Crisp sideways tripod leg scuttle (`isLeg`).
    const legCycle = phase.add(partPhase)
    const legStride = sin(legCycle).mul(0.11).mul(flex).mul(isLeg)
    const legLift = max(float(0), cos(legCycle)).mul(0.14).mul(flex).mul(isLeg)

    // 2. Cute feisty claw raise & defensive snap shimmy (`isClaw`).
    const clawWave = sin(time.mul(11.0).add(side.mul(1.8))).mul(0.08).mul(feisty)
    const clawLift = feisty.mul(0.32).add(clawWave).mul(flex).mul(isClaw)
    const clawSpread = feisty.mul(0.10).mul(side).mul(flex).mul(isClaw)

    // 3. Cute body sway & eyestalk bob while scuttling or shimmies.
    const bodyBob = abs(sin(phase)).mul(0.045).add(feisty.mul(0.05)).mul(isCrab)
    const eyeBob = sin(time.mul(5.0).add(partPhase)).mul(0.03).mul(flex).mul(isEye)

    // 4. Fast vertical burrow dive straight into the beach sand (eyes peek up slightly during PEEK!).
    const eyePeekLift = peek.mul(0.46).mul(isEye)
    const burrowSink = burrow.mul(1.05).sub(eyePeekLift).mul(isCrab)

    // 5. Built-in sand burrow dimple mound & radial sand-clod puff burst (`isSand`).
    // Mound hides underground while crab is above ground, swells cleanly to sand surface when burrowed.
    const moundVis = smoothstep(0.12, 0.55, burrow)
    const moundY = mix(float(-0.45), float(0.03), moundVis).mul(isMound)
    // Puff clods explode outward & upward mid-burrow (`sin(burrow * PI)`) and tuck away at rest!
    const burst = sin(burrow.clamp(0, 1).mul(Math.PI))
    const puffUp = mix(float(-0.45), burst.mul(0.44), smoothstep(0.05, 0.25, burst)).mul(isPuffClod)
    const puffOut = burst.mul(0.55).mul(isPuffClod)

    p.x.addAssign(legStride.add(clawSpread).add(p.x.mul(puffOut)))
    p.y.addAssign(legLift.add(clawLift).add(bodyBob).add(eyeBob).sub(burrowSink).add(moundY).add(puffUp))
    p.z.addAssign(p.z.mul(puffOut))
    return p
  })()

  mat.colorNode = skipInNormalsPrePass(Fn(() => {
    const carapaceCol = instCol.mul(float(0.88).add(cPart.w.mul(0.24)))
    const clawCol = instCol.mul(vec3(1.18, 0.94, 0.86)).mul(float(0.85).add(cPart.w.mul(0.32)))
    const legCol = instCol.mul(0.70)
    const pupilMask = smoothstep(0.65, 0.85, cPart.w)
    const eyeCol = mix(instCol.mul(0.82), vec3(0.04, 0.06, 0.09), pupilMask)
    const sandCol = shoreSandColor.mul(float(0.92).add(cPart.w.mul(0.12)))

    let col = carapaceCol
    col = mix(col, eyeCol, isEye)
    col = mix(col, clawCol, isClaw)
    col = mix(col, legCol, isLeg)
    col = mix(col, sandCol, isSand)
    return col
  })(), vec3(0.5))

  mat.roughnessNode = skipInNormalsPrePass(Fn(() => {
    const pupilMask = smoothstep(0.65, 0.85, cPart.w)
    let r = mix(float(0.28), mix(float(0.36), float(0.08), pupilMask), isEye)
    r = mix(r, float(0.22), isClaw)
    r = mix(r, float(0.44), isLeg)
    r = mix(r, float(0.94), isSand)
    return r
  })(), float(0.6))

  // Subtle bioluminescent eye glint & carapace Fresnel sparkle so crabs read cleanly at dusk/night.
  const ndotv = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const fresnel = pow(max(float(1).sub(ndotv), float(1e-5)), float(3))
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const dCam = positionWorld.sub(cameraPosition)
    const nearFade = float(1).sub(smoothstep(45, 95, dCam.length()))
    const eyeSparkle = isEye.mul(smoothstep(0.65, 0.85, cPart.w)).mul(fresnel.mul(0.9).add(0.28))
    const shellRim = isCrab.mul(float(1).sub(isEye)).mul(fresnel).mul(0.12)
    return instCol.mul(eyeSparkle.add(shellRim)).mul(nearFade)
  })(), vec3(0))

  applyCurve(mat)
  return { material: mat, shoreSandColor }
}

export interface SpaceCrabsTerrain {
  readonly data?: TerrainData
  readonly size?: number
  heightAt(x: number, z: number): number
  normalAt?(x: number, z: number, out?: THREE.Vector3): THREE.Vector3
  onRegenerate?(listener: () => void): () => void
}

export interface SpaceCrabsLaserSource {
  forEachActiveShot(fn: (x: number, y: number, z: number, vx: number, vy: number, vz: number) => void): void
}

export interface SpaceCrabsHooks {
  /** Zero-alloc vehicle threat feeder (player + bots + remote vehicles). */
  fillVehicles(out: CrabVehicleThreat[]): void
  /** Optional read-only laser source (`Lasers`) so active tag/thunder beams make crabs burrow instantly. */
  lasers?(): SpaceCrabsLaserSource | undefined
}

const QUALITY_CAPS: readonly number[] = [0, 24, 24, 48, 48, 48]

/**
 * Single-draw instanced Space Crabs world system (#707).
 * Zero Rapier colliders, zero per-frame allocations, seamless toroidal tile wrapping.
 */
export class SpaceCrabs implements System {
  private readonly geometry: THREE.BufferGeometry
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly shoreSandColor: { value: THREE.Color }
  private readonly stateArray = new Float32Array(MAX_SPACE_CRABS * 4)
  private readonly stateAttr: THREE.InstancedBufferAttribute
  private readonly mesh: THREE.InstancedMesh
  private readonly unregisterPrepassSkip: () => void
  private readonly unsubscribeTerrain: (() => void) | undefined
  private readonly unsubscribeParam: () => void
  private readonly dummyPos = new THREE.Vector3()
  private readonly dummyQuat = new THREE.Quaternion()
  private readonly dummyScale = new THREE.Vector3()
  private readonly dummyMat = new THREE.Matrix4()
  private readonly dummyUp = new THREE.Vector3(0, 1, 0)
  private readonly dummyCol = new THREE.Color()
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
  private agents: SpaceCrabAgent[] = []
  private builtSeaKind = -1
  private builtEnabled = -1

  constructor(
    private readonly game: Game,
    private readonly terrain: SpaceCrabsTerrain,
    private readonly hooks: SpaceCrabsHooks,
  ) {
    this.geometry = buildSpaceCrabGeometry()
    this.stateAttr = new THREE.InstancedBufferAttribute(this.stateArray, 4)
    this.stateAttr.setUsage(THREE.StreamDrawUsage)
    this.geometry.setAttribute('crabState', this.stateAttr)

    const matBundle = createSpaceCrabMaterial()
    this.material = matBundle.material
    this.shoreSandColor = matBundle.shoreSandColor

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_SPACE_CRABS)
    this.mesh.name = 'space-crabs'
    this.mesh.count = 0
    this.mesh.castShadow = resolvedQualityProfile() !== 'mobile'
    this.mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
    this.mesh.frustumCulled = false
    for (let i = 0; i < MAX_SPACE_CRABS; i++) this.mesh.setColorAt(i, this.dummyCol.setRGB(1, 0.5, 0.4))
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    game.scene.add(this.mesh)
    this.unregisterPrepassSkip = registerPrePassSkip(game.scene, this.mesh)

    this.groundQuery = {
      size: terrain.data?.size ?? terrain.size ?? 2048,
      heightAt: (x, z) => terrain.heightAt(x, z),
      normalYAt: (x, z) => (terrain.normalAt ? terrain.normalAt(x, z, this.dummyNormal).y : 1),
    }

    this.unsubscribeTerrain = terrain.onRegenerate?.(() => this.rebuild())
    this.unsubscribeParam = params.onChange((id) => {
      if (id === worldSpaceCrabs.def.id) this.rebuild()
    })
    this.rebuild()
  }

  /** Active beach crab agents (for diagnostics and tests). */
  get crabs(): readonly SpaceCrabAgent[] {
    return this.agents
  }

  rebuild(): void {
    const data = this.terrain.data
    const sea = seaLevel()
    const seaKind = Math.round(worldSeaKind.value)
    const enabled = worldSpaceCrabs.value > 0.5 ? 1 : 0
    this.builtSeaKind = seaKind
    this.builtEnabled = enabled
    if (!data || !enabled) {
      this.agents = []
      this.mesh.count = 0
      this.mesh.visible = false
      return
    }
    this.groundQuery.size = data.size
    const pal = paletteFor(data.settings.look)
    this.shoreSandColor.value.setHex(pal.shore)
    const seeds = buildSpaceCrabLayout(data, sea, seaKind, MAX_SPACE_CRABS)
    this.agents = createSpaceCrabAgents(seeds, data.settings.look)
    this.mesh.count = 0
    this.mesh.visible = this.agents.length > 0
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    yield this.mesh
  }

  update(dt: number): void {
    const seaKind = Math.round(worldSeaKind.value)
    const enabled = worldSpaceCrabs.value > 0.5 ? 1 : 0
    if (seaKind !== this.builtSeaKind || enabled !== this.builtEnabled) this.rebuild()

    const cap = QUALITY_CAPS[levelNumber(qualityLevel.value)] ?? 0
    if (!enabled || cap <= 0 || this.agents.length === 0 || seaFrozen()) {
      this.mesh.count = 0
      this.mesh.visible = false
      return
    }

    const cam = this.game.camera.position
    const sea = seaLevel()
    const size = this.groundQuery.size
    const drawDistSq = CRAB_DRAW_DIST * CRAB_DRAW_DIST

    // Collect vehicles and active lasers once per frame (zero allocations via reused pools).
    this.vehicleThreats.length = 0
    this.hooks.fillVehicles(this.vehicleThreats)
    this.laserThreats.length = 0
    const laserSrc = this.hooks.lasers?.()
    if (laserSrc) laserSrc.forEachActiveShot(this.pushLaser)

    let drawn = 0
    for (let i = 0; i < this.agents.length && drawn < cap; i++) {
      const a = this.agents[i]
      const wx = size > 0 ? nearestImage(a.x, cam.x, size) : a.x
      const wz = size > 0 ? nearestImage(a.z, cam.z, size) : a.z
      const dx = wx - cam.x
      const dz = wz - cam.z
      if (dx * dx + dz * dz > drawDistSq) continue

      stepSpaceCrabAgent(a, dt, sea, this.groundQuery, this.vehicleThreats, this.laserThreats)

      const drawX = size > 0 ? nearestImage(a.x, cam.x, size) : a.x
      const drawZ = size > 0 ? nearestImage(a.z, cam.z, size) : a.z
      this.dummyPos.set(drawX, a.y, drawZ)
      this.dummyQuat.setFromAxisAngle(this.dummyUp, a.yaw)
      this.dummyScale.setScalar(a.scale)
      this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale)
      this.mesh.setMatrixAt(drawn, this.dummyMat)
      this.mesh.setColorAt(drawn, this.dummyCol.setRGB(a.r, a.g, a.b))
      const o = drawn * 4
      this.stateArray[o] = a.scuttlePhase
      this.stateArray[o + 1] = a.feistyAmount
      this.stateArray[o + 2] = a.burrowProgress
      this.stateArray[o + 3] = a.peekAmount
      drawn++
    }

    this.mesh.count = drawn
    this.mesh.visible = drawn > 0
    if (drawn > 0) {
      this.mesh.instanceMatrix.needsUpdate = true
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
      this.stateAttr.needsUpdate = true
    }
  }

  dispose(): void {
    this.unsubscribeTerrain?.()
    this.unsubscribeParam()
    this.unregisterPrepassSkip()
    this.game.scene.remove(this.mesh)
    this.mesh.dispose()
    this.geometry.dispose()
    this.material.dispose()
  }
}
