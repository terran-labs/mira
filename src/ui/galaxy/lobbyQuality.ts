/**
 * Lobby rendering quality policy: derives the galaxy's render scale cap, crisp wordmark pass
 * eligibility, quality ladder floor, idle frame cadence, and still-hold rule from the game's
 * graphics level, device class, and host thermal status.
 *
 * Pure module with no imports from `src/core`, so `src/ui/galaxy/Galaxy.ts` stays decoupled;
 * `Shell` reads `graphicsLevel`, `deviceClassSync`, `thermalGuard`, and `onThermal`, and passes
 * a closure returning this policy into `Galaxy`.
 */
import { defineParam } from '../../../shared/params'
import { RELIEF_OFF, type ReliefTier } from './planetRelief'

const G = { group: 'Graphics' as const, scope: 'client' as const }

/** Highest lobby galaxy render scale on desktop (High and above). */
export const lobbyRenderScaleMax = defineParam({
  ...G, id: 'lobby.renderScaleMax', label: 'Lobby galaxy max render scale (desktop)',
  default: 1.75, min: 0.5, max: 2, step: 0.05,
})
/** Highest lobby galaxy render scale on phones and tablets (High). */
export const lobbyPhoneScaleMax = defineParam({
  ...G, id: 'lobby.phoneScaleMax', label: 'Lobby galaxy max render scale (phone/tablet)',
  default: 1.5, min: 0.5, max: 2, step: 0.05,
})
/** Render scale cap when host thermal status reaches 2 (moderate). */
export const lobbyThermal2Scale = defineParam({
  ...G, id: 'lobby.thermal2Scale', label: 'Lobby render scale cap at thermal status 2',
  default: 1.25, min: 0.5, max: 2, step: 0.05,
})
/** Render scale cap when host thermal status reaches 3 (severe) or higher. */
export const lobbyThermal3Scale = defineParam({
  ...G, id: 'lobby.thermal3Scale', label: 'Lobby render scale cap at thermal status 3+',
  default: 1.0, min: 0.5, max: 1.5, step: 0.05,
})
/** Highest device pixel ratio used by the crisp wordmark pass. */
export const lobbyCrispMaxDpr = defineParam({
  ...G, id: 'lobby.crispMaxDpr', label: 'Lobby crisp wordmark max pixel ratio',
  default: 2.5, min: 1, max: 3, step: 0.1,
})
/** Idle galaxy draw rate (frames per second) when no input, flight, or opening is active. */
export const lobbyIdleFps = defineParam({
  ...G, id: 'lobby.idleFps', label: 'Lobby galaxy idle frame rate (fps)',
  default: 60, min: 10, max: 120, step: 5,
})

/** Real skylines and cloud tufts on the largest worlds at higher levels (#747, planetRelief.ts): 0 off, 1 on. */
export const lobbyRelief = defineParam({
  ...G, id: 'lobby.relief', label: 'Lobby planet skylines and cloud tufts (0 off, 1 on)',
  default: 1, min: 0, max: 1, step: 1,
})
/**
 * The real terrain span against the world's display radius (planetMap.ts worldRadiusM, size / pi: a nominal
 * scale, not a physical radius), times this, as a share of the drawn radius, capped at 4%. At 0.05 a 400 m span
 * on a 2048 m tile (radius about 652 m) displaces about 3%.
 */
export const lobbyReliefExaggeration = defineParam({
  ...G, id: 'lobby.reliefExaggeration', label: 'Lobby planet relief exaggeration',
  default: 0.05, min: 0, max: 0.5, step: 0.005,
})

/** Registry IDs whose changes should trigger a lobby quality refresh. */
export const LOBBY_QUALITY_PARAM_IDS: readonly string[] = [
  lobbyRenderScaleMax.def.id,
  lobbyPhoneScaleMax.def.id,
  lobbyThermal2Scale.def.id,
  lobbyThermal3Scale.def.id,
  lobbyCrispMaxDpr.def.id,
  lobbyIdleFps.def.id,
  lobbyRelief.def.id,
  lobbyReliefExaggeration.def.id,
]

