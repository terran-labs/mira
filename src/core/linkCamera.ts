/**
 * The camera of a link's start (`?meet=`, #1065): the picture the start was chosen for is the one on screen from the first
 * frame, and it stays until the player takes over.
 *
 * The chase camera follows the way a vehicle travels, so a buggy that slid half a metre as it landed turned the view and put a
 * bear at the edge of the picture (24 December 2026). So the line is held by the camera itself, every frame, and let go once:
 * when the player looks or zooms (the camera does that), or, with no lens of its own, when the vehicle has gone `LINK_HOLD_MOVE`
 * metres along the ground from where it was put, which a landing does not do and driving does. Nothing is saved and no setting is written.
 *
 * A start may have a lens of its own, which stands before the vehicle and shows the animal's face (creatures/meet.ts). That
 * lens goes with an animal that walks, by the plan that draws it, and is let go at the first touch of the controls: the view
 * then eases back to the vehicle's own camera. It is also let go before it would follow into a trunk, a rock or the vehicle.
 * Only a link with `?meet=` ever makes one; ordinary play never meets it.
 *
 * A lens that turns with its animal (`MeetPose.turn`) keeps its place beside it for as long as nobody touches the controls: where a
 * rock or a bank stands in the way it waits and looks after the animal, and comes up to it again. No lens of its own is let go
 * because the vehicle slides, since whoever opened the link has done nothing yet: the manatees went out of the picture after five
 * seconds while the Buggy settled on their bank (27 December 2026). Only a vehicle put somewhere else ends it.
 *
 * Under reduced motion the lens does not follow. It stands still, a little further off, and letting go is a cut (ChaseCamera
 * `holdPose`). One that turns with its animal goes with it there too, and does not turn: the animal would leave a lens that stands. It never stands lower than `LINK_POSE_CLEAR` over the ground or the water.
 */
import type { MeetPose, Terrain } from '../world/Terrain'

/** How far along the ground from its start a vehicle goes before the link's picture is let go, metres. */
export const LINK_HOLD_MOVE = 1.5
/** How long the hold waits to see the vehicle put at the start before it takes where the vehicle is, seconds. */
export const LINK_HOLD_PLACED = 3
/** How fast a lens beside an animal follows it, per second (an exponential ease); further behind than `LINK_POSE_JUMP` metres it is put there. */
export const LINK_POSE_FOLLOW = 8, LINK_POSE_JUMP = 3
/** How near the ground that lens may come as it follows, and the room it keeps from a trunk or a rock, metres. */
export const LINK_POSE_CLEAR = .12, LINK_POSE_GIRTH = .4
/** Under reduced motion the lens stands this many times as far from the animal, and stays there. */
export const LINK_POSE_STILL = 1.8
/** How near the vehicle's middle such a lens may follow an animal, metres: any nearer and it is let go, or it would show the hull's inside. */
export const LINK_POSE_HULL = 2.2
// Clear of Alpine's 38 m flight canopy and a young redwood (62 m at up to .75 scale).
// For a giant, the grid gives the core radius in metres. Even the slimmest has
// 2 m of radius times .85 per 62 m of height, so 40 radii leave room over its tip.
const LINK_CANOPY_CLEAR = 50, REDWOOD_HEIGHT_PER_RADIUS = 40
/** A vehicle put further than this from such a lens, metres, was not put at the link's start: the lens is let go, and the visit is an ordinary one. */
export const LINK_POSE_FAR = 45
/** How fast a lens that turns with its animal turns, and how fast it makes up what it fell behind, per second (exponential eases). */
export const LINK_TURN_FOLLOW = 3, LINK_TURN_CATCH = 2
/**
 * The fastest any animal goes, metres a second: what it moves beyond that between two frames is the room's clock settling, which the
 * lens makes up slowly. More than `LINK_TURN_CUT` metres of it at once and the lens is put there. And how many times its distance the
 * animal may get from a lens that is held up before that lens is let go.
 */
