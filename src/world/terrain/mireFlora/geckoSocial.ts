import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { booth, groove } from './geckoSocialBooth'
import { pair } from './geckoSocialPair'
import { dance, ease, frame, hit, place, reach, track, windowAt, type SocialArgs } from './geckoSocialRig'

export { slidePoint, stairPoint } from './geckoSocialBooth'
export type { SocialArgs, GeckoActor } from './geckoSocialRig'

/** Seek the room clock to these beats within any 96 beat set. */
export const socialCues = {
  palms: 3, shoulders: 10, lift: 13, handstand: 19, vault: 24.5,
  climb: 83, duet: 87.75, tap: 89, tailTap: 90, slide: 94, splash: 95,
}

const { cos, sin, atan2, PI, hypot } = Math
const front = new Vector3(), up = new Vector3(), side = new Vector3(), scale = new Vector3()
const point = new Vector3()
const pads = Array.from({ length: 4 }, () => ({ toe: new Vector3(), normal: new Vector3(), lift: 0 }))
const pad = (end: number, s: number) => pads[(end > 0 ? 2 : 0) + (s > 0 ? 1 : 0)]
const vertical = new Vector3(0, 1, 0), tilt = new Quaternion()

function hang(args: SocialArgs, i: number, perch: SocialArgs['perches'][number]) {
  const { steps, clock, draw } = args
  up.copy(perch.normal).normalize()
  if (Math.abs(up.y) < 0.8) front.set(0, -1, 0)
  else front.copy(perch.point).negate()
  front.projectOnPlane(up)
  if (front.lengthSq() < 1e-6) front.set(1, 0, 0).projectOnPlane(up)
  side.crossVectors(front.normalize(), up).normalize()
  const size = 0.66, along = -0.27, across = i % 2 ? 0.24 : -0.24
  const travel = windowAt((clock.beat + 2 * i) % 8, 0, 7, 2)
  function footing(t: number) {
    point.copy(perch.point).addScaledVector(front, along * t).addScaledVector(side, across * t)
    if (perch.project && !perch.project(point)) return false
    for (let end = -1; end <= 1; end += 2) {
      for (let s = -1; s <= 1; s += 2) {
        const target = pad(end, s)
        const { toe, normal } = target
        const { delta, lift } = steps.stride(t, s * end, 3)
        const x = (end > 0 ? 0.215 : -0.365) * size + along * (t + delta)
        const z = s * 0.336 * size + across * (t + delta)
        toe.copy(perch.point).addScaledVector(front, x).addScaledVector(side, z)
        normal.copy(up)
        if (perch.project && (!perch.project(toe, normal) || normal.dot(up) < 0.7)) return false
        toe.addScaledVector(normal, 0.026 * size).sub(point).multiplyScalar(1 / size)
        normal.set(normal.dot(front), normal.dot(up), normal.dot(side))
        target.lift = lift
      }
    }
    return true
  }
  if (!footing(travel) && !footing(0)) return audience(args, i, args.count - 7)
  frame.makeBasis(front, up, side).scale(scale.setScalar(size)).setPosition(point)
  const actor = draw(i, frame, true)
  if (!actor) return
  const b = clock.beat - i * 0.28
  const wave = sin(PI * b)
  dance(steps, actor, i, b, wave, 0.036 * hit(b), 0.16 + 0.18 * hit(b / 2), 0.23 * wave)
  actor.neck.rotation.z += 0.38
  actor.root.userData.voice.set(1, 0.63, 0.26, 1.68 + 0.12 * sin(0.5 * PI * b))
  for (const leg of actor.legs) {
    const { toe, normal, lift } = pad(leg.end, leg.side)
    reach(actor, leg, toe.dot(front), toe.dot(up) + 0.038 * lift, toe.dot(side))
    leg.foot.quaternion.multiply(tilt.setFromUnitVectors(vertical, normal))
    leg.foot.rotation.z += leg.end * 0.16 * lift
  }
}

