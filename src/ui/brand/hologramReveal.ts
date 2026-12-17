/** The reveal is expressed in surface heights. Positive distance is above its frontier. */
export const HOLOGRAM_TOP = 0.015
export const HOLOGRAM_BOTTOM = -0.095
export const HOLOGRAM_CLEAR = -0.14
/** How far the plane dissolve's grain pushes its frontier, in surface heights (as in bbc8e56). */
export const HOLOGRAM_GRAIN_DEPTH = 0.055
const GRAIN_DEPTH = HOLOGRAM_GRAIN_DEPTH
const MASK_SPAN = HOLOGRAM_TOP - HOLOGRAM_BOTTOM - 0.005
const EDGE_RAMP = 0.03
const ZONE = { offset: 0.025, core: 0.01, outer: 0.06, scanDepth: 0.42 }
const SEAM = { offset: 0.012, width: 0.022, gain: 2.1 }
const SPARK = { offset: 0.042, width: 0.038, threshold: 0.64, peak: 0.90, gain: 2.8 }
const CYAN = [0.76, 0.96, 1] as const

const clamp = (value: number) => Math.max(0, Math.min(1, value))
function smooth(from: number, to: number, x: number): number {
  const t = clamp((x - from) / (to - from))
  return t * t * (3 - 2 * t)
}
const line = (x: number) => Math.exp(-x * x)

export function hologramCoverage(distance: number, grain: number, scan = 1): number {
  if (!Number.isFinite(distance) || distance <= HOLOGRAM_CLEAR) return 0
  if (distance >= HOLOGRAM_TOP) return 1
  const edge = 1 - smooth(HOLOGRAM_TOP - EDGE_RAMP, HOLOGRAM_TOP, distance)
  const zone = (1 - smooth(ZONE.core, ZONE.outer, Math.abs(distance + ZONE.offset))) * edge
  return smooth(HOLOGRAM_BOTTOM, HOLOGRAM_BOTTOM + MASK_SPAN, distance + (grain - 0.5) * GRAIN_DEPTH * edge)
    * (1 - ZONE.scanDepth * (1 - scan) * zone)
}

export function hologramSample(x: number, distance: number): { coverage: number; glow: number } {
  if (!Number.isFinite(x) || !Number.isFinite(distance)) return { coverage: 0, glow: 0 }
  if (distance >= HOLOGRAM_TOP) return { coverage: 1, glow: 0 }
  if (distance <= HOLOGRAM_CLEAR) return { coverage: 0, glow: 0 }
  const detail = 0.5 + 0.5 * Math.sin(x * 247 - distance * 83)
  const scan = 0.5 + 0.5 * Math.sin(distance * 140 + x * 7)
  const grain = 0.5 + 0.27 * Math.sin(x * 63 + distance * 29) + 0.23 * (2 * detail - 1)
  const edge = 1 - smooth(HOLOGRAM_TOP - EDGE_RAMP, HOLOGRAM_TOP, distance)
  const seam = line((distance + SEAM.offset) / SEAM.width)
  const sparks = smooth(SPARK.threshold, SPARK.peak, detail) * line((distance + SPARK.offset) / SPARK.width)
  return { coverage: hologramCoverage(distance, grain, scan), glow: 1 - Math.exp(-(seam * SEAM.gain + sparks * SPARK.gain) * edge) }
}

export function hologramFront(progress: number, bottom: number, top: number): number {
  const hidden = top - HOLOGRAM_CLEAR, visible = bottom - HOLOGRAM_TOP
  return hidden + clamp(Number.isFinite(progress) ? progress : 0) * (visible - hidden)
}

/** Position within a CSS mask three times the pane's height, measured from the top. */
export function hologramMaskPosition(progress: number): number {
  return (0.5 + hologramFront(progress, 0, 1)) * 50
}

export const BANNER_REVEAL_MS = 980
export const BANNER_RETIRE_MS = 350
export const BANNER_REVEAL_EASE = 'cubic-bezier(.333333, 0, .666667, 1)'

let bannerImages: { mask: string; seam: string } | undefined

