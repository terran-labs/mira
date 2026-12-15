/**
 * Whale sharks as things the grapple may hold (issue #717), for Bungee's `movers` hook.
 *
 * Adults: the hook ties to the animal, which carries on with its own course; the cord pulls only
 * the player. Young: the hook passes through as if they were water, and nothing reacts. Bots do
 * not grapple sharks: their hook passes through every one (`botWhaleSharkMovers`), so a bot's
 * cord can never be left tied to a point where a shark used to be.
 */
import type { BungeeMovers } from '../../../weapons/bungee/Bungee'
import { grappleMayHook, isWhaleSharkCollider } from './bodies'
import type { WhaleSharks } from './WhaleSharks'

let active: WhaleSharks | null = null

/** The system drawing this world's sharks, or null. */
export function setActiveWhaleSharks(system: WhaleSharks | null): void {
  active = system
}

const playerMovers: BungeeMovers = {
  refuses: handle => !grappleMayHook(handle),
  catch: (handle, at) => active?.catchAt(handle, at) ?? null,
  anchor: (key, local, pos, vel) => active?.anchorAt(key, local, pos, vel) ?? false,
  held: (key, on) => active?.setHooked(Math.floor(key / 64), key % 64, on),
}

/** For a player's Bungee: adults hook, young refuse. */
export function whaleSharkMovers(): BungeeMovers {
  return playerMovers
}

/** For a bot's Bungee: every shark is passed through. */
export const botWhaleSharkMovers: BungeeMovers = {
  refuses: handle => isWhaleSharkCollider(handle),
  catch: () => null,
  anchor: () => false,
}
