import { formations } from '../caves/tidalProps'
import { Matrix4, Vector3 } from 'three/webgpu'
import { club, isSafeDriveLane, tidalStoneHeight } from '../caves/tidalClub'
import { v, type Surface } from './tidalShapes'

const { sin, cos, atan2, hypot, PI } = Math

/** Asymmetric alcove rock columns where wall-climbing geckos ascend and pause. */
export const pillars: readonly [number, number][] = formations.map(f => [f.x,f.z])

const up = v(0, 1, 0)

export interface RoamWaypoint {
  readonly x: number
  readonly z: number
  /** Seconds/beats ratio spent pausing to chat/admire here. */
  readonly lookX: number
  readonly lookZ: number
}

export interface RoamGroup {
  readonly id: string
  readonly periodBeats: number
  readonly members: number
  readonly waypoints: readonly RoamWaypoint[]
}

/** Four organic roaming explorer friend groups strolling between alcoves, totems,
 * gecko signs, the waterfall grotto, and the coastal beach terrace (#1690 Wave 3).
 * Every waypoint stays safely outside the wide driving corridor. */
export const ROAM_GROUPS: readonly RoamGroup[] = [
  {
    id: 'beach-totem-explorers',
    periodBeats: 96,
    members: 4,
    waypoints: [
      { x: 12.1, z: 22.4, lookX: 10.9, lookZ: 24.2 }, // Inspecting outer beach glyph sign
      { x: 12.0, z: 16.4, lookX: 10.7, lookZ: 15.8 }, // Checking mouth dry sign
      { x: 13.4, z: 5.4, lookX: 12.6, lookZ: 4.8 },   // Entering Totem Shrine
      { x: 14.0, z: 0.6, lookX: 15.6, lookZ: 1.0 },   // Admiring hero heart totem
      { x: 13.6, z: -2.0, lookX: 14.4, lookZ: -2.4 }, // Chatting by north totem
    ],
  },
  {
    id: 'waterfall-sightseers',
    periodBeats: 96,
    members: 4,
    waypoints: [
      { x: -8.6, z: -11.4, lookX: -10.6, lookZ: -8.0 }, // Upper basalt ledge
      { x: -13.2, z: -9.8, lookX: -10.6, lookZ: -8.0 }, // Beside the plunge mist
      { x: -13.0, z: -5.8, lookX: -12.6, lookZ: -6.2 }, // Reading waterfall glyph sign
      { x: -11.2, z: -11.2, lookX: -10.6, lookZ: -8.0 }, // Waterfall alcove back ledge
    ],
  },
  {
    id: 'crystal-lounge-wanderers',
    periodBeats: 96,
    members: 3,
    waypoints: [
      { x: 11.2, z: -9.4, lookX: 8.6, lookZ: -8.6 },    // Lounge entry sign
      { x: 12.2, z: -10.8, lookX: 11.2, lookZ: -11.8 }, // Crystal totem spire
      { x: 9.2, z: -12.8, lookX: 9.6, lookZ: -10.4 },   // Deep violet moss ledge
      { x: 7.4, z: -12.2, lookX: 0, lookZ: -5.0 },      // Peeking at the DJ stage
    ],
  },
  {
    id: 'tide-cove-strollers',
    periodBeats: 96,
    members: 3,
    waypoints: [
      { x: -11.4, z: 5.8, lookX: -10.8, lookZ: 6.2 },  // Cove glyph sign
      { x: -12.4, z: 8.4, lookX: -8.0, lookZ: 10.0 },  // Watching incoming ocean surf
      { x: -10.2, z: 9.6, lookX: -2.0, lookZ: 12.0 },  // Tidewater boulders
      { x: -11.6, z: 3.4, lookX: -7.0, lookZ: 1.0 },   // Returning along the stream
    ],
  },
] as const

export interface ChatCircle {
  readonly id: string
  readonly cx: number
  readonly cz: number
  readonly radius: number
  readonly members: number
}

/** Five inward-facing conversing friend circles settled safely on sculpted alcove terraces. */
export const CHAT_CIRCLES: readonly ChatCircle[] = [
  { id: 'shrine-chat', cx: 14.0, cz: 2.4, radius: 1.15, members: 4 },
  { id: 'lounge-chat', cx: 10.2, cz: -10.6, radius: 1.2, members: 4 },
  { id: 'waterfall-chat', cx: -9.6, cz: -10.6, radius: 1.1, members: 3 },
  { id: 'beach-terrace-chat', cx: 12.1, cz: 18.2, radius: 1.05, members: 3 },
  { id: 'stage-side-chat', cx: 4.4, cz: 2.4, radius: 0.95, members: 3 },
] as const

