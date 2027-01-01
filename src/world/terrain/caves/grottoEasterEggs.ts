/** Stable site coordinates for existing maps and saved grotto discoveries.
 * No geometry or lights are built at these locations. */
import * as THREE from 'three/webgpu'
import { rng } from '../noise'
import {
  TURN_ROOM_RADIUS,
  besideTurnRoom,
  type CavernPlacement,
  centreline,
  chamberCentreS,
  floorAt,
  hasChamber,
  toWorld,
} from './cavernShape'
import { isCoastalGrotto, isSeaCavern } from './seaCaveLayout'

/** Plan radius (m) of a sanctum's footprint, its plinth and glow fins, with a margin. */
const EGG_FOOTPRINT = 3.4

export type GrottoEggMotif = 'glow-worm-sky' | 'prismatic-geode' | 'pearl-basin' | 'ancient-cairn'

export const GROTTO_EGG_MOTIFS: readonly GrottoEggMotif[] = [
  'glow-worm-sky',
  'prismatic-geode',
  'pearl-basin',
  'ancient-cairn',
]

export interface GrottoEasterEggPlacement {
  motif: GrottoEggMotif
  /** World-space position of the sanctum base (floor level). */
  x: number
  y: number
  z: number
  /** Cavern-local offset relative to `(c.centreX, 0, c.centreZ)`. */
  localX: number
  localY: number
  localZ: number
  /** Local cavern `(s, t)` coordinates for clearance verification. */
  s: number
  t: number
  /** Orientation yaw (radians) facing outward toward the tunnel entrance. */
  yaw: number
  /** Vertical rise from the chamber floor to the top of the plinth/waterline pedestal, metres. */
  plinthHeight: number
  /** Total height of the sanctum above the chamber floor, metres (strictly below chamber ceiling). */
  maxHeight: number
  /** Footprint radius on the chamber floor, metres. */
  footprintRadius: number
  /** Linear RGB glow tint for `instanceColor` on the shared `cavern-crystals` material. */
  glowColor: [number, number, number]
  seed: number
}

/**
 * Living HDR bioluminescent linear RGB palette for Glow-Worm Sky constellations (#724).
 * Calibrated above the post-process bloom threshold so ACES Filmic yields incandescent
 * white-aqua star cores ringed by saturated bioluminescent cyan on Phone Medium L2 (without
 * bloom) while clearing Desktop L4 bloom cleanly under `cavernCrystals.ts`'s `gwLevel.min(1.2)`
 * ceiling without night washout.
 */
const GLOW_WORM_LIGHTS: readonly [number, number, number][] = [
  [1.20, 6.40, 5.90],
  [6.60, 4.10, 1.25],
  [3.90, 2.75, 6.60],
  [6.60, 2.85, 4.10],
  [2.75, 6.40, 1.85],
]

const MOTIF_GLOW_HEX: Record<Exclude<GrottoEggMotif, 'glow-worm-sky'>, readonly number[]> = {
  'prismatic-geode': [0x9b7cff, 0x46e8d4, 0xf27ca0],
  'pearl-basin': [0xa6f7ec, 0x8ad8ff, 0xffe4a8],
  'ancient-cairn': [0xffcf6e, 0x56e4d8, 0xc49eff],
}

/**
 * Deterministically compute the back-chamber sanctum Easter egg placement for a coastal
 * tide-grotto, chambered submarine sea cave, or the deep pocket of a rear descent.
 */
