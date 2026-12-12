/**
 * How much daylight falls on liquids, from the night ambient setting to 1 in daylight: one render-group uniform
 * that water surfaces seen from below and splashes multiply their self-lit colours by, since
 * those are unlit and would otherwise glow at night. Set once a frame by `Underwater.update`.
 */
import { renderGroup, uniform } from 'three/tsl'
import { Color, MathUtils } from 'three/webgpu'
import { waterTwilightScatter, waterTwilightWarmth } from '../../../shared/previewParams'

const twilightBody = new Color(0, 0, 0)
export const twilightBodyNode = uniform(new Color(0, 0, 0)).setGroup(renderGroup).onRenderUpdate(() => twilightBody)
const luminance = ({ r, g, b }: Color) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** Extra body radiance from the sky that lights the terrain. Warmth borrows the sun's
 * chromaticity at equal luminance. The surface composite sets the optical path weight. */
export function updateTwilightBody(sunY: number, skyLight: Color, sunLight: Color): void {
  const twilight = MathUtils.smoothstep(sunY, -0.12, 0.015) * (1 - MathUtils.smoothstep(sunY, 0.08, 0.38))
  const strength = twilight * waterTwilightScatter.value / Math.PI
  if (strength <= 0) {
    twilightBody.setRGB(0, 0, 0)
    return
  }
  twilightBody.copy(skyLight)
  const solarLuma = luminance(sunLight)
  const warmth = waterTwilightWarmth.value
  if (warmth > 0 && solarLuma > 1e-5) {
    const scale = luminance(skyLight) / solarLuma
    twilightBody.r = MathUtils.lerp(twilightBody.r, sunLight.r * scale, warmth)
    twilightBody.g = MathUtils.lerp(twilightBody.g, sunLight.g * scale, warmth)
    twilightBody.b = MathUtils.lerp(twilightBody.b, sunLight.b * scale, warmth)
  }
  twilightBody.multiplyScalar(strength)
}

export const liquidDaylight = { value: 1 }
export const liquidDaylightNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => liquidDaylight.value)

/**
 * 1 while the camera is in water, else 0. Seen from above, the only underside of a water
 * surface in view is the far sea curving away past the planet's horizon, which must not draw;
 * from below the underside is the surface itself. Set by `Underwater.update`.
 */
export const cameraInWater = { value: 0 }
export const cameraInWaterNode = uniform(0).setGroup(renderGroup).onRenderUpdate(() => cameraInWater.value)

/**
 * 1 while the camera is submerged in lava (Omega sub-lava mode, #477), else 0. Seen from above,
 * back faces of the lava surface past the horizon are discarded; from inside lava they draw as
 * the incandescent molten ceiling overhead. Set by `Underwater.update`.
 */
export const cameraInLava = { value: 0 }
export const cameraInLavaNode = uniform(0).setGroup(renderGroup).onRenderUpdate(() => cameraInLava.value)
