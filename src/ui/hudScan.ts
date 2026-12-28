import { levelNumber, qualityLevel } from '../core/quality'
import { BANNER_BAND, ORIGINAL_HOLOGRAM, valueNoise } from './brand/hologramBand'
import './hud-scan.css'

const duration = 280
const width = 224, height = 160, frames = 17
type Strip = { mask: string; sparks: string }
let strip: Strip | undefined
let pending = false

/** Shell writes the legacy glass tier to data-gfx (2 for High through Ultra,
 * 0 under load). Only gfx.quality distinguishes all six player choices. */
export function hudScanAllowed(root: DOMStringMap, shell: DOMStringMap, reduced: boolean, touch: boolean, quality: number): boolean {
  return !reduced && !touch && root.glassMaterial === 'holodeck'
    && quality >= 3 && Number(root.gfx) >= 2
    && root.driveGlass !== 'shed' && shell.uiFrost !== 'off'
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
