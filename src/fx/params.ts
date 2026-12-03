import { defineParam } from '../../shared/params'
const number = (id: string, label: string, value: number, min: number, max: number, step = 0.01) =>
  defineParam({ id: `lava.${id}`, label, group: 'Lava', scope: 'world', default: value, min, max, step })
export const flowSpeed = number('flowSpeed', 'Flow speed', 0.6, 0, 10)
export const flowDirection = number('flowDirection', 'Flow direction', 0.7, -Math.PI, Math.PI)
export const crustAmount = number('crust', 'Cooling crust', 0.4, 0, 1)
export const glowIntensity = number('glow', 'Molten glow', 4, 0, 12)
export const glowRed = number('red', 'Molten red', 1, 0, 1)
export const glowGreen = number('green', 'Molten green', 0.16, 0, 1)
export const glowBlue = number('blue', 'Molten blue', 0.005, 0, 1)
export const noiseScale = number('scale', 'Crust scale', 0.3, 0.01, 2)
export const fissureSpacing = number('fissureSpacing', 'Fissure spacing', 1.6, 0.5, 4, 0.05)
export const crustGlow = number('crustGlow', 'Crust emission', 0.35, 0, 2, 0.05)
export const windX = number('windX', 'Wind east', 0.8, -10, 10)
export const windZ = number('windZ', 'Wind south', 0.3, -10, 10)
export const particleBudget = defineParam({ id: 'lava.particleBudget', label: 'Particle budget', group: 'Lava', scope: 'client', default: 2400, min: 0, max: 4800, step: 48, deferred: true })
/** Flames licking up from open lava in drifting patches: how many and how tall. 0 turns them off. */
export const lavaFire = defineParam({ id: 'lava.fire', label: 'Flames on lava', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Embers and sparks rising from lava and its shore. 0 turns them off. */
export const lavaEmbers = defineParam({ id: 'lava.embers', label: 'Embers and sparks', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Molten rim glow where vehicles intersect lava. 0 turns it off. */
export const contactGlow = defineParam({ id: 'lava.contactGlow', label: 'Contact rim glow', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })

/** Fire raised where a vehicle touches lava: how much of it. 0 turns it off. */
export const contactFire = defineParam({ id: 'lava.contactFire', label: 'Vehicle flames in lava', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Sparks and embers thrown where a vehicle breaks the crust. 0 turns them off. */
export const contactSparks = defineParam({ id: 'lava.contactSparks', label: 'Vehicle sparks in lava', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Height of every flame: over open lava, at vents and round a vehicle. */
export const flameHeight = defineParam({ id: 'lava.flameHeight', label: 'Flame height', group: 'Lava', scope: 'world', default: 1, min: 0.3, max: 2.5, step: 0.05 })
/** How hard flames curl and tear. 0 is a still candle flame. */
export const flameTurbulence = defineParam({ id: 'lava.flameTurbulence', label: 'Flame turbulence', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** How much a flame hides what is behind it, which gives it a body in daylight. 0 is added light only. */
export const flameBody = defineParam({ id: 'lava.flameBody', label: 'Flame body', group: 'Lava', scope: 'world', default: 0.85, min: 0, max: 1, step: 0.05 })

/**
 * How the lava particle budget (the smaller of lava.particleBudget and the quality level's
 * particles) is shared. Vents keep the larger part; the flames, embers and shore sparks over
 * open lava take the rest. Shares sum to at most one, so together they never exceed the budget.
 */
export const PARTICLE_SHARES = { vents: 0.6, ambient: 0.4 } as const
