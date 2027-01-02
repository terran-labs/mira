import { createdPublicRoom, exactPublicBase, publicSlot } from './publicRooms'

const PUBLIC_RECIPE_RE = /^public-([a-z0-9]+)$/

/** The recipe of a public room's internal name, or null. */
export function publicRecipeOf(room: string | null | undefined): string | null {
  if (!room) return null
  const address = room.trim().toLowerCase()
  const m = PUBLIC_RECIPE_RE.exec(exactPublicBase(address) ?? address)
  return m ? m[1] : null
}

/**
 * The canonical public overflow slot of `room` (`1` for `public-<recipe>` or `#1`, `2..1024` for
 * `#2..#1024`), or null for player-created (`#1025~...`) and non-public rooms.
 */
export function publicRoomSlot(room: string | null | undefined): number | null {
  if (!room) return null
  const address = room.trim().toLowerCase()
  if (createdPublicRoom(address)) return null
  const base = exactPublicBase(address)
  if (base) return publicSlot(address.slice(base.length + 1))
  return PUBLIC_RECIPE_RE.test(address) ? 1 : null
}

/** A fresh seed for a newly picked planet. Not used for generation itself, so Math.random is fine. */
export function randomSeed(): number {
  return 1 + Math.floor(Math.random() * 999998)
}

/** A fresh name seed, for a newly rolled world. Not used for generation, so Math.random is fine. */
export function randomNameSeed(): number {
  return 1 + Math.floor(Math.random() * 999999998)
}

export function randomPublicPlanet() {
  return { seed: randomSeed(), nameSeed: randomNameSeed() }
}

/** Milliseconds in one UTC calendar day (POSIX time; JS Date has no leap seconds). */
export const UTC_DAY_MS = 86_400_000

/** UTC calendar day key (`YYYY-MM-DD`) for `nowMs`. */
export function utcDayKey(nowMs = Date.now()): string {
  const ms = Number.isFinite(nowMs) ? nowMs : Date.now()
  const d = new Date(ms)
  const y = String(d.getUTCFullYear()).padStart(4, '0')
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Epoch ms of the next 00:00:00.000 UTC boundary strictly after `nowMs`. */
export function nextUtcMidnightMs(nowMs = Date.now()): number {
  const ms = Number.isFinite(nowMs) ? nowMs : Date.now()
  return (Math.floor(ms / UTC_DAY_MS) + 1) * UTC_DAY_MS
}

/** Milliseconds remaining until the next 00:00:00.000 UTC rollover (always in `1..UTC_DAY_MS`). */
export function msUntilNextUtcDay(nowMs = Date.now()): number {
  const ms = Number.isFinite(nowMs) ? nowMs : Date.now()
  return nextUtcMidnightMs(ms) - ms
}
/** FNV-1a, 32 bits. Stable reference worlds for legacy links and offline tools. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}

/** FNV-1a with Murmur3 fmix32 finalizer so adjacent UTC dates and slots disperse cleanly. */
export function dailyHash(text: string): number {
  let h = hash(text)
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b) >>> 0
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35) >>> 0
  h ^= h >>> 16
  return h >>> 0
}

function dailySlotSuffix(slot: number): string {
  return Number.isInteger(slot) && slot > 1 ? `#${slot}` : ''
}

/** Today's deterministic public terrain seed for `recipe` (Midnight UTC rotation, 1 to 999998). */
export function dailySeed(recipe: string, nowMs = Date.now(), slot = 1): number {
  const id = recipe.trim().toLowerCase()
  return 1 + (dailyHash(`mira.public.daily.seed:${id}:${utcDayKey(nowMs)}${dailySlotSuffix(slot)}`) % 999998)
}

/** Today's deterministic public name seed for `recipe` (Midnight UTC rotation, 1 to 999999998). */
export function dailyNameSeed(recipe: string, nowMs = Date.now(), slot = 1): number {
  const id = recipe.trim().toLowerCase()
  return 1 + (dailyHash(`mira.public.daily.name:${id}:${utcDayKey(nowMs)}${dailySlotSuffix(slot)}`) % 999999998)
}

/** Today's deterministic public world pair for `recipe`, rotating at 00:00 UTC (#2063, #2065). */
export function dailyPublicPlanet(recipe: string, nowMs = Date.now(), slot = 1): { seed: number; nameSeed: number } {
  return { seed: dailySeed(recipe, nowMs, slot), nameSeed: dailyNameSeed(recipe, nowMs, slot) }
}

/** The public world's terrain seed for `recipe`: within randomSeed's range (1 to 999998). */
export const canonicalSeed = (recipe: string): number => 1 + (hash(`mira.public.seed:${recipe}`) % 999998)
/** The public world's name seed for `recipe`: within randomNameSeed's range (1 to 999999998). */
export const canonicalNameSeed = (recipe: string): number => 1 + (hash(`mira.public.name:${recipe}`) % 999999998)