const LINK_TURN_FASTEST = 45, LINK_TURN_CUT = 30, LINK_TURN_LOST = 4
/**
 * Something solid in such a lens's way: how fast it goes round it, metres a second beside the animal's own pace, and how far off its
 * straight way it looks for room, radians, and how long it keeps to one side of it at least, seconds. It once waited behind a rock until a whale shark had turned her tail to it (27 December 2026).
 */
const LINK_TURN_ROUND = 6, LINK_TURN_ASIDE = [.5, 1, 1.5, 2] as const, LINK_TURN_KEEP = 2

/** What a link's hold asks of the chase camera. */
export interface LinkCameraRig {
  holdArm(arm: number | undefined): void
  holdLine(heading: number, tip?: number): void
  releaseArm(): void
  readonly armHeld: boolean
  /** Stand the lens at a pose of its own, or move it there; undefined lets it go. Absent on a rig with no such lens. */
  /** `along`: the lens went there with its animal, and whatever is on the way to the lens goes along by as much. */
  holdPose?(pose: MeetPose | undefined, along?: boolean): void
}

/** What a link's start says about its picture: the camera's line when it is not the heading, its tip and its arm. */
export interface LinkPicture {
  heading: number; look?: number; tip?: number; arm?: number
  /** A lens of its own, and where the animal was planned to be when that lens was placed. */
  pose?: MeetPose; animal?: { x: number; y: number; z: number }
  /** Where the vehicle is to stand. */
  position?: { x: number; z: number }
}
/** Where the animal of a lens is now, and the way it faces, for a lens that turns with it. */
export interface LinkSubject { x: number; y: number; z: number; hx?: number; hz?: number; span?: number }

/** What the hold asks of the world for a lens that follows an animal: the ground's height, and whether a place is free of trunks and rocks. */
export interface LinkLensWorld {
  /** Time between frames in seconds, before the game limits its update step. */
  frameSeconds?(): number
  ground?(x: number, z: number): number
  /** Upper bound on lens height (e.g. below the water surface for a traveling underwater lens, #1259). */
  ceiling?(x: number, z: number): number
  clear?(x: number, z: number, r: number): boolean
  /** The exceptional trees and cliffs above the ordinary canopy. */
  solids?: Pick<Terrain, 'forEachSolidObstacleNear' | 'staticObstacles'>
  /** True where motion is to be reduced: the lens stands still, further off. */
  still?(): boolean
}