/** Generate two small reusable alpha fields, without any image requests or animation-time raster work. */
export function bannerHologramImages(): typeof bannerImages {
  if (bannerImages) return bannerImages
  if (typeof CSS === 'undefined' || !CSS.supports('mask-image', 'linear-gradient(white, transparent)') || !CSS.registerProperty) return undefined
  const canvas = document.createElement('canvas')
  canvas.width = 128; canvas.height = 384
  const ctx = canvas.getContext('2d')
  if (!ctx) return undefined
  const matte = ctx.createImageData(canvas.width, canvas.height), light = ctx.createImageData(canvas.width, canvas.height)
  for (let y = 0; y < canvas.height; y++) {
    const distance = 1.5 - 3 * (y + 0.5) / canvas.height
    for (let x = 0; x < canvas.width; x++) {
      const { coverage, glow } = hologramSample((x + 0.5) / canvas.width, distance)
      const i = (y * canvas.width + x) * 4
      matte.data[i + 3] = coverage * 255
      light.data[i] = CYAN[0] * 255; light.data[i + 1] = CYAN[1] * 255; light.data[i + 2] = CYAN[2] * 255
      light.data[i + 3] = glow * 255
    }
  }
  ctx.putImageData(matte, 0, 0)
  const mask = `url(${canvas.toDataURL()})`
  ctx.putImageData(light, 0, 0)
  bannerImages = { mask, seam: `url(${canvas.toDataURL()})` }
  return bannerImages
}

/*
 * The original, time-driven hologram (bbc8e56, Galaxy.ts): two octaves of the lobby shader's
 * value noise drifting in time, a rolling scan, a wide ragged frontier and sparks from the faster
 * octave. The logo draws it live in its shader; the banner plays the same motion from a small atlas
 * of frames generated here at idle, never shipped and never rastered while it animates (#747).
 */
export const ORIGINAL_HOLOGRAM = {
  grain: [[11, 15, 0.55, 0], [30, 44, 1.35, 4.3]] as const, grainMix: 0.62,
  scan: { lines: 140, speed: 11 }, push: 0.44, zone: 0.28, floor: -0.15, seam: 0.06, spark: { offset: 0.06, width: 0.11 },
  front: { from: 1.30, to: -0.30 }, fade: 0.06,
} as const

const fract = (value: number) => value - Math.floor(value)
/** hash(vec3) and noise(vec3) from the lobby shader, corner for corner. */
function cornerHash(x: number, y: number, z: number): number {
  const px = fract(x * 0.3183099 + 0.1) * 17, py = fract(y * 0.3183099 + 0.1) * 17, pz = fract(z * 0.3183099 + 0.1) * 17
  return fract(px * py * pz * (px + py + pz))
}
export function valueNoise(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z)
  let fx = x - ix, fy = y - iy, fz = z - iz
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz)
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  const z0 = (cx: number, cy: number) => lerp(cornerHash(cx, cy, iz), cornerHash(cx, cy, iz + 1), fz)
  return lerp(lerp(z0(ix, iy), z0(ix + 1, iy), fx), lerp(z0(ix, iy + 1), z0(ix + 1, iy + 1), fx), fy)
}

/**
 * The original arrival wipe at one point of the logo, in its own units (height 1): `x` and `v` the
 * point (v up), `seconds` the hologram clock, `wipe` 0 hidden to 1 shown, its frontier from 1.30 to -0.30.
 */
export function originalWipeSample(x: number, v: number, seconds: number, wipe: number): ReturnType<typeof originalBandSample> {
  const o = ORIGINAL_HOLOGRAM.front
  return originalBandSample(x, v, Math.max(0, Math.min(1, v)) - (o.from + (o.to - o.from) * clamp(wipe)), seconds, wipe)
}

/** smootherstep: the logo's arrival ease (opening.ts `smoother`, returningMark over 0.8 s). */
export const smootherstep = (t: number) => { const c = clamp(t); return c * c * c * (c * (c * 6 - 15) + 10) }
/** The logo's arrival wipe lasts RETURN_FADE_SECONDS (opening.ts); the card plays the same clock. */
export const BANNER_HOLOGRAM_MS = 800

