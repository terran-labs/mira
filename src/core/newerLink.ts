/**
 * A world link written by a newer Mira than this one (#1036). Its version marker is higher than
 * any this build knows, so it names settings or values this build would drop or lower, and the
 * ground it opened would not be the ground the sender saw. The link is not opened; the update
 * notice says why and offers the reload (ui/updates/UpdateNotice.ts).
 *
 * The link is read at start, before the notice exists, so the fact is kept here as well as
 * announced.
 */
export const NEWER_LINK_EVENT = 'mira:newer-link'

let seen = false

/** Record that a link from a newer version was turned away, and tell whoever is listening. */
export function noteNewerLink(): void {
  seen = true
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(NEWER_LINK_EVENT))
}

/** True once this page has turned such a link away. */
export function newerLinkSeen(): boolean {
  return seen
}

/** Tests start clean. */
export function forgetNewerLink(): void {
  seen = false
}
