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
 *
 * An animal too small to show from behind the vehicle is met by a lens of its own that stands beside it
 * (`LinkPicture.pose`, creatures/meet.ts `meetPortrait`). That lens goes with the animal as it walks, by the
 * plan that draws it, and is let go at the first touch of the controls: the view then eases back to the
 * vehicle's own camera. It is also let go if a trunk or a rock comes to stand where it has to follow.
 * Only a link with `?meet=` ever makes one; ordinary play never meets it. An animal that watches the vehicle is met by such a lens
 * too, whatever its size, on the vehicle's side of it (`meetWatch`): it also lets go before it would follow into the vehicle.
 *
 * Under reduced motion the lens does not follow. It stands still, `LINK_POSE_STILL` times as far from the
 * animal on the same line, so the animal is smaller and stays in the picture longer; and letting go is a cut
 * (ChaseCamera `holdPose`). It never stands lower than `LINK_POSE_CLEAR` over the ground or the water.
 */
import type { MeetPose } from '../world/Terrain'

/** How far along the ground from its start a vehicle goes before the link's picture is let go, metres. */
export const LINK_HOLD_MOVE = 1.5
/** How long the hold waits to see the vehicle put at the start before it takes where the vehicle is, seconds. */
export const LINK_HOLD_PLACED = 3
/** How fast a lens beside an animal follows it, per second (an exponential ease); further behind than `LINK_POSE_JUMP` metres it is put there. */
export const LINK_POSE_FOLLOW = 8, LINK_POSE_JUMP = 3
/** How near the ground that lens may come as it follows, and the room it keeps from a trunk or a rock, metres. */
export const LINK_POSE_CLEAR = .07, LINK_POSE_GIRTH = .4
/** Under reduced motion the lens stands this many times as far from the animal, and stays there. */
export const LINK_POSE_STILL = 1.8
/** How near the vehicle's middle such a lens may follow an animal, metres: any nearer and it is let go, or it would show the hull's inside. */
export const LINK_POSE_HULL = 2.2

/** What a link's hold asks of the chase camera. */
export interface LinkCameraRig {
  holdArm(arm: number | undefined): void
  holdLine(heading: number, tip?: number): void
  releaseArm(): void
  readonly armHeld: boolean
  /** Stand the lens at a pose of its own, or move it there; undefined lets it go. Absent on a rig with no such lens. */
  holdPose?(pose: MeetPose | undefined): void
}

/** What a link's start says about its picture: the camera's line when it is not the heading, its tip and its arm. */
export interface LinkPicture {
  heading: number; look?: number; tip?: number; arm?: number
  /** A lens of its own beside a small animal, and where the animal was planned to be when that lens was placed. */
  pose?: MeetPose; animal?: { x: number; y: number; z: number }
}

/** What the hold asks of the world for a lens that follows an animal: the ground's height, and whether a place is free of trunks and rocks. */
export interface LinkLensWorld {
  ground?(x: number, z: number): number
  clear?(x: number, z: number, r: number): boolean
  /** True where motion is to be reduced: the lens stands still, further off. */
  still?(): boolean
}

export interface LinkCameraHold {
  /** A link's start was taken: hold its picture. `seq` is the vehicle's placement count before it is put there. */
  take(start: LinkPicture, seq: number): void
  /** The held lens again, for where its animal is as the cover lifts. Nothing where no such lens is held. */
  aim(pose: MeetPose, animal: { x: number; y: number; z: number }): void
  /**
   * Each frame: the vehicle's placement count and where it is. Lets the picture go once it is driven off. For a lens of
   * its own: whether the controls are touched, which lets it go, and where its animal is now, which it goes with.
   */
  step(dt: number, seq: number, x: number, z: number, touched?: boolean, subject?: { x: number; y: number; z: number }): void
  /** True while a link's picture is held. */
  readonly held: boolean
  /** True while that picture is from a lens of its own beside the animal. */
  readonly posed: boolean
}

