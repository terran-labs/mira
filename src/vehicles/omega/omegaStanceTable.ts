/**
 * The room the Omega's tyres need, measured from the shipped bodies and wheels (issue 925).
 * WRITTEN BY `npx tsx tools/omega-clearance.ts --table > src/vehicles/omega/omegaStanceTable.ts`:
 * do not edit by hand. Read by omegaStance.ts and held to the meshes by
 * tests/vehicles2/omega-monster-stance.test.ts.
 */
export interface OmegaStanceTable {
  /** The largest tyre size setting the build's wheel wells hold driving straight through all its travel: up to it the truck is as shipped. */
  readonly fit: number
  /** The largest setting the build takes. The six-wheeler's is where its tandem tyres would come within 5 mm of touching. */
  readonly max: number
  /** Tyre size settings measured, rising from the fit point. */
  readonly sizes: readonly number[]
  /** Hub steps measured, metres out from the build's own track, rising from 0. */
  readonly steps: readonly number[]
  /**
   * `lift[size][step]`: how far the bump stops must come down below where the arch limit already
   * puts them, metres, for every tyre to clear the bodywork with 15 mm of air at every steering
   * angle up to that size's lock (omegaLockAt) and through all travel, with the hubs out by that step.
   */
  readonly lift: readonly (readonly number[])[]
}

export const OMEGA_STANCE_TABLE: Readonly<Record<string, OmegaStanceTable>> = {
  Standard: {
    fit: 1.1, max: 1.6, sizes: [1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.45, 1.5, 1.55, 1.6], steps: [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7],
    lift: [
      [0.416, 0.259, 0.066, 0.049, 0.044, 0.024, 0.001, 0, 0, 0, 0, 0, 0, 0, 0],
      [0.444, 0.325, 0.103, 0.081, 0.073, 0.056, 0.031, 0, 0, 0, 0, 0, 0, 0, 0],
      [0.461, 0.352, 0.177, 0.112, 0.091, 0.079, 0.057, 0.022, 0, 0, 0, 0, 0, 0, 0],
      [0.461, 0.355, 0.231, 0.164, 0.112, 0.098, 0.07, 0.046, 0, 0, 0, 0, 0, 0, 0],
      [0.461, 0.355, 0.267, 0.224, 0.134, 0.119, 0.091, 0.068, 0.024, 0, 0, 0, 0, 0, 0],
      [0.461, 0.355, 0.296, 0.262, 0.188, 0.14, 0.11, 0.088, 0.05, 0.017, 0, 0, 0, 0, 0],
      [0.461, 0.355, 0.32, 0.291, 0.214, 0.159, 0.132, 0.107, 0.07, 0.04, 0, 0, 0, 0, 0],
      [0.461, 0.36, 0.341, 0.315, 0.254, 0.193, 0.149, 0.125, 0.09, 0.059, 0.007, 0, 0, 0, 0],
      [0.461, 0.372, 0.359, 0.32, 0.285, 0.216, 0.168, 0.14, 0.109, 0.074, 0.034, 0, 0, 0, 0],
      [0.461, 0.399, 0.374, 0.341, 0.311, 0.256, 0.195, 0.16, 0.129, 0.089, 0.055, 0.005, 0, 0, 0],
      [0.461, 0.412, 0.388, 0.361, 0.325, 0.279, 0.23, 0.178, 0.148, 0.109, 0.068, 0.026, 0, 0, 0],
    ],
  },
  Behemoth: {
    fit: 1.11, max: 1.6, sizes: [1.11, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.45, 1.5, 1.55, 1.6], steps: [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7],
    lift: [
      [0.313, 0.168, 0.038, 0.018, 0.002, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0.342, 0.223, 0.056, 0.037, 0.021, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0.365, 0.266, 0.12, 0.064, 0.041, 0.017, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0.372, 0.266, 0.182, 0.136, 0.096, 0.035, 0.003, 0, 0, 0, 0, 0, 0, 0, 0],
      [0.372, 0.266, 0.211, 0.166, 0.148, 0.073, 0.029, 0.002, 0, 0, 0, 0, 0, 0, 0],
      [0.372, 0.271, 0.239, 0.205, 0.183, 0.122, 0.075, 0.021, 0, 0, 0, 0, 0, 0, 0],
      [0.372, 0.294, 0.269, 0.238, 0.218, 0.161, 0.132, 0.067, 0.005, 0, 0, 0, 0, 0, 0],
      [0.372, 0.315, 0.293, 0.265, 0.24, 0.195, 0.17, 0.107, 0.057, 0, 0, 0, 0, 0, 0],
      [0.372, 0.332, 0.314, 0.289, 0.266, 0.229, 0.194, 0.148, 0.1, 0.035, 0, 0, 0, 0, 0],
      [0.372, 0.346, 0.33, 0.308, 0.283, 0.259, 0.224, 0.184, 0.141, 0.083, 0.021, 0, 0, 0, 0],
      [0.379, 0.361, 0.35, 0.327, 0.3, 0.279, 0.243, 0.21, 0.167, 0.123, 0.053, 0, 0, 0, 0],
    ],
  },
  Leviathan: { fit: 1.02, max: 1.02, sizes: [], steps: [], lift: [] },
}
