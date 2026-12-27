/**
 * Modest celebration-palette holiday lamps for Space Bases on active calendar nights (#1282, #1088, #1264).
 *
 * Canon (#1088, "They are good neighbours"):
 *   "They saw lamps go up at the space bases on certain nights and thought it only polite
 *    to join in. Now they do it better than we do."
 *
 * Design:
 *   - Reads the exact same global holiday calendar as the Glacial Yetis (`src/world/creatures/celebrations.ts`).
 *   - On active holiday nights, tints existing architectural `glow` lamp strips, deck rim rings,
 *     dome halos, arch spines, spire bands, and the summit beacon into a plain, utilitarian
 *     3-colour celebration lamp cadence with subtle fixture dividers.
 *   - Deliberately plainer and more utilitarian than the Yetis' elaborate village craft.
 *   - Zero extra draw calls, zero extra point lights, zero extra texture samplers, zero extra
 *     geometry or colliders, and identical beta/production defaults (#680).
 *   - On quiet calendar days, by day, or when `celebration=off` / `bases.nightLights=0`,
 *     `strength` is 0 and the fragment shader skips all holiday lamp work in one branch.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, float, max, mix, positionLocal, renderGroup, sin, smoothstep, uniform, vec4 } from 'three/tsl'
import { ARCH_PALETTES } from './grammar'
import type { CelebrationCycle, CelebrationId } from '../creatures/celebrations'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const _sampleFloatUniform = () => uniform(0)
const _sampleColorUniform = () => uniform(new THREE.Color())

export interface SpaceBaseHolidayUniforms {
  /** 0 by day, on quiet days, or when off; rises with `night` up to 1 on active holiday nights. */
  readonly strength: ReturnType<typeof _sampleFloatUniform>
  readonly primary: ReturnType<typeof _sampleColorUniform>
  readonly secondary: ReturnType<typeof _sampleColorUniform>
  readonly accent: ReturnType<typeof _sampleColorUniform>
  readonly glow: ReturnType<typeof _sampleColorUniform>
  readonly beacon: ReturnType<typeof _sampleColorUniform>
  readonly window: ReturnType<typeof _sampleColorUniform>
  lunar: boolean
  /** Cached active holiday id to avoid redundant palette writes on steady frames. */
  activeId: CelebrationId | null
}

/**
 * Allocate the shared per-system holiday lamp uniforms once at construction (#408).
 * Grouped under `renderGroup` so they update cleanly alongside `clock` and `night`.
 */
export function createSpaceBaseHolidayUniforms(): SpaceBaseHolidayUniforms {
  return {
    strength: uniform(0).setGroup(renderGroup),
    primary: uniform(new THREE.Color(0xffffff)).setGroup(renderGroup),
    secondary: uniform(new THREE.Color(0xffffff)).setGroup(renderGroup),
    accent: uniform(new THREE.Color(0xffffff)).setGroup(renderGroup),
    glow: uniform(new THREE.Color(0xffeed0)).setGroup(renderGroup),
    beacon: uniform(new THREE.Color(1, 0.93, 0.78)).setGroup(renderGroup),
    window: uniform(new THREE.Color(1, 0.72, 0.42)).setGroup(renderGroup),
    lunar: false,
    activeId: null,
  }
}

const _tmpFilament = new THREE.Color()

/**
 * Lift a holiday palette hex colour into a rich, saturated utilitarian lamp-glass linear RGB colour.
 * Preserves deep chroma so colours hold their hue under AgX/ACES tone mapping (avoiding pastel
 * washout at night emissive gain) while keeping dark diffuse hues (lapis, emerald, crimson) clearly lit.
 */
