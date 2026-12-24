/**
 * Search's keyboard shortcuts (#747, the owner chose both): Command K on a Mac or Ctrl K
 * elsewhere, and a plain slash, in the lobby and in a world. K is free in Mira (no driving, camera
 * or panel key uses it), and Ctrl or Command K is where other apps put their search. The slash is
 * matched by the character typed, not the key, so it works on layouts that need Shift for it, and
 * ? (Shift and the same key on US keyboards) still opens Help. Neither is ever taken from a text
 * field, the chat composer or an input method composing a character: there the keys keep their
 * meaning. The tooltip on Search names both (LobbySettings).
 */
// Chrome reports the platform as "macOS" (userAgentData), Safari and older browsers "MacIntel": either case.
const mac = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(
  (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || navigator.userAgent)

/** The modified shortcut as this device writes it. */
export const SEARCH_SHORTCUT_LABEL = mac ? '⌘K' : 'Ctrl+K'
/** Both shortcuts, for the tooltip. */
export const SEARCH_SHORTCUTS_TEXT = `${SEARCH_SHORTCUT_LABEL} or /`
/** Both, in aria-keyshortcuts form. */
export const SEARCH_ARIA_SHORTCUTS = `${mac ? 'Meta+K' : 'Control+K'} /`

type ShortcutEvent = Pick<KeyboardEvent, 'code' | 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing' | 'keyCode'>

/**
 * True for a search shortcut on this device: K with Command (Mac) or Ctrl (elsewhere) and nothing
 * else held, or a typed slash with no Ctrl, Command or Alt (AltGr is Ctrl and Alt on Windows, so a
 * character made with it is left alone). Never while an input method is composing.
 */
export function isSearchShortcut(event: ShortcutEvent, onMac = mac): boolean {
  if (event.repeat || event.isComposing || event.keyCode === 229) return false
  if (event.key === '/') return !event.ctrlKey && !event.metaKey && !event.altKey
  if (event.code !== 'KeyK' || event.altKey || event.shiftKey) return false
  return onMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

/** True when the key is aimed at a place that types: a field, a text area, a select or editable text. */
export function inEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
}
