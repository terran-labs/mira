/**
 * The creator key on this device (server/creator.ts). The owner opens a private link once,
 * https://<host>/#creator=<key>; this module is main.ts's first import, so on that load it runs
 * before any other module reads the address. It stores the key and takes it out of the address
 * bar at once with history.replaceState, so no invite, Copy link, share card, bug report or
 * screenshot of the bar can carry it. A fragment never reaches a server, a referrer or a
 * request log. The key goes only into hello and live role changes (src/net/index.ts), over the room's wss connection.
 *
 * Storage: localStorage `mira.creatorKey`, which nothing else reads. Never print or log it.
 *
 * The link is the secondary route; pasting the key in Settings (src/ui/creatorKeyRow.ts) is the
 * primary one. Measured 25 Nov 2026 with a throwaway key: Chrome keeps the #creator= address in
 * its History database, session files and favicons after replaceState (and syncs history), and a
 * landing page that location.replace()s does not prevent it. Follow-up, not built: a one-time
 * activation code in the link that the room exchanges for the key, so a recorded address is
 * useless after its first use. It needs server-side storage of issued codes.
 */
import { localStore } from './safeStorage'

export const CREATOR_KEY_STORAGE = 'mira.creatorKey'
const KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/

/**
 * Take `creator=<key>` out of an address's fragment. Returns the key, if well formed, and the
 * address without it (the rest of any fragment kept). Pure, for tests.
 */
export function takeCreatorKey(href: string): { key: string | null; href: string } | null {
  const hashAt = href.indexOf('#')
  if (hashAt < 0 || href.indexOf('creator=', hashAt + 1) < 0) return null
  const parts = href.slice(hashAt + 1).split('&')
  const keep: string[] = []
  let key: string | null = null
  let found = false
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.startsWith('creator=')) {
      found = true
      try {
        const value = decodeURIComponent(part.slice('creator='.length))
        if (KEY_PATTERN.test(value)) key = value
      } catch { /* malformed percent-encoding still strips the fragment parameter */ }
    } else if (part) keep.push(part)
  }
  if (!found) return null
  return { key, href: href.slice(0, hashAt) + (keep.length ? `#${keep.join('&')}` : '') }
}

/** Boot: store a key from the address and remove it from the bar. Safe without storage. */
export function adoptCreatorKeyFromAddress(loc: Pick<Location, 'href'> = location, hist: Pick<History, 'replaceState' | 'state'> = history): void {
  const taken = takeCreatorKey(loc.href)
  if (!taken) return
  // The address is cleaned first, whatever happens to the key.
  try { hist.replaceState(hist.state, '', taken.href) } catch { /* a sandboxed frame: nothing to clean */ }
  if (taken.key) storeCreatorKey(taken.key)
}

// The local server advertises this explicitly. Fragment links always require the full format.
let localPortal: boolean | undefined
export function setLocalPortal(enabled: boolean): void { localPortal = enabled }

/** The key this device holds, or null. */
export function creatorKey(): string | null {
  try {
    const v = localStore()?.getItem(CREATOR_KEY_STORAGE) ?? null
    return v?.trim() || null
  } catch {
    return null
  }
}

/** Fired on window when the key is stored or forgotten, so every Creator key row redraws. */
export const CREATOR_KEY_EVENT = 'mira:creator-key'
const changed = () => { try { globalThis.dispatchEvent?.(new Event(CREATOR_KEY_EVENT)) } catch { /* no window */ } }

/**
 * Only a local preview accepts a short pasted key. The server verifies every proof.
 * Keep the stored value readable across reloads, before the next room advertises its mode.
 */
export function storeCreatorKey(raw: string, devForm = false): boolean {
  const key = raw.trim()
  if (!key || (!(localPortal ?? devForm) && !KEY_PATTERN.test(key))) return false
  try { localStore()?.setItem(CREATOR_KEY_STORAGE, key) } catch { return false }
  if (creatorKey() !== key) return false
  changed()
  return true
}

/** Settings' "Sign out of creator on this device". The room and pickers update together. */
export function forgetCreatorKey(): void {
  try { localStore()?.removeItem(CREATOR_KEY_STORAGE) } catch { /* nothing stored */ }
  changed()
}

/** The hello's `creator` field: present only when this device holds a key; read at every hello. */
export function helloCreatorField(): { creator?: string } {
  const key = creatorKey()
  return key ? { creator: key } : {}
}

globalThis.addEventListener?.('storage', event => {
  if (event.key === CREATOR_KEY_STORAGE || event.key === null) changed()
})

if (typeof location !== 'undefined' && typeof history !== 'undefined') adoptCreatorKeyFromAddress()
