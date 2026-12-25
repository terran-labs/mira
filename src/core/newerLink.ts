/**
 * A world written by a newer Mira than this one (#1036): a shared link whose version marker is
 * higher than any this build knows, or a saved world stamped with one. It names settings or
 * values this build would drop or lower, so the ground it opened would not be the ground it was
 * made on. The world is not opened; the update notice says why and offers the reload
 * (ui/updates/UpdateNotice.ts).
 *
 * A link is read at start, before the notice exists, so the fact is kept here as well as
 * announced. The address is kept too: the lobby clears the bar's query, and a reload of the bare
 * address would lose the link the player came in on.
 */
export const NEWER_WORLD_EVENT = 'mira:newer-world'

let seen = false
let linkHref: string | null = null

/** Record that a world from a newer version was turned away, and tell whoever is listening. */
export function noteNewerWorld(): void {
  seen = true
  if (typeof window === 'undefined') return
  try {
    if (new URL(location.href).searchParams.has('world')) linkHref = location.href
  } catch { /* No address to keep. */ }
  window.dispatchEvent(new CustomEvent(NEWER_WORLD_EVENT))
}

/** True once this page has turned such a world away. */
export function newerWorldSeen(): boolean {
  return seen
}

/** The address the refused link arrived on, to reload into; null for a saved world. */
export function newerLinkHref(): string | null {
  return linkHref
}

/** The player has chosen another world, so Reload must no longer take them to the refused link. */
export function forgetNewerWorld(): void {
  seen = false
  linkHref = null
}
