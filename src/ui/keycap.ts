/**
 * Keyboard shortcuts drawn as keycaps: each key a tiny label inside a thin rounded outline
 * (keycap.css), wide keys the same cap made wider, never an icon. The owner, 25 November 2026:
 * "put keyboard shortcuts such as 1, 2, 3, space, etc., as tiny text inside of a rounded outer
 * rectangle to indicate they are keyboard shortcuts ... Do this throughout our interface."
 *
 * One element, <kbd class="keycap">, made only here. A shortcut is written as plain words
 * ("L or click", "W / S", "WASD or arrows", "1 to 5") and rendered by `shortcut()`: each key
 * becomes a cap and the joins between them, and the mouse and gamepad words, stay plain text
 * outside the caps. A cap's text is the key's own name, so a screen reader reads it once.
 */

import './keycap.css'

/** Keys with a name, as the interface writes them. Any other key is a single character. */
const NAMED = new Set(['Space', 'Shift', 'Esc', 'Enter', 'Tab', 'Ctrl', 'Alt', 'Backspace', 'Delete'])

/** One key as a cap. */
export function keycap(key: string): HTMLElement {
  const cap = document.createElement('kbd')
  cap.className = 'keycap'
  cap.textContent = key
  return cap
}

/** The same cap as markup, for pages built from strings (welcome.ts). */
export function keycapHtml(key: string): string {
  return `<kbd class="keycap">${escape(key)}</kbd>`
}

const LOWER_OR_SPACE_RE = /[a-z\s]/
const ESCAPE_RE = /[&<>"]/g
const ESCAPE_MAP: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const WASD_KEYS = ['W', 'A', 'S', 'D'] as const

/**
 * True when a word of a shortcut is a key (a cap): a named key, or one character that is not a
 * join ("/") or a lower-case letter. Joins ("or", "to"), mouse words ("click", "wheel") and
 * gamepad buttons stay text.
 */
export function isKey(word: string): boolean {
  return NAMED.has(word) || (word.length === 1 && word !== '/' && !LOWER_OR_SPACE_RE.test(word))
}

/** The parts of a shortcut: keys to draw as caps, and plain words between them. */
export function shortcutParts(text: string): Array<{ key?: string; text?: string }> {
  const out: Array<{ key?: string; text?: string }> = []
  const words = text.split(' ')
  const pushText = (s: string) => {
    const last = out[out.length - 1]
    if (last && last.text !== undefined) last.text += s
    else out.push({ text: s })
  }
  for (let i = 0; i < words.length; i++) {
    if (i > 0) pushText(' ')
    const word = words[i]
    // WASD is four keys, drawn as four caps side by side.
    if (word === 'WASD') {
      for (let j = 0; j < WASD_KEYS.length; j++) out.push({ key: WASD_KEYS[j] })
    } else if (isKey(word)) {
      out.push({ key: word })
    } else {
      pushText(word)
    }
  }
  return out
}

/** A shortcut as nodes: caps for its keys, plain text for the rest. */
export function shortcut(text: string): Node[] {
  const parts = shortcutParts(text)
  const nodes: Node[] = new Array(parts.length)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    nodes[i] = part.key !== undefined ? keycap(part.key) : document.createTextNode(part.text!)
  }
  return nodes
}

/** The same as markup. */
export function shortcutHtml(text: string): string {
  const parts = shortcutParts(text)
  let html = ''
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    html += part.key !== undefined ? keycapHtml(part.key) : escape(part.text!)
  }
  return html
}

function escape(s: string): string {
  return s.replace(ESCAPE_RE, (c) => ESCAPE_MAP[c]!)
}