/** Three organic interactive friend-group pockets on the sculpted stage terrace (#1690 Wave 3).
 * Replaces the rigid symmetric concentric arc with small groups that stroll between two social
 * anchor points over a 48-beat cycle (exact divisor of 96 & 480 beats), turn inward to chat
 * and gesture with their friends, and greet approaching players warmly! */
const FRIEND_CLUSTERS: readonly {
  readonly a: readonly [number, number]
  readonly b: readonly [number, number]
  readonly radius: number
}[] = [
  // Front-right coastal social pocket (facing inward & near the incoming ocean view).
  { a: [2.55, 2.15], b: [3.25, 1.05], radius: 0.92 },
  // Front-left waterfall-side social pocket.
  { a: [-2.75, 1.85], b: [-3.45, 0.55], radius: 0.95 },
  // Mid-front stage cheer & chat cluster.
  { a: [-0.35, 3.35], b: [0.65, 3.15], radius: 0.98 },
]

function friendSpot(k: number, n: number, beat: number, ground: SocialArgs['ground']) {
  const clusterIdx = k % FRIEND_CLUSTERS.length
  const memberRank = Math.floor(k / FRIEND_CLUSTERS.length)
  const clusterSize = Math.max(2, Math.ceil((n - clusterIdx) / FRIEND_CLUSTERS.length))
  const cl = FRIEND_CLUSTERS[clusterIdx]

  // Smooth 48-beat cyclic stroll between pocket A and pocket B with long social chat pauses.
  // Exact 48-beat period guarantees C^1 continuity across every 96-beat DJ set & 480-beat loop.
  const t = ((beat % 48) + 48) % 48
  const go = ease(t, 14, 22) * (1 - ease(t, 38, 46))
  const moving = (t > 14 && t < 22) || (t > 38 && t < 46)
  const cx = cl.a[0] + (cl.b[0] - cl.a[0]) * go
  const cz = cl.a[1] + (cl.b[1] - cl.a[1]) * go

  const ang = (memberRank * 2 * PI) / clusterSize + clusterIdx * 0.9 + 0.25 * go
  const rad = cl.radius * (0.84 + 0.16 * sin(k * 2.7))
  const x = cx + rad * cos(ang)
  const z = cz + rad * sin(ang)
  const y = ground(x, z)

  // Smooth continuous facing: turns smoothly toward friends/stage while paused (exact 48-beat period!)
  // and blends into the travel heading while strolling (zero discontinuity at beat 0/96/480).
  const glance = 0.5 + 0.5 * sin((t * 2 * PI) / 48 + k * 1.4)
  const lookWeight = ease(glance, 0.65, 0.92)
  const tx = cx * (1 - lookWeight) + 0 * lookWeight
  const tz = cz * (1 - lookWeight) + (-4.5) * lookWeight
  const idleYaw = atan2(-(tz - z), tx - x)
  const moveDir = t < 24 ? 1 : -1
  const moveYaw = atan2(-(cl.b[1] - cl.a[1]) * moveDir, (cl.b[0] - cl.a[0]) * moveDir)
  const walkBlend = windowAt(t, 14, 22, 1.2) + windowAt(t, 38, 46, 1.2)
  const dYaw = Math.atan2(sin(moveYaw - idleYaw), cos(moveYaw - idleYaw))
  const yaw = idleYaw + dYaw * walkBlend
  return { x, y, z, yaw, moving, clusterIdx, memberRank, clusterSize }
}

