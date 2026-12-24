/**
 * The sea level as drawn and simulated: `world.lavaAltitude`, eased.
 *
 * The setting itself is shared by the room and jumps when someone moves the slider. Every
 * client then glides its own sea to the new level over GLIDE_SECONDS, so the coast floods
 * or drains in front of you instead of snapping. Nothing extra is sent: each player's sea
 * follows the shared value a moment after it arrives.
 *
 * The glide is a cubic from the current level and speed to the target at rest, so it is
 * continuous in level and speed. A new target while it is still moving (the slider is being
 * dragged) starts a new cubic from wherever the sea is, so it never jumps.
 *
 * Cheap parts follow the glide every frame (the sea meshes, shoreline shading, buoyancy,
 * liquid queries, fog and wind). Heavier parts that bake the level in (the river mouths
 * and the water's bed texture, the bots' wet cells) rebuild once, when it settles: listen
 * with `onSeaSettled`. A terrain regeneration (a new planet or seed) snaps it with
 * `snapSeaLevel`, because the ground under it is new.
 *
 * No renderer imports, so physics and tests can use it.
 */
import { params, worldLavaAltitude } from '../../shared/params'

/** How long the sea takes to reach a new level, in seconds. */
export const GLIDE_SECONDS = 1.5
const INV_GLIDE_SECONDS = 1 / GLIDE_SECONDS

let clock: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000

let from: number = worldLavaAltitude.value
let fromSpeed = 0
let m0 = 0
let target: number = worldLavaAltitude.value
let start = 0
let moving = false
let settleTimer: ReturnType<typeof setTimeout> | undefined
const settled = new Set<() => void>()

let cachedT = NaN
let cachedLevel = target
let cachedSpeed = 0

/** Evaluate and cache level and speed at time t for repeated same-tick queries during a glide. */
function sample(t: number): void {
  if (!Number.isFinite(t)) { cachedLevel = target; cachedSpeed = 0; return }
  if (t === cachedT) return
  cachedT = t
  const s = (t - start) * INV_GLIDE_SECONDS
  if (!moving || !Number.isFinite(s) || s >= 1) { cachedLevel = target; cachedSpeed = 0; return }
  const u = s > 0 ? s : 0
  // Cubic Hermite: from `from` with speed `fromSpeed`, to `target` at rest.
  const u2 = u * u, u3 = u2 * u
  const twoU3Minus3U2 = 2 * u3 - 3 * u2
  cachedLevel = (twoU3Minus3U2 + 1) * from + (u3 - 2 * u2 + u) * m0 - twoU3Minus3U2 * target
  const sixU2Minus6U = 6 * (u2 - u)
  cachedSpeed = (sixU2Minus6U * (from - target) + (3 * u2 - 4 * u + 1) * m0) * INV_GLIDE_SECONDS
}

/** The sea level to draw and simulate now, in metres. Equal to the setting once settled. */
export function seaLevel(): number {
  if (!moving) return target
  sample(clock())
  return cachedLevel
}

/** How fast the sea level is rising now, metres per second (negative while it falls). */
export function seaLevelSpeed(): number {
  if (!moving) return 0
  sample(clock())
  return cachedSpeed
}

/** True once the sea has reached the setting. */
export function seaSettled(): boolean {
  if (moving) {
    const now = clock()
    if (!Number.isFinite(now) || !Number.isFinite(start) || now - start >= GLIDE_SECONDS) finish()
  }
  return !moving
}

/** Called once each time the sea comes to rest at a new level. Returns an unsubscribe. */
export function onSeaSettled(listener: () => void): () => void {
  settled.add(listener)
  return () => settled.delete(listener)
}

/** Jump straight to the setting: the terrain under the sea has been replaced. */
export function snapSeaLevel(): void {
  const wasMoving = moving
  const next = Number(worldLavaAltitude.value)
  target = Number.isFinite(next) ? next : 0
  from = target; fromSpeed = 0; m0 = 0; moving = false; cachedT = NaN
  clearTimeout(settleTimer)
  if (wasMoving) for (const l of settled) l()
}

function finish(): void {
  if (!moving) return
  moving = false
  from = target; fromSpeed = 0; m0 = 0; cachedT = NaN
  clearTimeout(settleTimer)
  for (const l of settled) l()
}

/**
 * Check for the end of the glide after `ms` of wall time, and again every 100 ms until it has
 * ended on the glide's clock. Under a capture's clock (core/clock.ts), which runs slower than
 * the wall, the glide is still going and is looked at again.
 */
function armSettle(ms: number): void {
  settleTimer = setTimeout(() => { if (!seaSettled()) armSettle(100) }, ms)
}

/** Start gliding from wherever the sea is now to a new level. */
function retarget(level: number): void {
  if (!Number.isFinite(level)) return
  const rawT = clock()
  if (!Number.isFinite(rawT)) {
    const wasMoving = moving
    target = level; from = level; fromSpeed = 0; m0 = 0; moving = false; cachedT = NaN
    clearTimeout(settleTimer)
    if (wasMoving) for (const l of settled) l()
    return
  }
  sample(rawT)
  from = cachedLevel; fromSpeed = cachedSpeed; m0 = fromSpeed * GLIDE_SECONDS
  target = level; start = rawT; cachedT = NaN
  moving = from !== target || fromSpeed !== 0
  clearTimeout(settleTimer)
  if (moving) armSettle(GLIDE_SECONDS * 1000 + 20)
}

params.onChange((id, value) => { if (id === worldLavaAltitude.def.id) retarget(Number(value)) })

/** Tests only: drive the glide from a fake clock in seconds. Pass nothing to restore. */
export function setSeaClock(next?: () => number): void {
  cachedT = NaN
  clock = next ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000)
}
