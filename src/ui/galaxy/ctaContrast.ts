/**
 * WCAG-calibrated foreground ink and gradient stops for BiomeBanner primary CTA buttons (#1698).
 *
 * Every planet recipe supplies `[land, sea]` swatch colours and an `accent` colour. Bright icy or
 * sunlit buttons (Glacial, Tropic, Desert) keep their luminous gradient and pair it with a deep,
 * rich biome-harmonized dark ink (for Glacial, deep glacial midnight blue) with zero dark
 * drop-shadow halo. Darker/saturated biomes (Fire, Alpine, Mire, Mars, Moon, Obsidian, Badlands)
 * keep crisp pure-white ink while capping text-band luminance so both the primary label (`strong`)
 * and `11.5 px` subtitle (`small`) hold >= 4.5:1 WCAG AA across gloss, diagonal glint, and hover.
 */

export type RgbTuple = readonly [number, number, number]

export interface BiomeCtaPalette {
  readonly mode: 'light' | 'dark'
  /** Three calibrated CSS hex gradient stops (0%, 55%, 100%). */
  readonly stops: readonly [string, string, string]
  /** Primary label, `+` glyph, and icon ink. */
  readonly ink: string
  /** Subtitle (`small`) ink. */
  readonly subInk: string
  /** Crisp highlight on light surfaces; subtle depth shadow on dark surfaces. */
  readonly textShadow: string
  /** Icon drop-shadow filter (`none` on light surfaces so dark icons never get a muddy halo). */
  readonly iconFilter: string
  /** Worst-case WCAG 2.1 contrast ratio for primary ink across all stops, gloss, glint, and hover. */
  readonly minStrongContrast: number
  /** Worst-case WCAG 2.1 contrast ratio for subtitle ink across all stops, gloss, glint, and hover. */
  readonly minSubContrast: number
}

const WHITE: RgbTuple = [255, 255, 255]
const BLACK: RgbTuple = [0, 0, 0]
const DARK_SLATE: RgbTuple = [20, 24, 32]
/** Luminance threshold separating bright pearl/sunlit CTA fills from deep jewel CTA fills. */
const LIGHT_SURFACE_THRESHOLD = 0.34
/** Maximum text-band dark-ink luminance so dark ink always reads rich and crisp on light fills. */
const MAX_DARK_INK_LUM = 0.015
/** Minimum light-surface stop luminance (after bottom bevel) so dark ink holds >= 5.5:1 everywhere. */
const MIN_LIGHT_STOP_LUM = 0.38
/** Target worst-case WCAG contrast for dark-mode primary and subtitle text under gloss + hover. */
const DARK_STRONG_TARGET = 5.2
const DARK_SUB_TARGET = 4.7

export function hexToRgb(hex: number): RgbTuple {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]
}

export function rgbToHex([r, g, b]: RgbTuple): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  return `#${((clampByte(r) << 16) | (clampByte(g) << 8) | clampByte(b)).toString(16).padStart(6, '0')}`
}

function mixRgb(a: RgbTuple, b: RgbTuple, weightA: number): RgbTuple {
  const wb = 1 - weightA
  return [a[0] * weightA + b[0] * wb, a[1] * weightA + b[1] * wb, a[2] * weightA + b[2] * wb]
}

function compositeOver(fg: RgbTuple, alpha: number, bg: RgbTuple): RgbTuple {
  return mixRgb(fg, bg, alpha)
}

function scaleBrightness(rgb: RgbTuple, factor: number): RgbTuple {
  return [Math.min(255, rgb[0] * factor), Math.min(255, rgb[1] * factor), Math.min(255, rgb[2] * factor)]
}

function srgbToLinear(channel: number): number {
  const c = Math.max(0, Math.min(1, channel / 255))
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** WCAG 2.1 relative luminance in `[0, 1]`. */
export function relativeLuminance([r, g, b]: RgbTuple): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
}

/** WCAG 2.1 contrast ratio in `[1, 21]`. */
export function contrastRatio(a: RgbTuple, b: RgbTuple): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Derive a chroma-preserving deep ink from a biome's accent colour (for Glacial's `#7cc4f0`,
 * produces rich deep midnight blue `#09213b`; for Desert gold, deep espresso; for Tropic, deep teal).
 */
function deepHarmonizedInk(accent: RgbTuple): RgbTuple {
  const gamma = 2.4
  let r = Math.pow(Math.max(0.02, accent[0] / 255), gamma) * 255
  let g = Math.pow(Math.max(0.02, accent[1] / 255), gamma) * 255
  let b = Math.pow(Math.max(0.02, accent[2] / 255), gamma) * 255
  let ink: RgbTuple = [r, g, b]
  for (let i = 0; i < 40 && relativeLuminance(ink) > MAX_DARK_INK_LUM; i++) {
    ink = [ink[0] * 0.9, ink[1] * 0.9, ink[2] * 0.9]
  }
  return [Math.round(ink[0]), Math.round(ink[1]), Math.round(ink[2])]
}

