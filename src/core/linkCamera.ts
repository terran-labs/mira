/**
 * The camera of a link's start (`?meet=`, `?start=`, #1065): the picture the start was chosen for
 * is the one on screen from the first frame, and it stays until the player takes over.
 *
 * A start is chosen for what the chase camera shows: a line to look along, sometimes a tip and a
 * longer arm (creatures/meet.ts). The chase camera has ideas of its own. It follows the way a
 * vehicle travels, so a buggy that slid half a metre as it landed turned the view and put a bear
 * planned a third of the way across at the edge of the picture; and the first version of this let
 * the arm go when the vehicle moved faster than a metre a second, which the drop onto its wheels
 * at the end of the arrival did (preview round 19, 24 December 2026: the goat, the bear and the
 * deer under the map six seconds in, nobody at the controls).
 *
 * So the line and the arm are held by the camera itself, every frame, and let go once: when the
 * player looks or zooms (the camera does that), or when the vehicle has gone `LINK_HOLD_MOVE`
 * metres along the ground from where it was put, which a landing does not do and driving does.
 * Nothing is saved and no setting is written.
 */

/** How far along the ground from its start a vehicle goes before the link's picture is let go, metres. */
export const LINK_HOLD_MOVE = 1.5
/** How long the hold waits to see the vehicle put at the start before it takes where the vehicle is, seconds. */
export const LINK_HOLD_PLACED = 3

/** What a link's hold asks of the chase camera. */
export interface LinkCameraRig {
  holdArm(arm: number | undefined): void
  holdLine(heading: number, tip?: number): void
  releaseArm(): void
  readonly armHeld: boolean
}

/** What a link's start says about its picture: the camera's line when it is not the heading, its tip and its arm. */
export interface LinkPicture { heading: number; look?: number; tip?: number; arm?: number }

export interface LinkCameraHold {
  /** A link's start was taken: hold its picture. `seq` is the vehicle's placement count before it is put there. */
  take(start: LinkPicture, seq: number): void
  /** Each frame: the vehicle's placement count and where it is. Lets the picture go once it is driven off. */
  step(dt: number, seq: number, x: number, z: number): void
  /** True while a link's picture is held. */
  readonly held: boolean
}

/** A link's hold on one camera. `wrap` is the width of a world that repeats, 0 for one that does not. */
export function linkCameraHold(camera: LinkCameraRig, wrap: () => number = () => 0): LinkCameraHold {
  let hold: { seq: number; waited: number; x?: number; z?: number } | undefined
  return {
    take(start, seq) {
      camera.holdArm(start.arm)
      camera.holdLine(start.look ?? start.heading, start.tip ?? 0)
      hold = { seq, waited: 0 }
    },
    step(dt, seq, x, z) {
      if (!hold || !Number.isFinite(dt)) return
      // The player looked or zoomed: the camera let go, and the link has done all it does.
      if (!camera.armHeld) { hold = undefined; return }
      if (hold.x === undefined || hold.z === undefined) {
        // Not put at the start yet: where it stands now is the pad or the place of an earlier visit.
        hold.waited += dt
        if (seq === hold.seq && hold.waited < LINK_HOLD_PLACED) return
        hold.x = x; hold.z = z
        return
      }
      const size = wrap()
      let dx = x - hold.x, dz = z - hold.z
      if (size > 0) { dx -= Math.round(dx / size) * size; dz -= Math.round(dz / size) * size }
      if (Math.hypot(dx, dz) > LINK_HOLD_MOVE) { hold = undefined; camera.releaseArm() }
    },
    get held() { return hold !== undefined },
  }
}
