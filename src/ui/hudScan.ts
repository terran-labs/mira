import { levelNumber, qualityLevel } from '../core/quality'
import { BANNER_BAND, ORIGINAL_HOLOGRAM, valueNoise } from './brand/hologramBand'
import './hud-scan.css'

const duration = 280
const width = 224, height = 160, frames = 17
const VERTICAL_W = 320, VERTICAL_H = 128
const RADIAL_W = 240, RADIAL_H = 180

export const VERTICAL_DISSOLVE_OPEN_MS = 320
export const VERTICAL_DISSOLVE_CLOSE_MS = 220
export const MODAL_DISSOLVE_OPEN_MS = 280
export const MODAL_DISSOLVE_CLOSE_MS = 220
export const DISSOLVE_FALLBACK_MS = 160

export type DissolveMode = 'vertical' | 'radial'
export type DissolveStrip = { mask: string; sparks: string }
type Strip = DissolveStrip

let strip: Strip | undefined
let pending = false

const dissolveStrips: Partial<Record<DissolveMode, Strip>> = {}
const dissolvePending: Record<DissolveMode, boolean> = { vertical: false, radial: false }
let verticalPaused = false
let verticalResume: (() => void) | undefined

/** Shell writes the legacy glass tier to data-gfx (2 for High through Ultra,
 * 0 under load). Only gfx.quality distinguishes all six player choices. */
export function hudScanAllowed(root: DOMStringMap, shell: DOMStringMap, reduced: boolean, touch: boolean, quality: number): boolean {
  return !reduced && !touch && root.glassMaterial === 'holodeck'
    && quality >= 3 && Number(root.gfx) >= 2
    && root.driveGlass !== 'shed' && shell.uiFrost !== 'off'
}

/** Lobby banner (#1697) and centered overlay modal (#1693) dissolve gate:
 *  enabled on both desktop and phone at Medium (2) through Ultra (5), while honoring
 *  prefers-reduced-motion, Minimal (0), Low (1), Flat glass, shed drive-glass, and data-ui-frost="off". */
export function hudDissolveAllowed(root: DOMStringMap, shell: DOMStringMap, reduced: boolean, quality: number): boolean {
  return !reduced
    && quality >= 2
    && root.gfx !== '0'
    && root.glassMaterial !== 'flat'
    && root.driveGlass !== 'shed'
    && shell.uiFrost !== 'off'
}

const clamp = (x: number) => Math.max(0, Math.min(1, x))

/** Sample the two drifting wordmark octaves at either end of the short lock motion.
 * Each pixel gets a slightly different time to vanish. There is no seam term. */
function grain(x: number, y: number, seconds: number) {
  const { grain: [slow, fast], grainMix } = ORIGINAL_HOLOGRAM
  // Tall cards repeat in y. Blend the last grain cells into the first to avoid a horizontal join.
  const sample = ([fx, fy, rate, offset]: readonly number[]) => {
    const z = seconds * rate + offset
    const a = valueNoise(x * fx, y * fy, z)
    return y < .8 ? a : a + (valueNoise(x * fx, (y - 1) * fy, z) - a) * (y - .8) * 5
  }
  const detail = sample(fast)
  return { noise: sample(slow) * grainMix + detail * (1 - grainMix), detail }
}

/** Horizontal-tiling variant for wide banners repeating seamlessly along x. */
function grainTileX(x: number, y: number, seconds: number) {
  const { grain: [slow, fast], grainMix } = ORIGINAL_HOLOGRAM
  const sample = ([fx, fy, rate, offset]: readonly number[]) => {
    const z = seconds * rate + offset
    const a = valueNoise(x * fx, y * fy, z)
    return x < .8 ? a : a + (valueNoise((x - 1) * fx, y * fy, z) - a) * (x - .8) * 5
  }
  const detail = sample(fast)
  return { noise: sample(slow) * grainMix + detail * (1 - grainMix), detail }
}

/** Non-tiling variant for centered radial modals stretching across the card box. */
function grainCentered(x: number, y: number, seconds: number) {
  const { grain: [slow, fast], grainMix } = ORIGINAL_HOLOGRAM
  const sample = ([fx, fy, rate, offset]: readonly number[]) => {
    const z = seconds * rate + offset
    return valueNoise(x * fx, y * fy, z)
  }
  const detail = sample(fast)
  return { noise: sample(slow) * grainMix + detail * (1 - grainMix), detail }
}

