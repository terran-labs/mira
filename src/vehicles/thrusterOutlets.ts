/**
 * Thrusters running under water, for the water's bubble streams (world/water/WaterEffects.ts).
 * A plume adds itself while any of its thrusters is submerged and removes itself when none is
 * (jetgen/JetPlume.ts setWater). Kept free of three.js so the water can import it cheaply.
 */
export interface ThrusterOutletSource {
  /**
   * Each submerged thruster: its exit in world space, the unit direction its jet leaves in,
   * the jet's reach in metres and how hard it pushes (0 to about 2), times how far under it is.
   */
  forEachOutlet(visit: (x: number, y: number, z: number, dx: number, dy: number, dz: number, reach: number, power: number) => void): void
}

export const submergedThrusters = new Set<ThrusterOutletSource>()
