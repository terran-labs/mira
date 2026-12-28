/**
 * Two lights a cloud was missing (issue 1053), worked out on the CPU once a world and read by the cloud march
 * (cloudStrata.ts) and by anything else that lights a cloud:
 *
 *  - The sky's own sun. The drawn sky is graded: its scattered light is raised to ATMO_POWER and scaled to match an
 *    older sky, so at midday it stands for a sun 8 to 15 times the one that lights land and cloud, and no cloud lit by the weaker
 *    one could be as bright as the sky behind it. skySunCurve finds that ratio from the sky's own settings, for the
 *    sky seen from the ground, whatever height the camera is at.
 *  - The sunlit ground's light on a cloud's base, in the ground's own colour (cloudGroundLight).
 *
 * Neither touches the land, the shadows clouds cast or the exposure meter.
 */
import { Color, SRGBColorSpace } from 'three/webgpu'
import { params } from '../../../shared/params'
import {
  skyMarsBlueLow, skyMarsBlueNoon, skyMarsBlueTightness, skyMarsDustSpread, skyMarsDustWarmth, skyMarsRealism, skyOrbitalTerminator, skyPlanetaryAtmo,
  skyTerminatorScale, skyTerminatorScaleFrom,
} from '../../../shared/previewParams'
import { curveFactor, curveParam, curveRadius } from '../../world/curve'
import { createDustOptics, marsDustOptics, marsSkyActive, type MarsSkySettings } from '../../world/sky/marsSky'
import {
  ATMO_DEEP_COLUMN, ATMO_DEEP_GAIN, ATMO_EYE_HEIGHT, ATMO_POWER, atmoMarch, atmoRadius, createAtmoRay, createAtmoState, updateAtmoState,
} from '../../world/sky/planetaryAtmo'
import type { RGB, SkyParams, Vec3 } from '../../world/sky/skyMath'
import { skyAtmoDensity, skyAtmoHeight } from '../../world/sky/skyParams'
import { terminatorLive, terminatorSpread } from '../../world/sky/terminator'
import { paletteFor } from '../../world/terrain/palettes'
import { SUN_LIFT, layerSunlight } from './cloudLook'

/**
 * Sines of the sun's height the ratio is worked out at. Between them its logarithm runs straight, so it moves with the
 * sun and never steps. It is 1 at the horizon and below: night clouds keep the light they have, and dusk's take a little more.
 */
export const SKY_SUN_KEYS = [0.09, 0.3, 0.6, 0.87] as const
export const SKY_SUN_FROM = [0, 0.09, 0.3, 0.6] as const
export const SKY_SUN_INV_SPAN = SKY_SUN_KEYS.map((key, i) => 1 / (key - SKY_SUN_FROM[i])) as unknown as readonly [number, number, number, number]
export type SkySunCurve = [number, number, number, number]
/** The most the sky's sun may count for against the clouds' own. */
const RATIO_MOST = 64
/** Directions of the sum over the sky: even in the light they send to flat ground. Half the sky, as the other half is its mirror image. */
const RINGS = 6, AROUND = 8
/** The sun's own glow is left out: none of it within 20 degrees of the sun, all of the sky from 35. */
const GLOW_COS = Math.cos(20 * Math.PI / 180), CLEAR_COS = Math.cos(35 * Math.PI / 180)
const ease = (t: number): number => { const c = t < 0 ? 0 : t > 1 ? 1 : t; return c * c * (3 - 2 * c) }
const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b

const atmo = createAtmoState()
// Each stretch of air takes the sun over its own ground, so the sum does not hang on where the camera is.
atmo.local = 1
// The dust of the sun height being summed, not of the hour in play.
const dust = atmo.dust = createDustOptics(), mars: MarsSkySettings = { warmth: 1, blueNoon: 0, blueLow: 0, tightness: 0.9, spread: 0.5 }
const ray = createAtmoRay(), dir: Vec3 = [0, 1, 0], sun: Vec3 = [0, 1, 0], deck: RGB = [0, 0, 0]
const curve: SkySunCurve = [0, 0, 0, 0], seen = new Array<number>(18).fill(NaN), now = new Array<number>(18).fill(0)
let lookParam: { value: unknown } | undefined
const powered = (v: number): number => ATMO_POWER === 1.5 ? v * Math.sqrt(v) : Math.pow(v, ATMO_POWER)

