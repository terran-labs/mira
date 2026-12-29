/**
 * World arch (#993): the pure math of driving through it.
 *
 * The arch is a doorway between two worlds that never exist at the same time, so the gateway
 * gun's `computePortalTransit` (two poses in one world) does not fit as it stands: it also clamps
 * the entry offset to the gun's 3.2 m ring and lifts a slow exit to 6 m/s, and a door must keep
 * the speed the driver brought. What is shared with the gun is its frame convention and helpers
 * (`orthonormalPortalFrame`), its minimum crossing speed and the rule that only the player's own
 * drive through the plane counts.
 *
 * The arch is a door in a wall, open both ways. Every function here takes the arch as seen from
 * the side the driver is on (`archFacePose`), so "front" below means that side, whichever face of
 * the stone it is: `n` points at the driver.
 *
 * A crossing is carried in two halves. `captureCarry` expresses the vehicle's motion in the near
 * arch's frame as it passes the plane; `applyCarry` lays that motion out again at the far arch,
 * turned half a turn about the arch's up axis, so a vehicle that went in at the face given to the
 * first comes out of the face given to the second, moving outward, with the same speed, roll and
 * yaw rate, and at the same place in the opening. Which face that is belongs to `archExitPose`: in
 * at the front of one arch is out at the back of the other, straight on through.
 *
 * No three.js imports: this runs in tests and could run in a worker.
 */
import { canonicalRoom, isDefaultRoom } from '../../core/roomAddress'
import {
  PORTAL_TRANSIT_SPEED_MIN,
  dotTuple,
  orthonormalPortalFrame,
  type QuatLike,
  type Vec3Like,
} from '../../gear/portal/portalMath'
import { exactPublicBase } from '../../../shared/publicRooms'
import { RECIPE_IDS } from '../../../shared/recipes'
import {
  ARCH_OPENING_HEIGHT,
  ARCH_RING_CENTRE_Y,
  ARCH_RING_OUTER_RADIUS,
  ARCH_RING_RADIUS,
  archRingGap,
  type ArchCarry,
  type ArchDestination,
  type ArchStepPlate,
  type PortalPose,
  type Vec3Tuple,
} from './contract'

/**
 * How far a vehicle reaches beyond an ordinary body, metres, from the height its centre rides at:
 * the gateway gun's measure for a Zorbed vehicle (PortalGun.ts). Nothing for a car on its wheels.
 */
export function archReach(bottomOffset: number | undefined): number {
  const offset = typeof bottomOffset === 'number' && Number.isFinite(bottomOffset) ? bottomOffset : 0.9
  return Math.max(0, offset - 0.9) * 0.65
}

/**
 * How near the ring a body's centre may pass and still be through it, metres, all the way round.
 * Less than any vehicle's centre rides over its wheels with its springs pressed down: at the deck
 * the ring's face rises to the side like the foot of a half pipe, and one that rides up it is
 * through. A body nearer than this is in the stone, and the stone is what stops it.
 */
export const ARCH_RING_MARGIN = 0.3
/** How far below the sill a body centre may be and still count (a wheel in a rut), metres. */
const ARCH_SILL_SLACK = 0.5
const SILL = -ARCH_OPENING_HEIGHT / 2

const finite3 = (v: Vec3Like): boolean => Number.isFinite(v.x + v.y + v.z)
const finiteQ = (q: QuatLike): boolean => Number.isFinite(q.x + q.y + q.z + q.w)
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

function mulQuat(a: QuatLike, b: QuatLike): QuatLike {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  }
}

function unitQuat(q: QuatLike): QuatLike {
  const len = Math.hypot(q.x, q.y, q.z, q.w)
  if (!(len > 1e-8) || !Number.isFinite(len)) return { x: 0, y: 0, z: 0, w: 1 }
  return { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len }
}

/** The rotation whose columns are (right, up, n): it takes the arch's own axes to the world's. */
function frameQuat(right: Vec3Tuple, up: Vec3Tuple, n: Vec3Tuple): QuatLike {
  const m00 = right[0], m10 = right[1], m20 = right[2]
  const m01 = up[0], m11 = up[1], m21 = up[2]
  const m02 = n[0], m12 = n[1], m22 = n[2]
  const trace = m00 + m11 + m22
  let x: number, y: number, z: number, w: number
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2
    w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s
  }
  return unitQuat({ x, y, z, w })
}

