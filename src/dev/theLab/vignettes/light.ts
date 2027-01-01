/**
 * The light on a home vignette: the sums `Environment.ts` does for the game, for one still moment.
 *
 * The sun, the sky's fill, the starlight, the bounce off the ground, the exposure and the sky's
 * reflections all come from the planet's own settings, so a set shows a creature in the light a
 * player meets it in.
 */
import * as THREE from 'three/webgpu'
import { sunNightSkyFill } from '../../../../shared/params'
import { lightTwilightReadability, skyFillSaturation, skyIonosphereAurora, skyMoonlight, skyPlanetaryAtmo, skyStarlightBrightness } from '../../../../shared/previewParams'
import { cloudPalette, strataFor } from '../../../fx/post/cloudLook'
import { applyBounce, groundReference, lightSkyReflection } from '../../../world/lightRig'
import { AlienSkyMesh } from '../../../world/sky/AlienSkyMesh'
import { addAirlessFloor } from '../../../world/sky/airlessFloorParams'
import { starRadiance } from '../../../world/sky/airlessLighting'
import { MOONLIT_PAINT_MUTE, dimAmount, dimLight, duskGroundFloor, moonlitDimShare, lightDimContrast } from '../../../world/sky/dimLight'
import { IBL_GROUND_BOUNCE_GAIN, SkyEnvironmentMap } from '../../../world/sky/SkyEnvironmentMap'
import {
  TWILIGHT_LEVEL, autoExposure, betaM, betaR, glowTint, horizonColors, lowSunGrade, luminance, moonAmount, nightAmount, nightTint,
  sanitizeRGB, sunE, sunlightColor, twilightAmount, twilightTint, type Vec3,
} from '../../../world/sky/skyMath'
import {
  cloudCoverage, currentSkyParams, skyAurora, skyAutoExposure, skyExposure, skyStars, sunAmbient, sunIntensity, sunStarlight,
} from '../../../world/sky/skyParams'
import { duskTint } from '../../../world/sky/planetaryAtmo'
import { moonShadowShare, moonlightHere, STARLIGHT_GROUND_SHARE, starlightAmbientFill, starlightGroundTint, starlightKeyColor } from '../../../world/sky/starlightNight'
import { skyAccessLight } from '../../../world/terrain/caves/skyAccessNodes'

/** As in `Environment.ts`: how much a low sun's glow fills the shade, and how far the eye adapts to it. */
const LOW_SUN_FILL = .45, SUNWARD_ADAPT = .1
const { clamp, smoothstep } = THREE.MathUtils

