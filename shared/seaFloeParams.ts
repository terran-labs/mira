/**
 * Ice floes in the open water of a frozen sea (issue #1019): how many, how big, and how they tip.
 * The owner, 24 December 2026: "giant floating slabs of ice that tilt and players can slide off of".
 *
 * World scoped: a floe is something a vehicle stands on, so every player in a room must have the
 * same floes, whatever their graphics level. Declared here, where the room reads it
 * (server/room.ts imports this file). The same defaults on beta and production.
 *
 * The tilt is TUNED, not hydrostatic. Real water rights a slab in proportion to the fourth power
 * of its radius: a 1,500 kg buggy on the rim of a 60 m floe would lean it 0.004 degrees. So the
 * stiffness is stated as an outcome instead: `tipAtRim` degrees under `refMass` parked on the rim.
 */
import { defineParam } from './params'

const P = { group: 'Water', scope: 'world' as const }

/** Floes in each basin of open water (the planner places as many as fit, giants first). */
export const seaFloesPerBasin = defineParam({ ...P, id: 'sea.floes.perBasin', label: 'Ice floes per basin', default: 14, min: 0, max: 24, step: 1 })
/** Slabs calved into each great lead. */
export const seaFloesPerLead = defineParam({ ...P, id: 'sea.floes.perLead', label: 'Ice slabs per great lead', default: 3, min: 0, max: 8, step: 1 })
/** The widest floe's diameter, metres. Mediums are about half this, small ones about a quarter. */
export const seaFloeGiant = defineParam({ ...P, id: 'sea.floes.giant', label: 'Giant floe diameter (m)', default: 80, min: 20, max: 140, step: 2 })
/**
 * How far a floe leans, degrees, with a vehicle of `sea.floes.refMass` parked on its rim. Past
 * `sea.floes.slickAt` the ice has let go, and a braked vehicle slides off.
 */
export const seaFloeTipAtRim = defineParam({ ...P, id: 'sea.floes.tipAtRim', label: 'Giant floe lean at the rim (deg)', default: 8, min: 0, max: 14, step: 0.5 })
/** The same for the smallest floes, which tip hard; sizes between lean between the two. */
export const seaFloeTipSmall = defineParam({ ...P, id: 'sea.floes.tipSmall', label: 'Small floe lean at the rim (deg)', default: 13, min: 0, max: 20, step: 0.5 })
/**
 * The vehicle mass the two leans are stated for, in the game's own mass units: the Buggy's body.
 * (Masses here are not real kilograms: measured 24 December 2026, a Buggy is 30, a Hovercraft 12,
 * a Jet 200.)
 */
export const seaFloeRefMass = defineParam({ ...P, id: 'sea.floes.refMass', label: 'Floe lean reference mass', default: 30, min: 10, max: 1000, step: 5 })
/**
 * How much a heavier vehicle leans a floe more: the load is refMass * (mass / refMass) ^ this. At 1 the
 * load is the vehicle's true weight, and a Jet, seven times a Buggy's mass, would throw every floe to
 * its limit; at 0 every vehicle leans it alike. The default keeps heavier meaning further, gently.
 */
export const seaFloeMassShare = defineParam({ ...P, id: 'sea.floes.massShare', label: 'Floe lean by vehicle mass (0 alike, 1 true weight)', default: 0.35, min: 0, max: 1, step: 0.05 })
/**
 * Hold on a tipped floe, as a share of level sea ice's: tyre grip (`surface.grip.seaIce`) and the
 * friction of hulls, skids and Zorbs (`surface.friction.seaIce`). Both hold a braked vehicle on a
 * slope of 20 degrees and more, so a slab that only leaned would never shed one: as a slab tips,
 * meltwater sheets across it and everything lets go. Level, a floe holds like the ice sheet (#1277).
 * At 0.06 a tipped slab has the tyre grip it had before the sheet's went from 0.35 to 0.90 (0.15 of that).
 */
export const seaFloeSlick = defineParam({ ...P, id: 'sea.floes.slick', label: 'Hold on a tipped floe (share of sea ice\'s)', default: 0.06, min: 0.02, max: 1, step: 0.01 })
/** The lean, degrees, at which a floe starts to lose its grip. */
export const seaFloeSlickFrom = defineParam({ ...P, id: 'sea.floes.slickFrom', label: 'Floe lean where grip starts to go (deg)', default: 1.5, min: 0, max: 15, step: 0.5 })
/** The lean, degrees, at which the grip is down to `sea.floes.slick`. */
export const seaFloeSlickAt = defineParam({ ...P, id: 'sea.floes.slickAt', label: 'Floe lean where grip is gone (deg)', default: 4, min: 0.5, max: 20, step: 0.5 })
/**
 * A hovercraft has no tyres, and the smallest lean would walk it off a slab. Left alone on one it sits
 * down on its skirt and holds, up to this many degrees past the lean at which tyres have let go
 * (`sea.floes.slickAt`): a slab sheds it a little after it sheds a buggy. On land it slides as it always
 * has (Hovercraft.ts).
 */
export const seaFloeSkirt = defineParam({ ...P, id: 'sea.floes.skirt', label: 'Resting hovercraft holds past the slide angle by (deg)', default: 0.5, min: 0, max: 10, step: 0.5 })
/**
 * The swell every floe rocks in by itself, stated as the slope of the water it rides. Small floes
 * follow nearly all of it, giants average it out and take about a third (floes/plan.ts
 * floeSwellAt). Kept under the angle a parked vehicle slides at, so an empty slab is a safe place
 * to stand and only a player tips it far enough to slide.
 */
export const seaFloeSwell = defineParam({ ...P, id: 'sea.floes.swell', label: 'Swell the ice floes rock in (deg)', default: 2.4, min: 0, max: 5, step: 0.1 })
/** Seconds a giant takes to rock once. Smaller floes rock faster. */
export const seaFloePeriod = defineParam({ ...P, id: 'sea.floes.period', label: 'Giant floe rocking period (s)', default: 3.5, min: 1.5, max: 8, step: 0.1 })
/** Damping as a share of critical: 1 settles without rocking, lower rocks longer. */
export const seaFloeDamping = defineParam({ ...P, id: 'sea.floes.damping', label: 'Floe rocking damping', default: 0.5, min: 0.15, max: 1.5, step: 0.05 })
/**
 * How floes are DRAWN, per client and set by the graphics level (PRESET_TABLE in src/core/quality.ts).
 * Every floe exists and is drawn for everyone; these only choose which of its three builds is used.
 */
const C = { group: 'Water', scope: 'client' as const }
/** Floes within this many metres draw the near build (rounded rim, undercut waterline, keel); 0 never. */
export const seaFloeNear = defineParam({ ...C, id: 'water.floeNear', label: 'Ice floe full detail within (m)', default: 120, min: 0, max: 400, step: 10 })
/** Floes within this many metres draw the mid build; beyond it the far build. */
export const seaFloeMid = defineParam({ ...C, id: 'water.floeMid', label: 'Ice floe mid detail within (m)', default: 400, min: 60, max: 1200, step: 20 })

/** How far a floe wanders from its home, metres (less where its basin is tight). */
export const seaFloeDrift = defineParam({ ...P, id: 'sea.floes.drift', label: 'Floe drift (m)', default: 15, min: 0, max: 30, step: 1 })