/** The sky's mean scattered light under the sun `sun`: per unit of sunlight in `sum[0]`, and as it is drawn in `sum[1]`. */
const sum: [number, number] = [0, 0]
function skyLight(): void {
  let unit = 0, drawn = 0, weight = 0
  for (let i = 0; i < RINGS; i++) {
    dir[1] = Math.sqrt((i + 0.5) / RINGS)
    const flat = Math.sqrt(1 - dir[1] * dir[1])
    for (let j = 0; j < AROUND; j++) {
      const at = (j + 0.5) / AROUND * Math.PI
      dir[0] = flat * Math.cos(at); dir[2] = flat * Math.sin(at)
      const w = ease((GLOW_COS - (dir[0] * sun[0] + dir[1] * sun[1])) / (GLOW_COS - CLEAR_COS))
      if (w <= 0) continue
      atmoMarch(dir, sun, ATMO_EYE_HEIGHT, atmo, ray)
      const deep = 1 + (ATMO_DEEP_GAIN - 1) * ease((ray.column - 1) / (ATMO_DEEP_COLUMN - 1))
      weight += w
      unit += w * luma(ray.light[0], ray.light[1], ray.light[2])
      drawn += w * deep * atmo.sunScale * luma(powered(ray.light[0]), powered(ray.light[1]), powered(ray.light[2]))
    }
  }
  sum[0] = weight > 0 ? unit / weight : 0
  sum[1] = weight > 0 ? drawn / weight : 0
}

/**
 * How many times the clouds' own sun the drawn sky stands for, as a curve over the sun's height: the steps of its
 * logarithm from one of SKY_SUN_KEYS to the next (skySunGain adds them up). The ratio is the light the sky is drawn
 * with over the light the clouds' sun would scatter into it, and it eases out as that scattered light does. It is worked
 * out again only when the sky's settings change. All 0 on a world with no air. The array returned is the module's own.
 *
 * Nothing here may follow the camera or the hour: the sum is too long for every frame. A climb draws a larger planet
 * (terrain.flightRadius) and narrows the spread of day and night (sky.terminatorScale), so both are taken as they are on
 * the ground of a world `worldSize` metres across. Following them cost a climb 1.5 ms a frame on an M3 Ultra (27 December
 * 2026), nearly all of it the air's table for the new radius, and moved the clouds' sunlight by about 4 percent at most.
 */
export function skySunCurve(p: SkyParams, intensity: number, worldSize: number): SkySunCurve {
  // Eight steps whatever the graphics level takes, so every level has the same sun.
  updateAtmoState(atmo, p, atmoRadius(1 / curveRadius(worldSize, curveParam.value)), skyAtmoHeight.value, skyAtmoDensity.value, 8)
  if (!lookParam) lookParam = params.get('terrain.look')
  const dusty = marsSkyActive(Number(lookParam?.value ?? 0), skyMarsRealism.value)
  mars.warmth = skyMarsDustWarmth.value; mars.blueNoon = skyMarsBlueNoon.value; mars.blueLow = skyMarsBlueLow.value
  mars.tightness = skyMarsBlueTightness.value; mars.spread = skyMarsDustSpread.value
  const spread = skyOrbitalTerminator.value > 0 ? 1 / terminatorSpread(skyTerminatorScale.value, skyTerminatorScaleFrom.value, 0, atmo.shape.height) : 1
  const on = skyPlanetaryAtmo.value > 0 && atmo.sunScale > 0 && intensity > 0
  now[0] = on ? intensity : 0; now[1] = atmo.shape.radius; now[2] = atmo.shape.height; now[3] = atmo.sunScale; now[4] = atmo.g
  now[5] = atmo.tauR[0]; now[6] = atmo.tauR[1]; now[7] = atmo.tauR[2]; now[8] = atmo.tauM[0]; now[9] = atmo.tauM[1]; now[10] = atmo.tauM[2]
  now[11] = dusty ? 1 : 0; now[12] = mars.warmth; now[13] = mars.blueNoon; now[14] = mars.blueLow; now[15] = mars.tightness; now[16] = mars.spread
  now[17] = spread
  let same = true
  for (let i = 0; i < now.length; i++) if (now[i] !== seen[i]) { same = false; seen[i] = now[i] }
  if (same) return curve
  curve[0] = curve[1] = curve[2] = curve[3] = 0
  if (!on) return curve
  // The dusk lift is the camera's hour and the spread the camera's height, not the world's.
  const dusk = terminatorLive.duskLift, spreadNow = terminatorLive.lightSpread
  terminatorLive.duskLift = 0
  terminatorLive.lightSpread = spread
  let high = 0
  for (let i = SKY_SUN_KEYS.length - 1; i >= 0; i--) {
    sun[1] = SKY_SUN_KEYS[i]; sun[0] = Math.sqrt(1 - sun[1] * sun[1])
    marsDustOptics(dusty, sun[1], mars, dust)
    skyLight()
    if (i === SKY_SUN_KEYS.length - 1) high = sum[0]
    layerSunlight(sun, SUN_LIFT.low, p, 0, null, deck)
    const own = luma(deck[0], deck[1], deck[2]) * intensity
    const ratio = sum[0] > 0 && own > 0 ? sum[1] / sum[0] / own : 1
    const fade = high > 0 ? Math.min(1, sum[0] / high) : 0
    curve[i] = Number.isFinite(ratio) ? fade * Math.log(Math.min(RATIO_MOST, Math.max(1, ratio))) : 0
  }
  terminatorLive.duskLift = dusk
  terminatorLive.lightSpread = spreadNow
  // From the value at each height to the step from the one below it.
  for (let i = SKY_SUN_KEYS.length - 1; i > 0; i--) curve[i] -= curve[i - 1]
  return curve
}

