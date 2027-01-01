/**
 * Whale sharks as things the grapple may hold (issue #717), for Bungee's `movers` hook.
 *
 * Adults: the hook ties to the animal, which carries on with its own course; the cord pulls only
 * the player. Young: the hook passes through as if they were water, and nothing reacts. Ordinary bot
 * shots pass through all sharks. A creature encounter can aim for one adult's tail.
 */
import type { BungeeMovers } from '../../../gear/bungee/Bungee'
import { grappleMayHook, isWhaleSharkCollider, whaleSharkOf } from './bodies'
import { activeWhaleSharks as active } from './active'

const playerMovers: BungeeMovers = {
  refuses: handle => !grappleMayHook(handle) || (active ? !active.mayPlayerHook(handle) : false),
  catch: (handle, at) => (active && active.mayPlayerHook(handle) ? active.catchAt(handle, at) : null),
  anchor: (key, local, pos, vel) => active?.anchorAt(key, local, pos, vel) ?? false,
  breaching: key => !!active?.interaction.breaching && active.interaction.owns(Math.floor(key / 64), key % 64),
  held: (key, on) => active?.setHooked(Math.floor(key / 64), key % 64, on),
}

/** For a player's Bungee: adults hook once they greet and invite (#1150); young and uninvited adults refuse cleanly. */
export function whaleSharkMovers(): BungeeMovers {
  return playerMovers
}

/** Ordinary shots pass through sharks. An encounter shot can hold its chosen adult's tail. */
export function botWhaleSharkMovers(required: () => number | undefined): BungeeMovers {
  return {
    ...playerMovers,
    refuses: handle => {
      if (!isWhaleSharkCollider(handle)) return false
      const shark = whaleSharkOf(handle)
      return !shark?.adult || shark.family * 64 + shark.member !== required()
    },
    catch: (handle, at) => {
      const shark = whaleSharkOf(handle)
      const hit = shark?.adult ? active?.catchAt(handle, at) ?? null : null
      return shark && hit && hit.key === required() && hit.local[0] <= -0.18 * shark.length ? hit : null
    },
  }
}
