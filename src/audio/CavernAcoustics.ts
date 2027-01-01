/**
 * Mountain tunnel, cathedral cavern, hydrothermal vent, and underwater sea-cave acoustics
 * (#662 Stage 2 + #694).
 *
 * 100% procedural Web Audio (zero baked recordings, zero binary files):
 *  - Geometric enclosure sensors for mountain caverns and through-tunnels (`data.caverns`),
 *    open-ocean hydrothermal vents (`thermalVentSites`), and excavated underwater sea caves (`data.caverns`).
 *  - Lightweight stereo early-reflection + cross-coupled damped feedback delay reverb using
 *    two fixed-delay stereo pairs (tight bore slapback vs lush cathedral vault) crossfaded by
 *    gain so driving from a tight bore into a grand cathedral never pitch-warbles or clicks.
 *  - Subtle subterranean rock-air and crystal-resonance floor inside deep caverns.
 *  - Zero CPU and strictly 0 wet gain outdoors (disconnected via `IdlePlug`) and underwater.
 */
import { nearestImage } from '../../shared/wrap'
import { smoothstep } from '../world/terrain/noise'
import {
  type CavernPlacement,
  branchPlanDistance,
  centreline,
  chamberCentreS,
  floorAt,
  groundBefore,
  hasChamber,
  planDistance,
  toLocal,
} from '../world/terrain/caves/cavernShape'
import { deepRoofAt } from '../world/terrain/caves/deep/deepPlan'
import { isSeaCavern, isSubmergedCavern } from '../world/terrain/caves/seaCaveLayout'
import { IdlePlug, unit } from './Engine'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import type { AudioTerrain } from './WorldAudio'
import { CaveShapeEcho, type CaveShape } from './caveShape'
import { caveShapeEcho } from './params'

export interface AcousticPoint {
  readonly x: number
  readonly y: number
  readonly z: number
}

export interface CavernSample {
  /** Smooth [0..1] enclosure inside a mountain cavern or through-tunnel; 0 outdoors or above roof. */
  enclosure: number
  /** Smooth [0..1] chamber size (low ~0.2 for tight bores, high ~0.95 for grand cathedral vaults). */
  scale: number
  /** Smooth [0..1] interior crystal shimmer weight inside crystal-lined caverns. */
  hasCrystals: number
  /** The section at the listener, metres (#870): wall to wall, floor to roof, and end to end. 0 outdoors. */
  wide?: number
  high?: number
  long?: number
}
/**
 * The share of the generic cave reverb kept, and the level of the shape echoes, while the
 * setting is on. First built at 0.65 and 0.7: by ear (23 December 2026) a motor blip in a 60 m
 * tunnel came back as an almost cartoonish falling echo, too literal for repeated driving.
 */
const SHAPE_GENERIC = 0.8, SHAPE_LEVEL = 0.48

/** Hydrothermal vent audible envelope (m): 0 beyond VENT_FAR, peaks at 1 inside VENT_PEAK. */
export const THERMAL_VENT_FAR = 65
export const THERMAL_VENT_PEAK = 18
/** Minimum exterior wind multiplier deep inside a mountain tunnel (recovers smoothly at portals). */
export const CAVERN_WIND_MIN = 0.18

const localScratch = { s: 0, t: 0 }

function clampUnit(v: number): number {
  return Number.isFinite(v) ? (v <= 0 ? 0 : v >= 1 ? 1 : v) : 0
}

/** Smoothly attenuate exterior surface wind from 1 outdoors down to 0.18 deep inside a tunnel. */
export function cavernWindAttenuation(enclosure: number): number {
  const e = clampUnit(enclosure)
  return CAVERN_WIND_MIN + (1 - CAVERN_WIND_MIN) * (1 - e)
}

/**
 * Measure cavern enclosure, chamber scale, and crystal presence at `pos`.
 * Zero allocations; safe for wrapping worlds and non-finite inputs.
 */