/** What a curve makes of the clouds' sunlight with the sine of the sun's height `sunY`: 1 at `strength` 0, the whole ratio at 1. The march's own sum, on the CPU. */
export function skySunGain(steps: readonly number[], sunY: number, strength: number): number {
  let log = 0
  for (let i = 0; i < 4; i++) log += steps[i] * Math.max(0, Math.min(1, (sunY - SKY_SUN_FROM[i]) * SKY_SUN_INV_SPAN[i]))
  return Math.exp(log * strength)
}

/** terrain.look of the alpine world. */
const LOOK_ALPINE = 2
/** Share of the light reaching a cloud's base that it sends on, once it has scattered about inside: a thick cloud is white. */
const BASE_WHITE = 0.7
const ground = new Color(), tone = new Color(), rock = new Color()
let groundLook = NaN

/**
 * The ground's mean colour, linear: what lightRig.applyBounce takes the sun's bounce off the land from (its reasons are
 * there, Alpine's rock included). A test holds the two equal.
 */
export function groundColour(look: number): Readonly<Color> {
  if (look === groundLook) return ground
  groundLook = look
  const pal = paletteFor(look)
  ground.setHex(pal.groundLight, SRGBColorSpace).lerp(tone.setHex(pal.groundDark, SRGBColorSpace), 0.5)
  if (look === LOOK_ALPINE) {
    rock.setHex(pal.rockLight, SRGBColorSpace).lerp(tone.setHex(pal.rockDark, SRGBColorSpace), 0.5)
    ground.lerp(rock, 0.55)
    const grey = luma(ground.r, ground.g, ground.b)
    ground.setRGB(ground.r + (grey - ground.r) * 0.5, ground.g + (grey - ground.g) * 0.5, ground.b + (grey - ground.b) * 0.5)
  }
  return ground
}

/**
 * The light of sunlit ground coming out of the base of a thick white cloud `height` metres up, for each unit of sunlight
 * and with the sun overhead: the ground's colour, over pi as from any matte surface, less what a small planet takes away
 * by falling off below the cloud. `strength` is post.cloudGround.
 */
export function cloudGroundLight(height: number, strength: number, out: { set(x: number, y: number, z: number): unknown }): void {
  if (!lookParam) lookParam = params.get('terrain.look')
  const colour = groundColour(Number(lookParam?.value ?? 0)), radius = atmoRadius(curveFactor())
  const share = radius / (radius + Math.max(0, height)), k = strength * BASE_WHITE / Math.PI * share * share
  out.set(colour.r * k, colour.g * k, colour.b * k)
}
