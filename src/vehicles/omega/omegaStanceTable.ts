/**
 * The room the Omega's tyres need, measured from the shipped bodies and wheels (issue 925).
 * WRITTEN BY `npx tsx tools/omega-clearance.ts --write`: do not edit by hand. Read by omegaStance.ts
 * and held to the meshes by tests/vehicles2/omega-monster-stance.test.ts.
 *
 * PRELIMINARY, 23 December 2026: these rows are taken from the tool's first run, at every steering
 * angle a wheel reaches today (more than the lock a big tyre keeps, so they ask for a little more
 * room than needed) and at 0.1 spacing; the fit points and the six-wheeler's limit are not yet the
 * tool's finer figures. The next `--write` replaces all of it.
 */
export interface OmegaStanceTable {
  /** The largest tyre size setting the build's wheel wells hold driving straight through all its travel: up to it the truck is as shipped. */
  readonly fit: number
  /** The largest setting the build takes. The six-wheeler's is where its tandem tyres would touch. */
  readonly max: number
  /** Tyre size settings measured, rising. */
  readonly sizes: readonly number[]
  /** Hub steps measured, metres out from the build's own track, rising from 0. */
  readonly steps: readonly number[]
  /**
   * `lift[size][step]`: how far the bump stops must come down below where the arch limit already
   * puts them, metres, for every tyre to clear the bodywork with 15 mm of air at every steering
   * angle up to that size's lock and through all travel, with the hubs out by that step.
   */
  readonly lift: readonly (readonly number[])[]
}

const STEPS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]
const SIZES = [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6]

export const OMEGA_STANCE_TABLE: Readonly<Record<string, OmegaStanceTable>> = {
  Standard: {
    fit: 1.06, max: 1.6, sizes: SIZES, steps: STEPS,
    lift: [
      [0.295, 0, 0, 0, 0, 0, 0, 0],
      [0.416, 0.07, 0.044, 0.001, 0, 0, 0, 0],
      [0.463, 0.161, 0.093, 0.054, 0, 0, 0, 0],
      [0.493, 0.289, 0.135, 0.098, 0.016, 0, 0, 0],
      [0.515, 0.357, 0.224, 0.135, 0.06, 0, 0, 0],
      [0.532, 0.401, 0.286, 0.169, 0.104, 0.029, 0, 0],
      [0.543, 0.433, 0.321, 0.219, 0.143, 0.069, 0, 0],
    ],
  },
  Behemoth: {
    fit: 1.03, max: 1.6, sizes: SIZES, steps: STEPS,
    lift: [
      [0.176, 0, 0, 0, 0, 0, 0, 0],
      [0.307, 0.033, 0, 0, 0, 0, 0, 0],
      [0.373, 0.121, 0.042, 0, 0, 0, 0, 0],
      [0.413, 0.229, 0.136, 0.025, 0, 0, 0, 0],
      [0.448, 0.299, 0.207, 0.117, 0.008, 0, 0, 0],
      [0.475, 0.35, 0.258, 0.182, 0.102, 0, 0, 0],
      [0.494, 0.384, 0.296, 0.237, 0.171, 0.061, 0, 0],
    ],
  },
  // The six-wheeler stops before its wells are full: its tandem tyres meet first, so it has no stance past the fit point.
  Leviathan: { fit: 1.02, max: 1.02, sizes: [], steps: [], lift: [] },
}
