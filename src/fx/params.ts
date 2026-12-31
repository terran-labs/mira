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
/** The distant sea's pattern (lava.farTexture, issue 311): its size against the default and how strongly it shows. */
export const farScale = number('farScale', 'Distant pattern size', 1, 0.4, 3, 0.05)
export const farContrast = number('farContrast', 'Distant pattern strength', 1, 0, 1.5, 0.05)
export const windX = number('windX', 'Wind east', 0.8, -10, 10)
export const windZ = number('windZ', 'Wind south', 0.3, -10, 10)
export const particleBudget = defineParam({ id: 'lava.particleBudget', label: 'Particle budget', group: 'Lava', scope: 'client', default: 2400, min: 0, max: 4800, step: 48, deferred: true })
/** Flames licking up from open lava in drifting patches: how many and how tall. 0 turns them off. */
export const lavaFire = defineParam({ id: 'lava.fire', label: 'Flames on lava', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Embers and sparks rising from lava and its shore. 0 turns them off. */
export const lavaEmbers = defineParam({ id: 'lava.embers', label: 'Embers and sparks', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Molten rim glow where vehicles intersect lava. 0 turns it off. */
export const contactGlow = defineParam({ id: 'lava.contactGlow', label: 'Contact rim glow', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/**
 * The crust parting in a moving vehicle's wake (issue 335, the preview lava.crustCracks in
 * shared/previewParams.ts): how much wider the surface's own seams open, how much hotter they
 * run, how many seconds of travel the wake trails, the speed at which it is at full strength,
 * and how long it takes to settle once the vehicle stops. All of it is zero at rest.
 */
export const crackWiden = defineParam({ id: 'lava.crackWiden', label: 'Wake crack widening', group: 'Lava', scope: 'world', default: 6, min: 0, max: 12, step: 0.05 })
export const crackGlow = defineParam({ id: 'lava.crackGlow', label: 'Wake crack heat', group: 'Lava', scope: 'world', default: 0.7, min: 0, max: 1, step: 0.01 })
export const crackWake = defineParam({ id: 'lava.crackWake', label: 'Wake crack trail (s)', group: 'Lava', scope: 'world', default: 3, min: 0, max: 6, step: 0.05 })
export const crackSpeed = defineParam({ id: 'lava.crackSpeed', label: 'Wake crack full speed (m/s)', group: 'Lava', scope: 'world', default: 3, min: 1, max: 30, step: 0.5 })
export const crackSettle = defineParam({ id: 'lava.crackSettle', label: 'Wake crack settle (s)', group: 'Lava', scope: 'world', default: 0.6, min: 0.05, max: 3, step: 0.05 })

/**
 * The gas a vehicle stirs up where it sits in lava: how much of it. 0 turns it off. It is the
 * surface gases' own wisp (contactWisp.ts), a few thin layers hugging the lava round the hull.
 * Issue 263: it was a ring of nearly solid flames, which the owner called comically terrible.
 */
export const contactFire = defineParam({ id: 'lava.contactFire', label: 'Vehicle gas in lava', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Width of one wisp of that gas, metres, and its height as a share of its width. */
export const contactGasSize = defineParam({ id: 'lava.contactGasSize', label: 'Vehicle gas width (m)', group: 'Lava', scope: 'world', default: 3, min: 0.5, max: 6, step: 0.1 })
export const contactGasHeight = defineParam({ id: 'lava.contactGasHeight', label: 'Vehicle gas height (of width)', group: 'Lava', scope: 'world', default: 0.45, min: 0.15, max: 0.9, step: 0.05 })
/**
 * Light of that gas against one wisp over open lava. Over 1 by default: there are only a few
 * wisps round a vehicle and they are smaller, where a fire on the lake is dozens overlapping.
 */
export const contactGasLight = defineParam({ id: 'lava.contactGasLight', label: 'Vehicle gas light', group: 'Lava', scope: 'world', default: 1.3, min: 0, max: 2, step: 0.05 })
/** How long a wisp of it lasts, seconds, and how fast it creeps outward from the hull, m/s. */
export const contactGasLife = defineParam({ id: 'lava.contactGasLife', label: 'Vehicle gas life (s)', group: 'Lava', scope: 'world', default: 3.2, min: 1, max: 8, step: 0.1 })
export const contactGasDrift = defineParam({ id: 'lava.contactGasDrift', label: 'Vehicle gas creep (m/s)', group: 'Lava', scope: 'world', default: 0.25, min: 0, max: 2, step: 0.05 })
/**
 * Flecks of lava a vehicle throws up where it breaks the surface: how many. 0 turns them off.
 * A still vehicle sheds a few; the count climbs with its speed through the lava (issue 263,
 * the owner: "more splashing glowing particles ... little flecks of lava scattered to the wind").
 */
export const contactSparks = defineParam({ id: 'lava.contactSparks', label: 'Lava flecks off a vehicle', group: 'Lava', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Share of the weather's wind a fleck is born into: 0 falls straight back, 1 goes with the gust. */
export const fleckWind = defineParam({ id: 'lava.fleckWind', label: 'Fleck wind carry', group: 'Lava', scope: 'world', default: 0.85, min: 0, max: 1.5, step: 0.05 })
/** How hard flecks are thrown, how large they are and how long they glow, against the defaults. */
export const fleckThrow = defineParam({ id: 'lava.fleckThrow', label: 'Fleck throw', group: 'Lava', scope: 'world', default: 1, min: 0.3, max: 2.5, step: 0.05 })
export const fleckSize = defineParam({ id: 'lava.fleckSize', label: 'Fleck size', group: 'Lava', scope: 'world', default: 1, min: 0.4, max: 3, step: 0.05 })
export const fleckLife = defineParam({ id: 'lava.fleckLife', label: 'Fleck life', group: 'Lava', scope: 'world', default: 1, min: 0.4, max: 3, step: 0.05 })
/** Height of every flame: over open lava, at vents and the gas round a vehicle. */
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
/**
 * CIE 1931 Planck + Hottel-Broughton soot blackbody thermal shading and energy-conserving spark
 * streaks (#1577): 0 legacy ramps, 1 Balanced Blackbody (default), 2 Warm Ember, 3 Vivid Incandescent.
 * Client-scoped uniform switch (zero shader rebuilds, identical defaults on beta and production).
 */
export const fireBlackbody = defineParam<number>({ id: 'lava.fireBlackbody', label: 'Blackbody flame shading (0 off, 1 balanced, 2 warm, 3 vivid)', group: 'Lava', scope: 'client', default: 1, min: 0, max: 3, step: 1 })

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
/** Study the three crust coverages in one Fire pipeline. Zero keeps the original skin. */
export const raftStyle = defineParam<number>({ id: 'lava.rafts', label: 'Fire crust (0 original, 1 dark, 2 balanced, 3 open)', group: 'Lava', scope: 'client', default: 2, min: 0, max: 3, step: 1 })
/** Which look the lava sea, lakes, pools and rivers wear. */
export const surfaceStyle = defineParam<number>({ id: 'lava.surfaceLook', label: 'Lava look (0 liquid, 1 veined, 2 cells)', group: 'Lava', scope: 'world', default: 2, min: 0, max: SURFACE_LOOKS.length - 1, step: 1 })
export const surfaceLook = (): SurfaceLook => SURFACE_LOOKS[look(surfaceStyle.value, SURFACE_LOOKS.length - 1)]
