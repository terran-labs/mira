/**
 * Active indoor Yeti cavern villagers (#1272).
 *
 * Populates the grand Glacial Yeti home cavern with 6 deterministic Yeti residents (an elder,
 * two adults, an adolescent, and two playful young) who sit warming around the interior campfire,
 * tend the hearth, and stroll calmly between their perimeter huts. They share the exact same
 * `FaunaBatch` geometry & coat materials as the outdoor family (ZERO extra draw calls!) while
 * keeping `plans.yetiPlan` at the exact `YETI_WALKERS` room-protocol count.
 */
import type { CreatureMember } from '../plan'
import type { CreatureGround, CreaturePose } from '../pose'
import { FLOOR_LIFT, type CavernPlacement, floorAt, toLocal, toWorld } from '../../terrain/caves/cavernShape'
import { planInteriorVillage } from '../../yetiCamp/cave/village'
import { YETI, YETI_ADOLESCENT, YETI_YOUNG, type YetiAge } from './yetiSpecies'

export interface CaveVillagerSpec {
  readonly age: YetiAge
  readonly name: string
  readonly salt: number
  readonly scale: number
  readonly member: CreatureMember
  readonly mode: 'seated' | 'stroll'
  /** Ground height sampler on the cavern floor. */
  readonly ground: CreatureGround
  /** Deterministic pose evaluator from room seconds `t` (in world coordinates). */
  poseAt(seconds: number, out: CreaturePose): { sit: number; play: number; lookAtFire: boolean }
}

export interface CaveVillagerPlan {
  readonly hearthX: number
  readonly hearthY: number
  readonly hearthZ: number
  readonly radius: number
  readonly villagers: readonly CaveVillagerSpec[]
}

/** Populate world-space anatomical foot IK targets & gait sway so `applyCreatureLegs` never stretches to origin. */
function fillVillagerFeet(member: CreatureMember, ground: CreatureGround, out: CreaturePose): void {
  const { species, scale } = member.spec
  const gait = species.walk
  const strideLen = gait.stride * scale
  for (let i = 0; i < species.legs.length && i < out.feet.length; i++) {
    const leg = species.legs[i]
    const foot = out.feet[i]
    let fore = leg.footX
    let lift = 0
    let stance: 0 | 1 = 1
    let swing = 0
    if (out.moving) {
      const ph = ((out.stride + gait.phases[i]) % 1 + 1) % 1
      const duty = gait.duty
      if (ph < duty) {
        const s = ph / Math.max(0.01, duty)
        fore = leg.footX + (0.5 - s) * (strideLen * 0.42) / scale
        stance = 1
        swing = 0
        lift = 0
      } else {
        const s = (ph - duty) / Math.max(0.01, 1 - duty)
        const smoothS = s * s * (3 - 2 * s)
        fore = leg.footX + (smoothS - 0.5) * (strideLen * 0.42) / scale
        stance = 0
        swing = smoothS
        lift = gait.lift * scale * Math.sin(smoothS * Math.PI)
      }
    }
    foot.x = out.x + (fore * out.hx - leg.footZ * out.hz) * scale
    foot.z = out.z + (fore * out.hz + leg.footZ * out.hx) * scale
    foot.y = ground(foot.x, foot.z) + lift
    foot.hx = out.hx
    foot.hz = out.hz
    foot.stance = stance
    foot.swing = swing
    foot.lift = lift
  }
  const swayAmp = out.moving ? Math.min(1, out.speed / Math.max(0.1, gait.speed * scale)) : 0
  out.sway.bob = swayAmp * gait.bob * scale * Math.cos(out.stride * 4 * Math.PI)
  out.sway.rock = swayAmp * gait.rock * Math.sin(out.stride * 2 * Math.PI)
  out.sway.led = undefined
}

