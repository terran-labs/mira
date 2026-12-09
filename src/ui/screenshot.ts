/**
 * Screenshots from the pause screen (the owner, 19 November 2026: "You should have a screenshot
 * button, and you should have an S keyboard shortcut for it ... for community submissions of
 * all the gorgeous views we're building").
 *
 * The picture is the game view alone, at the canvas's full backing resolution: Game.snapshot
 * draws one frame with the paused camera and copies it into a 2D canvas in the same task, so
 * neither backend needs preserveDrawingBuffer. The page's interface is never in the canvas, so
 * nothing has to be hidden for the shot. Nothing is uploaded: the file goes to the share sheet
 * (phones, where files can be shared) or a download, and nowhere else.
 */

import { withDeadline } from '../core/renderOptions'

/** What a key does on the pause screen. Only while paused; in play none of these apply. */
export type PausedKeyAction = 'shot' | 'resume' | null
/** The keys that drive. While paused, all but S resume; S takes the screenshot. */
export const DRIVE_KEYS: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])
export const SHOT_KEY = 'KeyS'
export const BUGSHOT_KEY = 'KeyB'
export const PAUSE_KEY = 'KeyZ'

export interface BugshotKeyState {
  code: string
  repeat: boolean
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  inField: boolean
  started: boolean
  menuVisible: boolean
  shooting: boolean
  modalOpen: boolean
}

export interface PauseKeyState {
  code: string
  repeat: boolean
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  inField: boolean
  started: boolean
  menuVisible: boolean
  modalOpen: boolean
}

/**
 * Instant Pause toggle shortcut (Z, #506). Works in live play (including while pointer-locked)
 * and while paused to resume, ignoring typing fields, modifier chords, repeats, and open modals.
 */
export function shouldTriggerPauseKey(state: PauseKeyState): boolean {
  return state.code === PAUSE_KEY
    && !state.repeat
    && !state.ctrlKey
    && !state.metaKey
    && !state.altKey
    && !state.inField
    && state.started
    && !state.menuVisible
    && !state.modalOpen
}

/**
 * Instant Bugshot shortcut (B). Works in live play and while paused (including when focus
 * rests on a pause button), and ignores typing fields, modifier chords, repeats, and modals.
 */
export function shouldTriggerBugshotKey(state: BugshotKeyState): boolean {
  return state.code === BUGSHOT_KEY
    && !state.repeat
    && !state.ctrlKey
    && !state.metaKey
    && !state.altKey
    && !state.inField
    && state.started
    && !state.menuVisible
    && !state.shooting
    && !state.modalOpen
}

/**
 * The pause screen's keys. S is reverse and brake while driving, so it is a shortcut only while
 * the player's own pause holds, never on a held key's repeat and never inside a text field;
 * outside that it is nothing here and drives as always.
 */
export function pausedKeyAction(code: string, state: { paused: boolean; repeat: boolean; typing: boolean }): PausedKeyAction {
  if (!state.paused || state.repeat || state.typing) return null
  if (code === SHOT_KEY) return 'shot'
  return DRIVE_KEYS.has(code) ? 'resume' : null
}

const COMBINING_RE = /[̀-ͯ]/g
const NON_ALNUM_RE = /[^a-z0-9]+/g
const EDGE_HYPHEN_RE = /^-+|-+$/g
const twoDigits = (n: number): string => (n < 10 ? '0' + n : String(n))

/** Lower case, letters and digits joined by single hyphens: "Zansaeth" and "Badlands" become "zansaeth-badlands". */
function slug(text: string): string {
  return text.normalize('NFKD').replace(COMBINING_RE, '').toLowerCase().replace(NON_ALNUM_RE, '-').replace(EDGE_HYPHEN_RE, '')
}

/** mira-zansaeth-badlands-20261119-2010.png: the world, its planet, and the local time to the minute. */
export function shotFileName(world: string, planet: string, at: Date): string {
  const stamp = `${at.getFullYear()}${twoDigits(at.getMonth() + 1)}${twoDigits(at.getDate())}-${twoDigits(at.getHours())}${twoDigits(at.getMinutes())}`
  const w = slug(world)
  const p = slug(planet)
  let prefix = 'mira'
  if (w) prefix += '-' + w
  if (p) prefix += '-' + p
  return `${prefix}-${stamp}.png`
}

/**
 * Something drawn onto the picture before it is encoded, such as a wordmark and the world's
 * name in a corner. None ships until the owner chooses one; the hook is here so it can.
 */
export type ShotMark = (context: CanvasRenderingContext2D, width: number, height: number) => void

/** Encode the copied frame as a PNG, with a mark drawn on first if there is one. toBlob encodes off the main thread. */
export function encodeShot(frame: HTMLCanvasElement, mark?: ShotMark): Promise<Blob | null> {
  if (mark) { const context = frame.getContext('2d'); if (context) mark(context, frame.width, frame.height) }
  return new Promise(resolve => frame.toBlob(blob => resolve(blob), 'image/png'))
}

export type ShotOutcome = 'shared' | 'saved' | 'cancelled' | 'blocked' | 'failed'

