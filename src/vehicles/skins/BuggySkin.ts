import * as THREE from 'three/webgpu'
import type { BuggyEntry } from '../buggygen/entry'

/** Angles are radians. Wheel order is front left, front right, rear left, rear right. */
export interface BuggySkin {
  readonly object: THREE.Group
  readonly entry?: BuggyEntry
  /** Resolves when geometry is attached; rejects on an asset load failure. */
  readonly ready: Promise<void>
  /** True when the model's own faces are the lamps, so the effects lane skips its lamp blobs. */
  readonly ownLamps?: boolean
  setWheel(index: number, localPosition: THREE.Vector3, steerAngle: number, spinAngle: number): void
  /**
   * How far wheel `index`'s drawn tyre reaches from its hub along `-normal` (the support plane's
   * normal in the vehicle's frame), at the steer, spin and size last given to setWheel. The vehicle
   * seats its drawn wheels on the drawn ground with it (issue 592). Null when this wheel is not a
   * tyre (a track pod) or is not drawn at full detail; absent when the skin seats nothing.
   */
  treadReach?(index: number, normal: THREE.Vector3): number | null
  /** Articulated track-pod pitch angle (radians about local +X) following the slope under wheel `index`. */
  setPodRock?(index: number, pitchAngle: number): void
  /**
   * Tyre size (buggy.tyreSize): every wheel's radius and width as multiples of the standard
   * wheel's, applied from the next setWheel. Optional: skins without it keep standard wheels.
   */
  setTyreScale?(radius: number, width: number): void
  readonly motorSparksMesh?: THREE.Mesh
  drawCoveredMotorSparks?(draw: () => void): void
  /** Expose real wing draws under cover without changing the live wing pose. */
  readonly coveredWingMeshes?: readonly THREE.Mesh[]
  drawCoveredWings?(draw: () => void): void
  /** Expose configurable sub-parts (knobby tyres, track pods, cold-gas plumes) under cover. */
  readonly coveredExtraMeshes?: readonly THREE.Mesh[]
  drawCoveredParts?(draw: () => void): void
  /** Caller advances openAmount by dt * 2 for the original half-second transition. */
  setWings(openAmount: number, steer: number, pitch: number): void
  /** Actual visible wing tip in skin-local coordinates; false before load or when folded. */
  getWingTip?(side: -1 | 1, out: THREE.Vector3): boolean
  /** `trim` is the third colour (issue 529): trim, intakes and cockpit shells. Optional for skins that have none. */
  setColors(body: THREE.ColorRepresentation, accent: THREE.ColorRepresentation, trim?: THREE.ColorRepresentation): void
  /**
   * Hub motor load for wheel `index`, 0 idle to 1 flat out (see motorDrive.ts); `regen` while
   * the motor is braking. Drives the rotor/stator glow. `sparks` 0..1 is how hard the motor
   * throws sparks (MiraBuggy: only near its peak load, see motorLoad); absent means none.
   * Call once per wheel per frame after setWheel. Optional: skins without hub motors ignore it.
   */
  setDrive?(index: number, effort: number, regen?: boolean, sparks?: number): void
  /** Brake lamps on while braking or regenerating. Optional: only mesh lamps need it. */
  setLights?(braking: boolean, headlights?: boolean, night?: number, fade?: number): void
  /**
   * The vehicle took a blow at `worldPoint` (0.2 a knock to 1 a hard hit). Skins with force
   * fields show it: a flash and a ring across the field (see forceField.ts). Optional.
   */
  fieldHit?(worldPoint: THREE.Vector3, strength: number): void
  dispose(): void
}