export type SeatKind = 'roam' | 'chat' | 'dance' | 'climb'

export interface Seat {
  readonly kind: SeatKind
  readonly frame: Matrix4
  readonly scale: number
  readonly phase: number
  readonly parent: number
  readonly climb: boolean
  readonly x: number
  readonly z: number
  /** Roaming group index & member rank when `kind === 'roam'`. */
  readonly groupIndex?: number
  readonly memberRank?: number
  /** Conversing circle center when `kind === 'chat'`. */
  readonly chatCenterX?: number
  readonly chatCenterZ?: number
  readonly chatMember?: number
  readonly chatCount?: number
}

function stoneSurfaceY(x: number, z: number, sea: number): number {
  const h = tidalStoneHeight(x, z)
  return sea + (h !== null ? h : club.dryEntryDeckY)
}

/** Build the organic, asymmetric crowd cast: roaming explorer groups, conversing friend circles,
 * loose asymmetric stage dance clusters (with shoulder-riding baby geckos), and cliff climbers.
 * Interleaved in two density passes so mobile keeps a balanced mix of EVERY behavior! */
export function tidalSeats(roof: readonly Surface[], sea: number): Seat[] {
  const all: Seat[] = []

  function pushFixed(
    kind: SeatKind,
    p: Vector3,
    front: Vector3,
    normal: Vector3,
    scale: number,
    parent = -1,
    climb = false,
    extra: Partial<Seat> = {},
  ) {
    const forward = front.clone().projectOnPlane(normal)
    if (forward.lengthSq() < 1e-6) forward.set(1, 0, 0).projectOnPlane(normal)
    forward.normalize()
    const frame = new Matrix4().makeBasis(forward, normal, v(0, 0, 0).crossVectors(forward, normal)).setPosition(p)
    all.push({
      kind,
      frame,
      scale,
      phase: all.length * 2.13,
      parent,
      climb,
      x: p.x,
      z: p.z,
      ...extra,
    })
  }

  // 1. Roaming explorer friend groups (14 geckos across 4 alcoves & coastal beach).
  for (let pass = 0; pass < 2; pass++) {
    for (let g = 0; g < ROAM_GROUPS.length; g++) {
      const grp = ROAM_GROUPS[g]
      for (let m = pass; m < grp.members; m += 2) {
        const wp = grp.waypoints[0]
        const s = 0.78 + 0.1 * sin(g * 5 + m * 2.7)
        pushFixed(
          'roam',
          v(wp.x, stoneSurfaceY(wp.x, wp.z, sea), wp.z),
          v(wp.lookX - wp.x, 0, wp.lookZ - wp.z),
          up,
          s,
          -1,
          false,
          { groupIndex: g, memberRank: m },
        )
      }
    }

    // 2. Conversing inward-facing friend circles (17 geckos across 5 alcove clusters).
    for (let c = 0; c < CHAT_CIRCLES.length; c++) {
      const circle = CHAT_CIRCLES[c]
      for (let m = pass; m < circle.members; m += 2) {
        const a = (m * 2 * PI) / circle.members + c * 0.7
        const gx = circle.cx + circle.radius * cos(a)
        const gz = circle.cz + circle.radius * sin(a)
        const s = 0.78 + 0.09 * cos(c * 3 + m * 4)
        pushFixed(
          'chat',
          v(gx, stoneSurfaceY(gx, gz, sea), gz),
          v(circle.cx - gx, 0, circle.cz - gz),
          up,
          s,
          -1,
          false,
          { chatCenterX: circle.cx, chatCenterZ: circle.cz, chatMember: m, chatCount: circle.members },
        )
      }
    }

    // 3. Loose asymmetric stage dance pockets + shoulder-riding baby geckos (never circular rings!).
    const dancePockets: readonly [number, number, number][] = [
      [-4.6, -1.2, 0.86], [-3.8, 1.4, 0.82], [-5.2, 0.3, 0.78], [-2.9, 3.8, 0.84],
      [-1.4, 4.7, 0.80], [0.8, 4.9, 0.85], [2.4, 4.2, 0.82], [3.6, 1.1, 0.84],
      [4.7, -0.8, 0.80], [4.9, -2.6, 0.79], [-4.8, -3.6, 0.83], [-2.6, -5.2, 0.81],
      [2.8, -5.1, 0.80], [-5.5, -2.1, 0.76], [1.9, 2.9, 0.78], [-2.1, 2.6, 0.82],
    ]
    for (let i = pass; i < dancePockets.length; i += 2) {
      const [dx, dz, scale] = dancePockets[i]
      if (isSafeDriveLane(dx, dz)) continue
      const yaw = atan2(-dx, -dz - 4.2) + 0.32 * sin(i * 4.1)
      const p = v(dx, stoneSurfaceY(dx, dz, sea), dz)
      pushFixed('dance', p, v(sin(yaw), 0, cos(yaw)), up, scale)
      // Playful baby gecko riding on the shoulders of selected taller dancers!
      if (i % 5 === 0) {
        const parentIdx = all.length - 1
        pushFixed('dance', v(0.235, 0.734, 0), v(1, 0, 0.12), up, 0.60, parentIdx)
      }
    }

    // 4. Alcove rock-column climbers & real ceiling-rock climbers (zero midair bridge climbers).
    for (let i = pass; i < pillars.length; i += 2) {
      const [px, pz] = pillars[i]
      const n = v(-px, 0, -pz).normalize()
      const p = v(px, sea + 2.15 + pass * 1.15, pz).addScaledVector(n, formations[i].r + .16)
      pushFixed('climb', p, v(0, 1, 0), n, 0.74, -1, true)
    }
    for (let i = 4 + pass * 10; i < roof.length; i += 20) {
      const patch = roof[i]
      pushFixed('climb', patch.point.clone().addScaledVector(patch.normal,.14), v(1, 0, 0.4), patch.normal, 0.78, -1, true)
    }
  }

  return all
}