/** Smoothly evaluate a closed cyclic waypoint loop with calm pauses at each stop. */
function sampleClosedWalk(
  member: CreatureMember,
  waypoints: readonly { x: number; z: number; pause: number; faceX?: number; faceZ?: number }[],
  speed: number,
  stride: number,
  phaseOffset: number,
  seconds: number,
  ground: CreatureGround,
  out: CreaturePose,
): { sit: number; play: number; lookAtFire: boolean } {
  const n = waypoints.length
  const segLens: number[] = []
  let totalTime = 0
  for (let i = 0; i < n; i++) {
    const a = waypoints[i], b = waypoints[(i + 1) % n]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    segLens.push(len)
    totalTime += a.pause + len / Math.max(0.2, speed)
  }
  const tWrap = (((seconds + phaseOffset) % totalTime) + totalTime) % totalTime
  let acc = 0
  let x = waypoints[0].x, z = waypoints[0].z, hx = 1, hz = 0
  let moving = false, curSpeed = 0, since = 0, until = 10
  let walked = 0

  for (let i = 0; i < n; i++) {
    const a = waypoints[i], b = waypoints[(i + 1) % n]
    const len = segLens[i]
    const moveT = len / Math.max(0.2, speed)
    if (tWrap < acc + a.pause) {
      x = a.x; z = a.z
      since = tWrap - acc
      until = acc + a.pause - tWrap
      if (a.faceX !== undefined && a.faceZ !== undefined) {
        const dx = a.faceX - x, dz = a.faceZ - z, d = Math.hypot(dx, dz) || 1
        hx = dx / d; hz = dz / d
      } else {
        const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1
        hx = dx / d; hz = dz / d
      }
      moving = false
      curSpeed = 0
      break
    }
    acc += a.pause
    if (tWrap < acc + moveT) {
      const u = (tWrap - acc) / Math.max(0.001, moveT)
      // Smooth ease-in/out at ends of each leg so Yetis accelerate and stop gracefully.
      const s = u < 0.12 ? (u / 0.12) : u > 0.88 ? ((1 - u) / 0.12) : 1
      x = a.x + (b.x - a.x) * u
      z = a.z + (b.z - a.z) * u
      const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1
      hx = dx / d; hz = dz / d
      moving = true
      curSpeed = speed * (0.25 + 0.75 * s)
      walked += len * u
      since = tWrap - acc
      until = acc + moveT - tWrap
      break
    }
    acc += moveT
    walked += len
  }

  out.x = x
  out.z = z
  out.y = ground(x, z)
  out.hx = hx
  out.hz = hz
  out.yaw = Math.atan2(-hz, hx)
  out.pitch = 0
  out.roll = 0
  out.moving = moving
  out.speed = curSpeed
  out.stride = (walked / Math.max(0.3, stride)) % 1
  out.since = since
  out.until = until
  out.graze = 0
  out.look = moving ? 0 : 1
  out.rest = 0
  out.drink = 0
  fillVillagerFeet(member, ground, out)
  return { sit: 0, play: 0, lookAtFire: !moving }
}