/**
 * The card's moving hologram (#747), matched to the logo rather than to the card: one band of the
 * original wipe, a logo height tall and two logo heights wide, centred on the frontier. Grain, scan,
 * seam and sparks keep the logo's size on screen because the band is drawn at the logo's height in
 * CSS pixels (`unit`); it tiles across the card, the noise wrapping at the tile so the seams never show.
 * 36 frames over the 0.8 s reveal (45 a second), each with its own clock, ease and frontier. Three logo
 * heights per tile keeps its repeat from reading as a pattern; two did (a regular bright zig-zag).
 * Above the band the card is shown, below it hidden (biome-banner.css composites the three).
 */
const SLICE_MS = 6
export const BANNER_BAND = { frames: 36, pixelsPerUnit: 96, tileUnits: 3, clockStart: 7.3 } as const
export interface BannerHologramBand { mask: string; light: string; frames: number; tileUnits: number; ratio: number }
/** What one band is made from: the card's shape (logo heights tall) and the band's frames and size. */
export interface BandSpec { key: number; frames: number; pixelsPerUnit: number; tileUnits: number; clockStart: number }
/**
 * Row `row` of frame `k` of a band, written into straight RGBA matte and light pixels at `offset` (the
 * row's first byte). Pure: the same numbers on the main thread and in the worker (hologramBand.worker.ts).
 */
export function fillBandRow(spec: BandSpec, k: number, row: number, matte: Uint8ClampedArray, light: Uint8ClampedArray, offset: number): void {
  const { key, frames, pixelsPerUnit: p, tileUnits, clockStart } = spec, width = p * tileUnits
  const { tau, wipe } = bannerBandFrame(k, frames), seconds = clockStart + tau * BANNER_HOLOGRAM_MS / 1000
  // Pane coordinates in logo heights, v up from the card's top; the frontier at this frame's place
  // on a card `key` logo heights tall.
  const front = bannerBandFront(wipe, key, 1)
  const ahead = 0.5 - (row + 0.5) / p, v = -(front - ahead)
  for (let x = 0; x < width; x++) {
    const { mask, light: lit } = originalBandSample((x + 0.5) / p, v, ahead, seconds, wipe, tileUnits)
    const i = offset + x * 4
    matte[i + 3] = mask * 255
    light[i] = lit[0] * 255; light[i + 1] = lit[1] * 255; light[i + 2] = lit[2] * 255; light[i + 3] = lit[3] * 255
  }
}
/** Where the frontier sits on a card `height` px tall with the logo `unit` px tall, `wipe` 0 to 1, px from its top. */
export function bannerBandFront(wipe: number, height: number, unit: number): number {
  const { from, to } = ORIGINAL_HOLOGRAM.front
  // The logo's front runs from 0.30 above its top to 0.30 below its bottom; the card's does the same.
  return -(from - 1) * unit + clamp(wipe) * (height + (from - 1 - to) * unit)
}
/** Frame k of the reveal: its share of the 0.8 s clock, eased progress and the frontier at its centre. */
export function bannerBandFrame(k: number, frames: number = BANNER_BAND.frames): { tau: number; wipe: number } {
  const tau = (k + 0.5) / frames
  return { tau, wipe: smootherstep(tau) }
}

/** The shader's value noise with its lattice wrapped every `period` cells in x, so a tile repeats seamlessly. */
function tiledNoise(x: number, y: number, z: number, period: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z)
  let fx = x - ix, fy = y - iy, fz = z - iz
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz)
  const x0 = ((ix % period) + period) % period, x1 = (x0 + 1) % period
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  const z0 = (cx: number, cy: number) => lerp(cornerHash(cx, cy, iz), cornerHash(cx, cy, iz + 1), fz)
  return lerp(lerp(z0(x0, iy), z0(x1, iy), fx), lerp(z0(x0, iy + 1), z0(x1, iy + 1), fx), fy)
}

/**
 * One point of the logo's arrival wipe, Galaxy.ts line for line: `x` and `v` the point in logo
 * heights (v up), `ahead` its height above the frontier, `seconds` the hologram clock, `wipe` 0 to 1.
 * Returns the mask and the light the shader puts on the letters there, as one straight-alpha colour
 * that a normal blend lays over the card: the zone's cyan tint (a mix) plus seam and sparks (added).
 */
