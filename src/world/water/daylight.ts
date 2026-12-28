/**
 * How much daylight falls on liquids, from the night ambient setting to 1 in daylight: one render-group uniform
 * that water surfaces seen from below and splashes multiply their self-lit colours by, since
 * those are unlit and would otherwise glow at night. Set once a frame by `Underwater.update`.
 */
import { renderGroup, uniform } from 'three/tsl'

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
 * 1 while the camera is in a seabed dome's air under the sea, or just under its moonpool's water
 * (#542), else 0. `cameraInWater` is 1 there too, so the sea's underside shows beyond the glass;
 * this tells a water surface to decide its side per pixel instead (the camera above the pixel sees
 * its top: the moonpool from the floor), because one camera sees both. Set by `Underwater.update`.
 */
export const cameraInPocket = { value: 0 }
export const cameraInPocketNode = uniform(0).setGroup(renderGroup).onRenderUpdate(() => cameraInPocket.value)

/**
 * 1 while the camera is submerged in lava (Omega sub-lava mode, #477), else 0. Seen from above,
 * back faces of the lava surface past the horizon are discarded; from inside lava they draw as
 * the incandescent molten ceiling overhead. Set by `Underwater.update`.
 */
export const cameraInLava = { value: 0 }
export const cameraInLavaNode = uniform(0).setGroup(renderGroup).onRenderUpdate(() => cameraInLava.value)