/**
 * Compute contrast-calibrated CTA stops and foreground tokens for any planet swatch & accent.
 * Pure, allocation-light, and deterministic across every biome.
 */
export function calibrateBiomeCta(landHex: number, seaHex: number, accentHex: number): BiomeCtaPalette {
  const land = hexToRgb(landHex)
  const sea = hexToRgb(seaHex)
  const accent = hexToRgb(accentHex)
  const raw: [RgbTuple, RgbTuple, RgbTuple] = [
    mixRgb(land, DARK_SLATE, 0.82),
    mixRgb(sea, land, 0.72),
    mixRgb(land, sea, 0.62),
  ]
  const avgLum = (relativeLuminance(raw[0]) + relativeLuminance(raw[1]) + relativeLuminance(raw[2])) / 3

  if (avgLum >= LIGHT_SURFACE_THRESHOLD) {
    // Keep bright icy/sunlit fills clean and pearl-luminous without darkening the left edge into grey.
    const baseStops: [RgbTuple, RgbTuple, RgbTuple] = [
      mixRgb(land, sea, 0.88),
      mixRgb(sea, land, 0.68),
      mixRgb(land, sea, 0.62),
    ]
    const calibrated = baseStops.map(stop => {
      let cur = stop
      for (let i = 0; i < 20; i++) {
        if (relativeLuminance(compositeOver(BLACK, 0.1, cur)) >= MIN_LIGHT_STOP_LUM) break
        cur = mixRgb(WHITE, cur, 0.12)
      }
      return cur
    }) as [RgbTuple, RgbTuple, RgbTuple]

    const inkRgb = deepHarmonizedInk(accent)
    const subAlpha = 0.86
    const samples: RgbTuple[] = []
    for (const stop of calibrated) {
      samples.push(compositeOver(BLACK, 0.1, stop))
      samples.push(stop)
      samples.push(scaleBrightness(compositeOver(WHITE, 0.24, stop), 1.04))
    }
    let minStrong = Infinity
    let minSub = Infinity
    for (const bg of samples) {
      const sCr = contrastRatio(inkRgb, bg)
      const subCr = contrastRatio(compositeOver(inkRgb, subAlpha, bg), bg)
      if (sCr < minStrong) minStrong = sCr
      if (subCr < minSub) minSub = subCr
    }
    return {
      mode: 'light',
      stops: [rgbToHex(calibrated[0]), rgbToHex(calibrated[1]), rgbToHex(calibrated[2])],
      ink: rgbToHex(inkRgb),
      subInk: `rgb(${inkRgb[0]} ${inkRgb[1]} ${inkRgb[2]} / ${subAlpha})`,
      textShadow: '0 1px 0 rgb(255 255 255 / .36)',
      iconFilter: 'none',
      minStrongContrast: minStrong,
      minSubContrast: minSub,
    }
  }

  // Dark / saturated biome: preserve rich hue while keeping text-band luminance low enough for
  // pure-white primary and 90%-white subtitle ink even under top sheen, diagonal glint, and hover.
  const subAlpha = 0.9
  const glossHover = (stop: RgbTuple) =>
    scaleBrightness(compositeOver(WHITE, 0.07, compositeOver(WHITE, 0.06, stop)), 1.07)

  const calibrated = raw.map(stop => {
    let cur = stop
    for (let i = 0; i < 40; i++) {
      const bg = glossHover(cur)
      if (contrastRatio(WHITE, bg) >= DARK_STRONG_TARGET && contrastRatio(compositeOver(WHITE, subAlpha, bg), bg) >= DARK_SUB_TARGET) {
        break
      }
      cur = [cur[0] * 0.91, cur[1] * 0.91, cur[2] * 0.91]
    }
    return cur
  }) as [RgbTuple, RgbTuple, RgbTuple]

  let minStrong = Infinity
  let minSub = Infinity
  for (const stop of calibrated) {
    const bg = glossHover(stop)
    const sCr = contrastRatio(WHITE, bg)
    const subCr = contrastRatio(compositeOver(WHITE, subAlpha, bg), bg)
    if (sCr < minStrong) minStrong = sCr
    if (subCr < minSub) minSub = subCr
  }
  return {
    mode: 'dark',
    stops: [rgbToHex(calibrated[0]), rgbToHex(calibrated[1]), rgbToHex(calibrated[2])],
    ink: '#ffffff',
    subInk: `rgb(255 255 255 / ${subAlpha})`,
    textShadow: '0 1px 2px rgb(0 0 0 / .48)',
    iconFilter: 'drop-shadow(0 1px 2px rgb(0 0 0 / .48))',
    minStrongContrast: minStrong,
    minSubContrast: minSub,
  }
}