export function originalBandSample(x: number, v: number, ahead: number, seconds: number, wipe: number, period = 0):
  { mask: number; light: [number, number, number, number] } {
  const o = ORIGINAL_HOLOGRAM
  const noise3 = period ? (a: number, b: number, c: number, cells: number) => tiledNoise(a, b, c, cells) : (a: number, b: number, c: number) => valueNoise(a, b, c)
  const n1 = noise3(x * o.grain[0][0], v * o.grain[0][1], seconds * o.grain[0][2] + o.grain[0][3], period * o.grain[0][0])
  const n2 = noise3(x * o.grain[1][0], v * o.grain[1][1], seconds * o.grain[1][2] + o.grain[1][3], period * o.grain[1][0])
  const grain = n1 * o.grainMix + n2 * (1 - o.grainMix)
  const scan = 0.5 + 0.5 * Math.sin(v * o.scan.lines - seconds * o.scan.speed)
  const noise = grain + (grain * (0.66 + 0.34 * scan) - grain) * 0.55
  const active = Math.sin(clamp(wipe) * Math.PI)
  const distance = ahead + (noise - 0.5) * o.push * active
  const fade = smooth(0, o.fade, wipe)
  const zone = (1 - smooth(0, o.zone, Math.abs(distance))) * active
  const mask = clamp(smooth(o.floor, o.floor + o.zone, distance) * (1 + (0.58 + 0.42 * scan - 1) * zone) * fade)
  const seam = line(distance / o.seam) * active * fade
  const sparks = smooth(0.64, 0.90, n2) * line((distance + o.spark.offset) / o.spark.width) * active * fade
  if (active <= 0.001) return { mask, light: [0, 0, 0, 0] }
  // mark = mix(mark, holoCyan * (0.85 + 0.45 * scan), tint); mark += SPARK_CYAN * (seam * 2.1 + sparks * 2.8)
  const tint = Math.min(0.85, Math.max(0, zone * 0.55 + seam * 0.5)), bright = 0.85 + 0.45 * scan, add = seam * 2.1 + sparks * 2.8
  const lit = HOLO_CYAN.map((c, i) => Math.min(1, c * bright) * tint + CYAN[i] * add)
  // Straight alpha over the card: exact while the light stays under the tint's alpha, else the alpha
  // rises just enough to carry it (the card darkens by its own, already dark, colour times the rise).
  const alpha = Math.min(1, Math.max(tint, ...lit))
  return { mask, light: alpha > 0 ? [Math.min(1, lit[0] / alpha), Math.min(1, lit[1] / alpha), Math.min(1, lit[2] / alpha), alpha] : [0, 0, 0, 0] }
}
const HOLO_CYAN = [0.56 + (1 - 0.56) * 0.28, 0.90 + (0.94 - 0.90) * 0.28, 1 + (0.80 - 1) * 0.28] as const

/** Card height over logo height, the one shape a band depends on (how fast the frontier crosses the grain). */
const ratioKey = (ratio: number) => Math.max(2, Math.min(8, Math.round(Number.isFinite(ratio) ? ratio : 4)))
const bands = new Map<number, BannerHologramBand | 'failed'>()
type Scheduler = (work: (deadline?: IdleDeadline) => void) => void
/**
 * One band generates at a time: its two canvases are the only temporary pair (7.6 MiB). A shape asked
 * for meanwhile waits as `wanted`; a newer one replaces it, so a burst of resizes ends in one band for
 * the last shape. A newer shape also cancels the band in progress once some band is ready (the card
 * keeps the nearest), but never the first one, so a card always gets motion soon.
 */
let active: { key: number; cancelled: boolean; encoding: boolean; releaseCanvases(): void } | undefined
let wanted: { key: number; schedule: Scheduler } | undefined
/** Ready bands kept: this screen's card and one other shape (a rotated phone). Each is 7.6 MiB decoded. */
const KEEP_BANDS = 2

/** The band for a card this many logo heights tall: its own once generated, else the nearest ready one. */
export function bannerHologramBand(ratio: number): BannerHologramBand | undefined {
  const key = ratioKey(ratio)
  let best: BannerHologramBand | undefined, gap = Infinity
  for (const [k, band] of bands) {
    if (typeof band === 'string') continue
    if (Math.abs(k - key) < gap) { gap = Math.abs(k - key); best = band }
  }
  return best
}