function audience({ steps, clock, player, ground, draw }: SocialArgs, i: number, n: number) {
  const k = i - 7
  const size = 0.60 + 0.12 * sin(i * 31) ** 2 + 0.06 * (k % 3) * 0.5
  const spot = friendSpot(k, n, clock.beat, ground)
  const { x, y, z, yaw, moving, memberRank, clusterSize } = spot
  place(frame, x, y, z, size, yaw)
  const actor = draw(i, frame, false)
  if (!actor) return

  const { beat, dj, next, mix } = clock
  const phase = beat % 32, lap = (phase + 32 - 6 * k / Math.max(1, n)) % 32
  const wave = windowAt(lap, 0, 2.5, 1.2)
  const drop = windowAt(phase, 14, 16, 0.4)
  const copy = windowAt(phase, 16 + (k % 3), 24, 1.3)
  const scratch = groove(dj, beat - 1) * (1 - mix) + groove(next, beat - 1) * mix
  const dx = player.x - x, dz = player.z - z
  const distance = hypot(dx, dz)
  const reply = player.strength * (1 - ease(distance, 2, 8))
  const look = -(dx * sin(yaw) + dz * cos(yaw)) / Math.max(0.35, distance)
  const echo = Math.max(copy, reply)
  const turnCycle = ((beat % (4 * clusterSize)) + 4 * clusterSize) % (4 * clusterSize)
  const talkWeight = windowAt(turnCycle, memberRank * 4, (memberRank + 1) * 4, 0.75)
  const chatLift = !moving ? 0.15 + 0.30 * talkWeight : 0.08
  const arms = moving
    ? 0.08
    : Math.max(windowAt(phase, 0, 15, 1.5), windowAt(phase, 22, 32, 1.2), wave, echo, chatLift) * (1 - drop)
  const pulse = hit(beat - 0.026 * (k % 3))
  const sway = (1 - echo) * sin(PI * beat + i) * (moving ? 0.52 : 0.72) + echo * scratch
  dance(
    steps,
    actor,
    i,
    beat,
    sway,
    0.018 + 0.048 * pulse + 0.048 * wave - 0.028 * drop,
    arms * (0.86 + 0.22 * wave - 0.42 * echo),
    0.18 * sway + 0.45 * look * reply,
  )
  actor.neck.rotation.y += 0.77 * look * reply + (!moving ? 0.24 * talkWeight * sin(PI * beat + i) : 0)
  actor.neck.rotation.z += 0.24 * reply + 0.12 * wave + (!moving ? 0.14 * talkWeight * pulse : 0)
  actor.sac.scale.setScalar(1 + 0.46 * reply * pulse + 0.15 * wave + 0.16 * talkWeight * pulse)
  actor.root.userData.voice.w = wave + 0.58 * reply + 0.25 * talkWeight

  if (moving) {
    const path = (m: Matrix4, u: number) => {
      const s = friendSpot(k, n, u * 4, ground)
      return place(m, s.x, s.y, s.z, size, s.yaw)
    }
    track(actor, path, beat / 4, ground, 0.08, 1)
    return
  }

  for (const leg of actor.legs) {
    const { end, side: s, foot } = leg
    point.set(end > 0 ? 0.215 : -0.365, 0, s * 0.336).applyMatrix4(frame)
    foot.position.y += (ground(point.x, point.z) - y) / size
    if (end < 0) continue
    const clap = pulse ** 2
    reach(actor, leg, 0.14, 0.55 + 0.12 * pulse + 0.23 * wave, s * (0.38 - 0.36 * clap + 0.13 * wave), arms)
    foot.rotation.x += s * PI / 2 * arms * clap * (1 - echo)
    reach(actor, leg, 0.27 + 0.104 * s * scratch, 0.23 + 0.29 * Math.max(0, s * scratch), s * 0.34, echo * arms)
  }
}

/** Only the tidal stage calls this. Cast indices stay with the same
 * performers across all five sets and the wrap back to Sub-Belly. */
export function socialShow(args: SocialArgs) {
  const { count, perches } = args
  for (let i = 0; i < 5; i++) booth(args, i)
  pair(args, false)
  pair(args, true)
  const ring = count - 7 - Math.min(4, perches.length)
  for (let i = 7; i < count; i++) {
    if (i < 7 + ring) audience(args, i, ring)
    else hang(args, i, perches[i - 7 - ring])
  }
}
