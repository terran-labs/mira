/**
 * How many sampled textures one fragment shader may bind, and what the lit ground needs (#772).
 *
 * WebGPU devices start at 16 sampled textures per shader stage (maxSampledTexturesPerShaderStage)
 * unless the page asks for more; WebGL 2 guarantees 16 texture units (MAX_TEXTURE_IMAGE_UNITS). The
 * lit ground is the material that needs the most: at desktop Ultra on a lava world it sampled 17
 * (release/beta-3464, Volcanic, 18 December 2026), so on a device that took the default the ground's
 * pipeline failed validation and no ground was drawn.
 *
 * Two parts keep the count a guaranteed property rather than a coincidence of the device:
 *
 *  - `sampledTexturesToRequest`: Game asks the device for what the ground needs, never more than
 *    the adapter reports.
 *  - `sunCascadesWithin`: whatever was granted, the sun compiles no more shadow cascades than
 *    fit beside the ground's other textures (world/Environment.ts). A device granted 16 draws
 *    Ultra with three cascades, as Cinematic does, and the ground keeps every texture of its own.
 *
 * Samplers, which say how a texture is read, are a limit of their own, and that one stays at 16:
 * every filtered texture brings one unless it reads through another's (core/sharedSampler.ts). At
 * 17 the ground is not drawn either (#1262, #926).
 *
 * The counts are held by tests/core/texture-budget-772.test.ts, which builds every ground variant
 * in the real lit scene and fails when the ground needs more than these numbers allow.
 */

import type { DeviceClass } from '../../shared/device'
import { deviceClassSync } from './device'

/** Sampled textures per fragment stage every device grants without being asked. */
export const BASELINE_SAMPLED_TEXTURES = 16

/**
 * Textures the lit ground samples besides the sun's shadow cascades, at its richest: the ground's
 * own and what every lit surface shares (cloud shadows, the sky's environment
 * maps and the rest the running renderer binds). Measured on release/beta-3464 in headless Chrome
 * WebGPU, Volcanic 6 at Ultra with ground cover on: 17 at desktop with 4 cascades, 15 at phone with
 * 2; 13 either way (18 December 2026).
 */
export const GROUND_TEXTURES_BESIDE_CASCADES = 13

/**
 * Of those, the textures only a live renderer binds, which an offline node build of the same ground
 * does not declare (the sky's environment cube among them). Derived once, 19 December 2026, on the
 * variant measured live above (clipmap ring, Volcanic, ground-cover shade on, desktop Ultra): the
 * offline build in tests/core/texture-budget-772.test.ts declares 9 textures beside its 4 cascades,
 * the live bind group layout 13; 13 - 9 = 4. The phone variant agrees: 9 offline, 13 live, beside 2.
 */
export const LIVE_ONLY_TEXTURES = 4

/**
 * Samplers a fragment shader may bind (maxSamplersPerShaderStage). Every device grants this many.
 * It is a fixed number here, never what the device at hand offers: a Pixel 11 Pro offers 16 and no
 * more, beside 48 textures (Chrome 159, 25 December 2026, #1262).
 */
export const SAMPLERS_PER_SHADER = 16

/** Every texture only a live renderer binds is a filtered one, with a sampler of its own. */
export const LIVE_ONLY_SAMPLERS = LIVE_ONLY_TEXTURES

/** The most sun shadow cascades any level compiles (world/Environment.ts QUALITY, desktop Ultra). */
export const MAX_SUN_CASCADES = 4

/** The most any phone or tablet level compiles (world/Environment.ts MOBILE_QUALITY, Medium to Ultra). */
export const MAX_SUN_CASCADES_HANDHELD = 2

/**
 * A lava world's ground under a ground pack (#926): the lava field and the pack are an array texture
 * each, so this one ground needs a texture more than any other. It is drawn only where it fits
 * (`lavaPackFits`). On a phone that grants 16 it fits with nothing to spare: 14 and two cascades.
 */
export const LAVA_PACK_TEXTURES_BESIDE_CASCADES = GROUND_TEXTURES_BESIDE_CASCADES + 1

/** What the ground needs at its richest: asked of the device where the adapter allows it. */
export const GROUND_SAMPLED_TEXTURES = LAVA_PACK_TEXTURES_BESIDE_CASCADES + MAX_SUN_CASCADES

/**
 * The limit to put in requiredLimits: what the ground needs, capped by what the adapter reports, or
 * undefined to leave the device at its default (no adapter limit known, it allows no more than the
 * default, or ?textures=16 holds the device at the default to show the fallback).
 */