export function hudGrain(x: number, y: number) {
  const start = grain(x, y, BANNER_BAND.clockStart)
  const end = grain(x, y, BANNER_BAND.clockStart + duration / 1000)
  const pixel = valueNoise(Math.floor(x * width), Math.floor(y * height), 19)
  const threshold = (noise: number) => .07 + .86 * clamp(.5 + .77 * (x - .5) + .82 * (noise - .5) + .34 * (pixel - .5))
  const early = threshold(start.noise), late = threshold(end.noise)
  // Both thresholds are inside (0, 1), so drift cannot overtake the sweep and relight a pixel.
  return (progress: number) => {
    const distance = early * (1 - progress) - (1 - late) * progress
    const t = clamp(.5 + distance / .14)
    const detail = start.detail + (end.detail - start.detail) * progress
    const spark = clamp((detail - .6) / .3) * .8 + 1.15 * pixel ** 3
    return { coverage: t * t * (3 - 2 * t), light: clamp(spark) * clamp(1 - Math.abs(distance) / .14) * Math.sin(Math.PI * progress) }
  }
}

/** Vertical-wipe holographic grain (#1697): top (y = 0) materializes first on appear
 *  (progress 1 -> 0) and bottom (y = 1) dissolves first on close (progress 0 -> 1). */
export function verticalDissolveGrain(x: number, y: number) {
  const start = grainTileX(x, y, BANNER_BAND.clockStart)
  const end = grainTileX(x, y, BANNER_BAND.clockStart + VERTICAL_DISSOLVE_OPEN_MS / 1000)
  const pixel = valueNoise(Math.floor(x * VERTICAL_W), Math.floor(y * VERTICAL_H), 23)
  const threshold = (noise: number) => .07 + .86 * clamp(.5 + 1.15 * (.5 - y) + .52 * (noise - .5) + .26 * (pixel - .5))
  const early = threshold(start.noise), late = threshold(end.noise)
  return (progress: number) => {
    const distance = early * (1 - progress) - (1 - late) * progress
    const t = clamp(.5 + distance / .14)
    const detail = start.detail + (end.detail - start.detail) * progress
    const spark = clamp((detail - .6) / .3) * .8 + 1.15 * pixel ** 3
    return { coverage: t * t * (3 - 2 * t), light: clamp(spark) * clamp(1 - Math.abs(distance) / .14) * Math.sin(Math.PI * progress) }
  }
}

/** Center-outward radial holographic grain (#1693): center (r = 0) materializes first on appear
 *  (progress 1 -> 0, add) and dissolves first on close when inverted (progress 1 -> 0, exclude). */
export function radialDissolveGrain(x: number, y: number) {
  const start = grainCentered(x, y, BANNER_BAND.clockStart)
  const end = grainCentered(x, y, BANNER_BAND.clockStart + MODAL_DISSOLVE_OPEN_MS / 1000)
  const pixel = valueNoise(Math.floor(x * RADIAL_W), Math.floor(y * RADIAL_H), 29)
  const dx = (x - .5) * 2, dy = (y - .5) * 2
  const r = clamp(Math.hypot(dx, dy) / Math.SQRT2)
  const threshold = (noise: number) => .07 + .86 * clamp(.5 + 1.12 * (.5 - r) + .52 * (noise - .5) + .26 * (pixel - .5))
  const early = threshold(start.noise), late = threshold(end.noise)
  return (progress: number) => {
    const distance = early * (1 - progress) - (1 - late) * progress
    const t = clamp(.5 + distance / .14)
    const detail = start.detail + (end.detail - start.detail) * progress
    const spark = clamp((detail - .6) / .3) * .8 + 1.15 * pixel ** 3
    return { coverage: t * t * (3 - 2 * t), light: clamp(spark) * clamp(1 - Math.abs(distance) / .14) * Math.sin(Math.PI * progress) }
  }
}

/** One pair of shared strips, about 4.65 MiB decoded at every device scale.
 * Bake in short idle slices and decode before use. No work is owed by the first click. */