/** A world vector in the arch's (right, up, n). */
function toFrame(f: { right: Vec3Tuple; up: Vec3Tuple; n: Vec3Tuple }, v: Vec3Tuple): Vec3Tuple {
  return [dotTuple(v, f.right), dotTuple(v, f.up), dotTuple(v, f.n)]
}

/** An arch-frame vector (right, up, n) in the world. */
function fromFrame(f: { right: Vec3Tuple; up: Vec3Tuple; n: Vec3Tuple }, v: Vec3Tuple): Vec3Tuple {
  return [
    f.right[0] * v[0] + f.up[0] * v[1] + f.n[0] * v[2],
    f.right[1] * v[0] + f.up[1] * v[1] + f.n[1] * v[2],
    f.right[2] * v[0] + f.up[2] * v[1] + f.n[2] * v[2],
  ]
}

/**
 * Which side of the arch a body is on: true for the site's own front (+n), false for its back.
 * Asked of the place a body was BEFORE a step, never after: a body that has just passed the plane
 * is already on the other side, and would never be seen to cross. On the plane itself it is the
 * side the body is moving away from.
 */
export function archSideOf(site: PortalPose, before: Vec3Like, vel: Vec3Like): boolean {
  const n = site.n
  const d = (before.x - site.p[0]) * n[0] + (before.y - site.p[1]) * n[1] + (before.z - site.p[2]) * n[2]
  return d !== 0 ? d > 0 : vel.x * n[0] + vel.y * n[1] + vel.z * n[2] < 0
}

/**
 * Whether a body went through the arch's opening this step: from the side `arch.n` points to,
 * through to the other, moving inward, with the point where it met the plane inside the ring and
 * over the deck. Hand in the face the body was on (`archFacePose` of `archSideOf`) and it counts
 * from either side; a body coming the other way through a given face does not, nor one that meets
 * the plane where the ring stands or outside it, nor one that is merely near.
 *
 * `prev` and `curr` are the body's centre before and after the step, in the same wrap image as
 * the arch's pose. `reach` (`archReach`) is how far the vehicle stands out around that centre:
 * the ring is drawn in by it, so a large body whose centre is inside the circle but whose shoulder
 * is in the stone does not count.
 */
export function checkArchCrossing(arch: PortalPose, prev: Vec3Like, curr: Vec3Like, vel: Vec3Like, reach = 0): boolean {
  if (!finite3(prev) || !finite3(curr) || !finite3(vel)) return false
  const f = orthonormalPortalFrame(arch.n, arch.up)
  const inward = -(vel.x * f.n[0] + vel.y * f.n[1] + vel.z * f.n[2])
  if (!(inward > PORTAL_TRANSIT_SPEED_MIN)) return false
  const a = toFrame(f, [prev.x - arch.p[0], prev.y - arch.p[1], prev.z - arch.p[2]])
  const b = toFrame(f, [curr.x - arch.p[0], curr.y - arch.p[1], curr.z - arch.p[2]])
  // On this side or on the plane before, on the plane or beyond it after.
  if (!(a[2] >= 0 && b[2] <= 0 && a[2] > b[2])) return false
  const t = a[2] / (a[2] - b[2])
  const x = a[0] + (b[0] - a[0]) * t
  const y = a[1] + (b[1] - a[1]) * t
  const grow = Number.isFinite(reach) && reach > 0 ? reach : 0
  return y >= SILL - ARCH_SILL_SLACK && archRingGap(x, y) >= ARCH_RING_MARGIN + grow
}

/**
 * Seconds until a body that goes on as it goes now is at the arch's plane, from either side, or null
 * when it is not on its way there. A guess ahead, so it is generous: one that would meet the ring
 * itself may still steer in, and the height is not asked, since the ground rises and falls on the way.
 */
export function secondsToArch(site: PortalPose, at: Vec3Like, vel: Vec3Like): number | null {
  if (!finite3(at) || !finite3(vel)) return null
  const f = orthonormalPortalFrame(site.n, site.up)
  const p = toFrame(f, [at.x - site.p[0], at.y - site.p[1], at.z - site.p[2]]), v = toFrame(f, [vel.x, vel.y, vel.z])
  const toward = p[2] > 0 ? -v[2] : v[2]
  if (!(toward > PORTAL_TRANSIT_SPEED_MIN)) return null
  const seconds = Math.abs(p[2]) / toward
  return Math.abs(p[0] + v[0] * seconds) <= ARCH_RING_OUTER_RADIUS ? seconds : null
}