/** Bands composite with mask-composite; without it the card keeps the still reveal. */
export function bannerBandSupported(): boolean {
  return typeof CSS !== 'undefined' && typeof document !== 'undefined' && !!CSS.registerProperty &&
    CSS.supports('mask-composite', 'intersect') && CSS.supports('mask-image', 'linear-gradient(white, transparent)')
}

/**
 * Generate the band for this card shape at idle, rows at a time within each idle slice, so opening a
 * card never waits on it (the still reveal stands in until it is ready). Encoded off the main thread
 * (toBlob) and decoded before first use; the canvases are released once encoded.
 */
export function prepareBannerHologram(ratio: number, schedule: Scheduler = idle): void {
  const key = ratioKey(ratio)
  if (!bannerBandSupported()) return
  // Back to a shape that is ready (or failed): nothing to make, and work for any other shape is superseded.
  if (bands.has(key)) { wanted = undefined; if (active) supersede(); return }
  if (active?.key === key) { wanted = undefined; return }
  wanted = { key, schedule }
  if (!active) startNext()
  else supersede()
}
/** Cancel the band in progress for the wanted one, unless it is the first band or already encoding. */
function supersede(): void {
  const anyReady = [...bands.values()].some(band => typeof band !== 'string')
  if (!active || !anyReady || active.encoding) return
  active.cancelled = true
  active.releaseCanvases()
  active = undefined
  startNext()
}
function startNext(): void {
  if (active || !wanted) return
  const { key, schedule } = wanted
  wanted = undefined
  if (!bands.has(key)) generate(key, schedule)
}
function generate(key: number, schedule: Scheduler): void {
  if (workerReady()) { generateInWorker(key, schedule); return }
  generateIdle(key, schedule)
}
/** The band in idle slices on the main thread: the fallback when no worker can make it. */
function generateIdle(key: number, schedule: Scheduler): void {
  const { frames, pixelsPerUnit: p, tileUnits, clockStart } = BANNER_BAND
  const spec: BandSpec = { key, frames, pixelsPerUnit: p, tileUnits, clockStart }
  const width = p * tileUnits
  const matte = document.createElement('canvas'), light = document.createElement('canvas')
  const releaseCanvases = () => { matte.width = matte.height = light.width = light.height = 0 }
  matte.width = light.width = width; matte.height = light.height = p * frames
  const mc = matte.getContext('2d'), lc = light.getContext('2d')
  if (!mc || !lc) { releaseCanvases(); bands.set(key, 'failed'); startNext(); return }
  const job: NonNullable<typeof active> = { key, cancelled: false, encoding: false, releaseCanvases }
  active = job
  const m = mc.createImageData(width, p), l = lc.createImageData(width, p)
  let k = 0, row = 0
  // At most SLICE_MS of rows per idle slice, so a tap that arrives meanwhile waits no longer than that.
  // A cancelled job's last scheduled slice finds it cancelled and does nothing.
  const step = (deadline?: IdleDeadline) => {
    if (job.cancelled) return
    const until = performance.now() + SLICE_MS
    do {
      fillBandRow(spec, k, row, m.data, l.data, row * width * 4)
      if (++row === p) {
        mc.putImageData(m, 0, k * p); lc.putImageData(l, 0, k * p)
        row = 0
        if (++k === frames) { void finish(); return }
      }
      // A slice the browser ran because its timeout passed (no idle period came, as in a lobby that
      // animates every frame) has no idle time left to read: it spends the wall-clock budget, or it
      // would do one row per 400 ms and a band would take minutes (#747). A real idle period still
      // stops when it runs out.
    } while (performance.now() < until && (!deadline || deadline.didTimeout || deadline.timeRemaining() > 1))
    schedule(step)
  }
  // Encoding is never cancelled: a newer shape waits the few milliseconds it takes.
  const finish = async () => {
    job.encoding = true
    const urls: string[] = []
    try {
      for (const canvas of [matte, light]) urls.push(await encode(canvas))
      store(key, { mask: `url(${urls[0]})`, light: `url(${urls[1]})`, frames, tileUnits, ratio: key })
    } catch {
      // A band that failed to encode or decode is never stored; the still reveal stays in its place.
      for (const url of urls) release(url)
      bands.set(key, 'failed')
    } finally {
      releaseCanvases()
      if (active === job) active = undefined
      startNext()
    }
  }
  schedule(step)
}
/**
 * Background preparation (#747): a module worker makes the same band (fillBandRow) on an
 * OffscreenCanvas from the moment the lobby starts, so it is ready before the opening can be skipped,
 * and the main thread only decodes the two images. Still one band in flight: a superseded band's
 * worker is terminated. A worker that cannot start (no OffscreenCanvas, a policy that forbids it), errs
 * or runs past WORKER_LIMIT_MS hands this band to the idle slices and is not tried again this visit.
 */