async function bake(eligible: () => boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = width * frames
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const mask = ctx.createImageData(canvas.width, height), sparks = ctx.createImageData(canvas.width, height)
  for (let y = 0; y < height;) {
    await new Promise<void>(done => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => done(), { timeout: 200 })
      else setTimeout(done, 16)
    })
    if (!eligible()) return
    const until = performance.now() + 3
    do {
      for (let x = 0; x < width; x++) {
        const sample = hudGrain((x + .5) / width, (y + .5) / height)
        for (let k = 0; k < frames; k++) {
          const { coverage, light } = sample(k / (frames - 1))
          const i = 4 * (y * canvas.width + k * width + x)
          mask.data[i + 3] = coverage * 255
          sparks.data[i] = 80 + light * 100
          sparks.data[i + 1] = 224
          sparks.data[i + 2] = 255
          sparks.data[i + 3] = light * 255
        }
      }
    } while (++y < height && performance.now() < until)
  }
  const urls: string[] = []
  const encode = async (data: ImageData) => {
    ctx.putImageData(data, 0, 0)
    const blob = await new Promise<Blob | null>(done => canvas.toBlob(done))
    if (!blob) throw new Error('HUD mask unavailable')
    const image = new Image()
    image.src = URL.createObjectURL(blob)
    urls.push(image.src)
    await image.decode()
    return `url("${image.src}")`
  }
  try {
    strip = { mask: await encode(mask), sparks: await encode(sparks) }
  } finally {
    if (!strip) urls.forEach(url => URL.revokeObjectURL(url))
  }
}

async function bakeMode(mode: DissolveMode, eligible: () => boolean) {
  const vertical = mode === 'vertical'
  const fw = vertical ? VERTICAL_W : RADIAL_W
  const fh = vertical ? VERTICAL_H : RADIAL_H
  const canvas = document.createElement('canvas')
  canvas.width = vertical ? fw : fw * frames
  canvas.height = vertical ? fh * frames : fh
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const mask = ctx.createImageData(canvas.width, canvas.height)
  const sparks = ctx.createImageData(canvas.width, canvas.height)
  const grainFn = vertical ? verticalDissolveGrain : radialDissolveGrain
  for (let y = 0; y < fh;) {
    await new Promise<void>(done => {
      if (vertical && verticalPaused) {
        verticalResume = done
        return
      }
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => done(), { timeout: 200 })
      else setTimeout(done, 16)
    })
    if (vertical && verticalPaused) continue
    if (!eligible()) return
    const until = performance.now() + 3
    do {
      for (let x = 0; x < fw; x++) {
        const sample = grainFn((x + .5) / fw, (y + .5) / fh)
        for (let k = 0; k < frames; k++) {
          const { coverage, light } = sample(k / (frames - 1))
          const i = vertical
            ? 4 * ((k * fh + y) * fw + x)
            : 4 * (y * canvas.width + k * fw + x)
          mask.data[i + 3] = coverage * 255
          sparks.data[i] = 80 + light * 100
          sparks.data[i + 1] = 224
          sparks.data[i + 2] = 255
          sparks.data[i + 3] = light * 255
        }
      }
    } while (++y < fh && performance.now() < until)
  }
  const urls: string[] = []
  const encode = async (data: ImageData) => {
    ctx.putImageData(data, 0, 0)
    const blob = await new Promise<Blob | null>(done => canvas.toBlob(done))
    if (!blob) throw new Error('HUD dissolve mask unavailable')
    const image = new Image()
    image.src = URL.createObjectURL(blob)
    urls.push(image.src)
    await image.decode()
    return `url("${image.src}")`
  }
  try {
    dissolveStrips[mode] = { mask: await encode(mask), sparks: await encode(sparks) }
  } finally {
    if (!dissolveStrips[mode]) urls.forEach(url => URL.revokeObjectURL(url))
  }
}

/** Pause lobby vertical-wipe idle baking during straight-in world entry (#1553). */
export function setHudDissolvePaused(paused: boolean): void {
  if (verticalPaused === paused) return
  verticalPaused = paused
  if (!paused && verticalResume) {
    const resume = verticalResume
    verticalResume = undefined
    resume()
  }
}

function reducedMotionMatches(): boolean {
  return typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)').matches : false
}

function supportsDissolveMasks(): boolean {
  return typeof KeyframeEffect !== 'undefined'
    && typeof CSS !== 'undefined'
    && typeof CSS.supports === 'function'
    && CSS.supports('mask-composite', 'exclude')
    && CSS.supports('mask-image', 'linear-gradient(black, black)')
}