/**
 * True when `pos` is in the arch's doorway: inside the ring and over the deck, within a few
 * metres of the plane on either side, since a driver may come from either. For those left behind:
 * a vehicle whose last known place is here when its player leaves went through the arch.
 */
export function inArchDoorway(arch: PortalPose, pos: Vec3Like, reach = 8): boolean {
  if (!finite3(pos)) return false
  const f = orthonormalPortalFrame(arch.n, arch.up)
  const p = toFrame(f, [pos.x - arch.p[0], pos.y - arch.p[1], pos.z - arch.p[2]])
  return archRingGap(p[0], p[1]) >= 0 && p[1] >= SILL - ARCH_SILL_SLACK && Math.abs(p[2]) <= reach
}

// One interval at net.sendRate's minimum (5 Hz in net/params.ts), plus a slow frame:
// Game runs at most MAX_STEPS_PER_FRAME (5) physics steps at FIXED_HZ (50).
const ARCH_EXIT_SECONDS = 1 / 5 + 5 / 50

/** A pad also sends a teleport flag. Only a moving exit through the opening gets a lead-in. */
export function exitingArch(arch: PortalPose | null, pos: Vec3Like, velocity: Vec3Tuple): boolean {
  if (!arch || !finite3(pos) || !velocity.every(Number.isFinite)) return false
  const speed = dotTuple(velocity, arch.n)
  const side = dotTuple([pos.x - arch.p[0], pos.y - arch.p[1], pos.z - arch.p[2]], arch.n)
  // On the plane either direction can be the exit. Keep the doorway allowance for slow exits.
  if (speed === 0 || side * speed < 0) return false
  if (inArchDoorway(arch, pos)) return true
  // A fast vehicle can already be well clear of the ring by the first send.
  const seconds = side / speed
  return seconds <= ARCH_EXIT_SECONDS && inArchDoorway(arch, {
    x: pos.x - velocity[0] * seconds,
    y: pos.y - velocity[1] * seconds,
    z: pos.z - velocity[2] * seconds,
  })
}

/**
 * True when a viewer at `eye` looks through the arch's opening, from either side, at a body at `at`: they
 * are on opposite sides of its plane, and some of the body, which stands out `reach` metres round `at`, is
 * in line with the opening. A picture in the opening would then hide that body, or half of it.
 */
export function seenThroughArch(arch: PortalPose, eye: Vec3Like, at: Vec3Like, reach = 0): boolean {
  if (!finite3(eye) || !finite3(at)) return false
  const f = orthonormalPortalFrame(arch.n, arch.up)
  const a = toFrame(f, [eye.x - arch.p[0], eye.y - arch.p[1], eye.z - arch.p[2]])
  const b = toFrame(f, [at.x - arch.p[0], at.y - arch.p[1], at.z - arch.p[2]])
  if (!(a[2] * b[2] < 0)) return false
  // How far along the line of sight the plane is, and how large the body stands there.
  const t = a[2] / (a[2] - b[2]), size = reach * t
  const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t
  return y >= SILL - size && archRingGap(x, y) >= -size
}

/** The vehicle's motion in the arch's frame, taken as it passes the plane. Null if any of it is not finite. */
export function captureCarry(
  arch: PortalPose,
  body: { pos: Vec3Like; rot: QuatLike; linvel: Vec3Like; angvel: Vec3Like },
): ArchCarry | null {
  if (!finite3(body.pos) || !finiteQ(body.rot) || !finite3(body.linvel) || !finite3(body.angvel)) return null
  const f = orthonormalPortalFrame(arch.n, arch.up)
  const q = frameQuat(f.right, f.up, f.n)
  const inverse = { x: -q.x, y: -q.y, z: -q.z, w: q.w }
  const rot = unitQuat(mulQuat(inverse, unitQuat(body.rot)))
  return {
    offset: toFrame(f, [body.pos.x - arch.p[0], body.pos.y - arch.p[1], body.pos.z - arch.p[2]]),
    linvel: toFrame(f, [body.linvel.x, body.linvel.y, body.linvel.z]),
    angvel: toFrame(f, [body.angvel.x, body.angvel.y, body.angvel.z]),
    rot,
  }
}

export interface ArchArrival {
  readonly pos: Vec3Like
  readonly rot: QuatLike
  readonly linvel: Vec3Like
  readonly angvel: Vec3Like
}

