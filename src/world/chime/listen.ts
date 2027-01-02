/**
 * "Sand that listens" (#1702): couples nearby vehicle engine RPM and horn pulses into
 * deterministic Chladni plate resonant frequencies and harmonic excitation.
 *
 * Every client in a room reads the same synced vehicle positions, velocities, inputs
 * (WorldPerson from main.ts / RemotePlayer.ts), and relayed horn events (audio/index.ts),
 * so every player watches the same shifting cymatic sand patterns together with zero wire
 * protocol changes.
 */
import { isBotId, type WireVehicleKind } from '../../../shared/protocol'
import { wrapDistance } from '../../../shared/wrap'
import type { WorldPerson } from '../people'
import type { PlateNote } from './figure'
import { SITE_PLATES } from './sites'

/** Metres within which a cymatics array listens to vehicle engines and horn pulses. */
export const LISTEN_ENGINE_RADIUS = 28
export const LISTEN_HORN_RADIUS = 34
/** Maximum vertical offset (m) for acoustic coupling. */
const LISTEN_HEIGHT_SPAN = 9
/** Seconds a horn pulse excites the sand plates and emitter pylons. */
export const HORN_PULSE_SECONDS = 4.2
/** Fast sand settling span (s) when driven live by engine RPM or horn pulses. */
export const LISTEN_SETTLE_SECONDS = 0.55

/** Horn pulse stored in room seconds so local and remote honks share one clock. */
interface HornPulse {
  x: number
  y: number
  z: number
  hz: number
  start: number
}

const hornPulses: HornPulse[] = []
const MAX_HORN_PULSES = 8

/** Record a local or remote horn pulse in shared room seconds. */
export function recordChimeHorn(
  now: number,
  at: { x: number; y: number; z: number } | undefined,
  hz: number,
): void {
  if (!at || !Number.isFinite(now + hz + at.x + at.y + at.z) || hz < 60 || hz > 1400) return
  // Prune stale pulses or pulses from a clock jump backwards.
  for (let i = hornPulses.length - 1; i >= 0; i--) {
    const age = now - hornPulses[i].start
    if (age < -1 || age > HORN_PULSE_SECONDS + 1) hornPulses.splice(i, 1)
  }
  hornPulses.push({ x: at.x, y: at.y, z: at.z, hz, start: now })
  if (hornPulses.length > MAX_HORN_PULSES) hornPulses.shift()
}

/** Clear recorded horn pulses (used on world dispose and in isolated unit tests). */
export function clearChimeHorns(): void {
  hornPulses.length = 0
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0
}

/** Base acoustic fundamental (Hz) for each vehicle kind at low idle. */
function vehicleBaseHz(kind: WireVehicleKind | undefined): number {
  switch (kind) {
    case 'tank': return 92
    case 'hovercraft': return 138
    case 'omega': return 156
    case 'jet': return 182
    case 'rey': return 208
    default: return 114
  }
}

/**
 * Compute normalized acoustic engine drive (0..1) deterministically from synced vehicle state.
 * Works identically for local and remote vehicles because speed and throttle inputs both replicate.
 */
export function vehicleEngineDrive(car: Pick<WorldPerson, 'vx' | 'vy' | 'vz' | 'throttle' | 'rpm'>): number {
  if (car.rpm !== undefined && Number.isFinite(car.rpm)) return clamp01(car.rpm)
  const vx = Number.isFinite(car.vx) ? car.vx! : 0
  const vy = Number.isFinite(car.vy) ? car.vy! : 0
  const vz = Number.isFinite(car.vz) ? car.vz! : 0
  const speed = Math.hypot(vx, vy, vz)
  const throttle = clamp01(Math.abs(car.throttle ?? 0))
  const speedShare = clamp01(speed / 40)
  return clamp01(speedShare * 0.62 + throttle * 0.58)
}

/** True when a vehicle is actively revving or driving strongly enough to excite the cymatics sand. */
export function isVehicleExciting(car: Pick<WorldPerson, 'vx' | 'vy' | 'vz' | 'throttle' | 'rpm'>): boolean {
  const throttle = clamp01(Math.abs(car.throttle ?? 0))
  if (throttle > 0.06) return true
  if (car.rpm !== undefined && Number.isFinite(car.rpm) && car.rpm > 0.14) return true
  const vx = Number.isFinite(car.vx) ? car.vx! : 0
  const vz = Number.isFinite(car.vz) ? car.vz! : 0
  return Math.hypot(vx, vz) > 1.25
}

/**
 * Map synced vehicle RPM/drive into a quantized resonant frequency (Hz).
 * Quantizing to 1/3-semitone bins prevents float jitter across clients while letting revving
 * sweep smoothly through ~18 distinct Chladni resonant modes.
 */
export function vehicleAcousticHz(car: Pick<WorldPerson, 'vehicle' | 'vx' | 'vy' | 'vz' | 'throttle' | 'rpm'>): number {
  const drive = vehicleEngineDrive(car)
  const raw = vehicleBaseHz(car.vehicle) * Math.pow(2, drive * 2.1)
  const clamped = Math.min(760, Math.max(90, raw))
  const step = Math.round(Math.log2(clamped / 110) * 36) / 36
  return Math.round(110 * Math.pow(2, step) * 10) / 10
}

