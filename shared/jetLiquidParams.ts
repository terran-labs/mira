import { defineParam } from './params'

/**
 * The Jet in water and lava (issue 632). The owner, 11 December 2026: "Its jets should just not
 * function at all underwater. Instead, it should rapidly tumble, float to the surface. The harder
 * you crash into the water, the deeper you should go, but you should just float to the surface
 * again." And: "Thrusters should give the jet roll yacht etc. control but no forward velocity."
 *
 * On in beta for the owner to judge; production keeps the underwater hover navigation
 * (`jet.subMode`) until he signs it off.
 */
export const jetLiquidFloat = defineParam<number>({
  id: 'jet.liquidFloat', label: 'Floats up in water and lava (no thrust under)', group: 'Jet', scope: 'world',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

const liquid = (id: string, label: string, initial: number, min: number, max: number, step: number) =>
  defineParam({ id: `jet.liquid.${id}`, label, group: 'Jet', scope: 'world', default: initial, min, max, step })

/** How far the Jet's centre must be under the surface before its engines stop; above it they work. */
export const jetLiquidDepth = liquid('depth', 'Engines stop this deep (m)', .5, .2, 1.5, .05)
/**
 * Buoyancy over weight in water under the float rule, in place of water.jet.buoyancy (1, neutral):
 * high, so it surfaces fast and rests with its engines clear ("aggressively float").
 */
export const jetLiquidBuoyancy = liquid('buoyancy', 'Buoyancy in water / weight', 1.6, 1, 4, .05)
/** The most angular acceleration the player's roll, pitch and yaw can apply under a liquid. */
export const jetLiquidAttitude = liquid('attitude', 'Attitude authority under liquid (rad/s²)', 5, 0, 20, .25)
/** The turn rate a held roll, pitch or yaw input asks for under a liquid. */
export const jetLiquidTurnRate = liquid('turnRate', 'Turn rate under liquid (rad/s)', 2.5, .5, 6, .1)
/** How quickly a liquid damps the Jet's spin. */
export const jetLiquidSpinDrag = liquid('spinDrag', 'Spin damping under liquid (per s)', 1.2, 0, 6, .1)
/** Spin given on entry for each metre per second the Jet hits the surface at. */
export const jetLiquidTumble = liquid('tumble', 'Entry tumble (rad/s per m/s)', .15, 0, .3, .01)
/** A wandering torque while it rises, so it tumbles up and the player has something to fight. */
export const jetLiquidWobble = liquid('wobble', 'Tumble while rising (rad/s²)', 3.5, 0, 8, .1)
/** The fastest the Jet rises through lava toward its float line. */
export const jetLiquidLavaRise = liquid('lavaRise', 'Rise through lava (m/s)', 4, .5, 10, .25)