export function cavernAcousticsAt(
  terrain: AudioTerrain | undefined,
  pos: AcousticPoint,
  out: CavernSample = { enclosure: 0, scale: 0, hasCrystals: 0 },
): CavernSample {
  out.enclosure = 0
  out.scale = 0
  out.hasCrystals = 0
  out.wide = 0; out.high = 0; out.long = 0
  if (!terrain || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return out
  const caverns = terrain.data?.caverns
  if (!caverns || caverns.length === 0) return out

  const size = terrain.data?.size ?? terrain.size ?? 0
  const cell = terrain.data?.cell ?? 0
  const half = size * 0.5

  for (let i = 0; i < caverns.length; i++) {
    const c: CavernPlacement = caverns[i]
    if (isSubmergedCavern(c)) continue
    const cx = size > 0 ? nearestImage(pos.x, c.centreX, size) : pos.x
    const cz = size > 0 ? nearestImage(pos.z, c.centreZ, size) : pos.z
    const dx = cx - c.centreX
    const dz = cz - c.centreZ
    const reach = c.clearRadius + 16
    if (dx * dx + dz * dz > reach * reach) continue

    toLocal(c, cx, cz, localScratch)
    const s = localScratch.s
    const t = localScratch.t
    const planDist = planDistance(c, s, t)
    const planFactor = smoothstep(3.5, -1.5, planDist)
    if (planFactor <= 0) continue

    const floor = floorAt(c, s, t)
    let crown = c.deep ? Math.max(floor + 3, deepRoofAt(c.deep, s, t)) : floor + c.tunnelHeight
    let chamberProx = 0
    const withChamber = hasChamber(c)
    if (withChamber) {
      const cs = chamberCentreS(c)
      const ct = centreline(c, cs)
      const es = (s - cs) / Math.max(1, c.chamberLong)
      const et = (t - ct) / Math.max(1, c.chamberWide)
      const r2 = es * es + et * et
      if (r2 < 1) {
        const chamberCrown = floor + c.chamberHeight * Math.sqrt(1 - r2)
        if (chamberCrown > crown) crown = chamberCrown
      }
      chamberProx = smoothstep(1.35, 0.25, Math.sqrt(r2))
    }
    // A side gallery or its turnaround pocket roofs higher than the main bore (#705 phase 4).
    const branches = c.branches
    let branchEnd = -Infinity
    if (branches) {
      for (let bi = 0; bi < branches.length; bi++) {
        const b = branches[bi]
        const endS = b.startS + b.dirS * b.length
        if (endS + b.pocketRadius > branchEnd) branchEnd = endS + b.pocketRadius
        if (branchPlanDistance(b, s, t) >= 0) continue
        const inPocket = Math.hypot(s - endS, t - (b.startT + b.dirT * b.length)) < b.pocketRadius
        const branchCrown = floor + (inPocket ? b.pocketHeight : b.height)
        if (branchCrown > crown) crown = branchCrown
      }
    }

    // Rear descending chamber extension (#748, #805) can open into a deeper cathedral vault.
    let descentBack = -Infinity
    const descent = c.descent
    if (descent) {
      descentBack = descent.levelS + Math.max(c.chamberLong, c.tunnelHalf * 2)
      if (descent.cathedral && s >= descent.startS - 4) {
        const dSpan = Math.max(8, descent.levelS - descent.startS)
        const dProx = smoothstep(descent.startS - 4, descent.startS + dSpan * 0.6, s)
        const dCrown = floor + Math.max(c.chamberHeight, c.tunnelHeight + 6)
        if (dCrown > crown) crown = dCrown
        if (dProx > chamberProx) chamberProx = dProx
      }
    }

    let roofLimit = crown + 2.5
    if (c.ground && c.ground.heights.length > 0 && cell > 0 && size > 0) {
      const hillRoof = groundBefore(c, cell, half, cx, cz)
      if (Number.isFinite(hillRoof)) {
        const capped = crown + 4
        roofLimit = hillRoof < capped ? hillRoof : capped
      }
    }

    const roofFactor =
      smoothstep(roofLimit + 0.6, roofLimit - 2.0, pos.y) *
      smoothstep(floor - 4.0, floor - 1.0, pos.y)
    if (roofFactor <= 0) continue

    let axialFactor: number
    if (c.through && c.exitPortal !== undefined) {
      const span = Math.max(12, c.exitPortal - c.portal)
      const rampIn = Math.min(18, Math.max(8, span * 0.35))
      const entryRamp = smoothstep(c.portal - 5, c.portal + rampIn, s)
      const exitRamp = smoothstep(c.exitPortal + 5, c.exitPortal - rampIn, s)
      axialFactor = entryRamp < exitRamp ? entryRamp : exitRamp
    } else {
      const entryRamp = smoothstep(c.portal - 5, c.portal + 18, s)
      const backEnd = Math.max(
        withChamber ? chamberCentreS(c) + c.chamberLong + 4 : c.length + 4,
        branchEnd + 4,
        descentBack + 4,
      )
      const backClamp = smoothstep(backEnd + 4, backEnd - 2, s)
      axialFactor = entryRamp * backClamp
    }

    const enclosure = clampUnit(planFactor * roofFactor * axialFactor)
    if (enclosure <= out.enclosure) continue

    const localClearance = Math.max(0, crown - floor)
    const vaultHeightBoost = smoothstep(9, 20, localClearance)
    let scale: number
    if ((c.archetype === 'tight-tunnel' || !withChamber) && !descent?.cathedral) {
      const area = c.tunnelHalf * Math.max(c.tunnelHeight, localClearance)
      scale = Math.max(0.14, Math.min(0.32, 0.14 + (area - 24) / 220))
    } else if (c.archetype === 'grand-cathedral' || c.chamberHeight >= 14 || descent?.cathedral) {
      scale = 0.48 + 0.44 * chamberProx + 0.08 * vaultHeightBoost
    } else {
      scale = 0.34 + 0.36 * chamberProx + 0.14 * vaultHeightBoost
    }

    out.enclosure = enclosure
    out.scale = clampUnit(scale)
    out.hasCrystals = c.hasCrystals ? enclosure : 0
    // The section here: the bore's own, opening toward the chamber's as the listener nears it.
    const boreLong = c.through && c.exitPortal !== undefined ? Math.max(12, c.exitPortal - c.portal) : Math.max(8, c.length - c.portal)
    const open = withChamber ? chamberProx : 0
    out.wide = 2 * (c.tunnelHalf + (Math.max(c.tunnelHalf, c.chamberWide) - c.tunnelHalf) * open)
    out.high = Math.max(2, localClearance)
    out.long = boreLong + (Math.max(8, 2 * c.chamberLong) - boreLong) * open
  }

  return out
}

/**
 * Proximity [0..1] to the nearest open-ocean hydrothermal vent (#694).
 * Strictly 0 above water (`submerged <= 0`).
 */
export function thermalVentProximityAt(
  terrain: AudioTerrain | undefined,
  pos: AcousticPoint,
  submerged: number,
): number {
  if (
    !terrain ||
    !Number.isFinite(submerged) ||
    !(submerged > 0) ||
    !Number.isFinite(pos.x) ||
    !Number.isFinite(pos.y) ||
    !Number.isFinite(pos.z)
  ) {
    return 0
  }
  const sites = terrain.thermalVentSites?.()
  if (!sites || sites.length === 0) return 0

  const size = terrain.data?.size ?? terrain.size ?? 0
  const maxSq = THERMAL_VENT_FAR * THERMAL_VENT_FAR
  let bestSq = maxSq

  for (let i = 0; i < sites.length; i++) {
    const v = sites[i]
    const vx = size > 0 ? nearestImage(v.x, pos.x, size) : v.x
    const dx = vx - pos.x
    const dx2 = dx * dx
    if (dx2 >= bestSq) continue
    const vz = size > 0 ? nearestImage(v.z, pos.z, size) : v.z
    const dz = vz - pos.z
    const h2 = dx2 + dz * dz
    if (h2 >= bestSq) continue
    const dy = (v.y + v.height * 0.65) - pos.y
    const d2 = h2 + dy * dy
    if (d2 < bestSq) bestSq = d2
  }

  if (bestSq >= maxSq) return 0
  return clampUnit(smoothstep(THERMAL_VENT_FAR, THERMAL_VENT_PEAK, Math.sqrt(bestSq)))
}

/**
 * Enclosure [0..1] inside an excavated underwater sea cave or flooded coastal tide-grotto (#705).
 * Reads submerged/coastal placements directly from `terrain.data.caverns`.
 * Strictly 0 above water (`submerged <= 0`).
 */
export function seaCaveEnclosureAt(
  terrain: AudioTerrain | undefined,
  pos: AcousticPoint,
  submerged: number,
): number {
  if (
    !terrain ||
    !Number.isFinite(submerged) ||
    !(submerged > 0) ||
    !Number.isFinite(pos.x) ||
    !Number.isFinite(pos.y) ||
    !Number.isFinite(pos.z)
  ) {
    return 0
  }
  const caverns = terrain.data?.caverns
  if (!caverns || caverns.length === 0) return 0

  const size = terrain.data?.size ?? terrain.size ?? 0
  const cell = terrain.data?.cell ?? 0
  const half = size * 0.5
  let best = 0

  for (let i = 0; i < caverns.length; i++) {
    const c = caverns[i]
    if (!isSeaCavern(c)) continue
    const cx = size > 0 ? nearestImage(pos.x, c.centreX, size) : pos.x
    const cz = size > 0 ? nearestImage(pos.z, c.centreZ, size) : pos.z
    const dx = cx - c.centreX
    const dz = cz - c.centreZ
    const reach = c.clearRadius + 16
    if (dx * dx + dz * dz > reach * reach) continue

    toLocal(c, cx, cz, localScratch)
    const s = localScratch.s
    const t = localScratch.t
    const planDist = planDistance(c, s, t)
    const planFactor = smoothstep(3.0, -1.5, planDist)
    if (planFactor <= best) continue

    const floor = floorAt(c, s, t)
    let crown = c.deep ? Math.max(floor + 3, deepRoofAt(c.deep, s, t)) : floor + c.tunnelHeight
    const withChamber = hasChamber(c)
    if (withChamber) {
      const cs = chamberCentreS(c)
      const ct = centreline(c, cs)
      const es = (s - cs) / Math.max(1, c.chamberLong)
      const et = (t - ct) / Math.max(1, c.chamberWide)
      const r2 = es * es + et * et
      if (r2 < 1) {
        const chamberCrown = floor + c.chamberHeight * Math.sqrt(1 - r2)
        if (chamberCrown > crown) crown = chamberCrown
      }
    }

    let roofLimit = crown + 2.5
    if (c.ground && c.ground.heights.length > 0 && cell > 0 && size > 0) {
      const hillRoof = groundBefore(c, cell, half, cx, cz)
      if (Number.isFinite(hillRoof)) {
        const capped = crown + 4
        roofLimit = hillRoof < capped ? hillRoof : capped
      }
    }

    const roofFactor =
      smoothstep(roofLimit + 0.6, roofLimit - 2.0, pos.y) *
      smoothstep(floor - 3.5, floor - 0.5, pos.y)
    if (planFactor * roofFactor <= best) continue

    let axialFactor: number
    if (c.through && c.exitPortal !== undefined) {
      const span = Math.max(12, c.exitPortal - c.portal)
      const rampIn = Math.min(18, Math.max(8, span * 0.35))
      const entryRamp = smoothstep(c.portal - 3, c.portal + rampIn, s)
      const exitRamp = smoothstep(c.exitPortal + 3, c.exitPortal - rampIn, s)
      axialFactor = entryRamp < exitRamp ? entryRamp : exitRamp
    } else {
      const entryRamp = smoothstep(c.portal - 3, c.portal + 16, s)
      const backEnd = withChamber ? chamberCentreS(c) + c.chamberLong + 4 : c.length + 4
      const backClamp = smoothstep(backEnd + 4, backEnd - 2, s)
      axialFactor = entryRamp * backClamp
    }

    const enc = clampUnit(planFactor * roofFactor * axialFactor)
    if (enc > best) best = enc
  }

  return clampUnit(best)
}

interface ActiveDrip {
  osc: OscillatorNode
  nodes: AudioNode[]
}

const MAX_ACTIVE_DRIPS = 2

/**
 * 100% procedural stereo cavern reverb send + subterranean rock-air, water-drip, and crystal floor.
 *
 * Uses two fixed-delay stereo early-reflection/feedback loops (tight bore slapback at 29/41 ms
 * and cathedral vault at 79/113 ms) crossfaded by gain, with feedback and lowpass damping scaled
 * smoothly by chamber scale so tight bores snap dry while tall cathedrals bloom without pitch
 * warble or self-oscillation. Both wet reverb and subterranean ambience detach completely via
 * `IdlePlug` when outdoors.
 */
export class CavernAcoustics {
  /** Send input bus for vehicle engines, tyres, impacts, and remote vehicles. */
  readonly input: GainNode
  private readonly context: BaseAudioContext
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly activeDrips = new Set<ActiveDrip>()
  private readonly sendGate: GainNode
  private readonly preHighpass: BiquadFilterNode
  private readonly tightFeed: GainNode
  private readonly cathFeed: GainNode
  private readonly tightDampL: BiquadFilterNode
  private readonly tightDampR: BiquadFilterNode
  private readonly cathDampL: BiquadFilterNode
  private readonly cathDampR: BiquadFilterNode
  private readonly cathFbL: GainNode
  private readonly cathFbR: GainNode
  private readonly dripWetTap: GainNode
  private readonly wetOut: GainNode
  private readonly wetLeft: GainNode
  private readonly wetRight: GainNode
  /** The shape echoes (#870), built the first time you are inside a cave with a measured section. */
  private shapeEcho?: CaveShapeEcho
  private lastShapeOn = false
  private readonly shapeScratch: CaveShape = { wide: 0, high: 0, long: 0 }
  private readonly wetPlug: IdlePlug
  private readonly airFilter: BiquadFilterNode
  private readonly airGain: GainNode
  private readonly crystalGain: GainNode
  private readonly floorOut: GainNode
  private readonly floorPlug: IdlePlug
  private disposed = false
  private lastWet = NaN
  private lastScale = NaN
  private lastAir = NaN
  private lastCrystal = NaN
  private dripState = 0x51a7c3d1
  private nextDripAt = NaN
  /** Last applied wet reverb send level [0..1] for live diagnostics and tests. */
  reverbWet = 0
  /** Last applied cathedral feedback gain [0.44..0.72] for live diagnostics and tests. */
  cathFeedback = 0.56
  /** Count of procedural subterranean water drips synthesized during this session. */
  dripCount = 0

  constructor(context: BaseAudioContext, output: AudioNode, noise: AudioBuffer) {
    this.context = context
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const hz = (freq: number, min = 20): number => clampAudioHz(context, freq, min)

    this.input = own(context.createGain())
    this.input.gain.value = 1

    this.sendGate = own(context.createGain())
    this.sendGate.gain.value = 0

    // High-pass prevents sub-bass engine rumble from muddying cave reflections.
    this.preHighpass = own(context.createBiquadFilter())
    this.preHighpass.type = 'highpass'
    this.preHighpass.frequency.value = hz(125)
    this.preHighpass.Q.value = 0.7

    this.input.connect(this.sendGate).connect(this.preHighpass)

    this.wetOut = own(context.createGain())
    this.wetOut.gain.value = 0
    this.wetPlug = new IdlePlug(this.wetOut, output, 2.2)

    const stereoMerge = typeof context.createChannelMerger === 'function'
      ? own(context.createChannelMerger(2))
      : null
    if (stereoMerge) stereoMerge.connect(this.wetOut)

    const connectStereo = (left: AudioNode, right: AudioNode): void => {
      if (stereoMerge) {
        left.connect(stereoMerge, 0, 0)
        right.connect(stereoMerge, 0, 1)
      } else {
        left.connect(this.wetOut)
        right.connect(this.wetOut)
      }
    }
    // The wet pair by ear, for a layer that joins the reverb later (caveShape.ts).
    this.wetLeft = own(context.createGain()); this.wetRight = own(context.createGain())
    connectStereo(this.wetLeft, this.wetRight)

    // Branch A: Tight rock-bore slapback (29 ms L / 41 ms R, cross-fed, moderate damping).
    this.tightFeed = own(context.createGain())
    this.tightFeed.gain.value = 0
    this.preHighpass.connect(this.tightFeed)

    const tightDelayL = own(context.createDelay(0.5))
    const tightDelayR = own(context.createDelay(0.5))
    tightDelayL.delayTime.value = 0.029
    tightDelayR.delayTime.value = 0.041
    this.tightDampL = own(context.createBiquadFilter())
    this.tightDampR = own(context.createBiquadFilter())
    this.tightDampL.type = 'lowpass'; this.tightDampL.frequency.value = hz(2200); this.tightDampL.Q.value = 0.5
    this.tightDampR.type = 'lowpass'; this.tightDampR.frequency.value = hz(2050); this.tightDampR.Q.value = 0.5
    const tightFbL = own(context.createGain()); tightFbL.gain.value = 0.36
    const tightFbR = own(context.createGain()); tightFbR.gain.value = 0.36
    this.tightFeed.connect(tightDelayL).connect(this.tightDampL)
    this.tightFeed.connect(tightDelayR).connect(this.tightDampR)
    this.tightDampL.connect(tightFbL).connect(tightDelayR)
    this.tightDampR.connect(tightFbR).connect(tightDelayL)
    connectStereo(this.tightDampL, this.tightDampR)

    // Branch B: Grand vaulted cathedral resonance (79 ms L / 113 ms R, cross-fed, height-scaled tail).
    this.cathFeed = own(context.createGain())
    this.cathFeed.gain.value = 0
    this.preHighpass.connect(this.cathFeed)

    const cathDelayL = own(context.createDelay(0.5))
    const cathDelayR = own(context.createDelay(0.5))
    cathDelayL.delayTime.value = 0.079
    cathDelayR.delayTime.value = 0.113
    this.cathDampL = own(context.createBiquadFilter())
    this.cathDampR = own(context.createBiquadFilter())
    this.cathDampL.type = 'lowpass'; this.cathDampL.frequency.value = hz(3100); this.cathDampL.Q.value = 0.5
    this.cathDampR.type = 'lowpass'; this.cathDampR.frequency.value = hz(2900); this.cathDampR.Q.value = 0.5
    this.cathFbL = own(context.createGain()); this.cathFbL.gain.value = 0.56
    this.cathFbR = own(context.createGain()); this.cathFbR.gain.value = 0.56
    this.cathFeed.connect(cathDelayL).connect(this.cathDampL)
    this.cathFeed.connect(cathDelayR).connect(this.cathDampR)
    this.cathDampL.connect(this.cathFbL).connect(cathDelayR)
    this.cathDampR.connect(this.cathFbR).connect(cathDelayL)
    connectStereo(this.cathDampL, this.cathDampR)

    // Subterranean rock-air, water-drip, and crystal resonance floor (disconnected outdoors via floorPlug).
    this.floorOut = own(context.createGain())
    this.floorOut.gain.value = 1
    this.floorPlug = new IdlePlug(this.floorOut, output, 1.4)

    // Gentle drip reverb send into the cathedral delay line so droplets echo down the vault.
    this.dripWetTap = own(context.createGain())
    this.dripWetTap.gain.value = 0.45
    this.dripWetTap.connect(cathDelayL)
    this.dripWetTap.connect(cathDelayR)

    const airSource = own(context.createBufferSource())
    airSource.buffer = noise
    airSource.loop = true
    this.airFilter = own(context.createBiquadFilter())
    this.airFilter.type = 'bandpass'
    this.airFilter.frequency.value = hz(108)
    this.airFilter.Q.value = 2.4
    this.airGain = own(context.createGain())
    this.airGain.gain.value = 0
    airSource.connect(this.airFilter).connect(this.airGain).connect(this.floorOut)

    const cryOscA = own(context.createOscillator())
    const cryOscB = own(context.createOscillator())
    cryOscA.type = 'sine'; cryOscA.frequency.value = hz(432)
    cryOscB.type = 'sine'; cryOscB.frequency.value = hz(648)
    const cryFilter = own(context.createBiquadFilter())
    cryFilter.type = 'lowpass'; cryFilter.frequency.value = hz(1400); cryFilter.Q.value = 0.7
    this.crystalGain = own(context.createGain())
    this.crystalGain.gain.value = 0
    cryOscA.connect(cryFilter)
    cryOscB.connect(cryFilter)
    cryFilter.connect(this.crystalGain).connect(this.floorOut)

    airSource.start()
    cryOscA.start()
    cryOscB.start()
    this.sources.push(airSource, cryOscA, cryOscB)

    kRate(
      this.preHighpass.frequency,
      this.tightDampL.frequency,
      this.tightDampR.frequency,
      this.cathDampL.frequency,
      this.cathDampR.frequency,
      this.airFilter.frequency,
      this.airFilter.Q,
    )
  }

  get nodeCount(): number {
    if (this.disposed) return 0
    let transient = 0
    this.activeDrips.forEach((d) => { transient += d.nodes.length })
    return this.nodes.length + (this.shapeEcho?.nodeCount ?? 0) + transient
  }

  private nextRand(): number {
    this.dripState = (Math.imul(this.dripState, 1664525) + 1013904223) >>> 0
    return this.dripState / 4294967296
  }

  private spawnDrip(enc: number, sc: number, wv: number, now: number): void {
    if (this.disposed || this.activeDrips.size >= MAX_ACTIVE_DRIPS) return
    const dripNodes: AudioNode[] = []
    const osc = this.context.createOscillator()
    dripNodes.push(osc)
    const env = this.context.createGain()
    dripNodes.push(env)

    // Minnaert droplet chirp: short resonant sine pitch rise (950..1850 Hz -> +48%) over 42..65 ms.
    const rFreq = this.nextRand()
    const rDur = this.nextRand()
    const rPan = this.nextRand()
    const baseHz = clampAudioHz(this.context, 950 + rFreq * 900 - sc * 180, 120)
    const topHz = clampAudioHz(this.context, baseHz * 1.48, 120)
    const dur = 0.042 + rDur * 0.023
    const peak = Math.min(0.06, enc * wv * (0.016 + 0.014 * sc))

    osc.type = 'sine'
    osc.frequency.setValueAtTime(baseHz, now)
    osc.frequency.exponentialRampToValueAtTime(Math.max(baseHz, topHz), now + dur)

    env.gain.setValueAtTime(0.0001, now)
    env.gain.linearRampToValueAtTime(Math.max(0.0002, peak), now + 0.003)
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur)

    let tail: AudioNode = env
    if (typeof this.context.createStereoPanner === 'function') {
      const panner = this.context.createStereoPanner()
      panner.pan.value = (rPan * 2 - 1) * 0.85
      dripNodes.push(panner)
      env.connect(panner)
      tail = panner
    }
    osc.connect(env)
    tail.connect(this.floorOut)
    env.connect(this.dripWetTap)

    const entry: ActiveDrip = { osc, nodes: dripNodes }
    this.activeDrips.add(entry)
    osc.onended = () => {
      if (!this.activeDrips.delete(entry)) return
      for (let i = 0; i < entry.nodes.length; i++) {
        try { entry.nodes[i].disconnect() } catch { /* already disconnected */ }
      }
    }
    osc.start(now)
    osc.stop(now + dur + 0.008)
    this.dripCount++
  }

  update(
    enclosure: number,
    scale: number,
    hasCrystals: number,
    enabled: boolean,
    worldVol: number,
    now: number,
    shape?: { wide?: number; high?: number; long?: number },
  ): number {
    if (this.disposed) return 0
    const safeNow = Number.isFinite(now) && now >= 0 ? now : 0
    const enc = enabled ? unit(enclosure) : 0
    const sc = clampUnit(scale)
    const cry = enabled ? clampUnit(hasCrystals) : 0
    const wv = Number.isFinite(worldVol) ? Math.max(0, Math.min(2, worldVol)) : 0

    // Wet reverb send: strictly 0 outdoors, smoothly rising to 0.28..0.48 inside tunnels/cathedrals.
    const wet = enc > 0 ? enc * (0.28 + 0.20 * sc) : 0
    const airTarget = enc > 0 ? enc * wv * (0.042 + 0.022 * sc) : 0
    const crystalTarget = cry > 0 ? cry * wv * (0.005 + 0.009 * sc) : 0
    this.reverbWet = wet

    const dW = wet - this.lastWet
    const dS = sc - this.lastScale
    const dA = airTarget - this.lastAir
    const dC = crystalTarget - this.lastCrystal
    // With a measured section, the shape's own echoes take part of the send (#870).
    const shapeOn = caveShapeEcho.value && wet > 0 && !!shape && (shape.wide ?? 0) > 0 && (shape.high ?? 0) > 0 && (shape.long ?? 0) > 0
    if (shapeOn && !this.shapeEcho) this.shapeEcho = new CaveShapeEcho(this.context, this.preHighpass, this.wetLeft, this.wetRight)
    if (this.shapeEcho) {
      const s = this.shapeScratch
      if (shapeOn) { s.wide = shape!.wide!; s.high = shape!.high!; s.long = shape!.long! }
      this.shapeEcho.update(shapeOn ? SHAPE_LEVEL : 0, s, safeNow)
    }
    const shapeChanged = shapeOn !== this.lastShapeOn
    this.lastShapeOn = shapeOn
    const wetChanged = !(dW <= 1e-4 && dW >= -1e-4)
    const scaleChanged = !(dS <= 1e-3 && dS >= -1e-3)
    const airChanged = !(dA <= 1e-5 && dA >= -1e-5)
    const cryChanged = !(dC <= 1e-5 && dC >= -1e-5)

    this.wetPlug.step(wet, safeNow)
    this.floorPlug.step(airTarget + crystalTarget, safeNow)

    // Schedule occasional procedural water drips strictly when sheltered inside a cavern.
    if (enc > 0.25 && wv > 0.001) {
      const interval = Math.max(1.8, 5.2 - sc * 2.2)
      if (!Number.isFinite(this.nextDripAt) || this.nextDripAt < safeNow - 10) {
        this.nextDripAt = safeNow + 1.4 + this.nextRand() * interval
      } else if (safeNow >= this.nextDripAt) {
        this.spawnDrip(enc, sc, wv, safeNow)
        this.nextDripAt = safeNow + 1.8 + this.nextRand() * interval
      }
    } else {
      this.nextDripAt = NaN
    }

    if (!wetChanged && !scaleChanged && !airChanged && !cryChanged && !shapeChanged) return wet

    if (wetChanged) {
      this.lastWet = wet
      this.sendGate.gain.setTargetAtTime(wet > 0 ? 1 : 0, safeNow, 0.08)
      this.wetOut.gain.setTargetAtTime(wet, safeNow, 0.14)
    }
    if (scaleChanged || wetChanged || shapeChanged) {
      this.lastScale = sc
      const generic = shapeOn ? SHAPE_GENERIC : 1
      const tightMix = wet > 0 ? (1 - sc * 0.72) * generic : 0
      const cathMix = wet > 0 ? (0.22 + sc * 0.78) * generic : 0
      const cathFb = 0.44 + sc * 0.28
      this.cathFeedback = cathFb
      this.tightFeed.gain.setTargetAtTime(tightMix, safeNow, 0.16)
      this.cathFeed.gain.setTargetAtTime(cathMix, safeNow, 0.16)
      this.cathFbL.gain.setTargetAtTime(cathFb, safeNow, 0.22)
      this.cathFbR.gain.setTargetAtTime(cathFb, safeNow, 0.22)
      this.tightDampL.frequency.setTargetAtTime(clampAudioHz(this.context, 1950 + sc * 500, 120), safeNow, 0.22)
      this.tightDampR.frequency.setTargetAtTime(clampAudioHz(this.context, 1820 + sc * 480, 120), safeNow, 0.22)
      this.cathDampL.frequency.setTargetAtTime(clampAudioHz(this.context, 2400 + sc * 1100, 120), safeNow, 0.22)
      this.cathDampR.frequency.setTargetAtTime(clampAudioHz(this.context, 2220 + sc * 1050, 120), safeNow, 0.22)
      this.airFilter.frequency.setTargetAtTime(clampAudioHz(this.context, 126 - sc * 40, 20), safeNow, 0.25)
    }
    if (airChanged) {
      this.lastAir = airTarget
      this.airGain.gain.setTargetAtTime(airTarget, safeNow, 0.3)
    }
    if (cryChanged) {
      this.lastCrystal = crystalTarget
      this.crystalGain.gain.setTargetAtTime(crystalTarget, safeNow, 0.45)
    }
    return wet
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.reverbWet = 0
    this.nextDripAt = NaN
    this.shapeEcho?.dispose(); this.shapeEcho = undefined
    this.activeDrips.forEach((entry) => {
      entry.osc.onended = null
      try { entry.osc.stop() } catch { /* already stopped */ }
      for (let i = 0; i < entry.nodes.length; i++) {
        try { entry.nodes[i].disconnect() } catch { /* already disconnected */ }
      }
    })
    this.activeDrips.clear()
    for (let i = 0; i < this.sources.length; i++) {
      try { this.sources[i].stop() } catch { /* already stopped */ }
    }
    this.sources.length = 0
    for (let i = 0; i < this.nodes.length; i++) {
      this.nodes[i].disconnect()
    }
    this.nodes.length = 0
  }
}
