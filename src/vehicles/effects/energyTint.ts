/**
 * Shared energy-field tint selector for Zorbs, glowing canopies, and force fields (#541).
 *
 * When a vehicle's preferred accent channel is black or near-black (such as Omega's black
 * exterior trim or a dark custom accent), energy fields should not turn muddy or invisible black.
 * This helper skips black/near-black channels and selects the vehicle's next luminous channel
 * (e.g. Neptune Blue body paint, or a bright 3rd trim channel from #529), falling back to
 * electric cyan when every vehicle channel is painted black.
 */
import * as THREE from 'three/webgpu'

/** Luminous electric cyan fallback used when every vehicle channel is black or near-black. */
export const DEFAULT_ENERGY_TINT = '#49e6ff'

/**
 * Thresholds in linear RGB space below which a channel reads as black / charcoal rather than
 * a luminous hue. Rich saturated colors such as Omega's Neptune Blue (#1f4b8e -> linear max
 * ~0.27, luma ~0.073) clear these comfortably; black/charcoal trim (#0c0e11, #1e2024 -> max
 * <= 0.017) is rejected.
 */
const MIN_ENERGY_LUMA = 0.035
const MIN_ENERGY_PEAK = 0.055

const _scratch = new THREE.Color()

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

/**
 * Choose a luminous `#rrggbb` tint for a Zorb or force field.
 * Uses `preferred` when it is not black/near-black, else the first luminous color in
 * `fallbackColors` (compatible with 2-channel `[body]` and 3-channel `[body, trim]` #529),
 * else `DEFAULT_ENERGY_TINT` (`#49e6ff`).
 */
export function pickEnergyTint(
  preferred: THREE.ColorRepresentation | null | undefined,
  fallbackColors: readonly (THREE.ColorRepresentation | null | undefined)[] = [],
): string {
  const primary = tryHex(preferred)
  if (primary) return primary
  for (let i = 0; i < fallbackColors.length; i++) {
    const candidate = tryHex(fallbackColors[i])
    if (candidate) return candidate
  }
  return DEFAULT_ENERGY_TINT
}

/** Convenience wrapper writing the resolved energy tint into `out` (or a new `THREE.Color`). */
export function pickEnergyColor(
  preferred: THREE.ColorRepresentation | null | undefined,
  fallbackColors: readonly (THREE.ColorRepresentation | null | undefined)[] = [],
  out = new THREE.Color(),
): THREE.Color {
  return out.set(pickEnergyTint(preferred, fallbackColors))
}
