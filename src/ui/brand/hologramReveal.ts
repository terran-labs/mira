/** The reveal is expressed in surface heights. Positive distance is above its frontier. */
export const HOLOGRAM_TOP = 0.015
export const HOLOGRAM_BOTTOM = -0.095
export const HOLOGRAM_CLEAR = -0.14
const GRAIN_DEPTH = 0.055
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
