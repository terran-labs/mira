/**
 * World arch (#993): the light on the far world's ground, by the sums the game lights its own with
 * (`Environment.ts`), so the land through the opening is as bright, at any hour, as it is standing
 * there. By day that is the sun, the sky's fill and the bounce off the ground. After dark the game
 * swaps the sun for a low, shadowless starlight key and an indigo fill (`sky/starlightNight.ts`);
 * without them the far land was a black cut-out against its own night sky.
 *
 * The player's own night level and light settings are read from the registry. In the far world's
 * worker, which has no player, they are the defaults; the view works its light out again with its own.
 *
 * Left out: the moonlit night of before (`sky.starlightNight` 0), and an aurora's trace on the snow.
 * Pure: no three.js.
 */
import { params } from '../../../shared/params'
import { FLAT_CLOUD_FILL, cloudPalette, cloudStarlightFill, nightAmbientShare, strataFor } from '../../fx/post/cloudLook'
import { airlessFloor } from '../sky/airlessLighting'
import { dimAmount, dimReference, duskGroundFloor, lightDimContrast, moonlitDimShare } from '../sky/dimLight'
import { lowSunGrade, luminance, moonAmount, nightAmount, smoothstep, sunE, sunlightColor, wrapHour, type RGB, type SkyParams, type Vec3 } from '../sky/skyMath'
import { moonShadowShare, moonlightHere, moonlitLeafShare, moonlitShade, NIGHT_SKY_DIR_Y, STARLIGHT_GROUND_SHARE, starlightAmbientFill, starlightGroundTint, starlightKeyColor, starlightKeyDirection } from '../sky/starlightNight'
import { CAVE_MIN_EDGE, caveMinimum, exposedForShown, nightGroundMinimum, openGroundTarget, openMinimumTint } from '../terrain/caves/skyAccessParams'
import { marsGroundReplace } from '../sky/marsSky'
import { fireSkyReturn, mirroredGroundLight } from '../terrain/fireSkyReturn'
import { LOOK_KALRAITH } from '../terrain/regionalGeology'
import { fireClearFillBoost, fireLowSunFillScale, fireStormSun } from '../weather/volcanicSky'
import { shaftLook } from '../weather/shaftLooks'
import { paletteFor } from '../terrain/palettes'
import { greyGrade, shownTone, worldGrade } from './farGrade'

/** The low sun's share in the sky's fill: the game's own number (`Environment.ts`). */
const LOW_SUN_FILL = 0.45
/** How much of the night's fill the body of a flat cloud shows, between its thin edge and its deep middle. */
const CLOUD_BODY = 0.875
/** The sun on a flat cloud: the game's own share of its strength, and how much of that a cloud shows, between its bright edge and its shaded middle. */
const CLOUD_SUN = 0.22 * 0.04, CLOUD_LIT = 0.8
const LOOK_ALPINE = 2

export interface FarLight {
  /** Unit vector toward the direct light on the ground: the sun, or after dark the starlight key. */
  key: Vec3
  /** That light, linear, in the game's own units. */
  keyLight: RGB
  /** 1 while the direct light is the sun, 0 while it is the night's key, which has no disc. */
  sunUp: number
  /** How much of a full shadow the direct light casts: 1 for the sun, and after dark the moonlight's share. */
  casts: number
  /** How dark that world's air has its land's shadow, as a scale on the player's own setting (`weather/shaftLooks.ts` `land`). */
  shadeDeep: number
  /** The hemisphere light on ground that faces up, and on ground that faces down. */
  fillSky: RGB
  fillGround: RGB
  /** How far paint is evened out as the light goes (`sky/dimLight.ts`): the rule's strength, 0 by day, and the reflectance it holds still, the ground's. */
  dim: [number, number]
  /** What open ground shows after dark whatever its colour, as radiance seen face on; and the light it is measured from, luminances over pi: the night's from above, from below, the starlight key's, and the share of that key foliage is credited with. */
  least: RGB
  night: [number, number, number, number]
  /** Fire's black glass: how much of its sky it gives back at least (`fireSkyReturn`), and how far the sun is up for the flash on its edges. 0 and 0 on every other world. */
  glass: [number, number]
  /** What the sky's map holds below the horizon (`farAir.ts` `farRound`): the ground's light, how far it takes the place of what is there, and how strong it is. */
  mirror: { ground: RGB; replace: number; strength: number }
  /** High cloud: its own light, and the share of the sky behind it that it adds. */
  cloud: { light: RGB; sky: RGB }
}

/** The sky as the light needs it: its own radiance overhead and round the horizon, and the exposure the eye settles on under it. */
export interface FarLightSky { zenith: RGB; mean: RGB; exposure: number; vault?: { x: number; y: number; weight: number } }
/** `plain`: the frame has no colour grade, as at the lowest quality level. */
export interface FarLightWorld { kind: number; look: number; plain: boolean; intensity: number; ambient: number; azimuth: number; latitude: number; nightFill: number; fillSaturation: number; nightClouds: number; seed: number; regime: number; storminess: number; mars: boolean }