/** Plan the 6 active indoor Yeti cavern residents for a Glacial Yeti home cavern. */
export function planCaveVillagers(cavern: CavernPlacement | undefined): CaveVillagerPlan | null {
  if (!cavern?.yetiSanctuary) return null
  const village = planInteriorVillage(cavern)
  if (!village) return null

  const { hearthS, hearthT, hearthX, hearthY, hearthZ, side } = cavern.yetiSanctuary
  const localScratch = { s: 0, t: 0 }
  const ground: CreatureGround = (x, z) => {
    toLocal(cavern, x, z, localScratch)
    return floorAt(cavern, localScratch.s) + FLOOR_LIFT
  }

  const worldAt = (s: number, t: number) => {
    const out = { x: 0, z: 0 }
    toWorld(cavern, s, t, out)
    return out
  }

  const makeMember = (species: typeof YETI, scale: number, salt: number, x: number, z: number): CreatureMember => ({
    spec: { species, scale, lag: 0, side: 0 },
    legs: [],
    x,
    z,
    hx: 1,
    hz: 0,
    seed: salt,
  })

  const villagers: CaveVillagerSpec[] = []

  // 1. Seated Elder Storyteller right on the main hearth rug facing the interior campfire.
  {
    const p = worldAt(hearthS - 0.8, hearthT + side * 3.15)
    const dx = hearthX - p.x, dz = hearthZ - p.z, d = Math.hypot(dx, dz) || 1
    const hx = dx / d, hz = dz / d, yaw = Math.atan2(-hz, hx)
    const member = makeMember(YETI, 0.94, 0x127201, p.x, p.z)
    villagers.push({
      age: 'elder',
      name: 'Cavern Yeti elder',
      salt: 0x127201,
      scale: 0.94,
      member,
      mode: 'seated',
      ground,
      poseAt(_t, out) {
        out.x = p.x; out.z = p.z; out.y = ground(p.x, p.z)
        out.hx = hx; out.hz = hz; out.yaw = yaw
        out.pitch = 0; out.roll = 0; out.moving = false; out.speed = 0; out.stride = 0
        out.since = 30; out.until = 30; out.rest = 1; out.look = 0; out.graze = 0; out.drink = 0
        fillVillagerFeet(member, ground, out)
        return { sit: 1, play: 0, lookAtFire: true }
      },
    })
  }

  // 2. Seated Hearth Keeper Adult warming hands on the opposite hearth rug.
  {
    const p = worldAt(hearthS + 2.35, hearthT + side * 2.35)
    const dx = hearthX - p.x, dz = hearthZ - p.z, d = Math.hypot(dx, dz) || 1
    const hx = dx / d, hz = dz / d, yaw = Math.atan2(-hz, hx)
    const member = makeMember(YETI, 1.0, 0x127202, p.x, p.z)
    villagers.push({
      age: 'adult',
      name: 'Cavern hearth keeper Yeti',
      salt: 0x127202,
      scale: 1.0,
      member,
      mode: 'seated',
      ground,
      poseAt(_t, out) {
        out.x = p.x; out.z = p.z; out.y = ground(p.x, p.z)
        out.hx = hx; out.hz = hz; out.yaw = yaw
        out.pitch = 0; out.roll = 0; out.moving = false; out.speed = 0; out.stride = 0
        out.since = 30; out.until = 30; out.rest = 1; out.look = 0; out.graze = 0; out.drink = 0
        fillVillagerFeet(member, ground, out)
        return { sit: 0.95, play: 0, lookAtFire: true }
      },
    })
  }

  // 3. Playful Cavern Young 1 sitting & bouncing happily on the warm hearth rug beside the Elder!
  {
    const p = worldAt(hearthS - 2.35, hearthT + side * 2.25)
    const dx = hearthX - p.x, dz = hearthZ - p.z, d = Math.hypot(dx, dz) || 1
    const hx = dx / d, hz = dz / d, yaw = Math.atan2(-hz, hx)
    const member = makeMember(YETI_YOUNG, 0.45, 0x127203, p.x, p.z)
    villagers.push({
      age: 'young',
      name: 'Cavern Yeti child',
      salt: 0x127203,
      scale: 0.45,
      member,
      mode: 'seated',
      ground,
      poseAt(t, out) {
        out.x = p.x; out.z = p.z; out.y = ground(p.x, p.z)
        out.hx = hx; out.hz = hz; out.yaw = yaw
        out.pitch = 0; out.roll = 0; out.moving = false; out.speed = 0; out.stride = 0
        out.since = 20; out.until = 20; out.rest = 0.5; out.look = 0.5; out.graze = 0; out.drink = 0
        fillVillagerFeet(member, ground, out)
        const play = 0.45 + 0.45 * Math.sin(t * 0.42 + 1.2)
        return { sit: 0.55 * (1 - play * 0.5), play, lookAtFire: true }
      },
    })
  }

  // 4. Village Weaver Adult strolling calmly between the deep perimeter huts along the hearth flank!
  {
    const wpA = worldAt(hearthS - 6.8, hearthT + side * 4.8)
    const wpB = worldAt(hearthS - 1.5, hearthT + side * 7.2)
    const wpC = worldAt(hearthS + 6.4, hearthT + side * 4.9)
    const wpD = worldAt(hearthS + 1.2, hearthT + side * 5.6)
    const waypoints = [
      { ...wpA, pause: 9, faceX: hearthX, faceZ: hearthZ },
      { ...wpB, pause: 11, faceX: hearthX, faceZ: hearthZ },
      { ...wpC, pause: 10, faceX: hearthX, faceZ: hearthZ },
      { ...wpD, pause: 7, faceX: hearthX, faceZ: hearthZ },
    ]
    const member = makeMember(YETI, 0.98, 0x127204, wpA.x, wpA.z)
    villagers.push({
      age: 'adult',
      name: 'Cavern weaver Yeti',
      salt: 0x127204,
      scale: 0.98,
      member,
      mode: 'stroll',
      ground,
      poseAt: (t, out) => sampleClosedWalk(member, waypoints, 0.78, YETI.walk.stride * 0.98, 4.5, t, ground, out),
    })
  }

  // 5. Lantern Tender Adolescent tending the front welcome arc & opposite craft huts!
  {
    const oppHut = village.huts.find(h => h.index === 3)
    const wpA = worldAt(hearthS - 8.2, hearthT + side * 1.4)
    const wpB = worldAt(hearthS - 4.4, hearthT - side * 1.8)
    const wpC = oppHut
      ? worldAt(oppHut.s + 1.2, oppHut.t + side * 3.6)
      : worldAt(hearthS - 6.5, hearthT - side * 7.2)
    const waypoints = [
      { ...wpA, pause: 8, faceX: hearthX, faceZ: hearthZ },
      { ...wpB, pause: 12, faceX: hearthX, faceZ: hearthZ },
      { ...wpC, pause: 10, faceX: hearthX, faceZ: hearthZ },
    ]
    const member = makeMember(YETI_ADOLESCENT, 0.73, 0x127205, wpA.x, wpA.z)
    villagers.push({
      age: 'adolescent',
      name: 'Cavern lantern keeper Yeti',
      salt: 0x127205,
      scale: 0.73,
      member,
      mode: 'stroll',
      ground,
      poseAt: (t, out) => sampleClosedWalk(member, waypoints, 0.85, YETI_ADOLESCENT.walk.stride * 0.73, 17.3, t, ground, out),
    })
  }

  // 6. Playful Cavern Young 2 toddling happily between the hearth benches and the Elder's hut!
  {
    const wpA = worldAt(hearthS + 3.4, hearthT + side * 4.4)
    const wpB = worldAt(hearthS + 0.5, hearthT + side * 5.8)
    const wpC = worldAt(hearthS - 3.6, hearthT + side * 4.5)
    const waypoints = [
      { ...wpA, pause: 6, faceX: hearthX, faceZ: hearthZ },
      { ...wpB, pause: 5, faceX: hearthX, faceZ: hearthZ },
      { ...wpC, pause: 7, faceX: hearthX, faceZ: hearthZ },
    ]
    const member = makeMember(YETI_YOUNG, 0.42, 0x127206, wpA.x, wpA.z)
    villagers.push({
      age: 'young',
      name: 'Playful cavern Yeti child',
      salt: 0x127206,
      scale: 0.42,
      member,
      mode: 'stroll',
      ground,
      poseAt: (t, out) => {
        const res = sampleClosedWalk(member, waypoints, 0.72, YETI_YOUNG.walk.stride * 0.42, 29.1, t, ground, out)
        return { ...res, play: out.moving ? 0 : 0.7 }
      },
    })
  }

  return {
    hearthX,
    hearthY: hearthY + FLOOR_LIFT,
    hearthZ,
    radius: Math.max(cavern.yetiSanctuary.hallLong, cavern.yetiSanctuary.hallWide) + 12,
    villagers,
  }
}
