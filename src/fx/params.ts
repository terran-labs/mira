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

/**
 * Looks (issues 210 and 211, the art-direction gate in docs/ART-STYLE.md section 7). A look is a
 * row of plain numbers that the shaders read as uniforms, so changing lava.fireLook or
 * lava.surfaceLook is instant on both backends and builds no shader.
 */
const look = (value: number, max: number) => Math.max(0, Math.min(max, Math.round(Number.isFinite(value) ? value : 0)))

/** Every number that separates one fire look from another. */
export interface FireLook {
  name: string
  /** Width and height of a wisp's quad against the old tongue, and how fast its noise climbs. */
  width: number; height: number; flow: number
  /** Noise cells across a wisp: low is broad billows, high is fine strands. */
  grain: number
  /** Power on the strand noise: 1 is a soft cloud, 3 is separate threads. */
  filament: number
  /** How far up the wisp starts thinning out, 0 (from the root) to 1 (only at the tip). */
  reach: number
  /** Light of one layer. Layers add, so this stays well under 1. */
  light: number
  /** Largest share of the background one layer hides. Low on purpose: a wisp is never a silhouette. */
  cover: number
  /** Temperature scale: under 1 keeps the fire amber and red, over 1 lets the root go yellow white. */
  warmth: number
  /** A wide, faint glow round the root that wavers with the heat. */
  haze: number
  /** Embers and sparks: size and light against the old ones. */
  emberSize: number; emberLight: number
  /** Smoke opacity against the old puffs. */
  smoke: number
}
export const FIRE_LOOKS: readonly FireLook[] = [
  { name: 'Silk veils', width: 1.9, height: 1.5, flow: 0.55, grain: 1.5, filament: 2.3, reach: 0.25, light: 0.55, cover: 0.1, warmth: 0.86, haze: 0.5, emberSize: 0.7, emberLight: 1.2, smoke: 0.55 },
  { name: 'Rolling blaze', width: 2.5, height: 1.15, flow: 0.8, grain: 0.95, filament: 1.25, reach: 0.5, light: 0.6, cover: 0.2, warmth: 1.05, haze: 0.85, emberSize: 0.85, emberLight: 1.4, smoke: 0.9 },
  { name: 'Ember breath', width: 2.5, height: 0.7, flow: 0.4, grain: 1.2, filament: 1.7, reach: 0.1, light: 0.6, cover: 0.04, warmth: 0.72, haze: 2, emberSize: 1.3, emberLight: 3.5, smoke: 0.35 },
]
/** Which fire look every flame, ember and wisp of smoke wears. */
export const fireStyle = defineParam<number>({ id: 'lava.fireLook', label: 'Flame look (0 veils, 1 blaze, 2 embers)', group: 'Lava', scope: 'world', default: 2, min: 0, max: FIRE_LOOKS.length - 1, step: 1 })
export const fireLook = (): FireLook => FIRE_LOOKS[look(fireStyle.value, FIRE_LOOKS.length - 1)]

/** Every number that separates one lava surface look from another. */
export interface SurfaceLook {
  name: string
  /** Share of lava.flowSpeed the surface moves at: viscous lava creeps. */
  flow: number
  /** How far the slow eddies bend the pattern, and how long it is drawn out along the flow. */
  swirl: number; stretch: number
  /** Temperature of the open melt: its middle value and how far it swings between cool and hot. */
  warmth: number; contrast: number
  /** Bright threads along the seams of the flow: strength and width. */
  veins: number; veinWidth: number
  /** Broad upwelling cells, bright at the centre and cooler where they meet. */
  cells: number
  /** Dark skin: how readily it forms (with lava.crust), how dark it gets, and whether it gathers where cells sink. */
  skin: number; skinDark: number; skinAtSinks: number
  /** Shore: light of the lapping edge, and how much the shallows cool and skin over. */
  lap: number; margin: number
  /** Share of the molten glow the sea keeps where distance blurs the pattern away. */
  far: number
}
export const SURFACE_LOOKS: readonly SurfaceLook[] = [
  { name: 'Liquid fire', flow: 0.4, swirl: 2.4, stretch: 1.25, warmth: 0.46, contrast: 0.8, veins: 0.34, veinWidth: 0.05, cells: 0.15, skin: 0.3, skinDark: 0.8, skinAtSinks: 0.3, lap: 0.7, margin: 0.55, far: 0.42 },
  { name: 'Molten veins', flow: 0.3, swirl: 1.7, stretch: 2.3, warmth: 0.3, contrast: 0.7, veins: 0.7, veinWidth: 0.03, cells: 0, skin: 1, skinDark: 0.9, skinAtSinks: 0, lap: 0.85, margin: 0.75, far: 0.24 },
  { name: 'Convection cells', flow: 0.22, swirl: 1.2, stretch: 1, warmth: 0.36, contrast: 0.45, veins: 0.36, veinWidth: 0.04, cells: 0.6, skin: 0.5, skinDark: 0.7, skinAtSinks: 1, lap: 0.6, margin: 0.65, far: 0.3 },
]
/** Which look the lava sea, lakes, pools and rivers wear. */
export const surfaceStyle = defineParam<number>({ id: 'lava.surfaceLook', label: 'Lava look (0 liquid, 1 veined, 2 cells)', group: 'Lava', scope: 'world', default: 2, min: 0, max: SURFACE_LOOKS.length - 1, step: 1 })
export const surfaceLook = (): SurfaceLook => SURFACE_LOOKS[look(surfaceStyle.value, SURFACE_LOOKS.length - 1)]