export function sampledTexturesToRequest(adapterLimit: number | undefined, holdAtBaseline = false, extra = 0): number | undefined {
  if (holdAtBaseline || adapterLimit === undefined || !(adapterLimit > BASELINE_SAMPLED_TEXTURES)) return undefined
  return Math.min(adapterLimit, GROUND_SAMPLED_TEXTURES + Math.max(0, extra))
}

/**
 * The traced caustic map (world/water/causticMap.ts, #1469) is one more texture in every lit shader
 * under water, the ground's among them. It is read texel by texel, so it brings no sampler. A
 * desktop asks the device for this one beyond the ground's own; a device that does not grant it
 * keeps every sun cascade and draws the per-pixel caustics instead.
 */
export const CAUSTIC_MAP_TEXTURES = 1

/**
 * Whether the granted limit has room for the caustic map beside the ground at its richest with
 * every sun cascade. Never by taking a cascade: `sunCascadesWithin` does not know the map exists.
 */
export function causticMapFits(limit = granted): boolean {
  return limit >= GROUND_SAMPLED_TEXTURES + CAUSTIC_MAP_TEXTURES
}

let granted = BASELINE_SAMPLED_TEXTURES
/** The kind of device, held from the start of the renderer: a mouse plugged into a tablet must not move a limit in play. */
let device: DeviceClass = 'desktop'

/** What the started renderer may bind per fragment stage; BASELINE until noteGrantedSampledTextures runs. */
export function grantedSampledTextures(): number {
  return granted
}

/**
 * What a lava world's ground needs under its pack: 18 on a computer, 16 on a phone or tablet. Counted at the most
 * cascades any level of that device compiles, so a change of level can never leave the ground undrawable.
 */
export function lavaPackTextures(on: DeviceClass = device): number {
  // By the device, never by the quality profile: a profile can change in the middle of a visit, a device cannot.
  return LAVA_PACK_TEXTURES_BESIDE_CASCADES + (on === 'desktop' ? MAX_SUN_CASCADES : MAX_SUN_CASCADES_HANDHELD)
}

/**
 * Whether a lava world may lay its ground pack on a device granted `limit`. On a device with less
 * the world keeps its generated ground and its pack is not downloaded.
 */
export function lavaPackFits(limit = granted, on: DeviceClass = device): boolean {
  return limit >= lavaPackTextures(on)
}

interface BudgetRenderer {
  backend: {
    isWebGPUBackend?: boolean
    device?: { limits?: { maxSampledTexturesPerShaderStage?: number } } | null
    gl?: { MAX_TEXTURE_IMAGE_UNITS: number; getParameter(p: number): unknown } | null
  }
}

/**
 * Read the limit the started renderer actually has: the WebGPU device's granted limit, or WebGL 2's
 * fragment texture units. `holdAtBaseline` (?textures=16) caps it at the baseline whatever the
 * device has, so the fallback can be seen on any machine. Call once the renderer is initialised and
 * before the sun's shadow is built.
 */
export function noteGrantedSampledTextures(renderer: BudgetRenderer, holdAtBaseline = false, on: DeviceClass = deviceClassSync()): number {
  device = on
  const b = renderer.backend
  let limit: number | undefined
  if (b.isWebGPUBackend) limit = b.device?.limits?.maxSampledTexturesPerShaderStage
  else if (b.gl) {
    const units = Number(b.gl.getParameter(b.gl.MAX_TEXTURE_IMAGE_UNITS))
    limit = Number.isFinite(units) && units > 0 ? units : undefined
  }
  granted = Math.max(1, limit ?? BASELINE_SAMPLED_TEXTURES)
  if (holdAtBaseline) granted = Math.min(granted, BASELINE_SAMPLED_TEXTURES)
  return granted
}

/**
 * The sun shadow cascades a level may compile within `limit`: its own count, less one for each
 * texture the ground would need beyond the limit, and at least one. A phone or tablet with room for
 * a lava world's pack always leaves that room, so a shadow setting or a desktop profile forced on it
 * gives up a third cascade, never Fire's ground. No level of its own compiles a third.
 */
export function sunCascadesWithin(levelCascades: number, limit = granted, on: DeviceClass = device): number {
  const beside = on !== 'desktop' && lavaPackFits(limit, on) ? LAVA_PACK_TEXTURES_BESIDE_CASCADES : GROUND_TEXTURES_BESIDE_CASCADES
  return Math.max(1, Math.min(levelCascades, limit - beside))
}