export interface LobbyQualityPolicy {
  /** Maximum effective DPR for the main galaxy canvas before ladder scaling. */
  readonly ratioCap: number
  /** Whether the dedicated crisp wordmark pass may run. */
  readonly crispAllowed: boolean
  /** Maximum DPR for the crisp wordmark canvas when enabled. */
  readonly crispMaxDpr: number
  /** Minimum rung for the lobby quality ladder (0 full .. 5 most reduced). */
  readonly ladderFloor: number
  /** Milliseconds between idle galaxy draws (when nothing is handled or animating). */
  readonly idleMs: number
  /** Whether the galaxy should hold completely still when settled. */
  readonly still: boolean
  /** Planet skylines and cloud tufts (planetRelief.ts): how many worlds, how many steps, whether clouds. */
  readonly relief: ReliefTier
}

/**
 * The relief tier: High (3) and above on every device, two worlds and more steps on desktops at Very High (4)
 * and above. Thermal status 2 keeps one world without clouds; 3 and above, or a still hold, turn it off.
 */
export function lobbyReliefTier(level: number, phone: boolean, thermal: number | null, thermalGuardOn: boolean): ReliefTier {
  if (lobbyRelief.value < 0.5 || level < 3) return RELIEF_OFF
  const hot = thermalGuardOn && thermal !== null && Number.isFinite(thermal) ? thermal : 0
  if (hot >= 3) return RELIEF_OFF
  let tier: ReliefTier = phone
    ? { worlds: 1, steps: level >= 4 ? 10 : 8, refine: 3, clouds: true }
    : level >= 4 ? { worlds: 2, steps: 12, refine: 4, clouds: true } : { worlds: 1, steps: 10, refine: 3, clouds: true }
  if (hot >= 2) tier = { worlds: 1, steps: Math.max(6, tier.steps - 2), refine: 2, clouds: false }
  return tier
}

/**
 * Compute the lobby's quality policy from the graphics level (0 Minimal .. 5 Ultra),
 * Android host thermal status (0 .. 6, or null in browsers), whether the device is a phone
 * or tablet, and whether `gfx.thermalGuard` is enabled.
 */
const LOW_LEVEL_CAPS = [1.0, 1.15, 1.35] as const

export function lobbyQualityPolicy(
  level: number,
  thermal: number | null,
  phone: boolean,
  thermalGuardOn: boolean,
): LobbyQualityPolicy {
  const clampedLevel = level <= 0 ? 0 : level >= 5 ? 5 : Math.round(level)
  const rawIdle = lobbyIdleFps.value
  let idleFps = rawIdle <= 10 ? 10 : rawIdle >= 120 ? 120 : rawIdle
  let ratioCap: number = clampedLevel < 3
    ? LOW_LEVEL_CAPS[clampedLevel]
    : clampedLevel === 3 && phone ? lobbyPhoneScaleMax.value : lobbyRenderScaleMax.value
  let crispAllowed = true
  // Keep ladderFloor at 0 so ratioCap is never double-penalized into sub-CSS blur; the dynamic
  // QualityLadder steps down on its own only if real frame times actually exceed budget.
  const ladderFloor = 0
  let still = false

  const rawCrisp = lobbyCrispMaxDpr.value
  const crispMaxDpr = phone && rawCrisp > 2.5 ? 2.5 : rawCrisp

  if (thermalGuardOn && thermal !== null && Number.isFinite(thermal)) {
    if (thermal >= 4) {
      const cap = lobbyThermal3Scale.value < 0.9 ? lobbyThermal3Scale.value : 0.9
      if (cap < ratioCap) ratioCap = cap
      crispAllowed = false
      if (idleFps > 30) idleFps = 30
      still = true
    } else if (thermal >= 3) {
      if (lobbyThermal3Scale.value < ratioCap) ratioCap = lobbyThermal3Scale.value
      if (idleFps > 30) idleFps = 30
    } else if (thermal >= 2) {
      if (lobbyThermal2Scale.value < ratioCap) ratioCap = lobbyThermal2Scale.value
    }
  }

  return {
    ratioCap: ratioCap > 0.75 ? ratioCap : 0.75,
    crispAllowed,
    crispMaxDpr: crispMaxDpr > 1 ? crispMaxDpr : 1,
    ladderFloor,
    idleMs: Math.round(1000 / (idleFps > 1 ? idleFps : 1)),
    still,
    relief: still ? RELIEF_OFF : lobbyReliefTier(clampedLevel, phone, thermal, thermalGuardOn),
  }
}