/** A link's hold on one camera. `wrap` is the width of a world that repeats, 0 for one that does not. */
export function linkCameraHold(camera: LinkCameraRig, wrap: () => number = () => 0, world: LinkLensWorld = {}): LinkCameraHold {
  let hold: {
    seq: number; waited: number; x?: number; z?: number
    /** The lens as planned, where its animal was planned to be, and the lens as it stands now. */
    pose?: MeetPose; from?: { x: number; y: number; z: number }; lens?: MeetPose
    /** Standing still, for reduced motion. */
    still?: boolean
  } | undefined
  /** The lens as it is to stand: where motion is reduced, further off along the line from the animal's feet, which stay where they were in the picture. */
  const stand = (planned: MeetPose, still: boolean, a?: { x: number; y: number; z: number }): MeetPose => {
    const pose = { ...planned }
    if (still && a) {
      const size = wrap(), near = (d: number) => size > 0 ? d - Math.round(d / size) * size : d, further = pose.still ?? LINK_POSE_STILL
      pose.x = a.x + near(pose.x - a.x) * further; pose.y = a.y + (pose.y - a.y) * further; pose.z = a.z + near(pose.z - a.z) * further
    }
    return pose
  }
  return {
    take(start, seq) {
      camera.holdArm(start.arm)
      camera.holdLine(start.look ?? start.heading, start.tip ?? 0)
      const a = start.animal, still = world.still?.() === true, pose = camera.holdPose && start.pose ? stand(start.pose, still, a) : undefined
      camera.holdPose?.(pose)
      hold = { seq, waited: 0, ...(pose ? { pose, still, ...(a ? { from: { x: a.x, y: a.y, z: a.z } } : {}) } : {}) }
    },
    aim(planned, animal) {
      if (!hold?.pose || !camera.armHeld) return
      hold.pose = stand(planned, hold.still === true, animal)
      hold.from = { x: animal.x, y: animal.y, z: animal.z }
      hold.lens = undefined
      camera.holdPose?.(hold.pose)
    },
    step(dt, seq, x, z, touched = false, subject) {
      if (!hold || !Number.isFinite(dt)) return
      // The player looked or zoomed: the camera let go, and the link has done all it does.
      if (!camera.armHeld) { hold = undefined; return }
      const pose = hold.pose
      if (pose) {
        // The first touch of the controls, once the vehicle stands at the start: back to the vehicle's own camera.
        if (touched && hold.x !== undefined) { hold = undefined; camera.releaseArm(); return }
        const size = wrap(), near = (d: number) => size > 0 ? d - Math.round(d / size) * size : d
        // As far as the animal has walked from where it was planned to be, so far the lens goes with it.
        const from = hold.still ? undefined : hold.from, mx = subject && from ? near(subject.x - from.x) : 0, mz = subject && from ? near(subject.z - from.z) : 0
        const my = subject && from ? subject.y - from.y : 0
        // In the copy of a repeating world that the vehicle stands in.
        const tx = x + near(pose.x + mx - x), tz = z + near(pose.z + mz - z)
        const floor = world.ground?.(tx, tz)
        const ty = Math.max(pose.y + my, floor !== undefined && Number.isFinite(floor) ? floor + LINK_POSE_CLEAR : -Infinity)
        const lens = hold.lens
        if (!lens || Math.hypot(near(tx - lens.x), near(tz - lens.z)) > LINK_POSE_JUMP) hold.lens = { ...pose, x: tx, y: ty, z: tz }
        else {
          const k = 1 - Math.exp(-Math.max(0, dt) * LINK_POSE_FOLLOW)
          lens.x += near(tx - lens.x) * k; lens.y += (ty - lens.y) * k; lens.z += near(tz - lens.z) * k
        }
        const now = hold.lens!
        // A trunk, a rock or the vehicle itself where it has to follow: it never stands in one.
        const placed = hold.x !== undefined, inside = placed && Math.hypot(near(now.x - x), near(now.z - z)) < LINK_POSE_HULL
        if (inside || world.clear?.(now.x, now.z, LINK_POSE_GIRTH) === false) { hold = undefined; camera.releaseArm(); return }
        camera.holdPose?.(now)
      }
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
    get posed() { return hold?.pose !== undefined },
  }
}