export function canHudDissolve(shell?: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false
  const root = document.documentElement
  if (typeof root?.classList?.contains === 'function' && root.classList.contains('glass-lite')) return false
  if (typeof shell?.classList?.contains === 'function' && shell.classList.contains('glass-lite')) return false
  return hudDissolveAllowed(
    root?.dataset ?? {},
    shell?.dataset ?? {},
    reducedMotionMatches(),
    levelNumber(qualityLevel.value),
  )
}

/** Warm up a vertical or radial dissolve strip in short idle slices when eligible. */
export function prepareHudDissolve(shell: HTMLElement | null | undefined, mode: DissolveMode): void {
  if (mode === 'vertical' && verticalPaused) return
  if (!canHudDissolve(shell) || !supportsDissolveMasks()) return
  if (dissolveStrips[mode] || dissolvePending[mode]) return
  dissolvePending[mode] = true
  void bakeMode(mode, () => canHudDissolve(shell))
    .catch(() => { /* Clean opacity fallback stays available. */ })
    .finally(() => { dissolvePending[mode] = false })
}

/** Return the ready strip for vertical banners or radial modals, starting lazy idle prep if needed. */
export function hudDissolveStrip(shell: HTMLElement | null | undefined, mode: DissolveMode): Strip | undefined {
  if (!canHudDissolve(shell) || !supportsDissolveMasks()) return undefined
  if (!dissolveStrips[mode] && !dissolvePending[mode]) prepareHudDissolve(shell, mode)
  return dissolveStrips[mode]
}

/** Called when the desktop rail opens or closes. While preparing, use Inspector's opacity path. */
export function hudScanStrip(shell: HTMLElement): Strip | undefined {
  const eligible = () => shell.matches('.is-playing:not(.glass-lite, .is-paused, .is-live-photo)')
    && !document.documentElement.classList.contains('glass-lite')
    && hudScanAllowed(document.documentElement.dataset, shell.dataset,
      matchMedia('(prefers-reduced-motion: reduce)').matches, shell.classList.contains('has-touch'), levelNumber(qualityLevel.value))
  if (!eligible() || typeof KeyframeEffect === 'undefined' || !('pseudoElement' in KeyframeEffect.prototype)
    || !CSS.supports('mask-composite', 'exclude')) return
  if (!strip && !pending) {
    pending = true
    void bake(eligible).catch(() => { /* The normal fade remains available. */ }).finally(() => { pending = false })
  }
  return strip
}

/** Keep the glass on the masked card itself so it still samples the world behind it.
 * The opposite side uses the same strip backwards with its alpha inverted. */
export function scanHud(shell: HTMLElement, rail: HTMLElement, show: boolean, images: Strip) {
  const layers: Animation[] = []
  shell.dataset.hudScan = show ? 'in' : 'out'
  const timing: KeyframeAnimationOptions = {
    duration, easing: `steps(${frames}, jump-none)`, fill: 'both', direction: show ? 'reverse' : 'normal',
  }
  const motion = rail.animate({ opacity: [1, 1], visibility: ['visible', 'visible'] }, timing)
  layers.push(motion)
  // Sample two CSS pixels inside each frame. Otherwise bilinear filtering
  // borrows the preceding frame's opaque right edge after the left edge is gone.
  const size = `calc(${frames * 100}% + ${frames * 4}px) 256px`
  let row = 0
  function dissolve(el: HTMLElement, left: boolean) {
    if (el.hidden) return
    const y = ++row * 53 % height
    const position = [`calc(0% - 2px) ${y}px`, `calc(100% + 2px) ${y}px`]
    if (left) position.reverse()
    const mask = left ? `${images.mask}, linear-gradient(black,black)` : images.mask
    layers.push(el.animate({
      maskImage: [mask, mask], maskSize: [size, size], maskRepeat: ['repeat-y', 'repeat-y'],
      maskComposite: left ? ['exclude', 'exclude'] : ['add', 'add'], maskPosition: position,
      opacity: [1, 1], visibility: ['visible', 'visible'],
    }, timing))
    layers.push(el.animate({
      backgroundImage: [images.sparks, images.sparks], backgroundSize: [size, size], backgroundPosition: position,
    }, { ...timing, pseudoElement: '::after' }))
  }
  for (const el of rail.querySelectorAll<HTMLElement>('.rail-command, .wi-cards > .wi-card, .rail-foot, .world-finder, .wi-search-actions')) dissolve(el, false)
  for (const el of shell.querySelectorAll<HTMLElement>('.hud-accessories .acc-row:not(.has-gauge), .hud-chat, .gs-detail > :not(.gs-held)')) dissolve(el, true)
  return {
    motion,
    reverse(visible: boolean) {
      shell.dataset.hudScan = visible ? 'in' : 'out'
      for (const layer of layers) layer.reverse()
    },
    cancel() {
      for (const layer of layers) layer.cancel()
      delete shell.dataset.hudScan
    },
  }
}

