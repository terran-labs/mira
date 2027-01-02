import { Group, Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import type { DrumStroke } from '../../src/audio/song/duet'
import { homeHands } from '../../src/world/creatures/bigfootHands'
import type { HomeDay } from '../../src/world/creatures/bigfootDay'
import { yetiLookAtRest } from '../../src/world/creatures/glacialFauna/yeti'
import { DrumPlay } from '../../src/world/creatures/glacialFauna/yetiDrumPlay'
import { HarpTurn } from '../../src/world/creatures/glacialFauna/yetiHarpPlay'
import type { HarpSite } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { cueFor, newYetiCue, type YetiGathering } from '../../src/world/creatures/glacialFauna/yetiLife'
import { seatFamily, SEAT_RISE } from '../../src/world/creatures/glacialFauna/yetiPassage'
import { yetiSkeleton } from '../../src/world/creatures/glacialFauna/yetiSkeleton'
import { YETI } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import type { CreatureGroup } from '../../src/world/creatures/plan'
import { newCreaturePose } from '../../src/world/creatures/pose'
import { hash2 } from '../../src/world/terrain/noise'
import { DRUM } from '../../src/world/yetiCamp/drumSite'

const dt = 1 / 60
const camp = (): YetiGathering => {
  const site = {
    seed: 373048, phase: 0, stop: 0, hearth: { x: 0, y: 0, z: 0 }, approach: { x: 0, z: 1 },
    parking: { x: 0, z: 10 }, seats: Array.from({ length: 4 }, () => ({ x: 0, y: 0, z: 0, hx: 1, hz: 0, size: 1 })),
  }
  seatFamily(site, () => 0)
  return site
}
const bones = () => yetiSkeleton(new Group(), [], 1.05, {
  tall: 1, arm: 1, head: 1, eye: 1, girth: 1, shag: 0, stoop: 0, grey: 0,
}, 1)

it('lets the elder and child release their sign as the harp takes over and falls silent', () => {
  const site = camp()
  // One long stay. Place the silent lesson halfway through a stroke at each boundary.
  const out = { start: 0, pre: 1, move: 1, post: 1, path: {} }
  const player = { index: 0, x: 0, z: 0, out }
  const group = { phase: 0, cycle: 180, members: [{ legs: [out, { start: 160 }] }] }
  const harp = new HarpTurn({ player } as HarpSite, group as CreatureGroup, site.seed)
  harp.at(3)
  harp.settle(3, newCreaturePose(0))
  const quiet = { meaning: 'fire', speaker: -1, voiceOpen: 0, untilCall: 5, replyDelay: 2 }
  const cue = (i: number, t: number) => cueFor(i, t, newYetiCue(), {
    gathering: site, hour: 21, settled: 1, speech: harp.hush(t) ? undefined : quiet, signWeight: harp.signWeight(t),
  })
  let changes = 0
  for (let k = 181; k < 160 * 60; k++) {
    const t = k * dt
    if (harp.hush(t) === harp.hush(t - dt)) continue
    changes++
    site.phase = 4 + 6 * hash2(0, 3, site.seed) / 4294967296 + .6 - t
    const palm = (s: number) => new Vector3().copy(cue(0, s).right)
    expect(palm(t).distanceTo(palm(t - dt))).toBeLessThan(.025)
    expect(Math.abs(cue(3, t).turn - cue(3, t - dt).turn)).toBeLessThan(.05)
  }
  expect(changes).toBe(2)
})

const duet: DrumStroke[] = [10, 20].map(time => ({ time, hand: 'R', blade: 0, force: 1 }))

it('starts putting the beaters down from their actual height when a visitor needs the aisle', () => {
  const site = camp(), drum = new DrumPlay(site, () => 0)
  const pose = Object.assign(newCreaturePose(2), site.seats[DRUM.player], { since: 60, until: 60 })
  const p = new Vector3()
  let y = pose.y
  for (let i = 0; i <= SEAT_RISE * 60; i++) {
    pose.y = 0
    pose.until = i ? SEAT_RISE - i * dt : 60
    drum.reset()
    drum.prepare(15 + i * dt, pose, yetiLookAtRest(), true, duet, i ? 60 : undefined)
    const hand = drum.hands.R.gesture
    if (!i) expect(hand.held).toBe(true)
    if (i && hand.arm === 1) expect(p.distanceTo(hand.grip)).toBeLessThan(5 * dt)
    expect(Math.abs(y - pose.y)).toBeLessThan(1.5 * dt)
    p.copy(hand.grip)
    y = pose.y
  }
  expect(drum.gesture.arm).toBe(0)
})

it('closes and opens both hands continuously at mallet pickup and release', () => {
  const site = camp(), drum = new DrumPlay(site, () => 0), b = bones()
  const pose = Object.assign(newCreaturePose(2), site.seats[DRUM.player], { since: 60, until: 60 })
  const prior = [0, 0]
  for (const start of [7, 20]) {
    for (let i = 0; i <= 180; i++) {
      pose.y = 0
      drum.reset()
      drum.prepare(start + i * dt, pose, yetiLookAtRest(), true, duet)
      b.root.position.set(pose.x, pose.y, pose.z)
      for (const arm of b.arms) arm.fingers.rotation.z = 0
      drum.grip(b)
      b.arms.forEach((arm, j) => {
        const angle = arm.fingers.rotation.z
        if (i) expect(Math.abs(angle - prior[j])).toBeLessThan(10 * dt)
        prior[j] = angle
      })
    }
  }
})

it('keeps Bigfoot’s find still as the first step resets the foot phase at zero speed', () => {
  const hands = homeHands(bones()), pose = newCreaturePose(0)
  const day = {
    site: { hollow: { x: 0, y: 0, z: 0, dx: 1, dz: 0 } }, places: [0, 1, 2, 3],
    handTime: -Infinity, atLog: -Infinity, atShelf: -Infinity, knock: -Infinity, pattern: 0, number: 0,
  } as HomeDay
  hands.begin(day, 0)
  hands.reach(day, pose)
  const held = hands.targets[3].clone()
  pose.gait = YETI.walk
  pose.moving = true
  pose.stride = -(1 - pose.gait.duty)
  hands.begin(day, dt)
  hands.reach(day, pose)
  expect(held.distanceTo(hands.targets[3])).toBeLessThan(.025)
})