export function liftHolidayLampColor(hex: number, glowHex: number, out = new THREE.Color()): THREE.Color {
  out.setHex(hex)
  _tmpFilament.setHex(glowHex)

  const peak = Math.max(out.r, out.g, out.b)
  if (peak > 1e-4) {
    // Normalize into a balanced 0.68..0.84 peak range so every holiday lamp stays luminous without
    // overdriving HDR bloom into pastel pink/cream.
    const targetPeak = Math.max(0.68, Math.min(0.84, peak))
    out.multiplyScalar(targetPeak / peak)
  }
  // Tiny 3% warm filament hint keeps lamps grounded without desaturating crimson/magenta/sapphire.
  out.lerp(_tmpFilament, 0.03)

  // Gentle luminance floor for deep blues/reds while capping peak so tone mapping preserves saturation.
  const lum = 0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b
  if (lum > 1e-4 && lum < 0.18) {
    const scale = Math.min(1.25, 0.18 / lum)
    out.multiplyScalar(scale)
  }
  out.r = Math.min(0.92, Math.max(0, out.r))
  out.g = Math.min(0.92, Math.max(0, out.g))
  out.b = Math.min(0.92, Math.max(0, out.b))
  return out
}

/**
 * Update holiday lamp uniforms from the active celebration cycle and current night level.
 * Allocates zero objects per call; skips all colour writes on quiet/off frames or unchanged holidays.
 */
export function applySpaceBaseHolidayPalette(
  uniforms: SpaceBaseHolidayUniforms,
  cycle: CelebrationCycle | null,
  nightStrength: number,
  lunar = false,
): void {
  // These two mixes are constant across a frame. Keep them off the fragment path,
  // and restore both when a world rebuild changes the biome in the same system.
  const n = Number.isFinite(nightStrength) ? Math.max(0, Math.min(1, nightStrength)) : 0
  const strength = cycle ? Math.max(0, Math.min(1, n * cycle.intensity)) : 0
  if (lunar === uniforms.lunar && uniforms.strength.value === strength && uniforms.activeId === (cycle?.id ?? null)) return
  const { beacon, window } = uniforms
  const moon = ARCH_PALETTES.moon
  if (lunar !== uniforms.lunar) {
    uniforms.lunar = lunar
    uniforms.activeId = null
  }
  if (lunar) {
    beacon.value.set(moon.glow)
    window.value.set(moon.glass)
  } else {
    beacon.value.setRGB(1, 0.93, 0.78)
    window.value.setRGB(1, 0.72, 0.42)
  }
  uniforms.strength.value = strength
  if (!cycle || n <= 0) {
    uniforms.activeId = null
    return
  }

  // Keep the holiday pulse on Moon, using its own three shades of light.
  if (lunar && uniforms.activeId !== cycle.id) {
    uniforms.primary.value.set(moon.glow)
    uniforms.secondary.value.set(moon.accent)
    uniforms.accent.value.set(moon.glass)
    uniforms.glow.value.set(moon.blossom)
    uniforms.activeId = cycle.id
  } else if (uniforms.activeId !== cycle.id) {
    const p = cycle.palette
    liftHolidayLampColor(p.primary, p.glow, uniforms.primary.value)
    liftHolidayLampColor(p.secondary, p.glow, uniforms.secondary.value)
    liftHolidayLampColor(p.accent, p.glow, uniforms.accent.value)
    liftHolidayLampColor(p.glow, p.glow, uniforms.glow.value)
    uniforms.activeId = cycle.id
  }
  if (uniforms.strength.value > 0.01) beacon.value.lerp(uniforms.glow.value, uniforms.strength.value * 0.65)
  window.value.lerp(uniforms.glow.value, uniforms.strength.value * 0.32)
}

/**
 * Pure TSL helper: evaluate a plain, utilitarian 3-colour holiday lamp cadence in base-local
 * coordinates (`positionLocal`), returning `vec4(r, g, b, lampGain)`.
 *
 * Uses a 3-axis isotropic harmonic triad (~2 m per lamp module) so circular deck rims, dome
 * halos, straight avenues, vertical spires, and sweeping arches all carry evenly spaced lamp
 * segments with zero dead directions, zero seams, and zero distance aliasing.
 */