export interface DissolveOptions {
  mode: DissolveMode
  show: boolean
  strip?: Strip
  duration?: number
  /** On close, invert the radial mask and sweep center -> outward so the modal dissolves from the center out. */
  invertOnClose?: boolean
  /** Optional starting normalized progress (0..1) when retracting an interrupted open. */
  fromProgress?: number
  onFinish?: () => void
}

export interface DissolveHandle {
  motion: Animation
  cancel(): void
  /** Normalized progress in [0, 1] of the animation timeline (0 at start, 1 at finish). */
  progress(): number
}

let verticalPhase = 0

function mountSparkLayer(el: HTMLElement): HTMLElement | undefined {
  if (typeof document === 'undefined' || typeof el.append !== 'function') return undefined
  const existing = typeof el.querySelector === 'function'
    ? el.querySelector<HTMLElement>(':scope > .hud-dissolve-sparks')
    : null
  const layer = existing ?? document.createElement('span')
  layer.className = 'hud-dissolve-sparks'
  layer.setAttribute('aria-hidden', 'true')
  if (el.scrollTop > 0 && el.clientHeight > 0) {
    layer.style.top = `${el.scrollTop}px`
    layer.style.bottom = 'auto'
    layer.style.height = `${el.clientHeight}px`
  } else {
    layer.style.removeProperty?.('top')
    layer.style.removeProperty?.('bottom')
    layer.style.removeProperty?.('height')
  }
  if (!existing) el.append(layer)
  return layer
}

/** Play the shared holographic grain dissolve (vertical wipe or center-outward radial) on `el`.
 *  Falls back to a clean in-place opacity fade (zero slide, zero layout jump) if the strip is not yet ready. */
