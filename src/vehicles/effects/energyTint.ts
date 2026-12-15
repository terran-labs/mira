/**
 * Shared energy-field tint selector for Zorbs, glowing canopies, force fields, wingtip trails,
 * thruster plumes, and materialization effects (#541, #558).
 *
 * When `fx.luminousEnergy` is 0 (production default), preserves exact #541 behaviour: skips
 * black/near-black channels and selects the first non-black channel unmodified, falling back
 * to electric cyan when every channel is near-black.
 *
 * When `fx.luminousEnergy > 0` (beta preview), scores the full `[accent, body, trim]` vehicle
 * palette in sRGB/HSL space to choose the brightest chromatic luminous channel, and lifts dark
 * or muted hues (such as Omega's Neptune Blue or dark navy/crimson) to a guaranteed glowing
 * energy lightness and saturation floor while falling back to electric cyan for achromatic
 * palettes.
 */
import * as THREE from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import { fxLuminousEnergy } from '../../../shared/previewParams'

/** Luminous electric cyan fallback used when every vehicle channel is dark or achromatic. */
export const DEFAULT_ENERGY_TINT = '#49e6ff'

/**
 * Thresholds in linear RGB space below which a channel reads as black / charcoal rather than
 * a luminous hue (#541 production path).
 */
const MIN_ENERGY_LUMA = 0.035
const MIN_ENERGY_PEAK = 0.055

/**
 * Chromaticity and luminous energy floor thresholds in perceptual sRGB space (#558).
 * Channels below MIN_LUMINOUS_CHROMA or MIN_LUMINOUS_SAT read as grey/steel/charcoal rather
 * than a distinct hue; valid chromatic channels below TARGET_LUMINOUS_L / TARGET_LUMINOUS_S
 * keep their exact hue and are lifted into a glowing energy band.
 */
const MIN_LUMINOUS_CHROMA = 0.06
const MIN_LUMINOUS_SAT = 0.18
const TARGET_LUMINOUS_L = 0.58
const TARGET_LUMINOUS_S = 0.84

const _scratch = new THREE.Color()
const _srgb = new THREE.Color()
const _base = new THREE.Color()
const _target = new THREE.Color()
const _hsl = { h: 0, s: 0, l: 0 }

const sharedLuminousEnergy = uniform(0).setGroup(renderGroup).onRenderUpdate(() => {
  const v = Number(fxLuminousEnergy.value)
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
})

/** Live render-group uniform (0..1) tracking `fx.luminousEnergy` for energy/force-field shaders (#558). */
export function luminousEnergyNode() {
  return sharedLuminousEnergy
}

/** True when `color` is black or near-black in linear perceived luminance and peak channel. */
export function isDarkEnergyColor(color: THREE.ColorRepresentation): boolean {
  _scratch.set(color)
  const r = _scratch.r
  const g = _scratch.g
  const b = _scratch.b
  if (!Number.isFinite(r + g + b)) return true
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const peak = Math.max(r, g, b)
  return luma < MIN_ENERGY_LUMA && peak < MIN_ENERGY_PEAK
}

function tryHex(color: THREE.ColorRepresentation | null | undefined): string | null {
  if (color === null || color === undefined || color === '') return null
  try {
    if (isDarkEnergyColor(color)) return null
    return `#${_scratch.getHexString()}`
  } catch {
    return null
  }
}

function pickBaselineEnergyTint(
  preferred: THREE.ColorRepresentation | null | undefined,
  fallbackColors: readonly (THREE.ColorRepresentation | null | undefined)[],
): string {
  const primary = tryHex(preferred)
  if (primary) return primary
  for (let i = 0; i < fallbackColors.length; i++) {
    const candidate = tryHex(fallbackColors[i])
    if (candidate) return candidate
  }
  return DEFAULT_ENERGY_TINT
}

interface ScoredCandidate {
  hex: string
  h: number
  s: number
  l: number
  chroma: number
  score: number
}