/** A player's own setting, or its default where the registry does not know it. */
export function own(id: string, fallback: number): number {
  const v = Number(params.get(id)?.value)
  return Number.isFinite(v) ? v : fallback
}

const linear = (hex: number): RGB => [hex >> 16 & 255, hex >> 8 & 255, hex & 255].map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }) as RGB
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

/** The ground's mean albedo, as the game's bounce light takes it (`lightRig.ts` `applyBounce`). */
export function farGroundAlbedo(look: number): RGB {
  const pal = paletteFor(look), ground = mix(linear(pal.groundLight), linear(pal.groundDark), 0.5)
  if (look !== LOOK_ALPINE) return ground
  const stony = mix(ground, mix(linear(pal.rockLight), linear(pal.rockDark), 0.5), 0.55), l = luminance(stony)
  return mix(stony, [l, l, l], 0.5)
}

/**
 * The local hour a sun direction belongs to, seen from a latitude: `sunDirection` undone, whatever the season. The starlight key drifts with it.
 * The height alone does not say it: in summer the sun is still up after 18 h, on the far side of the pole.
 */
export function farHourOf(sun: Vec3, azimuthDegrees: number, latitudeDegrees: number): number {
  const a = azimuthDegrees * Math.PI / 180, lat = latitudeDegrees * Math.PI / 180
  const east = sun[0] * Math.cos(a) - sun[2] * Math.sin(a), south = sun[0] * Math.sin(a) + sun[2] * Math.cos(a)
  return wrapHour(12 + Math.atan2(-east, sun[1] * Math.cos(lat) + south * Math.sin(lat)) * 12 / Math.PI)
}

