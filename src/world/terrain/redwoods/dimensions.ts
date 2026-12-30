// Mesh workers need these dimensions without the terrain and rendering imports of forestKinds.
/**
 * A fallen redwood at scale 1 (redwoods/redwoodLog.ts): 16 m along its own X from the torn root
 * plate at -8 to the broken end at +8, its axis `axisY` above its origin. `radius` is the solid
 * trunk's, `rootRadius` the root plate's, a ball at `rootAt` along the axis. It beds `sink` into
 * the ground. One or two lie in each grove that has the shade for one (REDWOOD_LOG_SITE), carried in
 * the tree list as SPECIES.redwoodLog.
 */
export const REDWOOD_LOG = { half: 8, radius: 1.3, rootRadius: 2.3, rootAt: -7.4, axisY: 1.18, sink: 0.25, scaleMin: 0.85, scaleMax: 1.1 } as const

/**
 * The old stump at the heart of a ring of redwoods (redwoods/redwoodStump.ts), carried in the tree list
 * as SPECIES.redwoodStump at scale 1. Not a standing tree: it shades nothing. `seed` grows the one
 * stump drawn and sizes its collider (redwoodStumpSize); `most` is the widest any seed's stump
 * reaches with its root folds, for the bots' grid and the ferns, which do not grow the model.
 */
export const REDWOOD_STUMP = { seed: 29, most: 3, sink: 0.1 } as const