/** Half a turn about the arch's up axis: right and n change sign, up does not. */
const TURN: QuatLike = { x: 0, y: 1, z: 0, w: 0 }
const turned = (v: Vec3Tuple): Vec3Tuple => [-v[0], v[1], -v[2]]

/**
 * Where and how a carried vehicle leaves the far arch: at the same place in the opening, on or
 * just outside the face it comes out of, moving outward with the speed it brought, as high over
 * the far sill as it was over the near one. `far` is that face (`archExitPose`), its `n` the way
 * it leaves.
 *
 * `bottomOffset` is a height that clears any ground, and is more than most vehicles ride at (0.9 m,
 * where a Buggy rides at 0.69): it is used only over ground that stands above the far sill, which
 * the near side knew nothing of. The two decks are alike, and there it would drop the vehicle.
 * `heightAt` is the far world's ground. Returns null when any input is not finite.
 */
export function applyCarry(
  far: PortalPose,
  carry: ArchCarry,
  bottomOffset: number,
  heightAt: (x: number, z: number) => number,
): ArchArrival | null {
  const f = orthonormalPortalFrame(far.n, far.up)
  const o = turned(carry.offset)
  const clear = Number.isFinite(bottomOffset) ? Math.max(0.5, bottomOffset) : 0.9
  // Inside the ring whatever the near side measured, and never behind the far plane. Too near the
  // ring it is moved in along the deck, never up toward the ring's centre: at the height it rides,
  // the room to each side is the circle's width there, which at the deck is far less than the whole.
  const room = ARCH_RING_RADIUS - ARCH_RING_MARGIN - archReach(clear)
  const up = clamp(o[1], SILL, ARCH_RING_CENTRE_Y + room)
  // Its own height over the deck it left. One that measured under it has dug in: just clear of it.
  const over = clamp(o[1] - SILL, ARCH_RING_MARGIN, clear)
  const rides = Math.max(up, SILL + over) - ARCH_RING_CENTRE_Y
  const half = Math.sqrt(Math.max(0, room * room - rides * rides))
  const local: Vec3Tuple = [clamp(o[0], -half, half), up, clamp(o[2], 0, 2)]
  const world = fromFrame(f, local)
  const x = far.p[0] + world[0]
  let y = far.p[1] + world[1]
  const z = far.p[2] + world[2]
  // An upright arch's sill is the floor of its opening; the plinth under it is not in heightAt.
  const sill = far.p[1] - (ARCH_OPENING_HEIGHT / 2) * f.up[1]
  const ground = heightAt(x, z)
  y = Math.max(y, sill + over, Number.isFinite(ground) && ground > sill ? ground + clear : -Infinity)

  const v = fromFrame(f, turned(carry.linvel))
  const w = fromFrame(f, turned(carry.angvel))
  const rot = unitQuat(mulQuat(mulQuat(frameQuat(f.right, f.up, f.n), TURN), carry.rot))
  const out: ArchArrival = {
    pos: { x, y, z },
    rot,
    linvel: { x: v[0], y: v[1], z: v[2] },
    angvel: { x: w[0], y: w[1], z: w[2] },
  }
  if (!finite3(out.pos) || !finiteQ(out.rot) || !finite3(out.linvel) || !finite3(out.angvel)) return null
  return out
}

/** How far above a plate a body still counts as passing over it, metres. */
const PLATE_REACH = 4
/** A plate re-arms once the body is this many radii away, so resting on its edge steps once. */
const PLATE_REARM = 1.25

/**
 * The two floor plates that step the destination. `update` returns a plate's direction on the
 * step a body comes over it and 0 otherwise, so one pass steps once however long it takes; the
 * plate arms again when the body has left it.
 */
export function createPlateStepper(plates: readonly ArchStepPlate[]): {
  update(arch: PortalPose, pos: Vec3Like): -1 | 0 | 1
  reset(): void
} {
  const over = plates.map(() => false)
  return {
    update(arch, pos) {
      if (!finite3(pos)) return 0
      const f = orthonormalPortalFrame(arch.n, arch.up)
      const p = toFrame(f, [pos.x - arch.p[0], pos.y - arch.p[1], pos.z - arch.p[2]])
      let stepped: -1 | 0 | 1 = 0
      for (let i = 0; i < plates.length; i++) {
        const plate = plates[i]
        const flat = Math.hypot(p[0] - plate.centre[0], p[2] - plate.centre[2])
        const above = p[1] - plate.centre[1]
        const on = flat <= plate.radius && above >= -1 && above <= PLATE_REACH
        if (on && !over[i]) {
          over[i] = true
          if (stepped === 0) stepped = plate.dir
        } else if (over[i] && (flat > plate.radius * PLATE_REARM || above > PLATE_REACH * PLATE_REARM)) {
          over[i] = false
        }
      }
      return stepped
    },
    reset() { over.fill(false) },
  }
}