export function farLight(sun: Vec3, p: SkyParams, sky: FarLightSky, world: FarLightWorld): FarLight {
  const { zenith: z, mean: m, exposure } = sky
  const night = nightAmount(sun[1]), moon = moonAmount(sun[1]), air = Math.min(1, Math.max(0, p.atmosphere ?? 1))
  const moonlight = moonlightHere(own('sky.moonlight', 3.5), air)
  const level = own('sky.starlightBrightness', 0.25), nightLevel = (1 + (level - 1) * night) * moonlitShade(moonlight, night)
  const key: Vec3 = [sun[0], sun[1], sun[2]], keyLight: RGB = [0, 0, 0]
  if (moon > 0) {
    starlightKeyDirection(world.azimuth, farHourOf(sun, world.azimuth, world.latitude), key)
    starlightKeyColor(moon, level, Math.max(exposure, 0.25), world.nightFill, keyLight, moonlight)
  } else {
    sunlightColor(sun, p, keyLight)
    const strong = world.intensity * (sky.vault ? fireStormSun(sky.vault.y, sky.vault.weight) : 1)
    for (let i = 0; i < 3; i++) keyLight[i] = Math.min(1, Math.max(0, keyLight[i] || 0)) * strong
  }
  // The sky's own light: the zenith by sun.ambient, and a share of the horizon at a low sun.
  const fire = sky.vault, amount = fire ? fire.x * fire.weight : 0
  const storm = fire && fire.y > 0.001 ? 1 - 0.2 * fire.y * fire.weight : 1
  const hemi = storm * (1 + (fireClearFillBoost(world.look, sun[1]) - 1) * amount)
  const amb = Math.PI * world.ambient, low = lowSunGrade(sun[1]) * LOW_SUN_FILL * amb * (1 + (fireLowSunFillScale(world.look, sun[1]) - 1) * amount)
  const fill: RGB = [0, 0, 0]
  for (let i = 0; i < 3; i++) fill[i] = (z[i] * amb + m[i] * low) * nightLevel * hemi
  const keep = Math.max(0, world.fillSaturation + (1 - world.fillSaturation) * night)
  if (keep < 1) {
    const l = luminance(fill), lean = [1 + 0.04 * (1 - keep), 1, 1 - 0.06 * (1 - keep)]
    for (let i = 0; i < 3; i++) fill[i] = l * lean[i] + (fill[i] - l) * keep
  }
  // And what the game adds from sunset on, so the ground's light never dips between the sun and the stars.
  const natural = exposure * (luminance(keyLight) * (moon > 0 ? NIGHT_SKY_DIR_Y : Math.max(0, sun[1])) + luminance(fill))
  const stars = starlightAmbientFill(sun[1], air, level, exposure, natural, world.nightFill, undefined, moonlight), tint = starlightGroundTint(world.look)
  const under: RGB = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    fill[i] += stars[i]
    under[i] = m[i] * amb * 0.5 * nightLevel * storm + stars[i] * STARLIGHT_GROUND_SHARE * tint[i]
  }
  const albedo = farGroundAlbedo(world.look)
  if (air < 0.05) {
    // Without air a shadow has only starlight and the lit ground round it (`airlessFloorParams.ts`).
    const dark = Math.max(moon, smoothstep(0.15, -0.045, sun[1]))
    const floor = airlessFloor(
      { air, sunY: sun[1], sunlight: dark > 0 ? [0, 0, 0] : keyLight, albedo, parent: 0, moon: dark },
      { on: own('light.airlessFloor', 1), starlight: own('light.airlessStarlight', 0.4), bounce: own('light.airlessBounce', 0.07), planetshine: 0 },
    )
    for (let i = 0; i < 3; i++) { fill[i] += floor.sky[i]; under[i] += floor.ground[i] }
  }
  // The bounce off the ground (`lightRig.ts` `applyBounce`).
  const bounce = Math.max(0, own('light.bounce', 1)), up = Math.min(1, Math.max(0, moon > 0 ? key[1] * STARLIGHT_GROUND_SHARE : sun[1])) * bounce
  for (let i = 0; i < 3; i++) under[i] = under[i] * (1 - 0.5 * Math.min(1, bounce)) + albedo[i] * keyLight[i] * up
  // The sky's map: on Fire by day its own black ground, on sunlit Mars its rust, and elsewhere that fill (`Environment.ts` `setGroundBounce`).
  const readable = Math.max(0, own('light.twilightReadability', 1)), rust = world.mars ? marsGroundReplace(sun[1]) : 0, black = world.look === LOOK_KALRAITH ? 1 - night : 0
  const direct = moon > 0 ? 0 : Math.min(1, Math.max(0, sun[1])), lifts = readable > 0 ? readable * (1 + rust * 0.45) : rust
  const mirror: FarLight['mirror'] = {
    ground: black > 0 ? [0, 1, 2].map(i => mirroredGroundLight(under[i], albedo[i], keyLight[i], direct, fill[i], black)) as RGB : [under[0], under[1], under[2]],
    replace: Math.max(rust, black), strength: Math.max(lifts, black),
  }
  // The least open ground shows after dark (`skyAccessNodes.ts` `openGroundMinimumRadiance`), through that
  // world's own grade: the picture is bent to show it (`farGrade.ts`). Under air it is there before the rule for
  // dim light, from a sun some twenty degrees up, or a hill's shade is black where the world has it lit (#1151).
  const dusk = dimAmount(sun[1]), pal = paletteFor(world.look)
  const moonUp = moon > 0 ? moon * moonShadowShare(moonlight) : 0
  const least = Math.max(dusk, duskGroundFloor(sun[1], air)) * exposedForShown(openGroundTarget(Number(nightGroundMinimum.value), Number(caveMinimum.value)), greyGrade(worldGrade(world.kind, world.look, world.plain)), shownTone(world.plain)) / (CAVE_MIN_EDGE * Math.max(exposure, 0.02))
  // Cloud, as the game lights its flat clouds (`AlienSkyMesh.ts` `flatCloudShadeF16`): by day the sky behind
  // them and the sun on top, or a white cloud is a grey patch on a bright horizon; after dark the sky
  // behind them, the land's own fill and a little starlight; each in that world's cloud colours. The
  // neighbour planets' light on them is left out.
  const glow = world.nightClouds, dark = night * Math.min(1, glow), tints = cloudPalette(strataFor(world.look, air), night)
  const starry = cloudStarlightFill(night, glow * own('post.cloudStarlight', 1) * air), share = FLAT_CLOUD_FILL * nightAmbientShare(glow)
  const raised = Math.max(0.02, smoothstep(-0.08, 0.3, sun[1])), sunlit = moon > 0 ? 0 : sunE(1) * CLOUD_SUN * CLOUD_LIT / Math.max(world.intensity, 1e-6)
  const cloud: FarLight['cloud'] = { light: [0, 0, 0], sky: [0, 0, 0] }
  for (let i = 0; i < 3; i++) {
    const lit = night * (fill[i] + 0.5 * under[i]) / Math.PI * share + starry[i] * FLAT_CLOUD_FILL
    cloud.light[i] = keyLight[i] * sunlit * tints.lit[i] * raised * (1 - dark) + lit * tints.shade[i] * CLOUD_BODY * dark
    cloud.sky[i] = tints.shade[i] * (raised * (1 - dark) + 0.75 * dark)
  }
  const above = luminance(fill) / Math.PI, below = luminance(under) / Math.PI, star = moon > 0 ? luminance(keyLight) / Math.PI : 0
  return {
    cloud, mirror, key, keyLight, sunUp: moon > 0 ? 0 : 1, casts: moon > 0 ? moon * moonShadowShare(moonlight) : 1, shadeDeep: shaftLook(undefined, world).land, fillSky: fill, fillGround: under,
    least: [openMinimumTint(0, moonUp) * least, openMinimumTint(1, moonUp) * least, openMinimumTint(2, moonUp) * least],
    dim: [dusk * Math.max(0, Number(lightDimContrast.value)) * moonlitDimShare(moonUp), dimReference(linear(pal.groundLight), linear(pal.groundDark))],
    night: [above, below, star, moon > 0 ? moonlitLeafShare(moonlight) : 1],
    // The ground's daylight is full from a sun a fifth up (`ProceduralTerrain.ts`), and the edges have theirs from its first twentieth (`material.ts`).
    glass: world.look === LOOK_KALRAITH ? [fireSkyReturn({ sky: above, bounce: below, night: dusk, groundLight: above + star * NIGHT_SKY_DIR_Y }), smoothstep(0, 0.05, Math.min(1, Math.max(0, sun[1] * 5)))] : [0, 0],
  }
}
