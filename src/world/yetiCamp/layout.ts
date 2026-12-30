/** Metres across and toward the opening from the fire. Shared by the
 * furniture and its solid parts at every drawing distance. */
export const shelterFront = -6.06, shelterBack = -8.58
export const stakes = [[-2.76, shelterFront, 2.04], [-4.56, -5.62, 1.86], [-5.97, -4.36, 1.65], [-6.63, -2.64, 1.38]] as const
export const sleds = [
  { size: 1, across: 6.57, along: -2.26, angle: -.16 },
  { size: .53, across: 8.15, along: -2.28, angle: .14 },
] as const
export const rackX = -6.88, rackEnds = [-1.8, 1.8] as const
export const signHeight = 1.44
export const railX = (t: number) => 5.32 + .72 * t
export const railZ = (t: number) => 4.25 + .306 * t
export const stoneX = (side: number) => 4.35 + side * .55
export const stoneZ = (side: number) => -6.56 + side * .36
