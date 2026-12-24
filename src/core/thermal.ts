/**
 * The device's thermal state, when the host can tell us.
 *
 * The web has no thermal API. A native shell can read the platform's: the Android app in
 * tools/android-webview exposes `MiraNative.thermalStatus()` (Android's PowerManager scale,
 * 0 none, 1 light, 2 moderate, 3 severe, 4 critical, 5 emergency, 6 shutdown) and fires a
 * `mira:thermal` event on the window whenever it changes. In a plain browser nothing is known
 * and `thermalStatus()` is null; the quality governor then works from frame times alone.
 *
 * Why it matters: on a Galaxy Z Fold8 the clocks fall to a third of their peak at status 2,
 * within a minute of play. Frame times tell the governor about it only after the fact, and
 * every climb it then attempts heats the phone further. With the status in hand it can hold
 * the level while the phone is warm and step down before the clocks collapse (core/quality.ts,
 * QualityGovernor.noteThermal).
 */
interface NativeBridge {
  gameMode?: () => number
  thermalStatus?: () => number
  thermalHeadroom?: (seconds: number) => number
  setFrameRate?: (hz: number) => void
  setGameState?: (isLoading: boolean, mode: number) => void
}
const bridge = (): NativeBridge | undefined => (typeof window === 'undefined' ? undefined : (window as Window & { MiraNative?: NativeBridge }).MiraNative)

/** Android PowerManager.getThermalHeadroom enforces a 10 s OS cooldown and returns NaN if polled sooner. */
export const THERMAL_HEADROOM_CACHE_MS = 11_000
const headroomCache = new Map<number, { value: number; at: number; native: NativeBridge }>()
let lastFrameRateBridge: NativeBridge | null = null
let lastNativeFrameRate = -1
let lastGameStateBridge: NativeBridge | null = null
let lastNativeGameLoading: boolean | null = null
let lastNativeGameMode = -1

/** Clear cached thermal headroom readings (for unit tests). */
export function resetThermalHeadroomCache(): void { headroomCache.clear() }

/** True when the host exposes Android thermal headroom forecasting. */
export function hasThermalHeadroom(): boolean { return typeof bridge()?.thermalHeadroom === 'function' }

/** Ask the native Android shell (if present) to vote for a SurfaceFlinger refresh rate. */
export function setNativeFrameRate(hz: number): void {
  const native = bridge()
  if (!native?.setFrameRate) return
  const target = hz > 0 ? hz : 120
  if (native === lastFrameRateBridge && target === lastNativeFrameRate) return
  lastFrameRateBridge = native
  lastNativeFrameRate = target
  try { native.setFrameRate(target) } catch { /* Native refresh-rate hint is optional. */ }
}

export type NativeGameStateMode = 'none' | 'gameplay' | 'content'
const GAME_STATE_MODES: Record<NativeGameStateMode, number> = {
  none: 1,     // Android GameState.MODE_NONE
  gameplay: 3, // Android GameState.MODE_GAMEPLAY_UNINTERRUPTIBLE
  content: 4,  // Android GameState.MODE_CONTENT
}

/** Report loading and gameplay state to Android 13+ GameManager (safe no-op in plain browsers). */
export function setNativeGameState(isLoading: boolean, mode: NativeGameStateMode): void {
  const native = bridge()
  if (!native?.setGameState) return
  const code = GAME_STATE_MODES[mode]
  if (native === lastGameStateBridge && isLoading === lastNativeGameLoading && code === lastNativeGameMode) return
  lastGameStateBridge = native
  lastNativeGameLoading = isLoading
  lastNativeGameMode = code
  try { native.setGameState(isLoading, code) } catch { /* Native GameState hint is optional. */ }
}

export type AndroidGameMode = 'standard' | 'battery' | 'performance'

/** Unknown, custom, and browser modes use the standard governor policy. */
export function androidGameMode(): AndroidGameMode {
  try {
    const mode = bridge()?.gameMode?.()
    if (mode === 2) return 'performance'
    if (mode === 3) return 'battery'
  } catch { /* The native service is optional. */ }
  return 'standard'
}
/** The host's thermal status on Android's 0 to 6 scale, or null when no host reports one. */
export function thermalStatus(): number | null {
  const native = bridge()
  if (!native?.thermalStatus) return null
  try { const status = Number(native.thermalStatus()); return Number.isFinite(status) ? status : null } catch { return null }
}
/**
 * Forecast headroom from the host: 1.0 is the point at which it starts throttling, less is
 * cooler, more is hotter. NaN where unknown (Android's own answer when it cannot forecast).
 * Caches finite readings per forecast horizon for 11 s so repeated UI/history polls do not
 * trip Android's 10 s PowerManager.getThermalHeadroom() rate limit. Never caches NaN.
 */
export function thermalHeadroom(forecastSeconds = 10, now = Date.now()): number {
  const native = bridge()
  if (!native?.thermalHeadroom) return NaN
  const secs = Number.isFinite(forecastSeconds) && forecastSeconds > 0 ? forecastSeconds : 10
  const key = Math.round(secs)
  const cached = headroomCache.get(key)
  if (cached && cached.native === native && now >= cached.at && now - cached.at < THERMAL_HEADROOM_CACHE_MS) {
    return cached.value
  }
  try {
    const value = Number(native.thermalHeadroom(secs))
    if (Number.isFinite(value)) {
      headroomCache.set(key, { value, at: now, native })
      return value
    }
    return NaN
  } catch { return NaN }
}
/** Android's names for the scale, by status. */
export const THERMAL_NAMES = ['none', 'light', 'moderate', 'severe', 'critical', 'emergency', 'shutdown'] as const
const THERMAL_MAX_INDEX = THERMAL_NAMES.length - 1
const NOOP = (): void => {}
/**
 * One line for the Performance panel and the diagnostics report: the status by name and
 * number, the forecast headroom where the host gives one. "Not reported" in a plain browser.
 */
export function thermalText(status = thermalStatus(), headroom = status === null ? NaN : thermalHeadroom()): string {
  if (status === null) return 'Not reported by this browser'
  const rounded = Math.round(status)
  const index = rounded <= 0 ? 0 : rounded >= THERMAL_MAX_INDEX ? THERMAL_MAX_INDEX : rounded
  const name = THERMAL_NAMES[index]
  return Number.isFinite(headroom) ? `${name} (${status}), headroom ${headroom.toFixed(2)}` : `${name} (${status})`
}
/** Listen for status changes. Fires once with the current status if one is known. Returns the unsubscribe. */
export function onThermal(listener: (status: number) => void): () => void {
  if (typeof window === 'undefined') return NOOP
  const handler = (event: Event) => {
    const status = Number((event as CustomEvent<{ status?: number }>).detail?.status)
    if (Number.isFinite(status)) listener(status)
  }
  window.addEventListener('mira:thermal', handler)
  const now = thermalStatus()
  if (now !== null) listener(now)
  return () => window.removeEventListener('mira:thermal', handler)
}