const motion = new Matrix4(), scaleVec = new Vector3()
const dynFrame = new Matrix4(), dynForward = new Vector3(), dynSide = new Vector3()

/** Evaluate the live world-in-hall pose of a roaming explorer group member at `beat`,
 * with smooth walking gait, synchronized social stops, inward conversation facing,
 * and dynamic vehicle yielding so vehicles never crowd geckos. */
function evaluateRoamPose(
  seat: Seat,
  beat: number,
  sea: number,
  player?: { x: number; z: number },
): Matrix4 {
  const grp = ROAM_GROUPS[seat.groupIndex ?? 0]
  const rank = seat.memberRank ?? 0
  const n = grp.waypoints.length
  const cycle = (((beat % grp.periodBeats) + grp.periodBeats) % grp.periodBeats) / grp.periodBeats
  const segPos = cycle * n
  const idx = Math.floor(segPos) % n
  const nextIdx = (idx + 1) % n
  const localT = segPos - Math.floor(segPos)

  // First 44% of each segment: group pauses together at waypoint to admire & chat.
  // Remaining 56%: group strolls organically together to the next alcove stop!
  const pauseFrac = 0.44
  const walking = localT > pauseFrac
  const walkU = walking ? (localT - pauseFrac) / (1 - pauseFrac) : 0
  const easeU = walkU * walkU * (3 - 2 * walkU)

  const a = grp.waypoints[idx]
  const b = grp.waypoints[nextIdx]
  // Natural staggered friend-group formation offsets (never single-file robots!).
  const memberAngle = (rank * 2 * PI) / grp.members + idx * 0.6
  const spread = walking ? 0.72 : 0.92
  const offX = spread * cos(memberAngle)
  const offZ = spread * sin(memberAngle)

  let x = a.x + (b.x - a.x) * easeU + offX
  let z = a.z + (b.z - a.z) * easeU + offZ

  // Dynamic vehicle avoidance: gently sidestep away if the player drives within 3.6 m.
  if (player) {
    const vx = x - player.x
    const vz = z - player.z
    const dist = hypot(vx, vz)
    if (dist > 0.05 && dist < 3.6) {
      const push = (1 - dist / 3.6) * 1.45
      const nx = x + (vx / dist) * push
      const nz = z + (vz / dist) * push
      if (tidalStoneHeight(nx, nz) !== null && !isSafeDriveLane(nx, nz)) {
        x = nx
        z = nz
      }
    }
  }

  const y = stoneSurfaceY(x, z, sea)

  // Facing: along travel direction while walking; turning inward toward friends & totem/sign while paused!
  let fx: number, fz: number
  if (walking) {
    fx = b.x - a.x + 0.15 * sin(beat * 0.7 + rank)
    fz = b.z - a.z + 0.15 * cos(beat * 0.7 + rank)
  } else {
    // Alternate glances between conversation partners and the nearby totem/sign/waterfall.
    const lookFriend = sin(beat * 0.45 + rank * 1.8) > -0.25
    const tx = lookFriend ? a.x : a.lookX
    const tz = lookFriend ? a.z : a.lookZ
    fx = tx - x
    fz = tz - z
  }
  const fLen = hypot(fx, fz)
  if (fLen < 1e-4) { fx = 1; fz = 0 } else { fx /= fLen; fz /= fLen }

  dynForward.set(fx, 0, fz)
  dynSide.crossVectors(dynForward, up).normalize()
  dynFrame.makeBasis(dynForward, up, dynSide).setPosition(x, y, z)

  // Expressive locomotion while walking vs animated conversation nodding/gesturing while paused.
  const phase = seat.phase
  if (walking) {
    const stride = sin(beat * 2.2 * PI + rank * 1.7)
    const bob = Math.abs(cos(beat * 2.2 * PI + rank * 1.7))
    motion.makeRotationY(0.16 * stride)
    motion.elements[6] = 0.08 * stride
    motion.elements[4] = 0.07 * bob
    motion.scale(scaleVec.set(seat.scale, seat.scale * (1 + 0.06 * bob), seat.scale))
    motion.elements[13] = 0.045 * bob * seat.scale
  } else {
    // Turn-taking conversation animation: one friend talks animatedly while others nod!
    const speaker = Math.floor(beat / 4) % grp.members
    const talking = speaker === rank
    const gesture = sin(PI * (beat % 2) + phase)
    const nod = cos(2 * PI * (beat % 1) + phase)
    motion.makeRotationY((talking ? 0.24 : 0.10) * gesture)
    motion.elements[6] = (talking ? 0.22 : 0.08) * gesture
    motion.elements[4] = (talking ? 0.16 : 0.05) * nod
    motion.scale(scaleVec.set(seat.scale, seat.scale * (1 + (talking ? 0.12 : 0.05) * nod), seat.scale))
  }
  motion.premultiply(dynFrame)
  return motion
}

