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
export const PAUSE_KEY = 'KeyX'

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
 * Instant Pause toggle shortcut (X since #711, Z in #506). Works in live play (including while pointer-locked)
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

/** Lower case, letters and digits joined by single hyphens: "Zansaeth" and "Mars" become "zansaeth-mars". */
function slug(text: string): string {
  return text.normalize('NFKD').replace(COMBINING_RE, '').toLowerCase().replace(NON_ALNUM_RE, '-').replace(EDGE_HYPHEN_RE, '')
}

/** mira-zansaeth-mars-20261119-2010.png: the world, its planet, and the local time to the minute. */
export function shotFileName(world: string, planet: string, at: Date): string {
  const safe = Number.isNaN(at.getTime()) ? new Date(0) : at
  const stamp = `${safe.getFullYear()}${twoDigits(safe.getMonth() + 1)}${twoDigits(safe.getDate())}-${twoDigits(safe.getHours())}${twoDigits(safe.getMinutes())}`
  const w = slug(world)
  const p = slug(planet)
  let prefix = 'mira'
  if (w) prefix += '-' + w
  if (p) prefix += '-' + p
  return `${prefix}-${stamp}.png`
}

/** Optional scene treatment before encoding. Composited Bugshots already carry their mark. */
export type ShotMark = (context: CanvasRenderingContext2D, width: number, height: number) => void

// Game.snapshot gives each press its own canvas. Queue those copies, not the live view,
// so a burst keeps shutter order and only one full-size bitmap and worker are in flight.
let pendingShot = Promise.resolve()

export function encodeShot(frame: HTMLCanvasElement, mark?: ShotMark): Promise<Blob | null> {
  if (mark) { const context = frame.getContext('2d', { willReadFrequently: true }); if (context) mark(context, frame.width, frame.height) }
  const shot = pendingShot.then(() => encodePng(frame))
  pendingShot = shot.then(() => {}, () => {})
  return shot
}

async function encodePng(frame: HTMLCanvasElement): Promise<Blob | null> {
  // Chrome can defer toBlob until an idle slice that never comes in live play (#1633).
  if (typeof Worker === 'function' && typeof createImageBitmap === 'function'
    && typeof OffscreenCanvas === 'function' && typeof OffscreenCanvas.prototype.convertToBlob === 'function') {
    const png = await workerPng(frame)
    if (png) return png
  }
  return new Promise(resolve => frame.toBlob(resolve, 'image/png'))
}

async function workerPng(frame: HTMLCanvasElement): Promise<Blob | null> {
  let worker: Worker
  try { worker = new Worker(new URL('./screenshotEncodeWorker.ts', import.meta.url), { type: 'module' }) }
  catch { return null }

  let finished = false
  const reply = new Promise<Blob | null>((resolve, reject) => {
    worker.onmessage = ({ data }) => resolve(data instanceof Blob && data.type === 'image/png' && data.size ? data : null)
    worker.onerror = event => { event.preventDefault(); resolve(null) }
    worker.onmessageerror = () => resolve(null)
    createImageBitmap(frame).then(bitmap => {
      try {
        if (!finished) worker.postMessage(bitmap, [bitmap])
      } finally {
        // A successful transfer detaches this handle. Also release failed or late copies.
        bitmap.close()
      }
    }).catch(reject)
  })
  try {
    const result = await withDeadline(reply, 2000)
    return result.ok ? result.value : null
  } finally {
    finished = true
    worker.terminate()
  }
}

export type ShotOutcome = 'shared' | 'saved' | 'save-unconfirmed' | 'download-requested' | 'cancelled' | 'blocked' | 'failed'

export function shotDeliveryMessage(outcome: ShotOutcome, copied: boolean): string {
  const file: Record<ShotOutcome, string> = {
    saved: 'Picture saved.',
    'save-unconfirmed': 'The device did not confirm the save.',
    'download-requested': 'Download requested.',
    shared: 'Picture sent to sharing.',
    cancelled: 'Sharing cancelled.',
    blocked: 'Tap again to share the picture.',
    failed: 'The picture could not be saved.',
  }
  return `${file[outcome]} ${copied ? 'Image copied to clipboard.' : 'Image could not be copied.'}`
}

/** The picture as a file the share sheet can take, or null where files cannot be shared. */
export function shareableShot(blob: Blob, name: string): File | null {
  if (typeof File === 'undefined' || typeof navigator.share !== 'function') return null
  const file = new File([blob], name, { type: 'image/png' })
  try { return navigator.canShare?.({ files: [file] }) ? file : null }
  catch { return null }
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
  copyImage?: (base64Png: string) => boolean | Promise<boolean>
  openExternal?: (url: string) => boolean | Promise<boolean>
  version?: () => string
}

function nativeShotBridge(): NativeShotBridge | undefined {
  if (typeof window === 'undefined') return undefined
  const app = window as Window & { MiraNative?: NativeShotBridge; MiraNativeCapture?: NativeShotBridge }
  return app.MiraNativeCapture ?? app.MiraNative
}

/** WebView exposes telemetry before its origin-bound image port is connected. */
function imageBridgeReady(): Promise<NativeShotBridge | undefined> {
  const bridge = nativeShotBridge()
  if (!bridge?.version || bridge.saveImage || bridge.copyImage) return Promise.resolve(bridge)
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer)
      window.removeEventListener('mira-native-images-ready', finish)
      resolve(nativeShotBridge())
    }
    const timer = setTimeout(finish, 1500)
    window.addEventListener('mira-native-images-ready', finish, { once: true })
  })
}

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
  return writeShotClipboard(blob).then(copied => copied || copyShotNatively(blob))
}