export function dissolveElement(el: HTMLElement, options: DissolveOptions): DissolveHandle {
  const { mode, show, strip: images } = options
  const ms = options.duration ?? (mode === 'vertical'
    ? (show ? VERTICAL_DISSOLVE_OPEN_MS : VERTICAL_DISSOLVE_CLOSE_MS)
    : (show ? MODAL_DISSOLVE_OPEN_MS : MODAL_DISSOLVE_CLOSE_MS))
  const layers: Animation[] = []
  let sparksEl: HTMLElement | undefined
  let cleaned = false

  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    for (const layer of layers) layer.cancel()
    sparksEl?.remove?.()
    if (el.dataset) delete el.dataset.hudDissolve
  }

  let motion: Animation
  if (images) {
    if (el.dataset) el.dataset.hudDissolve = `${mode}-${show ? 'in' : 'out'}`
    const invertClose = !show && mode === 'radial' && options.invertOnClose === true
    const direction: PlaybackDirection = (show || invertClose) ? 'reverse' : 'normal'
    const timing: KeyframeAnimationOptions = {
      duration: ms,
      easing: `steps(${frames}, jump-none)`,
      fill: 'both',
      direction,
    }
    let maskImage: string
    let maskSize: string
    let maskRepeat: string
    let maskComposite: string
    let maskPosition: [string, string]
    let sparkSize: string
    let sparkRepeat: string
    let sparkPosition: [string, string]

    if (mode === 'vertical') {
      const xOff = (++verticalPhase * 97) % VERTICAL_W
      maskImage = images.mask
      maskSize = `640px calc(${frames * 100}% + ${frames * 4}px)`
      maskRepeat = 'repeat-x'
      maskComposite = 'add'
      maskPosition = [`${xOff}px calc(0% - 2px)`, `${xOff}px calc(100% + 2px)`]
      sparkSize = maskSize
      sparkRepeat = 'repeat-x'
      sparkPosition = maskPosition
    } else {
      const baseSize = `calc(${frames * 100}% + ${frames * 4}px) 100%`
      const startPos = 'calc(0% - 2px) 0%'
      const endPos = 'calc(100% + 2px) 0%'
      maskImage = invertClose ? `${images.mask}, linear-gradient(black,black)` : images.mask
      maskSize = invertClose ? `${baseSize}, 100% 100%` : baseSize
      maskRepeat = invertClose ? 'no-repeat, no-repeat' : 'no-repeat'
      maskComposite = invertClose ? 'exclude' : 'add'
      maskPosition = invertClose ? [`${startPos}, 0 0`, `${endPos}, 0 0`] : [startPos, endPos]
      sparkSize = baseSize
      sparkRepeat = 'no-repeat'
      sparkPosition = [startPos, endPos]
    }

    motion = el.animate({
      maskImage: [maskImage, maskImage],
      maskSize: [maskSize, maskSize],
      maskRepeat: [maskRepeat, maskRepeat],
      maskComposite: [maskComposite, maskComposite],
      maskPosition,
      opacity: [1, 1],
    }, timing)
    layers.push(motion)

    sparksEl = mountSparkLayer(el)
    if (sparksEl && typeof sparksEl.animate === 'function') {
      layers.push(sparksEl.animate({
        backgroundImage: [images.sparks, images.sparks],
        backgroundSize: [sparkSize, sparkSize],
        backgroundRepeat: [sparkRepeat, sparkRepeat],
        backgroundPosition: sparkPosition,
      }, timing))
    }

    if (options.fromProgress !== undefined && options.fromProgress > 0 && options.fromProgress < 1) {
      const startTime = ms * options.fromProgress
      for (const layer of layers) {
        try { layer.currentTime = startTime } catch { /* Stub animations may lack currentTime setter. */ }
      }
    }
  } else {
    const startOpacity = options.fromProgress !== undefined && !show
      ? clamp(1 - options.fromProgress)
      : (show ? 0 : 1)
    motion = el.animate(
      [{ opacity: startOpacity }, { opacity: show ? 1 : 0 }],
      { duration: Math.min(ms, DISSOLVE_FALLBACK_MS), easing: show ? 'cubic-bezier(.2,.8,.2,1)' : 'ease-out', fill: 'both' },
    )
    layers.push(motion)
  }

  const finished = motion.finished
  if (finished && typeof finished.then === 'function') {
    void finished.then(() => {
      if (cleaned) return
      cleanup()
      options.onFinish?.()
    }, () => {})
  }

  return {
    motion,
    cancel: cleanup,
    progress() {
      const t = typeof motion.currentTime === 'number' ? motion.currentTime : 0
      return ms > 0 ? clamp(t / ms) : 1
    },
  }
}

interface ActiveAppear {
  handle: DissolveHandle
  backdropAnim?: Animation
  cancel(): void
}

const activeAppears = new WeakMap<HTMLElement, ActiveAppear>()
const activeGhostsByEl = new WeakMap<HTMLElement, () => void>()
const activeGhostsByKey = new Map<string, () => void>()

function cancelGhost(card: HTMLElement, key?: string): void {
  activeGhostsByEl.get(card)?.()
  if (key) activeGhostsByKey.get(key)?.()
}

function cancelAppear(card: HTMLElement): ActiveAppear | undefined {
  const existing = activeAppears.get(card)
  if (!existing) return undefined
  activeAppears.delete(card)
  existing.cancel()
  return existing
}

export interface ModalDissolveOptions {
  /** Optional dimmed backdrop element (e.g. `.exit-confirm`) to fade smoothly alongside the card. */
  backdrop?: HTMLElement | null
  /** Host `.mira-shell` element for quality / frost / glass-lite checks and ghost mounting. */
  shell?: HTMLElement | null
  /** Optional stable key for ephemeral dialogs (`'vehicle-switcher'`, `'creator-portal'`) so rapid reopen cancels any closing ghost. */
  key?: string
}

/** Play center-outward holographic appear on a centered overlay modal card (`#1693`).
 *  Synchronous no-op when reduced motion, Minimal/Low quality, Flat glass, or ui-frost="off" applies. */
