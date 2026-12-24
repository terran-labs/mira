/**
 * Zero-IPC gamepad reader: on Android Chrome and WebView, calling `navigator.getGamepads()`
 * every animation frame triggers a synchronous IPC poll (~40 to 50 ms/s) even when no
 * controller is attached. Track `gamepadconnected` / `gamepaddisconnected` events and skip
 * polling while idle, while preserving immediate wake on connect and synthetic test stubs.
 */
const EMPTY: readonly (Gamepad | null)[] = Object.freeze([])
const NATIVE_GET = typeof navigator !== 'undefined' ? navigator.getGamepads : undefined
const IDLE_REPROBE_MS = 2000

let initialized = false
let connected = false
let lastProbe = -Infinity

function probeNow(): readonly (Gamepad | null)[] {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return EMPTY
  try {
    const pads = navigator.getGamepads()
    connected = false
    for (let i = 0; i < pads.length; i++) {
      if (pads[i]?.connected) { connected = true; break }
    }
    return pads
  } catch {
    connected = false
    return EMPTY
  }
}

function init(): void {
  if (initialized) return
  initialized = true
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('gamepadconnected', () => { connected = true })
    window.addEventListener('gamepaddisconnected', () => { probeNow() })
  }
  probeNow()
  lastProbe = typeof performance !== 'undefined' ? performance.now() : 0
}

/** Return the active gamepad list, skipping native IPC while no controller is connected. */
export function readGamepads(): readonly (Gamepad | null)[] {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return EMPTY
  // Honour synthetic test stubs that replace navigator.getGamepads without firing events.
  if (navigator.getGamepads !== NATIVE_GET) {
    try {
      return navigator.getGamepads() ?? EMPTY
    } catch {
      return EMPTY
    }
  }
  if (!initialized) init()
  if (connected) return probeNow()
  const now = typeof performance !== 'undefined' ? performance.now() : 0
  if (now - lastProbe >= IDLE_REPROBE_MS) {
    lastProbe = now
    return probeNow()
  }
  return EMPTY
}