/** The picture as a file the share sheet can take, or null where files cannot be shared. */
export function shareableShot(blob: Blob, name: string): File | null {
  if (typeof File === 'undefined' || typeof navigator.share !== 'function') return null
  const file = new File([blob], name, { type: 'image/png' })
  return navigator.canShare?.({ files: [file] }) ? file : null
}

/**
 * Open the share sheet with the file. Safari opens it only within a short time of the tap that
 * asked; when the encode outlasts that, it refuses (NotAllowedError) and this says 'blocked',
 * so the caller can offer a second tap that shares at once, the file already made.
 */
export async function shareShot(file: File): Promise<ShotOutcome> {
  try { await navigator.share({ files: [file] }); return 'shared' }
  catch (error) {
    const name = (error as DOMException)?.name
    return name === 'AbortError' ? 'cancelled' : name === 'NotAllowedError' ? 'blocked' : 'cancelled'
  }
}

interface NativeShotBridge {
  saveImage?: (base64Png: string, fileName: string) => boolean | Promise<boolean>
  openExternal?: (url: string) => boolean | Promise<boolean>
}

const nativeShotBridge = (): NativeShotBridge | undefined =>
  typeof window === 'undefined' ? undefined : (window as Window & { MiraNative?: NativeShotBridge }).MiraNative

function blobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : ''
        const comma = result.indexOf(',')
        resolve(comma >= 0 ? result.slice(comma + 1) : result)
      }
      reader.onerror = () => reject(reader.error ?? new Error('Could not read image blob'))
      reader.readAsDataURL(blob)
    })
  }
  return blob.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer)
    const chunks: string[] = []
    for (let i = 0; i < bytes.length; i += 0x4000) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x4000)))
    }
    return btoa(chunks.join(''))
  })
}

/** Copy the PNG image onto the system clipboard synchronously within the caller's gesture. */
export function copyShotToClipboard(blob: Blob): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.clipboard?.write !== 'function' || typeof ClipboardItem === 'undefined') {
    return Promise.resolve(false)
  }
  try {
    return navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]).then(() => true, () => false)
  } catch {
    return Promise.resolve(false)
  }
}

/**
 * Copy an asynchronously encoded PNG onto the system clipboard, starting the clipboard write
 * synchronously inside the caller's user gesture so Safari/WebKit accepts it even when
 * toBlob resolves on a later turn.
 */
export function copyShotPromiseToClipboard(blobPromise: Promise<Blob | null>): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.clipboard?.write !== 'function' || typeof ClipboardItem === 'undefined') {
    return Promise.resolve(false)
  }
  const pngPromise = blobPromise.then(blob => {
    if (!blob) throw new Error('Bugshot capture returned no image')
    return blob
  })
  void pngPromise.catch(() => {})
  try {
    return navigator.clipboard.write([new ClipboardItem({ 'image/png': pngPromise })]).then(() => true, () => false)
  } catch {
    return Promise.resolve(false)
  }
}

/** True when the native Android shell exposes an external-browser opener. */
export function hasNativeExternalOpen(): boolean {
  return typeof nativeShotBridge()?.openExternal === 'function'
}

/** A regular browser needs window.open in the click handler. A native rejection or lost reply
 * leaves the sheet in charge of offering a fresh link without launching the browser twice. */
export async function openExternalUrl(url: string): Promise<boolean> {
  const bridge = nativeShotBridge()
  try {
    if (bridge?.openExternal) {
      const result = await withDeadline(Promise.resolve(bridge.openExternal(url)), 5000)
      return result.ok && result.value === true
    }
    window.open(url, '_blank', 'noopener,noreferrer')
    return true
  } catch { return false }
}

/** Save a screenshot PNG through the native shell bridge when running inside the Android app. */
export async function saveShotNatively(blob: Blob, name: string): Promise<boolean> {
  const bridge = nativeShotBridge()
  // The Android bridge accepts 36 million base64 characters, or 27 million PNG bytes.
  if (!bridge?.saveImage || !blob.size || blob.size > 27_000_000) return false
  const result = await withDeadline(blobToBase64(blob).then(bytes => bridge.saveImage!(bytes, name)), 10000)
  return result.ok && result.value === true
}

/** Save the picture as a download. */
export function downloadShot(blob: Blob, name: string): ShotOutcome {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a'); link.href = url; link.download = name; link.style.display = 'none'
  document.body.append(link); link.click(); link.remove()
  // The download has its own copy once started; give the browser a moment before letting go.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return 'saved'
}

/**
 * Hand the picture to the player: the share sheet on touch screens where the browser can share
 * files (a download is awkward on a phone), the native Android gallery bridge when inside the app,
 * otherwise a download. A dismissed sheet is cancelled, not an error. A sheet the browser refused
 * for lack of a fresh tap is 'blocked'.
 */
export async function deliverShot(blob: Blob, name: string, preferShare: boolean): Promise<{ outcome: ShotOutcome; file: File | null }> {
  const file = preferShare ? shareableShot(blob, name) : null
  if (file) return { outcome: await shareShot(file), file }
  if (nativeShotBridge()) {
    return { outcome: await saveShotNatively(blob, name) ? 'saved' : 'failed', file: null }
  }
  return { outcome: downloadShot(blob, name), file: null }
}