export function appearModal(card: HTMLElement | null | undefined, options: ModalDissolveOptions = {}): void {
  if (!card) return
  cancelGhost(card, options.key)
  cancelAppear(card)
  if (typeof card.animate !== 'function') return
  const shell = options.shell ?? card.closest?.<HTMLElement>('.mira-shell') ?? null
  if (!canHudDissolve(shell)) return
  const strip = hudDissolveStrip(shell, 'radial')
  let backdropAnim: Animation | undefined
  if (options.backdrop && typeof options.backdrop.animate === 'function') {
    backdropAnim = options.backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out', fill: 'none' })
  }
  const handle = dissolveElement(card, {
    mode: 'radial',
    show: true,
    strip,
    duration: MODAL_DISSOLVE_OPEN_MS,
    onFinish: () => {
      if (activeAppears.get(card)?.handle === handle) activeAppears.delete(card)
    },
  })
  activeAppears.set(card, {
    handle,
    backdropAnim,
    cancel() {
      backdropAnim?.cancel()
      handle.cancel()
    },
  })
}

const GHOST_SCROLL_SELECTORS = [
  '[data-scroll-header-body]',
  'section',
  '.report-body',
  '.cp-body',
  '.lobby-spotlight-scroll',
  '.in-play-about-body',
] as const

const GHOST_STYLE_PROPS = [
  'background',
  'backgroundColor',
  'backgroundImage',
  'border',
  'borderRadius',
  'boxShadow',
  'backdropFilter',
  'webkitBackdropFilter',
  'padding',
  'color',
  'gap',
  'gridTemplateColumns',
  'gridTemplateRows',
  'flexDirection',
  'alignItems',
  'justifyContent',
  'justifyItems',
  'textAlign',
] as const

const GHOST_CHILD_SELECTORS = 'strong, p, button, .exit-confirm-actions'
const GHOST_CHILD_PROPS = [
  'font',
  'letterSpacing',
  'textTransform',
  'color',
  'textShadow',
  'margin',
  'padding',
  'minWidth',
  'minHeight',
  'height',
  'border',
  'borderRadius',
  'background',
  'boxShadow',
  'display',
  'gap',
  'alignItems',
  'justifyContent',
  'whiteSpace',
] as const

function copyWrapperDescendantStyles(srcRoot: HTMLElement, dstRoot: HTMLElement): void {
  if (typeof getComputedStyle !== 'function' || typeof srcRoot.querySelectorAll !== 'function') return
  const srcNodes = srcRoot.querySelectorAll<HTMLElement>(GHOST_CHILD_SELECTORS)
  const dstNodes = dstRoot.querySelectorAll<HTMLElement>(GHOST_CHILD_SELECTORS)
  const count = Math.min(srcNodes.length, dstNodes.length)
  for (let i = 0; i < count; i++) {
    const cs = getComputedStyle(srcNodes[i])
    const ds = dstNodes[i].style as unknown as Record<string, string>
    for (const prop of GHOST_CHILD_PROPS) {
      const value = cs[prop as keyof CSSStyleDeclaration]
      if (typeof value === 'string' && value) ds[prop] = value
    }
  }
}

/** Persistent cards can retire in their original wrapper. Other dialogs close synchronously
 *  and leave an inert snapshot to finish the dissolve (#1693). */
export function dissolveModalOut(card: HTMLElement | null | undefined, options: ModalDissolveOptions & {
  /** Hide the inert original on completion, cancellation or when motion is disabled. */
  hideInPlace?: () => void
} = {}): void {
  if (!card) return options.hideInPlace?.()
  const existingAppear = activeAppears.get(card)
  const midProgress = existingAppear ? existingAppear.handle.progress() : 0
  const wasMidAppear = Boolean(existingAppear && midProgress > 0.02 && midProgress < 0.96)
  cancelAppear(card)
  cancelGhost(card, options.key)
  if (typeof document === 'undefined' || typeof card.getBoundingClientRect !== 'function'
    || typeof card.cloneNode !== 'function' || typeof card.animate !== 'function') return options.hideInPlace?.()
  const shell = options.shell ?? card.closest?.<HTMLElement>('.mira-shell') ?? null
  if (!canHudDissolve(shell)) return options.hideInPlace?.()
  const rect = card.getBoundingClientRect()
  if (!(rect.width > 0 && rect.height > 0)) return options.hideInPlace?.()

  const strip = hudDissolveStrip(shell, 'radial')
  const snapshot = options.hideInPlace ? null : mountModalGhost(card, shell, rect, options.backdrop)
  const dispose = () => {
    if (activeGhostsByEl.get(card) !== dispose) return
    activeGhostsByEl.delete(card)
    if (options.key && activeGhostsByKey.get(options.key) === dispose) activeGhostsByKey.delete(options.key)
    handle.cancel()
    snapshot?.remove()
    options.hideInPlace?.()
  }
  const handle = dissolveElement(snapshot?.ghost ?? card, {
    mode: 'radial',
    show: false,
    strip,
    duration: MODAL_DISSOLVE_CLOSE_MS,
    invertOnClose: !wasMidAppear,
    fromProgress: wasMidAppear ? clamp(1 - midProgress) : undefined,
    onFinish: dispose,
  })
  activeGhostsByEl.set(card, dispose)
  if (options.key) activeGhostsByKey.set(options.key, dispose)
}