/** Light one scene. `reflections` keeps its map on `held`, and every scene in turn borrows it. */
function lightSet(sky: AlienSkyMesh, reflections: SkyEnvironmentMap, held: THREE.Scene, scene: THREE.Scene, sun: Vec3, look: number) {
  const params = currentSkyParams(), air = clamp(params.atmosphere ?? 1, 0, 1)
  const night = nightAmount(sun[1]), moon = moonAmount(sun[1]), low = lowSunGrade(sun[1])
  const { zenith, mean, side, toward } = horizonColors(sun, params)
  for (const colour of [zenith, mean, side, toward]) sanitizeRGB(colour, 50)
  const glow = low * SUNWARD_ADAPT
  const seen = zenith.map((c, i) => (1 - glow) * .5 * (c + side[i]) + glow * toward[i]) as Vec3
  const exposure = skyExposure.value * autoExposure(luminance(seen), skyAutoExposure.value) * (1 + 5 * moon * (1 - air) * sunStarlight.value)

  // What the last set hung in the sky.
  sky.celestialEnabled.value = 0
  sky.aurora.gate.value = 0
  // The ionosphere's aurora is flown through, and needs the whole planet's air. A picture from the ground has the dome's.
  // The same goes for its air: a phone's sky leaves the dome's own out unless that is asked for.
  const shell = skyIonosphereAurora.value, planetary = skyPlanetaryAtmo.value
  skyIonosphereAurora.value = skyPlanetaryAtmo.value = 0
  try { sky.syncShaderFeatures() } finally {
    skyIonosphereAurora.value = shell
    skyPlanetaryAtmo.value = planetary
  }

  sky.sunDirection.value.set(...sun)
  sky.sunE.value = sunE(sun[1])
  sky.betaM.value.fromArray(betaM(params))
  sky.betaR.value.fromArray(betaR(params))
  sky.mieDirectionalG.value = params.mieDirectionalG
  sky.glowTint.value.fromArray(glowTint(params))
  sky.duskTint.value.fromArray(duskTint(params))
  sky.twilightColor.value.fromArray(twilightTint(params)).multiplyScalar(air * twilightAmount(sun[1]) * TWILIGHT_LEVEL)
  sky.nightColor.value.fromArray(nightTint(params)).multiplyScalar(air * night * .08 * params.nightBrightness)
  sky.starExposure.value = exposure
  sky.starBrightness.value = Math.max(night, 1 - air)
  sky.starFieldGain.value = starRadiance(skyStars.value, night, air, exposure)
  sky.auroraStrength.value = air * night * skyAurora.value
  sky.cloudCoverage.value = air > 0 ? cloudCoverage.value : 0
  const cloud = cloudPalette(strataFor(look, air), night)
  sky.cloudLitTint.value.fromArray(cloud.lit)
  sky.cloudShadeTint.value.fromArray(cloud.shade)

  // Direct light: the sun until it is down, then starlight from high on the side it set.
  const from = new THREE.Vector3(...sun)
  if (moon > 0) from.set(sun[0], .36, sun[2]).normalize()
  const direct = (moon > 0
    ? starlightKeyColor(moon, skyStarlightBrightness.value, Math.max(exposure, .25), sunNightSkyFill.value, undefined, moonlightHere(skyMoonlight.value, air))
    : sanitizeRGB(sunlightColor(sun, params), 1).map(c => c * sunIntensity.value)) as Vec3
  const key = new THREE.DirectionalLight(new THREE.Color(...direct), 1)

  // The sky's own light, and what is left of it at night.
  const ambient = Math.PI * sunAmbient.value
  const fill = new THREE.HemisphereLight(0, 0, 1), ground = new THREE.Color()
  const above = zenith.map((c, i) => ambient * (c + low * LOW_SUN_FILL * mean[i])) as Vec3
  const grey = luminance(above), keep = skyFillSaturation.value + (1 - skyFillSaturation.value) * night
  for (let i = 0; i < 3; i++) above[i] = grey + (above[i] - grey) * keep
  const stars = starlightAmbientFill(sun[1], air, skyStarlightBrightness.value, exposure,
    exposure * (luminance(direct) * Math.max(0, from.y) + luminance(above)), sunNightSkyFill.value, undefined, moonlightHere(skyMoonlight.value, air))
  const tint = starlightGroundTint(look)
  fill.color.setRGB(above[0] + stars[0], above[1] + stars[1], above[2] + stars[2])
  ground.setRGB(...mean.map((c, i) => c * ambient * .5 + stars[i] * STARLIGHT_GROUND_SHARE * tint[i]) as Vec3)
  addAirlessFloor(fill.color, ground, air, sun[1], key.color, Math.max(moon, 1 - smoothstep(sun[1], -.045, .15)), 0)
  applyBounce(fill.groundColor, ground, key.color, moon > 0 ? from.y * STARLIGHT_GROUND_SHARE : sun[1])

  // The least light open ground has after sunset, and how dim light evens out bright and dark things (#1156).
  const lit = (c: THREE.Color) => luminance([c.r, c.g, c.b]) / Math.PI
  skyAccessLight.keyIsSky = moon > 0 ? 1 : 0
  skyAccessLight.night = dimAmount(sun[1])
  skyAccessLight.duskFloor = duskGroundFloor(sun[1], air)
  skyAccessLight.sky = lit(fill.color)
  skyAccessLight.bounce = lit(fill.groundColor)
  skyAccessLight.key = skyAccessLight.keyIsSky * lit(key.color)
  skyAccessLight.keyDir.copy(from)
  skyAccessLight.groundLight = skyAccessLight.sky + skyAccessLight.key * from.y
  const moonUp = moon * moonShadowShare(moonlightHere(skyMoonlight.value, air))
  dimLight.exponent = skyAccessLight.night * Math.max(0, lightDimContrast.value) * moonlitDimShare(moonUp)
  dimLight.reference = groundReference(look)
  dimLight.mute = moonUp * MOONLIT_PAINT_MUTE

  reflections.setGroundBounce(fill.groundColor, IBL_GROUND_BOUNCE_GAIN * lightTwilightReadability.value)
  reflections.update(0, 2, true)
  scene.environment = held.environment
  scene.environmentIntensity = lightSkyReflection.value

  return {
    key, fill, from, exposure, night, mean, air,
    /** 1 in full daylight, 0 once the sun is down. */
    day: smoothstep(sun[1], -.12, .45),
  }
}

/** The sky and its reflections, built once and shared by every set a studio draws. */
export function createLight(renderer: THREE.WebGPURenderer) {
  const sky = new AlienSkyMesh(), held = new THREE.Scene()
  sky.scale.setScalar(19000)
  const reflections = new SkyEnvironmentMap(held, renderer, sky)
  return {
    sky,
    light: (scene: THREE.Scene, sun: Vec3, look: number) => lightSet(sky, reflections, held, scene, sun, look),
    dispose() {
      reflections.dispose()
      sky.geometry.dispose()
      ;(sky.material as THREE.Material).dispose()
      Object.assign(skyAccessLight, { keyIsSky: 0, night: 0, groundLight: 0, sky: 0, bounce: 0, key: 0 })
      dimLight.exponent = dimLight.mute = 0
    },
  }
}
