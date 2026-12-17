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

// GLSL and the banner texture evaluate the same frontier, with the same shared bounds.
export const HOLOGRAM_REVEAL_GLSL = `
vec4 hologramReveal(float x, float d, out float scan) {
  if (d >= ${HOLOGRAM_TOP.toFixed(3)}) { scan = 1.0; return vec4(1.0, 0.0, 0.0, 0.0); }
  if (d <= ${HOLOGRAM_CLEAR.toFixed(3)}) { scan = 0.0; return vec4(0.0); }
  float detail = 0.5 + 0.5 * sin(x * 247.0 - d * 83.0);
  scan = 0.5 + 0.5 * sin(d * 140.0 + x * 7.0);
  float grain = 0.5 + 0.27 * sin(x * 63.0 + d * 29.0) + 0.23 * (2.0 * detail - 1.0);
  float edge = 1.0 - smoothstep(${(HOLOGRAM_TOP - EDGE_RAMP).toFixed(3)}, ${HOLOGRAM_TOP.toFixed(3)}, d);
  float zone = (1.0 - smoothstep(${ZONE.core}, ${ZONE.outer}, abs(d + ${ZONE.offset}))) * edge;
  float shifted = d + (grain - 0.5) * ${GRAIN_DEPTH.toFixed(3)} * edge;
  float coverage = smoothstep(${HOLOGRAM_BOTTOM.toFixed(3)}, ${(HOLOGRAM_BOTTOM + MASK_SPAN).toFixed(3)}, shifted)
    * (1.0 - ${ZONE.scanDepth} * (1.0 - scan) * zone);
  float seamLine = (d + ${SEAM.offset}) / ${SEAM.width}, sparkLine = (d + ${SPARK.offset}) / ${SPARK.width};
  float seam = exp(-seamLine * seamLine) * edge;
  float sparks = smoothstep(${SPARK.threshold}, ${SPARK.peak}, detail) * exp(-sparkLine * sparkLine) * edge;
  return vec4(coverage, zone, seam, sparks);
}
const vec3 HOLOGRAM_CYAN = vec3(${CYAN.map(value => value.toFixed(2)).join(', ')});
const vec2 HOLOGRAM_GAIN = vec2(${SEAM.gain.toFixed(1)}, ${SPARK.gain.toFixed(1)});
`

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
 * The original arrival wipe at one point of a surface, in the logo's own units (height 1): `x` and
 * `v` the point (v up), `seconds` the hologram clock, `wipe` 0 hidden to 1 shown. Mask and glow as
 * the shader computes them; the glow adds the scan-lit zone the shader tints toward cyan.
 */
export function originalWipeSample(x: number, v: number, seconds: number, wipe: number): { mask: number; glow: number } {
  const o = ORIGINAL_HOLOGRAM
  const n1 = valueNoise(x * o.grain[0][0], v * o.grain[0][1], seconds * o.grain[0][2] + o.grain[0][3])
  const n2 = valueNoise(x * o.grain[1][0], v * o.grain[1][1], seconds * o.grain[1][2] + o.grain[1][3])
  const grain = n1 * o.grainMix + n2 * (1 - o.grainMix)
  const scan = 0.5 + 0.5 * Math.sin(v * o.scan.lines - seconds * o.scan.speed)
  const noise = grain + (grain * (0.66 + 0.34 * scan) - grain) * 0.55
  const active = Math.sin(wipe * Math.PI)
  const front = o.front.from + (o.front.to - o.front.from) * wipe
  const distance = (Math.max(0, Math.min(1, v)) + (noise - 0.5) * o.push * active) - front
  const fade = smooth(0, o.fade, wipe)
  const zone = (1 - smooth(0, o.zone, Math.abs(distance))) * active
  const mask = smooth(o.floor, o.floor + o.zone, distance) * (1 + (0.58 + 0.42 * scan - 1) * zone) * fade
  const seam = line(distance / o.seam) * active * fade
  const sparks = smooth(0.64, 0.90, n2) * line((distance + o.spark.offset) / o.spark.width) * active * fade
  return { mask, glow: 1 - Math.exp(-(seam * 2.1 + sparks * 2.8 + zone * 0.55 * scan * 0.6)) }
}

