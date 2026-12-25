/**
 * The outdoor light rig's ambient half: what lights the faces the sun does not reach.
 *
 * Outdoors there are three lights (Inigo Quilez, "outdoor lighting"): the sun; the sky, a
 * cool fill from above; and the ground, a warm bounce from below in the ground's own colour,
 * opposite the sun. Environment already has the first two. Its hemisphere light's ground
 * half was the horizon sky at half strength, so every shadowed face got the same dull
 * sky-tinted wash. `light.bounce` adds the real bounce: the ground's albedo, from the
 * terrain palette, lit by the sun at its current height, so shadow sides glow rust on the
 * volcanic world, gold on the desert and green on the alpine one, and it dims with the sun.
 *
 * `light.skyReflection` is the strength of the sky's reflection in every surface
 * (scene.environmentIntensity), until now fixed at 0.15.
 *
 * Ground bounce is enabled by default. Setting bounce to 0 restores the old ground colour;
 * the reflection default remains 0.15.
 * Shadow softness and strength control the existing cascades without rebuilding shaders.
 */
import * as THREE from 'three/webgpu'
import { defineParam, params } from '../../shared/params'
import { paletteFor } from './terrain/palettes'
import { dimReference } from './sky/dimLight'

const g = 'Light'
const c = 'client' as const

export const lightBounce = defineParam({ id: 'light.bounce', label: 'Ground bounce light (warm fill from below)', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
export const lightSkyReflection = defineParam({ id: 'light.skyReflection', label: 'Sky reflection strength', group: g, scope: c, default: 0.15, min: 0, max: 1, step: 0.01 })
export const shadowSoftness = defineParam({ id: 'light.shadowSoftness', label: 'Sun shadow softness', group: g, scope: c, default: 2, min: 1, max: 4, step: 0.1 })
export const shadowStrength = defineParam({ id: 'light.shadowStrength', label: 'Sun shadow strength', group: g, scope: c, default: 0.85, min: 0, max: 1, step: 0.01 })

const albedo = new THREE.Color()
const dark = new THREE.Color()
const rock = new THREE.Color()
/** Alpine's terrain look index (palettes.ts row 2). */
const LOOK_ALPINE_BOUNCE = 2
let terrainLookParam = params.get('terrain.look')
let cachedLook = NaN
let cachedAlbedoR = 0
let cachedAlbedoG = 0
let cachedAlbedoB = 0

function syncCachedAlbedo(look: number): void {
  if (look === cachedLook) return
  cachedLook = look
  const pal = paletteFor(look)
  // The ground's mean albedo: halfway between its light and dark tones, in linear colour.
  albedo.setHex(pal.groundLight, THREE.SRGBColorSpace)
  dark.setHex(pal.groundDark, THREE.SRGBColorSpace)
  albedo.lerp(dark, 0.5)
  if (look === LOOK_ALPINE_BOUNCE) {
    // #807: on Alpine what lies under a shaded wall is granite, scree and snow as much as meadow;
    // the meadow mean alone filled every shaded cliff and snow-line face with green. Blend in the
    // rock mean and take half the saturation out, so shade reads cool and grey, lit by the sky.
    rock.setHex(pal.rockLight, THREE.SRGBColorSpace).lerp(dark.setHex(pal.rockDark, THREE.SRGBColorSpace), 0.5)
    albedo.lerp(rock, 0.55)
    const l = 0.2126 * albedo.r + 0.7152 * albedo.g + 0.0722 * albedo.b
    albedo.setRGB(albedo.r + (l - albedo.r) * 0.5, albedo.g + (l - albedo.g) * 0.5, albedo.b + (l - albedo.b) * 0.5)
  }
  cachedAlbedoR = albedo.r
  cachedAlbedoG = albedo.g
  cachedAlbedoB = albedo.b
}

/** Linear biome ground-bounce albedo for `look` (reused by L2 SH irradiance and valley bounce). */
export function biomeBounceAlbedo(look: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  syncCachedAlbedo(look)
  out[0] = cachedAlbedoR
  out[1] = cachedAlbedoG
  out[2] = cachedAlbedoB
  return out
}

/** The reflectance the dim-light rule holds still on a world (sky/dimLight.ts, #1156): its ground's. */
export function groundReference(look: number): number {
  const pal = paletteFor(look)
  const light = albedo.setHex(pal.groundLight, THREE.SRGBColorSpace).toArray() as [number, number, number]
  const shade = dark.setHex(pal.groundDark, THREE.SRGBColorSpace).toArray() as [number, number, number]
  return dimReference(light, shade)
}

/**
 * Sets `ground` (the hemisphere light's ground colour) from the old value `skyGround` and the
 * bounce off the terrain. `sunColor` is the direct light's linear colour times intensity and
 * `sunY` the sine of its elevation (the moon's light, at night, bounces the same way).
 */
export function applyBounce(ground: THREE.Color, skyGround: THREE.Color, sunColor: THREE.Color, sunY: number): void {
  const bounce = lightBounce.value
  if (!(bounce > 0)) {
    ground.copy(skyGround)
    return
  }
  if (!terrainLookParam) terrainLookParam = params.get('terrain.look')
  const look = Number(terrainLookParam?.value ?? 0)
  syncCachedAlbedo(look)
  // Irradiance on flat ground from the sun is its colour times the sine of its height; the
  // ground reflects albedo of it back up. The old sky term fades as the bounce takes over.
  const skyScale = 1 - 0.5 * (bounce < 1 ? bounce : 1)
  const scale = Number.isFinite(sunY) && sunY > 0 ? Math.min(1, sunY) * bounce : 0
  ground.r = skyGround.r * skyScale + cachedAlbedoR * sunColor.r * scale
  ground.g = skyGround.g * skyScale + cachedAlbedoG * sunColor.g * scale
  ground.b = skyGround.b * skyScale + cachedAlbedoB * sunColor.b * scale
}
