/**
 * What a crash report may say, applied by the client before sending (src/net/analytics.ts)
 * and again by the server regardless (server/analytics.ts). An error message can carry a
 * player's name, a chat line, a private room's name or an address; the Welcome page promises
 * none of that is kept. So a crash record is structured, not free text:
 *
 *  - errorName: a short identifier like TypeError, else "Error".
 *  - message: quoted, bracketed and parenthesised text removed; any word holding "@", "://",
 *    "?", "#", "/" or "\" removed; digit runs longer than 4 collapsed; then only words from
 *    ERROR_WORDS (the vocabulary of browser and engine error messages) and short numbers are
 *    kept, every other word becoming "_". Nothing a person typed can survive that, whatever
 *    the client sent. The client also replaces the player's own name and room with
 *    placeholders first. At most MESSAGE_MAX characters of [A-Za-z0-9 .,:_'-].
 *  - frames: only our own bundle's same-origin paths (/assets/<name>.js or /src/... with
 *    :line:col); anything else is dropped, not scrubbed. At most three.
 */

export const MESSAGE_MAX = 120

/** Words that appear in browser, WebGPU, WebAssembly and network error messages. */
export const ERROR_WORDS: ReadonlySet<string> = new Set((
  'a an the of to in on at for from with by as is are was were be been has have had not no and or but if ' +
  'cannot can could can\'t couldn\'t doesn\'t isn\'t wasn\'t does do did will would should must may ' +
  'read write reading writing set setting get getting call calling properties property value values ' +
  'undefined null nan infinity object function functions type types range reference syntax internal eval uri error errors exception ' +
  'failed failure fail to execute executing load loading loaded fetch fetching import importing imported module modules script ' +
  'dynamically resolve resolved specifier network request response timeout timed out abort aborted operation operations ' +
  'device devices lost destroyed adapter gpu webgpu webgl webgl2 context contexts buffer buffers texture textures shader shaders ' +
  'pipeline pipelines compile compiled compilation create creating created validation invalid valid limit limits exceeded exceeds ' +
  'memory allocation allocate allocated out maximum minimum call stack size length array arrays index bounds offset ' +
  'unexpected token end input json parse parsing expected found missing required unknown unsupported supported ' +
  'wasm webassembly instance instantiate instantiation link linking runtime unreachable executed integer overflow divide division zero ' +
  'table element signature mismatch indirect uninitialized initialization before after access lexical declaration declared defined ' +
  'variable constant assignment iterable spread argument arguments constructor new class super private member field method ' +
  'permission denied quota storage security insecure blocked disabled enabled not-allowed notallowed ' +
  'websocket socket connection connect connecting closed close closing refused reset handshake ' +
  'promise rejected rejection resolve handler listener event events frame frames render rendering draw ' +
  'physics rapier world body bodies collider colliders vehicle audio worklet worker workers message messages ' +
  'too many much recursion deep depth nested circular structure convert converting bigint symbol string number boolean ' +
  'first second third last next previous current state status code reason because while during already still only ' +
  'this that it its which what when where there than then other another some any all each every ' +
  'lost_device placeholder _player_ _room_'
).split(' ').filter(Boolean))

const ERROR_NAME_RE = /^[A-Z][A-Za-z]{2,30}$/
const QUOTED_OR_BRACKETED_RE = /'[^']*'|"[^"]*"|`[^`]*`|\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}|<[^<>]*>/g
const WHITESPACE_RE = /\s+/
const BAD_WORD_RE = /[@?#/\\]|:\/\//
const LONG_DIGITS_RE = /\d{5,}/g
const STRIP_CHAR_RE = /[^A-Za-z0-9.,:_'-]/g
const TRAILING_PUNCT_RE = /[.,:]+$/
const SHORT_DIGITS_RE = /^\d{1,4}$/

/** A short error class name, else "Error". */
export function errorName(v: unknown): string {
  return typeof v === 'string' && ERROR_NAME_RE.test(v) ? v : 'Error'
}

/** See the file comment. `known` replaces the client's own name and room with placeholders. */
export function reduceMessage(text: unknown, known: { name?: string; room?: string } = {}): string {
  if (typeof text !== 'string') return ''
  let s = text.length > 2000 ? text.slice(0, 2000) : text
  if (known.name && known.name.length >= 2) s = s.split(known.name).join(' _player_ ')
  if (known.room && known.room.length >= 2) s = s.split(known.room).join(' _room_ ')
  // Quoted and bracketed text, a few levels deep.
  for (let i = 0; i < 3; i++) s = s.replace(QUOTED_OR_BRACKETED_RE, ' ')
  const words = s.split(WHITESPACE_RE)
  const kept: string[] = []
  let lastCollapsed = false
  for (let i = 0; i < words.length; i++) {
    const raw = words[i]
    if (!raw || BAD_WORD_RE.test(raw)) continue
    const w = raw.replace(LONG_DIGITS_RE, 'N').replace(STRIP_CHAR_RE, '')
    const bare = w.replace(TRAILING_PUNCT_RE, '')
    const ok = SHORT_DIGITS_RE.test(bare) || ERROR_WORDS.has(bare.toLowerCase())
    const token = ok ? w : '_' + (w.length > bare.length ? w.slice(bare.length) : '')
    const isCollapsedPlaceholder = !ok && token.startsWith('_')
    if (isCollapsedPlaceholder && lastCollapsed) continue
    kept.push(token)
    lastCollapsed = token.startsWith('_') && !token.startsWith('_player_') && !token.startsWith('_room_')
  }
  return kept.join(' ').slice(0, MESSAGE_MAX).trim()
}

const FRAME = /^\/(?:assets\/[A-Za-z0-9._-]{1,80}\.js|src\/[A-Za-z0-9/._-]{1,160}\.(?:ts|js))(?::\d{1,7}){1,2}$/

/** Frames joined by " < ": only those of our own bundle's shape; at most three. */
export function cleanFrames(v: unknown): string {
  if (typeof v !== 'string') return ''
  const bounded = v.length > 2000 ? v.slice(0, 2000) : v
  const parts = bounded.split(' < ')
  const out: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!part.includes('..') && FRAME.test(part)) {
      out.push(part)
      if (out.length === 3) break
    }
  }
  return out.join(' < ')
}