const WORKER_LIMIT_MS = 6000
let workerBroken = false
function workerReady(): boolean {
  return !workerBroken && typeof Worker === 'function' && typeof OffscreenCanvas === 'function' &&
    typeof OffscreenCanvas.prototype.convertToBlob === 'function'
}
function generateInWorker(key: number, schedule: Scheduler): void {
  const { frames, pixelsPerUnit, tileUnits, clockStart } = BANNER_BAND
  const spec: BandSpec = { key, frames, pixelsPerUnit, tileUnits, clockStart }
  let worker: Worker
  try {
    worker = new Worker(new URL('./hologramBand.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    workerBroken = true; generateIdle(key, schedule); return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; worker.onmessage = worker.onerror = worker.onmessageerror = null; worker.terminate() }
  const job: NonNullable<typeof active> = { key, cancelled: false, encoding: false, releaseCanvases: stop }
  active = job
  // The worker gave up: the idle slices make this band instead, still the only one in flight.
  const fallBack = () => {
    stop(); workerBroken = true
    if (job.cancelled || active !== job) return
    active = undefined
    generateIdle(key, schedule)
  }
  timer = setTimeout(fallBack, WORKER_LIMIT_MS)
  worker.onerror = event => { event.preventDefault?.(); fallBack() }
  worker.onmessageerror = fallBack
  worker.onmessage = async (event: MessageEvent<{ mask?: Blob; light?: Blob; error?: string }>) => {
    const { mask, light } = event.data ?? {}
    if (!(mask instanceof Blob) || !(light instanceof Blob)) { fallBack(); return }
    stop()
    if (job.cancelled) return
    job.encoding = true
    const urls: string[] = []
    try {
      for (const blob of [mask, light]) urls.push(await decoded(URL.createObjectURL(blob)))
      store(key, { mask: `url(${urls[0]})`, light: `url(${urls[1]})`, frames, tileUnits, ratio: key })
    } catch {
      for (const url of urls) release(url)
      bands.set(key, 'failed')
    } finally {
      if (active === job) active = undefined
      startNext()
    }
  }
  worker.postMessage(spec)
}
/** Keep the new band and the ready ones nearest its shape; the farthest go (their images once no card shows them). */
function store(key: number, band: BannerHologramBand): void {
  bands.delete(key)
  bands.set(key, band)
  const ready = ([...bands].filter(([, b]) => typeof b !== 'string') as [number, BannerHologramBand][])
    .sort(([a], [b]) => Math.abs(a - key) - Math.abs(b - key))
  for (const [k, old] of ready.slice(KEEP_BANDS)) {
    bands.delete(k)
    for (const image of [old.mask, old.light]) release(image.slice(4, -1))
  }
}
/** Revoke a band image once no card shows it: a revealing or retiring card keeps its own until done. */
function release(url: string): void {
  if (!url.startsWith('blob:')) return
  const inUse = () => typeof document !== 'undefined' && !!document.querySelector?.(`.biome-pane[style*="${url}"]`)
  const later = () => inUse() ? setTimeout(later, 1000) : URL.revokeObjectURL(url)
  setTimeout(later, 1000)
}
async function encode(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>(done => canvas.toBlob ? canvas.toBlob(done, 'image/png') : done(null))
  return decoded(blob ? URL.createObjectURL(blob) : canvas.toDataURL())
}
/** The image at `url`, decoded before first use; released and rethrown if it cannot be. */
async function decoded(url: string): Promise<string> {
  if (typeof Image === 'function') {
    const image = new Image()
    image.src = url
    try { await image.decode() } catch (error) { release(url); throw error }
  }
  return url
}
function idle(work: (deadline?: IdleDeadline) => void): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(deadline => work(deadline), { timeout: 400 })
  else setTimeout(() => work(), 16)
}