export function holidayLampEval(clock: N, holiday: SpaceBaseHolidayUniforms): N {
  const p = positionLocal
  const wA = sin(p.x.mul(1.05).add(p.y.mul(0.82)))
  const wB = sin(p.z.mul(1.05).sub(p.y.mul(0.64)).add(2.0943951))
  const wC = sin(p.x.sub(p.z).mul(0.74).add(p.y.mul(0.94)).add(4.1887902))

  const topW = max(wA, max(wB, wC))
  const selA = smoothstep(topW.sub(0.38), topW.sub(0.04), wA)
  const selB = smoothstep(topW.sub(0.38), topW.sub(0.04), wB)
  const selC = smoothstep(topW.sub(0.38), topW.sub(0.04), wC)
  const wSum = selA.add(selB).add(selC).max(0.001)

  const lampTint = holiday.primary.mul(selA)
    .add(holiday.secondary.mul(selB))
    .add(holiday.accent.mul(selC))
    .div(wSum)

  // Crisp utilitarian housing dip between adjacent lamp modules (`wSum > 1` at crossings).
  const bulbCore = float(1.0).sub(smoothstep(1.04, 1.72, wSum).mul(0.68))
  // Slow, calm breath per colour channel (never disco/blinking).
  const breath = sin(clock.mul(0.85).add(selB.mul(2.0943951)).add(selC.mul(4.1887902))).mul(0.06).add(1.0)
  // Modest 0.94 gain preserves deep chroma under night HDR tone mapping (no pastel washout).
  const lampGain = bulbCore.mul(breath).mul(0.94)
  return vec4(lampTint, lampGain)
}

/**
 * Architectural `glow` lamp mask (`role === 'glow'` has `aSurface.z = 1.05`, `aSurface.w = 0.10`),
 * excluding biosphere `blossom` (`aSurface.z = 1.35`, `aSurface.w = 0.22`) and all non-lamp surfaces.
 */
export function archLampMask(surfAttr: N): N {
  return smoothstep(0.5, 0.9, surfAttr.z).mul(float(1.0).sub(smoothstep(0.14, 0.18, surfAttr.w)))
}

/**
 * Tint architectural lamp albedo on active holiday nights; untouched (`baseColor`) otherwise.
 */
export function holidaySolidColor(
  baseColor: N,
  isArchLamp: N,
  clock: N,
  holiday: SpaceBaseHolidayUniforms,
): N {
  return Fn(() => {
    const out = baseColor.toVar()
    If(holiday.strength.greaterThan(0.01), () => {
      const hl = holidayLampEval(clock, holiday)
      // Keep lamp-lens diffuse low so cool night skylight does not chalk out deep red/magenta emissives.
      const shadedLamp = hl.xyz.mul(hl.w.mul(0.35).add(0.22))
      out.assign(mix(out, shadedLamp, isArchLamp.mul(holiday.strength)))
    })
    return out
  })()
}

/**
 * Crossfade architectural lamp emissive into the active holiday's 3-colour utilitarian cadence
 * on active holiday nights; completely skipped when `holiday.strength <= 0.01`.
 */
export function holidaySolidEmissive(
  own: N,
  baseCol: N,
  isArchLamp: N,
  surfEmissive: N,
  pulse: N,
  gain: N,
  clock: N,
  holiday: SpaceBaseHolidayUniforms,
): N {
  return Fn(() => {
    const out = own.toVar()
    If(holiday.strength.greaterThan(0.01), () => {
      const hl = holidayLampEval(clock, holiday)
      const blend = isArchLamp.mul(holiday.strength)
      const tinted = mix(baseCol, hl.xyz, blend)
      const boost = mix(float(1.0), hl.w, blend)
      out.assign(tinted.mul(surfEmissive).mul(pulse).mul(gain).mul(boost))
    })
    return out
  })()
}