function mountModalGhost(card: HTMLElement, shell: HTMLElement | null, rect: DOMRect, backdrop?: HTMLElement | null) {
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(card) : null
  const ghost = card.cloneNode(true) as HTMLElement
  ghost.querySelectorAll?.('.hud-dissolve-sparks').forEach(node => node.remove?.())
  if (backdrop) copyWrapperDescendantStyles(card, ghost)
  ghost.removeAttribute('open')
  ghost.removeAttribute('id')
  ghost.querySelectorAll?.('[id]').forEach(node => node.removeAttribute('id'))
  ghost.classList.add('hud-dissolve-ghost')
  ghost.inert = true
  ghost.setAttribute('aria-hidden', 'true')
  if (ghost.dataset) delete ghost.dataset.hudDissolve

  const gs = ghost.style
  if (cs) {
    for (const prop of GHOST_STYLE_PROPS) {
      const value = cs[prop as keyof CSSStyleDeclaration]
      if (typeof value === 'string' && value) (gs as unknown as Record<string, string>)[prop] = value
    }
    gs.display = cs.display && cs.display !== 'none' ? cs.display : 'block'
  } else {
    gs.display = 'block'
  }
  gs.position = 'fixed'
  gs.left = `${rect.left}px`
  gs.top = `${rect.top}px`
  gs.width = `${rect.width}px`
  gs.height = `${rect.height}px`
  gs.margin = '0'
  gs.right = 'auto'
  gs.bottom = 'auto'
  gs.maxWidth = 'none'
  gs.maxHeight = 'none'
  gs.minWidth = '0'
  gs.minHeight = '0'
  gs.transform = 'none'
  gs.translate = 'none'
  gs.boxSizing = 'border-box'
  gs.zIndex = '65'
  gs.pointerEvents = 'none'

  let backdropVeil: HTMLElement | undefined
  let backdropAnim: Animation | undefined
  const mount = shell ?? card.parentElement ?? document.body
  if (typeof getComputedStyle === 'function') {
    const bcs = backdrop
      ? getComputedStyle(backdrop)
      : card.tagName === 'DIALOG' ? getComputedStyle(card, '::backdrop') : null
    const bg = bcs?.backgroundColor
    if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
      backdropVeil = document.createElement('div')
      backdropVeil.className = 'hud-dissolve-backdrop'
      backdropVeil.setAttribute('aria-hidden', 'true')
      backdropVeil.style.background = bg
      mount.append(backdropVeil)
      backdropAnim = backdropVeil.animate([{ opacity: Number(bcs?.opacity) || 1 }, { opacity: 0 }], { duration: 180, easing: 'ease-out', fill: 'both' })
    }
  }

  mount.append(ghost)
  ghost.scrollTop = card.scrollTop
  ghost.scrollLeft = card.scrollLeft
  for (const sel of GHOST_SCROLL_SELECTORS) {
    const src = card.querySelector?.<HTMLElement>(sel)
    const dst = ghost.querySelector?.<HTMLElement>(sel)
    if (src && dst) { dst.scrollTop = src.scrollTop; dst.scrollLeft = src.scrollLeft }
  }

  return {
    ghost,
    remove() {
      backdropAnim?.cancel()
      ghost.remove()
      backdropVeil?.remove()
    },
  }
}

/** Immediately cancel any in-flight modal appear or retiring ghost for `card` / `key` (teardown / dispose). */
export function cancelModalDissolve(card?: HTMLElement | null, key?: string): void {
  if (card) {
    cancelAppear(card)
    cancelGhost(card, key)
  } else if (key) {
    activeGhostsByKey.get(key)?.()
  }
}