export function danceAt(
  seat: Seat,
  beat: number,
  parent?: Matrix4,
  sea = -club.top,
  player?: { x: number; z: number },
): Matrix4 {
  if (seat.kind === 'roam') {
    return evaluateRoamPose(seat, beat, sea, player)
  }

  const { phase, climb, frame } = seat
  const grip = climb || frame.elements[5] < 0

  if (seat.kind === 'chat') {
    // Expressive turn-taking conversation inside friend circles!
    const count = seat.chatCount ?? 3
    const speaker = Math.floor((beat + (seat.chatCenterX ?? 0)) / 4) % count
    const talking = speaker === seat.chatMember
    const wave = sin(PI * (beat % 2) + phase)
    const nod = cos(2 * PI * (beat % 1) + phase)
    motion.makeRotationY((talking ? 0.28 : 0.12) * wave)
    motion.elements[6] = (talking ? 0.24 : 0.09) * wave
    motion.elements[4] = (talking ? 0.15 : 0.05) * nod
    motion.scale(scaleVec.set(seat.scale, seat.scale * (1 + (talking ? 0.13 : 0.05) * nod), seat.scale))
    motion.elements[12] = 0
    motion.premultiply(frame)
    if (parent) motion.premultiply(parent)
    return motion
  }

  const wave = sin(PI * (beat % 2) + phase)
  const step = cos(2 * PI * (beat % 1) + phase)
  const swing = climb ? 0.08 : 0.22
  motion.makeRotationY(swing * wave)
  motion.elements[6] = wave * 0.2
  motion.elements[4] = 0.09 * step
  if (grip) {
    motion.elements[1] = -0.42
    motion.elements[13] = -0.065 * seat.scale
  }
  motion.scale(scaleVec.set(seat.scale, seat.scale * (1 + 0.14 * step), seat.scale))
  motion.elements[12] = climb ? 0.18 * sin(PI * (beat % 8) / 4 + phase) : 0
  motion.premultiply(frame)
  if (parent) motion.premultiply(parent)
  return motion
}
