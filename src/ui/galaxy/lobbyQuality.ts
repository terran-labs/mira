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

const G = { group: 'Graphics' as const, scope: 'client' as const }

/** Highest lobby galaxy render scale on desktop (High and above). */
export const lobbyRenderScaleMax = defineParam({
  ...G, id: 'lobby.renderScaleMax', label: 'Lobby galaxy max render scale (desktop)',
  default: 1.5, min: 0.5, max: 2, step: 0.05,
})
/** Highest lobby galaxy render scale on phones and tablets (High). */
export const lobbyPhoneScaleMax = defineParam({
  ...G, id: 'lobby.phoneScaleMax', label: 'Lobby galaxy max render scale (phone/tablet)',
  default: 1.25, min: 0.5, max: 2, step: 0.05,
})
/** Render scale cap when host thermal status reaches 2 (moderate). */
export const lobbyThermal2Scale = defineParam({
  ...G, id: 'lobby.thermal2Scale', label: 'Lobby render scale cap at thermal status 2',
  default: 1.0, min: 0.5, max: 1.5, step: 0.05,
})
/** Render scale cap when host thermal status reaches 3 (severe) or higher. */
export const lobbyThermal3Scale = defineParam({
  ...G, id: 'lobby.thermal3Scale', label: 'Lobby render scale cap at thermal status 3+',
  default: 0.75, min: 0.5, max: 1.5, step: 0.05,
})
/** Highest device pixel ratio used by the crisp wordmark pass. */
export const lobbyCrispMaxDpr = defineParam({
  ...G, id: 'lobby.crispMaxDpr', label: 'Lobby crisp wordmark max pixel ratio',
  default: 2.5, min: 1, max: 3, step: 0.1,
})
/** Idle galaxy draw rate (frames per second) when no input, flight, or opening is active. */
export const lobbyIdleFps = defineParam({
  ...G, id: 'lobby.idleFps', label: 'Lobby galaxy idle frame rate (fps)',
  default: 20, min: 10, max: 60, step: 1,
})

/** Registry IDs whose changes should trigger a lobby quality refresh. */
export const LOBBY_QUALITY_PARAM_IDS: readonly string[] = [
  lobbyRenderScaleMax.def.id,
  lobbyPhoneScaleMax.def.id,
  lobbyThermal2Scale.def.id,
  lobbyThermal3Scale.def.id,
  lobbyCrispMaxDpr.def.id,
  lobbyIdleFps.def.id,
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
}

/**
 * Compute the lobby's quality policy from the graphics level (0 Minimal .. 5 Cinematic),
 * Android host thermal status (0 .. 6, or null in browsers), whether the device is a phone
 * or tablet, and whether `gfx.thermalGuard` is enabled.
 */
export function lobbyQualityPolicy(
  level: number,
  thermal: number | null,
  phone: boolean,
  thermalGuardOn: boolean,
): LobbyQualityPolicy {
  const clampedLevel = Math.max(0, Math.min(5, Math.round(level)))
  const baseIdleFps = Math.max(10, Math.min(60, lobbyIdleFps.value))
  let ratioCap: number
  let crispAllowed: boolean
  let ladderFloor: number
  let idleFps = baseIdleFps
  let still = false

  switch (clampedLevel) {
    case 0: // Minimal
      ratioCap = 0.75
      crispAllowed = false
      ladderFloor = 3
      idleFps = Math.min(baseIdleFps, 15)
      still = true
      break
    case 1: // Low
      ratioCap = 0.85
      crispAllowed = false
      ladderFloor = 2
      idleFps = Math.min(baseIdleFps, 15)
      break
    case 2: // Medium
      ratioCap = 1.0
      crispAllowed = false
      ladderFloor = 1
      break
    case 3: // High
      ratioCap = phone ? lobbyPhoneScaleMax.value : lobbyRenderScaleMax.value
      crispAllowed = true
      ladderFloor = 0
      break
    default: // Ultra (4) / Cinematic (5)
      ratioCap = lobbyRenderScaleMax.value
      crispAllowed = true
      ladderFloor = 0
      break
  }

  let crispMaxDpr = phone ? Math.min(lobbyCrispMaxDpr.value, 2.0) : lobbyCrispMaxDpr.value

  if (thermalGuardOn && thermal !== null && Number.isFinite(thermal)) {
    if (thermal >= 3) {
      ratioCap = Math.min(ratioCap, lobbyThermal3Scale.value)
      crispAllowed = false
      ladderFloor = Math.max(ladderFloor, 3)
      idleFps = Math.min(idleFps, 15)
      still = true
    } else if (thermal >= 2) {
      ratioCap = Math.min(ratioCap, lobbyThermal2Scale.value)
      crispAllowed = false
      ladderFloor = Math.max(ladderFloor, 2)
      idleFps = Math.min(idleFps, 15)
    }
  }

  return {
    ratioCap: Math.max(0.5, ratioCap),
    crispAllowed,
    crispMaxDpr: Math.max(1, crispMaxDpr),
    ladderFloor,
    idleMs: Math.round(1000 / Math.max(1, idleFps)),
    still,
  }
}