/**
 * Map resonant frequency (Hz) to shader spectrum tint 0..1:
 * 0.0 = cool deep-bass electric cyan, 0.5 = iridescent aqua-gold, 1.0 = radiant high-RPM amber-gold.
 */
export function frequencyTint(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 0) return 0.32
  const oct = Math.log2(Math.min(760, Math.max(95, hz)) / 95) / Math.log2(760 / 95)
  return clamp01(oct)
}

export interface SiteListening {
  active: boolean
  source: 'idle' | 'engine' | 'horn'
  /** Primary resonant frequency driving the array (Hz), 0 when idle. */
  hz: number
  /** Frequency spectrum tint 0..1 for shader coloration. */
  tint: number
  /** Live acoustic excitation strength 0..1 for glow & emitter pulse. */
  energy: number
  /** Shared room-clock timestamp for deterministic note transition timing. */
  at: number
  /** Populate `out` with the resonant notes for plate `index` (0..3). */
  notesFor(index: number, out: PlateNote[]): void
}

const IDLE_LISTENING: SiteListening = Object.freeze({
  active: false,
  source: 'idle',
  hz: 0,
  tint: 0.32,
  energy: 0,
  at: 0,
  notesFor(_index: number, out: PlateNote[]) { out.length = 0 },
})

/**
 * Resolve the live acoustic driver for one cymatics site at room time `now`.
 * Priority: (1) active local/remote horn pulse, (2) nearest revving/driving vehicle
 * (preferring human players, tie-broken deterministically by smallest id), (3) idle.
 */
export function listenAtSite(
  site: { x: number; y: number; z: number },
  worldSize: number,
  now: number,
  vehicles: readonly WorldPerson[],
): SiteListening {
  if (!Number.isFinite(now)) return IDLE_LISTENING

  // 1. Active horn pulse takes highest priority (synced across every client via room horn relay).
  let latestHorn: HornPulse | undefined
  for (let i = hornPulses.length - 1; i >= 0; i--) {
    const p = hornPulses[i]
    const age = now - p.start
    if (age < -0.5 || age >= HORN_PULSE_SECONDS) continue
    if (Math.abs(p.y - site.y) > LISTEN_HEIGHT_SPAN) continue
    if (wrapDistance(site.x, site.z, p.x, p.z, worldSize) > LISTEN_HORN_RADIUS) continue
    if (!latestHorn || p.start > latestHorn.start) latestHorn = p
  }
  if (latestHorn) {
    const age = Math.max(0, now - latestHorn.start)
    const decay = clamp01(1 - Math.max(0, age - 1.4) / (HORN_PULSE_SECONDS - 1.4))
    const hz = latestHorn.hz
    const chord = [hz * 0.5, hz, hz * 1.5]
    return {
      active: true,
      source: 'horn',
      hz,
      tint: clamp01(0.55 + frequencyTint(hz) * 0.45),
      energy: 0.45 + 0.55 * decay,
      at: latestHorn.start,
      notesFor(index: number, out: PlateNote[]) {
        out.length = 0
        if (index === SITE_PLATES - 1) {
          for (const f of chord) out.push({ hz: f, gain: 1 })
        } else {
          out.push({ hz: chord[index % chord.length], gain: 1 })
        }
      },
    }
  }

  // 2. Nearest revving/driving vehicle within acoustic listening range.
  let bestCar: WorldPerson | undefined
  let bestHuman = false
  let bestDist = LISTEN_ENGINE_RADIUS
  for (const car of vehicles) {
    if (!isVehicleExciting(car)) continue
    if (Math.abs(car.y - site.y) > LISTEN_HEIGHT_SPAN) continue
    const dist = wrapDistance(site.x, site.z, car.x, car.z, worldSize)
    if (dist > LISTEN_ENGINE_RADIUS) continue
    const human = !isBotId(car.id)
    if (bestCar && bestHuman && !human) continue
    const better = !bestCar
      || (human && !bestHuman)
      || dist < bestDist - 0.25
      || (Math.abs(dist - bestDist) <= 0.25 && car.id < bestCar.id)
    if (better) {
      bestCar = car
      bestHuman = human
      bestDist = dist
    }
  }
  if (!bestCar) return IDLE_LISTENING

  const drive = vehicleEngineDrive(bestCar)
  const hz = vehicleAcousticHz(bestCar)
  const proximity = clamp01(1 - (bestDist / LISTEN_ENGINE_RADIUS) * 0.45)
  const energy = clamp01((0.35 + drive * 0.65) * proximity)
  // Step clock at 4 Hz so continuous revving settles smoothly without spamming settleGrains every frame.
  const bucketAt = Math.floor(now * 4) * 0.25
  const harmonics = [hz, hz * 1.25, hz * 1.5]
  return {
    active: true,
    source: 'engine',
    hz,
    tint: frequencyTint(hz),
    energy,
    at: bucketAt,
    notesFor(index: number, out: PlateNote[]) {
      out.length = 0
      if (index === SITE_PLATES - 1) {
        for (const f of harmonics) out.push({ hz: f, gain: 1 })
      } else {
        out.push({ hz: harmonics[index % harmonics.length], gain: 1 })
      }
    },
  }
}