/** A recipe as one character in a room name, from its fixed place in `RECIPE_IDS` (never reordered). */
function recipeCode(recipe: string): string | null {
  const i = (RECIPE_IDS as readonly string[]).indexOf(recipe)
  return i < 0 || i >= 36 ? null : i.toString(36)
}

/** A private room reached by the arch: its group's name, the group's home world, the world it holds. */
const ARCH_ROOM_RE = /^(.+)__([0-9a-z])([0-9a-z])$/
/** The server keeps 32 characters of a room name; four are the suffix. */
const ARCH_GROUP_CHARS = 28

/**
 * The room an arch leads to, from the room and world it stands in and the world it shows.
 *
 * A public room leads to the destination world's public room (the caller resolves the seat as
 * any public join does). A private room leads to the same group's private room on the
 * destination world, so friends who cross one after another meet again: the group's own room is
 * its home world's, and each other world's room is the group's name with `__`, the home world's
 * character and that world's character. Crossing to the home world drops the suffix, so going
 * back returns to the room that was left.
 *
 * Null when a world has no character (an unknown recipe): the arch is shut.
 *
 * Where it cannot work, each reported on #993: a name over 28 characters is cut to make room for
 * the suffix, so its group meets on other worlds but returns to the cut name; a room whose own
 * name already ends in `__` and two such characters is read as an arch room; and a group whose
 * home room was moved to another world by its host no longer holds the world its name says.
 */
export function archDestinationRoom(
  originRoom: string,
  originRecipe: string,
  destRecipe: string,
): { room: string; shared: 'public' | 'private' } | null {
  const dest = recipeCode(destRecipe)
  if (dest === null) return null
  const origin = canonicalRoom(originRoom)
  if (isDefaultRoom(origin) || exactPublicBase(origin)) return { room: `public-${destRecipe}`, shared: 'public' }
  let group = origin
  let home = recipeCode(originRecipe)
  const reached = ARCH_ROOM_RE.exec(origin)
  if (reached && Number.parseInt(reached[2], 36) < RECIPE_IDS.length && Number.parseInt(reached[3], 36) < RECIPE_IDS.length) {
    group = reached[1]
    home = reached[2]
  }
  if (home === null) return null
  if (dest === home) return { room: group, shared: 'private' }
  return { room: `${group.slice(0, ARCH_GROUP_CHARS)}__${home}${dest}`, shared: 'private' }
}

/**
 * The home world of the group a private room belongs to, as known in `room`: what
 * `archDestinations` takes as `home`, so the way back shows and prepares the world the home room
 * really holds, whose seed is its own and not the public one of its kind.
 *
 * `world` is the world the page is on now, read from the registry once the room has answered,
 * never from the link. `known` is what the last call returned. In the home room itself the home
 * is the world held now; in a room reached by the arch it is what was known on leaving home, kept
 * across further crossings; in a public room there is none.
 *
 * Known gaps, on #993: of a home's own settings only its seed and its space bases are carried
 * (`ArchDestination`), so one reshaped in other ways still shows a slightly wrong picture from the far
 * side, and is entered as its recipe if everyone had left it. And the home is held in memory: after a reload on a far world it is not known, and the way back shows the
 * public seed until the player has been home again. The room joined is the right one either way.
 */
export function archHomeWorld<T extends ArchDestination>(room: string, world: T, known: T | null): T | null {
  const origin = canonicalRoom(room)
  if (isDefaultRoom(origin) || exactPublicBase(origin)) return null
  const reached = ARCH_ROOM_RE.exec(origin)
  if (reached && Number.parseInt(reached[2], 36) < RECIPE_IDS.length && Number.parseInt(reached[3], 36) < RECIPE_IDS.length) {
    return known && recipeCode(known.recipe) === reached[2] && Number.isFinite(known.seed) ? known : null
  }
  return recipeCode(world.recipe) !== null && Number.isFinite(world.seed) ? world : null
}