export function grottoEasterEggPlacement(c: CavernPlacement): GrottoEasterEggPlacement | null {
  // Saved discoveries refer to the original inland dome, not the smaller
  // turning room at the end of the tide channel.
  const hall = c.tidalHall
  if (hall) c = { ...c, length: hall.s, bend: hall.t, chamberLong: hall.radiusLong,
    chamberWide: hall.radiusWide, chamberHeight: hall.height }
  const deepPocket = c.descent ? c.branches?.at(-1) : undefined
  if (!deepPocket && (!isSeaCavern(c) || !hasChamber(c))) return null
  const seed = ((c.seed ^ 0x705e991) >>> 0)
  const coastal = isCoastalGrotto(c)
  const motif = deepPocket
    ? (c.descent?.cathedral || (seed & 1) ? 'prismatic-geode' : 'ancient-cairn')
    : GROTTO_EGG_MOTIFS[(seed + (seed >>> 5)) % GROTTO_EGG_MOTIFS.length]

  const cs = chamberCentreS(c)
  const ct = centreline(c, cs)
  const sideSign = Math.sign(c.bend || 1)
  // Place the secret sanctum cleanly on the OPPOSITE open flank of the chamber with wide swim/hover space.
  // The sanctum stands outside the chamber's turnaround room, on the open flank or toward the back,
  // or the chamber has none (#705: every dead end is a room a vehicle can turn round in).
  const offset = TURN_ROOM_RADIUS + EGG_FOOTPRINT + 0.5
  const spot = deepPocket ? {
    s: deepPocket.startS + deepPocket.dirS * deepPocket.length - Math.abs(deepPocket.dirT) * offset,
    t: deepPocket.startT + deepPocket.dirT * deepPocket.length + Math.sign(deepPocket.dirT) * deepPocket.dirS * offset,
  } : besideTurnRoom(c, EGG_FOOTPRINT, 0.8, sideSign)
  if (!spot) return null
  const eggS = spot.s
  const eggT = spot.t
  const worldPos = toWorld(c, eggS, eggT, { x: 0, z: 0 })
  const floorY = floorAt(c, deepPocket ? eggS : Math.min(c.length, eggS))

  // Keep total height well under the chamber vault ceiling (`chamberHeight` at offset ~0.42 of ellipsoid).
  if (deepPocket && !(deepPocket.pocketRadius > offset + EGG_FOOTPRINT)) return null
  const es = (eggS - cs) / Math.max(1, c.chamberLong)
  const et = (eggT - ct) / Math.max(1, c.chamberWide)
  const ceilingAboveFloor = c.chamberHeight * Math.sqrt(Math.max(0.25, 1 - Math.min(0.75, es * es + et * et)))
  const safeCeiling = deepPocket
    ? deepPocket.pocketHeight * Math.sqrt(Math.max(0, 1 - ((offset + EGG_FOOTPRINT) / deepPocket.pocketRadius) ** 2)) - 2.2
    : Math.max(4.5, ceilingAboveFloor - 2.2)
  if (!(safeCeiling >= 3.3)) return null

  // Coastal tide-grottos raise a stepped basalt plinth right through the calm waterline (`y = 0`)
  // so the crystalline sanctum shines both underwater and in the dry air dome above.
  const waterlineRise = coastal ? Math.max(1.2, Math.min(4.8, -floorY + 0.15)) : 0.9
  const maxHeight = Math.min(safeCeiling, waterlineRise + (c.descent?.cathedral ? 6.6 : 4.4))
  const plinthHeight = Math.min(waterlineRise, maxHeight - 2.4)

  // Face toward the chamber entrance so approaching headlights catch the hero facade.
  const yaw = deepPocket
    ? Math.atan2(deepPocket.dirT * c.dirZ - deepPocket.dirS * c.dirX,
      -deepPocket.dirS * c.dirZ - deepPocket.dirT * c.dirX)
    : Math.atan2(-c.dirX, -c.dirZ) + sideSign * 0.35

  const glowColor: [number, number, number] = motif === 'glow-worm-sky'
    ? [...GLOW_WORM_LIGHTS[(seed >>> 7) % GLOW_WORM_LIGHTS.length]]
    : (() => {
        const palette = MOTIF_GLOW_HEX[motif]
        const hex = palette[(seed >>> 9) % palette.length]
        const col = new THREE.Color(hex)
        return [col.r, col.g, col.b]
      })()

  return {
    motif,
    x: worldPos.x,
    y: floorY,
    z: worldPos.z,
    localX: worldPos.x - c.centreX,
    localY: floorY,
    localZ: worldPos.z - c.centreZ,
    s: eggS,
    t: eggT,
    yaw,
    plinthHeight,
    maxHeight,
    footprintRadius: motif === 'pearl-basin' ? 3.2 : 2.6,
    glowColor,
    seed,
  }
}