function scoreCandidate(color: THREE.ColorRepresentation | null | undefined, isPreferred: boolean): ScoredCandidate | null {
  if (color === null || color === undefined || color === '') return null
  try {
    _scratch.set(color)
  } catch {
    return null
  }
  if (!Number.isFinite(_scratch.r + _scratch.g + _scratch.b)) return null
  // Convert linear working RGB to perceptual sRGB for chroma, saturation, and lightness scoring.
  _srgb.copy(_scratch).convertLinearToSRGB()
  const sr = Math.min(1, Math.max(0, _srgb.r))
  const sg = Math.min(1, Math.max(0, _srgb.g))
  const sb = Math.min(1, Math.max(0, _srgb.b))
  const maxC = Math.max(sr, sg, sb)
  const minC = Math.min(sr, sg, sb)
  const chroma = maxC - minC
  const l = 0.5 * (maxC + minC)
  const s = chroma <= 1e-6 ? 0 : chroma / Math.max(1e-6, 1 - Math.abs(2 * l - 1))
  _scratch.getHSL(_hsl, THREE.SRGBColorSpace)
  const chromatic = chroma >= MIN_LUMINOUS_CHROMA && s >= MIN_LUMINOUS_SAT
  // Reward bright chromatic channels strongly; give preferred accent a small tie-break edge
  // so an already-vivid accent wins over an equally vivid body paint.
  const score = chromatic
    ? chroma * (0.45 + 0.55 * maxC) + 0.12 * maxC + (isPreferred ? 0.03 : 0)
    : -1
  return { hex: `#${_scratch.getHexString()}`, h: _hsl.h, s, l, chroma, score }
}

/**
 * Full-palette luminous energy tint picker (#558): evaluates `[preferred, ...fallbackColors]`,
 * chooses the brightest chromatic channel, and lifts dull/dark hues to a glowing energy floor.
 * Falls back to `DEFAULT_ENERGY_TINT` (`#49e6ff`) when every channel is dark or achromatic.
 */
export function pickLuminousEnergyTint(
  preferred: THREE.ColorRepresentation | null | undefined,
  fallbackColors: readonly (THREE.ColorRepresentation | null | undefined)[] = [],
): string {
  let best: ScoredCandidate | null = null
  const first = scoreCandidate(preferred, true)
  if (first && first.score >= 0) best = first
  for (let i = 0; i < fallbackColors.length; i++) {
    const c = scoreCandidate(fallbackColors[i], false)
    if (c && c.score > (best?.score ?? -1)) best = c
  }
  if (!best) return DEFAULT_ENERGY_TINT
  const nextS = Math.max(best.s, TARGET_LUMINOUS_S)
  const nextL = Math.max(best.l, TARGET_LUMINOUS_L)
  if (nextS <= best.s + 1e-4 && nextL <= best.l + 1e-4) return best.hex
  _target.setHSL(best.h, nextS, nextL, THREE.SRGBColorSpace)
  return `#${_target.getHexString()}`
}

/**
 * Choose a luminous `#rrggbb` tint for a Zorb, force field, wingtip trail, thruster, or
 * materialization effect.
 *
 * When `fx.luminousEnergy` is 0 (production default), preserves exact #541 behaviour.
 * When `fx.luminousEnergy > 0` (beta preview), uses `pickLuminousEnergyTint` (blending smoothly
 * across 0..1 when set to an intermediate value).
 */
export function pickEnergyTint(
  preferred: THREE.ColorRepresentation | null | undefined,
  fallbackColors: readonly (THREE.ColorRepresentation | null | undefined)[] = [],
): string {
  const raw = Number(fxLuminousEnergy.value)
  const strength = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0
  if (strength <= 0) return pickBaselineEnergyTint(preferred, fallbackColors)
  const luminous = pickLuminousEnergyTint(preferred, fallbackColors)
  if (strength >= 0.999) return luminous
  const baseline = pickBaselineEnergyTint(preferred, fallbackColors)
  _base.set(baseline)
  _target.set(luminous)
  _base.lerp(_target, strength)
  return `#${_base.getHexString()}`
}

/** Convenience wrapper writing the resolved energy tint into `out` (or a new `THREE.Color`). */
export function pickEnergyColor(
  preferred: THREE.ColorRepresentation | null | undefined,
  fallbackColors: readonly (THREE.ColorRepresentation | null | undefined)[] = [],
  out = new THREE.Color(),
): THREE.Color {
  return out.set(pickEnergyTint(preferred, fallbackColors))
}