export interface LinkCameraHold {
  /** A link's start was taken: hold its picture. `seq` is the vehicle's placement count before it is put there. */
  take(start: LinkPicture, seq: number): void
  /**
   * Each frame: the vehicle's placement count and where it is. Lets the picture go once it is driven off. For a lens of
   * its own: whether the controls are touched, which lets it go, and where its animal is now, which it goes with.
   */
  step(dt: number, seq: number, x: number, z: number, touched?: boolean, subject?: LinkSubject, carY?: number): void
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
    /** The placement count the vehicle was put at the start with, and where it was to be put. */
    placed?: number; spot?: { x: number; z: number }
    /** Turning with its animal: how far round it has gone, radians, how far the lens is off its place, and where the animal was a frame ago. */
    round?: number; gap?: { x: number; y: number; z: number }; last?: LinkSubject
    frame?: number; meanFrame?: number
    /** The side on which it goes round what is in its way, kept until it is past it. */
    aside?: 1 | -1; since?: number
  } | undefined
  // The map omits height. Only reconsider a blocked position in open air (#1955).
  const blocked = (x: number, y: number, z: number, near: (d: number) => number, car?: { x: number; z: number; y?: number }) => {
    const hull = car && Math.hypot(near(x - car.x), near(z - car.z)) < LINK_POSE_HULL
    const solid = world.clear?.(x, z, LINK_POSE_GIRTH) === false
    if (!solid && !hull) return false
    const floor = world.ground?.(x, z)
    if (world.ceiling || floor === undefined || !(y > floor + LINK_CANOPY_CLEAR)) return true
    if (hull && !(car?.y !== undefined && y > car.y + LINK_CANOPY_CLEAR)) return true
    if (!solid) return false
    let tree = false
    world.solids?.forEachSolidObstacleNear?.(x, z, LINK_POSE_GIRTH, (ox, oz, _radius, core) => {
      if (core && y <= (world.ground?.(ox, oz) ?? floor) + Math.max(LINK_CANOPY_CLEAR, core * REDWOOD_HEIGHT_PER_RADIUS)) tree = true
    })
    if (tree) return true
    // A granite wall can rise much further above its downhill side. Use its actual summit.
    return world.solids?.staticObstacles?.().some(o => !o.airOnly && y <= o.topY + LINK_POSE_GIRTH &&
      Math.hypot(near(x - o.x), near(z - o.z)) < o.radius + LINK_POSE_GIRTH) ?? false
  }
  /** The lens as it is to stand: where motion is reduced, further off along the line from the animal's feet, which stay where they were in the picture. */
  const stand = (planned: MeetPose, still: boolean, a?: { x: number; y: number; z: number }): MeetPose => {
    const pose = { ...planned }
    if (still && a) {
      const size = wrap(), near = (d: number) => size > 0 ? d - Math.round(d / size) * size : d, further = pose.still ?? LINK_POSE_STILL
      pose.x = a.x + near(pose.x - a.x) * further; pose.y = a.y + (pose.y - a.y) * further; pose.z = a.z + near(pose.z - a.z) * further
    }
    return pose
  }
  // The camera takes the previous lens before the terrain moves the bird. That costs
  // two frames. Only birds on open wings report a span.
  const flightLead = (held: NonNullable<typeof hold>, at: LinkSubject, dt: number) => {
    if (!at.span || held.still || dt <= 0) {
      held.frame = held.meanFrame = undefined
      return 0
    }
    const previous = held.frame, frame = Math.max(dt, world.frameSeconds?.() ?? dt)
    held.frame = frame
    if (!previous) return 0
    // Smooth the shorter of each pair so a single stalled frame adds no turn.
    const pair = Math.min(frame, previous)
    held.meanFrame = (held.meanFrame ?? pair) * .75 + pair * .25
    const lead = Math.min(.3, 2 * Math.max(0, held.meanFrame - 1 / 30))
    if (!lead) return 0
    // The displacement belongs to the preceding frame. Ease out on landing.
    const height = at.y - (world.ground?.(at.x, at.z) ?? at.y)
    return lead / previous * Math.min(1, Math.max(0, height / at.span - 1))
  }
  /**
   * Where a lens that turns with its animal stands this frame: at its place beside it as it is turned now, with whatever it is off that
   * place made up slowly. It looks at the animal the way it was planned to, from wherever it stands. Undefined where it is lost.
   */
  const alongside = (held: NonNullable<typeof hold>, pose: MeetPose, from: { x: number; y: number; z: number }, dt: number, at: LinkSubject, car?: { x: number; z: number; y?: number }): MeetPose | undefined => {
    const size = wrap(), near = (d: number) => size > 0 ? d - Math.round(d / size) * size : d
    const planned = Math.atan2(pose.turn!.hx, pose.turn!.hz), faces = Math.atan2(at.hx ?? pose.turn!.hx, at.hz ?? pose.turn!.hz)
    const by = held.still || pose.turn!.level ? 0 : Math.atan2(Math.sin(faces - planned), Math.cos(faces - planned)), was = held.round ?? by
    const round = held.round = was + Math.atan2(Math.sin(by - was), Math.cos(by - was)) * (1 - Math.exp(-dt * LINK_TURN_FOLLOW))
    const ox = near(pose.x - from.x), oy = pose.y - from.y, oz = near(pose.z - from.z), c = Math.cos(round), s = Math.sin(round)
    const gap = held.gap ??= { x: 0, y: 0, z: 0 }, last = held.last, lens = held.lens
    held.last = { x: at.x, y: at.y, z: at.z }
    // How far it may go in this frame while something is, or has been, in its way.
    let reach = LINK_TURN_ROUND * dt
    const lead = flightLead(held, at, dt)
    let aimX = at.x, aimY = at.y, aimZ = at.z
    // The room's clock settled: what is drawn goes there smoothly, and so does the lens.
    if (last && lens) {
      const mx = near(at.x - last.x), my = at.y - last.y, mz = near(at.z - last.z), far = Math.hypot(mx, my, mz)
      if (far > LINK_TURN_CUT) { gap.x = gap.y = gap.z = 0; held.aside = undefined }
      else if (far > LINK_TURN_FASTEST * dt + .1) { gap.x -= mx; gap.y -= my; gap.z -= mz }
      else {
        reach += far * 1.5
        if (lead) { aimX += mx * lead; aimY += my * lead; aimZ += mz * lead }
      }
    }
    const kept = Math.exp(-dt * LINK_TURN_CATCH)
    gap.x *= kept; gap.y *= kept; gap.z *= kept
    let x = at.x + ox * c + oz * s + gap.x, y = at.y + oy + gap.y, z = at.z + oz * c - ox * s + gap.z
    const solid = (x: number, z: number) => blocked(x, y, z, near, car)
    const put = (tx: number, tz: number) => { gap.x += near(tx - x); gap.z += near(tz - z); x = tx; z = tz }
    const mx = lens ? near(x - lens.x) : 0, mz = lens ? near(z - lens.z) : 0, far = Math.hypot(mx, mz)
    // Held up a moment ago, it goes back to its place at that pace too, and never flies there.
    if (lens && held.aside && far > reach) put(lens.x + mx * reach / far, lens.z + mz * reach / far)
    if (lens && solid(x, z)) {
      // Something solid in the way: it goes round on one side of it, or waits where it is. What it falls behind is made up afterwards.
      const way = Math.atan2(mx, mz), step = Math.min(far, reach)
      const room = (side: 1 | -1) => {
        const angle = LINK_TURN_ASIDE.find(by => !solid(lens.x + Math.sin(way + side * by) * step, lens.z + Math.cos(way + side * by) * step))
        return angle === undefined ? undefined : side * angle
      }
      // The side that asks for the smaller detour, and then that one as long as it leads on: in a pocket between two rocks it swayed.
      held.since = (held.since ?? 0) + dt
      const side = held.aside, one = side === -1 ? undefined : room(1), two = side === 1 ? undefined : room(-1)
      let by = one === undefined || two !== undefined && -two < one ? two : one
      if (by === undefined && side && held.since > LINK_TURN_KEEP) by = room(-side as 1 | -1)
      const now = by === undefined ? side ?? 1 : by > 0 ? 1 : -1
      if (now !== side) { held.aside = now; held.since = 0 }
      if (by === undefined) put(lens.x, lens.z)
      else put(lens.x + Math.sin(way + by) * step, lens.z + Math.cos(way + by) * step)
    } else if (Math.hypot(gap.x, gap.z) < .5) held.aside = undefined
    const floor = world.ground?.(x, z), ceil = world.ceiling?.(x, z)
    if (floor !== undefined && Number.isFinite(floor)) y = Math.max(y, floor + LINK_POSE_CLEAR)
    if (ceil !== undefined && Number.isFinite(ceil)) y = Math.min(y, ceil)
    const dx = near(x - at.x), dz = near(z - at.z), back = Math.hypot(ox, oz), off = Math.hypot(dx, dz)
    if (off > back * LINK_TURN_LOST + 6) return undefined
    // As it was planned to look past the animal, so it does from here: the same way beside it, and the same height in the picture.
    const beside = pose.yaw - Math.atan2(ox, oz), over = pose.pitch - Math.atan2(-oy, back)
    const ax = near(x - aimX), az = near(z - aimZ)
    return { ...pose, x, y, z, yaw: Math.atan2(ax, az) + beside, pitch: Math.max(-1.3, Math.min(1.3, Math.atan2(aimY - y, Math.max(Math.hypot(ax, az), .5)) + over)) }
  }
  return {
    take(start, seq) {
      camera.holdArm(start.arm)
      camera.holdLine(start.look ?? start.heading, start.tip ?? 0)
      const a = start.animal, still = world.still?.() === true, pose = camera.holdPose && start.pose ? stand(start.pose, still && !start.pose.turn, a) : undefined
      camera.holdPose?.(pose)
      hold = { seq, waited: 0, ...(pose ? { pose, still, ...(a ? { from: { x: a.x, y: a.y, z: a.z } } : {}), ...(start.position ? { spot: { x: start.position.x, z: start.position.z } } : {}) } : {}) }
    },
    step(dt, seq, x, z, touched = false, subject, carY) {
      if (!hold || !Number.isFinite(dt)) return
      // The player looked or zoomed: the camera let go, and the link has done all it does.
      if (!camera.armHeld) { hold = undefined; return }
      const pose = hold.pose
      if (pose) {
        // The first touch of the controls, once the vehicle stands at the start: back to the vehicle's own camera.
        if (touched && hold.x !== undefined) { hold = undefined; camera.releaseArm(); return }
        const size = wrap(), near = (d: number) => size > 0 ? d - Math.round(d / size) * size : d
        if (pose.turn && hold.from) {
          const lens = subject ? alongside(hold, pose, hold.from, Math.max(0, dt), subject, pose.turn.car && hold.x !== undefined ? { x, y: carY, z } : undefined) : hold.lens ?? pose
          if (!lens) { hold = undefined; camera.releaseArm(); return }
          hold.lens = lens
          camera.holdPose?.(lens, true)
        } else {
          // As far as the animal has walked from where it was planned to be, so far the lens goes with it (unless anchored to a fixed site).
          const from = hold.still || pose.fixed ? undefined : hold.from, mx = subject && from ? near(subject.x - from.x) : 0, mz = subject && from ? near(subject.z - from.z) : 0
          const my = subject && from ? subject.y - from.y : 0
          // In the copy of a repeating world that the vehicle stands in.
          const tx = x + near(pose.x + mx - x), tz = z + near(pose.z + mz - z)
          const floor = world.ground?.(tx, tz)
          const ceil = world.ceiling?.(tx, tz)
          let ty = Math.max(pose.y + my, floor !== undefined && Number.isFinite(floor) ? floor + LINK_POSE_CLEAR : -Infinity)
          if (ceil !== undefined && Number.isFinite(ceil)) ty = Math.min(ty, ceil)
          const lens = hold.lens
          if (!lens || Math.hypot(near(tx - lens.x), near(tz - lens.z)) > LINK_POSE_JUMP) hold.lens = { ...pose, x: tx, y: ty, z: tz }
          else {
            const k = 1 - Math.exp(-Math.max(0, dt) * LINK_POSE_FOLLOW)
            lens.x += near(tx - lens.x) * k; lens.y += (ty - lens.y) * k; lens.z += near(tz - lens.z) * k
          }
          const now = hold.lens!
          // A trunk, a rock or the vehicle itself where it has to follow: it never stands in one.
          if (blocked(now.x, now.y, now.z, near, hold.x !== undefined ? { x, y: carY, z } : undefined)) { hold = undefined; camera.releaseArm(); return }
          camera.holdPose?.(now)
        }
      }
      if (hold.x === undefined || hold.z === undefined) {
        // Not put at the start yet: where it stands now is the pad or the place of an earlier visit.
        hold.waited += dt
        if (seq === hold.seq && hold.waited < LINK_HOLD_PLACED) return
        hold.x = x; hold.z = z; hold.placed = seq
        if (pose) {
          const size = wrap(), near = (d: number) => size > 0 ? d - Math.round(d / size) * size : d
          // One that goes with its animal leaves the vehicle on shore, however far: there it is the vehicle that has to be where it was to be put.
          const by = pose.turn ? hold.spot ?? { x, z } : pose
          if (Math.hypot(near(by.x - x), near(by.z - z)) > LINK_POSE_FAR) { hold = undefined; camera.releaseArm() }
        }
        return
      }
      const size = wrap()
      let dx = x - hold.x, dz = z - hold.z
      if (size > 0) { dx -= Math.round(dx / size) * size; dz -= Math.round(dz / size) * size }
      if (Math.hypot(dx, dz) <= LINK_HOLD_MOVE) return
      // A lens of its own stays while the vehicle only slides: the first touch has let it go already. One put elsewhere is another matter.
      if (pose && seq === hold.placed) return
      hold = undefined; camera.releaseArm()
    },
    get held() { return hold !== undefined },
    get posed() { return hold?.pose !== undefined },
  }
}