/**
 * Copy an asynchronously encoded PNG onto the system clipboard, starting the clipboard write
 * synchronously inside the caller's user gesture so Safari/WebKit accepts it even when
 * toBlob resolves on a later turn.
 */
export function copyShotPromiseToClipboard(blobPromise: Promise<Blob | null>): Promise<boolean> {
  const pngPromise = blobPromise.then(blob => {
    if (!blob) throw new Error('Capture returned no image')
    return blob
  })
  void pngPromise.catch(() => {})
  return writeShotClipboard(pngPromise).then(copied => copied || pngPromise.then(copyShotNatively, () => false))
}

function writeShotClipboard(png: Blob | Promise<Blob>): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.clipboard?.write !== 'function' || typeof ClipboardItem === 'undefined') return Promise.resolve(false)
  try {
    return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => true, () => false)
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
  return await requestNativeSave(blob, name) === 'saved'
}

async function requestNativeSave(blob: Blob, name: string): Promise<'saved' | 'save-unconfirmed' | 'failed'> {
  const bridge = await imageBridgeReady()
  if (!bridge?.saveImage || !nativeShotSizeAccepted(blob)) return 'failed'
  const result = await withDeadline(nativeShotData(blob).then(bytes => bridge.saveImage!(bytes, name)), 15000)
  if (!result.ok) return result.reason === 'timeout' ? 'save-unconfirmed' : 'failed'
  return result.value === true ? 'saved' : 'failed'
}

async function copyShotNatively(blob: Blob): Promise<boolean> {
  const bridge = await imageBridgeReady()
  if (!bridge?.copyImage || !nativeShotSizeAccepted(blob)) return false
  const result = await withDeadline(nativeShotData(blob).then(bytes => bridge.copyImage!(bytes)), 15000)
  return result.ok && result.value === true
}

// The origin-bound Android port accepts 36 million base64 characters.
const nativeShotSizeAccepted = (blob: Blob): boolean => blob.size > 0 && blob.size <= 27_000_000
const nativeShotPayloads = new WeakMap<Blob, Promise<string>>()
function nativeShotData(blob: Blob): Promise<string> {
  const existing = nativeShotPayloads.get(blob)
  if (existing) return existing
  const payload = blobToBase64(blob).finally(() => nativeShotPayloads.delete(blob))
  nativeShotPayloads.set(blob, payload)
  return payload
}

/** Ask the browser to download the PNG. The page cannot observe file completion. */
export function downloadShot(blob: Blob, name: string): ShotOutcome {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a'); link.href = url; link.download = name; link.style.display = 'none'
  document.body.append(link); link.click(); link.remove()
  // The download has its own copy once started; give the browser a moment before letting go.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return 'download-requested'
}

/**
 * Save through the native bridge or request a browser download. Touch Web Share can hand
 * the file to a system destination where appropriate, including after a native failure.
 */
export async function deliverShot(blob: Blob, name: string, preferShare: boolean): Promise<{ outcome: ShotOutcome; file: File | null }> {
  const native = nativeShotBridge()
  if (native) {
    const outcome = await requestNativeSave(blob, name)
    if (outcome !== 'failed') return { outcome, file: null }
  }

  // Android Chrome and installed web apps can download directly. The packaged WebView
  // needs its native bridge for blob files and should never claim an anchor saved one.
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent ?? ''
  const android = /\bAndroid\b/.test(agent)
  const canDownload = !native && !(android && /;\s*wv\)/i.test(agent))
  if (canDownload && (!preferShare || android)) {
    try { return { outcome: downloadShot(blob, name), file: null } } catch { /* Try sharing below. */ }
  }
  const file = preferShare ? shareableShot(blob, name) : null
  if (file) return { outcome: await shareShot(file), file }
  if (!canDownload || !preferShare || android) return { outcome: 'failed', file: null }
  try { return { outcome: downloadShot(blob, name), file: null } } catch { return { outcome: 'failed', file: null } }
}

/** Start the clipboard write in the input handler while the same PNG is still being made. */
export async function deliverShotFromGesture(blob: Promise<Blob | null>, name: string, preferShare: boolean) {
  const copy = copyShotPromiseToClipboard(blob)
  const delivery = blob.then(png => png ? deliverShot(png, name, preferShare) : null)
  const [result, copied] = await Promise.all([delivery, copy])
  return result ? { ...result, copied } : null
}