/** The banner's original-hologram frames: one atlas row of `frames` panes, each three pane heights tall. */
export interface BannerHologramAtlas { mask: string; seam: string; frames: number }
export const BANNER_ATLAS = { frames: 14, width: 160, paneHeight: 64, clockStart: 7.3 } as const
/** Mask position (CSS %, from the top) that puts the original wipe's frontier at `wipe` on the pane. */
export function originalMaskPosition(wipe: number): number {
  const o = ORIGINAL_HOLOGRAM.front
  return ((o.from + (o.to - o.from) * clamp(wipe)) + 0.5) * 50
}
/** The reveal's ease, cubic-bezier(1/3, 0, 2/3, 1), is exactly smoothstep. */
export const revealEase = (t: number) => { const c = clamp(t); return c * c * (3 - 2 * c) }

const atlases = new Map<number, BannerHologramAtlas | 'pending'>()
const aspectKey = (aspect: number) => Math.max(0.5, Math.min(4, Math.round(aspect * 2) / 2))

/** The atlas for a pane of this width:height, once generated; undefined until then. */
export function bannerHologramAtlas(aspect: number): BannerHologramAtlas | undefined {
  const atlas = atlases.get(aspectKey(aspect))
  return atlas && atlas !== 'pending' ? atlas : undefined
}

/**
 * Generate the atlas for this aspect in idle time, a frame per idle slice, so opening a card never
 * waits on it (the static reveal stands in until it is ready). Each frame k is the original wipe at
 * the moment the reveal shows it: clock (k + 1/2) / frames of BANNER_REVEAL_MS, frontier at that
 * moment's eased position, grain pinned to the pane rather than to the moving mask.
 */
export function prepareBannerHologram(aspect: number, schedule: (work: () => void) => void = idle): void {
  const key = aspectKey(aspect)
  if (atlases.has(key) || typeof document === 'undefined') return
  if (typeof CSS === 'undefined' || !CSS.supports('mask-image', 'linear-gradient(white, transparent)') || !CSS.registerProperty) return
  const { frames, width, paneHeight, clockStart } = BANNER_ATLAS
  const height = paneHeight * 3
  const matte = document.createElement('canvas'), light = document.createElement('canvas')
  matte.width = light.width = width * frames; matte.height = light.height = height
  const mc = matte.getContext('2d'), lc = light.getContext('2d')
  if (!mc || !lc) return
  atlases.set(key, 'pending')
  let k = 0
  const step = () => {
    const tau = (k + 0.5) / frames, wipe = revealEase(tau), seconds = clockStart + tau * BANNER_REVEAL_MS / 1000
    const front = ORIGINAL_HOLOGRAM.front.from + (ORIGINAL_HOLOGRAM.front.to - ORIGINAL_HOLOGRAM.front.from) * wipe
    const m = mc.createImageData(width, height), l = lc.createImageData(width, height)
    for (let y = 0; y < height; y++) {
      // Mask row y sits at pane height v once the mask is positioned for this frame's frontier.
      const distance = 1.5 - 3 * (y + 0.5) / height, v = distance + front
      for (let x = 0; x < width; x++) {
        const { mask, glow } = originalWipeSample((x + 0.5) / width * key, v, seconds, wipe)
        const i = (y * width + x) * 4
        m.data[i + 3] = clamp(mask) * 255
        l.data[i] = CYAN[0] * 255; l.data[i + 1] = CYAN[1] * 255; l.data[i + 2] = CYAN[2] * 255
        l.data[i + 3] = clamp(glow) * 255
      }
    }
    mc.putImageData(m, k * width, 0); lc.putImageData(l, k * width, 0)
    if (++k < frames) { schedule(step); return }
    atlases.set(key, { mask: `url(${matte.toDataURL()})`, seam: `url(${light.toDataURL()})`, frames })
  }
  schedule(step)
}
function idle(work: () => void): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => work(), { timeout: 400 })
  else setTimeout(work, 16)
}
