/**
 * Whale shark families (issue #717): what must stay true.
 *
 * Bugs these catch: a family planned on a lava, frozen or dry world, or in an inland lake; a
 * shark swimming through land, a wreck or the bed; two players seeing a family in different
 * places; a pose going non-finite; a player able to put a shark into a state (fleeing,
 * flinching, distressed) that rewards harassing it; a towed player's anchor jumping after a
 * pause; two clients choosing different players for a curious visit.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { WHALE_SHARK_MOODS, DEFAULT_PLAN_OPTIONS, type WhaleSharkPlan } from '../../src/world/water/whaleSharks/plan'
import {
  WhaleSharkClock, anchorOf, curiousPick, newPose, soundAt, whaleSharkPose,
} from '../../src/world/water/whaleSharks/pose'
import { isInlandWaterAt, planWorldWhaleSharks, whaleSharkWorldOf } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from '../world/sharedTerrain'

const OCEAN_WORLDS = [['archipelago', 7], ['alpine', 7]] as const

function worldFor(planet: string, seed: number) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sea = { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }
  return { data, sea }
}

const plans = new Map<string, WhaleSharkPlan>()
function planFor(planet: string, seed: number): WhaleSharkPlan {
  const key = `${planet}|${seed}`
  let plan = plans.get(key)
  if (!plan) {
    const { data, sea } = worldFor(planet, seed)
    plans.set(key, (plan = planWorldWhaleSharks(data, sea, DEFAULT_PLAN_OPTIONS)))
  }
  return plan
}

afterEach(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('whale sharks live only in liquid water oceans', () => {
  it.each(OCEAN_WORLDS)('%s seed %i has families, each with adults and young', (planet, seed) => {
    const plan = planFor(planet, seed)
    expect(plan.families.length).toBeGreaterThan(0)
    for (const fam of plan.families) {
      expect(fam.members.some(m => m.adult)).toBe(true)
      expect(fam.members.some(m => !m.adult)).toBe(true)
      for (const m of fam.members) if (!m.adult) {
        expect(m.length).toBeLessThan(Math.min(...fam.members.filter(a => a.adult).map(a => a.length)))
      }
    }
  })

  it.each(OCEAN_WORLDS)('on %s seed %i every shark stays over deep ocean, clear of the bed, through a whole cycle', (planet, seed) => {
    const plan = planFor(planet, seed)
    const { data, sea } = worldFor(planet, seed)
    const world = whaleSharkWorldOf(data, sea)
    const pose = newPose()
    for (let fi = 0; fi < plan.families.length; fi++) {
      const fam = plan.families[fi]
      for (let t = 0; t < plan.cycle; t += 5) {
        for (let mi = 0; mi < fam.members.length; mi++) {
          whaleSharkPose(plan, fi, mi, t, pose)
          expect(soundAt(plan, pose, fam.members[mi].length), `${planet} family ${fi} member ${mi} at ${t}s`).toBe(true)
          // Against the world itself, not only the plan's grid: liquid water ocean under the body.
          const depth = world.oceanDepthAt(pose.x, pose.z)
          expect(depth, `${planet} family ${fi} member ${mi} at ${t}s over ocean`).toBeGreaterThan(0)
          expect(pose.y - 0.12 * fam.members[mi].length).toBeGreaterThan(sea.sea - depth)
        }
      }
    }
  }, 60_000)

  it('has no family on a lava, frozen or dry world', () => {
    for (const planet of ['volcanic', 'obsidian', 'ice', 'moon', 'ares']) {
      expect(planFor(planet, 7).families, planet).toEqual([])
    }
  })

  it('counts inland water, lava and ice as no ocean at all', () => {
    const { data } = worldFor('archipelago', 7)
    const lava = whaleSharkWorldOf(data, { sea: 0, seaKind: 0, frozen: false })
    const ice = whaleSharkWorldOf(data, { sea: 0, seaKind: 1, frozen: true })
    for (const w of [lava, ice]) {
      expect(w.sites).toEqual([])
      expect(w.oceanDepthAt(0, 0)).toBe(0)
    }
    // Alpine's summit tarn and its lakes are inland water: never ocean, however deep.
    const alpine = worldFor('alpine', 7)
    const w = whaleSharkWorldOf(alpine.data, alpine.sea)
    let inland = 0
    const half = alpine.data.size / 2
    for (let z = -half; z < half; z += 16) for (let x = -half; x < half; x += 16) {
      if (!isInlandWaterAt(alpine.data, x, z, alpine.sea.sea)) continue
      inland++
      expect(w.oceanDepthAt(x, z)).toBe(0)
    }
    expect(inland).toBeGreaterThan(0)
  })
})

describe('whale sharks are the same for every player and never go non-finite', () => {
  it('plans the same world identically twice', () => {
    const { data, sea } = worldFor('archipelago', 7)
    const a = planWorldWhaleSharks(data, sea, DEFAULT_PLAN_OPTIONS)
    const b = planWorldWhaleSharks(data, sea, DEFAULT_PLAN_OPTIONS)
    expect(JSON.stringify(b, (_, v) => ArrayBuffer.isView(v) ? Array.from(v as Float64Array) : v))
      .toBe(JSON.stringify(a, (_, v) => ArrayBuffer.isView(v) ? Array.from(v as Float64Array) : v))
  })

  it('plans the same families whether or not this client planted the seabed first', () => {
    // The kelp and vents come from the planted sea when there is one (#1113). A client that plans before
    // planting must not send its sharks another way. Copies, so that neither finds what the other kept.
    const { data, sea } = worldFor('archipelago', 7), planted = { ...data }, unplanted = { ...data }
    const layout = buildSeabedLifeLayout(planted, sea.sea, sea.seaKind, sea.frozen, true)
    expect(layout.kelp.length).toBeGreaterThan(0)
    expect(whaleSharkWorldOf(planted, sea).sites).toEqual(whaleSharkWorldOf(unplanted, sea).sites)
    expect(planWorldWhaleSharks(planted, sea, DEFAULT_PLAN_OPTIONS)).toEqual(planFor('archipelago', 7))
  })

  it('gives the same pose for the same room time, whatever was evaluated before', () => {
    const plan = planFor('archipelago', 7)
    const a = newPose(), b = newPose()
    for (const t of [0, 12.5, 600, 1e5, 1.7e9]) {
      for (let fi = 0; fi < plan.families.length; fi++) {
        whaleSharkPose(plan, fi, 0, t, a)
        whaleSharkPose(plan, fi, 0, t + 77, b)
        whaleSharkPose(plan, fi, 0, t, b)
        expect(b).toEqual(a)
      }
    }
  })

  it('keeps every value finite across many cycles at room-clock magnitudes', () => {
    const plan = planFor('alpine', 7)
    const pose = newPose()
    const at = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }
    for (let k = 0; k < 4000; k++) {
      const t = 1.7e9 + k * 37.3
      for (let fi = 0; fi < plan.families.length; fi++) {
        for (let mi = 0; mi < plan.families[fi].members.length; mi++) {
          whaleSharkPose(plan, fi, mi, t, pose, k % 3 ? null : { x: pose.x + 30, y: plan.sea - 2, z: pose.z })
          const vals = [pose.x, pose.y, pose.z, pose.vx, pose.vy, pose.vz, pose.yaw, pose.pitch, pose.bank, pose.speed, pose.turn, pose.tail]
          expect(vals.every(Number.isFinite)).toBe(true)
          anchorOf(pose, 2, 0, 1.5, 1, at)
          expect(Object.values(at).every(Number.isFinite)).toBe(true)
        }
      }
    }
  })
})

describe('nothing a player does can provoke a whale shark', () => {
  it('has exactly six moods, none of them fleeing, flinching or distress', () => {
    expect([...WHALE_SHARK_MOODS].sort()).toEqual(['breach', 'curious', 'gathering', 'migrating', 'pod', 'solo'])
    for (const word of ['flee', 'flinch', 'distress', 'avoid', 'panic', 'hurt', 'scatter']) {
      expect(WHALE_SHARK_MOODS.some(m => m.includes(word))).toBe(false)
    }
  })

  it('reaches every mood it has on an ocean world', () => {
    const plan = planFor('archipelago', 7)
    const seen = new Set<string>()
    const pose = newPose()
    for (let fi = 0; fi < plan.families.length; fi++) {
      for (let t = 0; t < plan.cycle; t += 2) {
        for (let mi = 0; mi < plan.families[fi].members.length; mi++) seen.add(whaleSharkPose(plan, fi, mi, t, pose, null).mood)
      }
    }
    for (const mood of ['migrating', 'pod', 'solo', 'breach', 'curious']) expect(seen.has(mood), mood).toBe(true)
  })

  it('takes no input from players: the pose function reads only the plan, the clock and a chosen visit point', () => {
    // The pose's arity is the contract: plan, family, member, time, out, interest. A laser, a
    // ram, a grapple or the Zorb would have to arrive through one of these, and none carries them.
    expect(whaleSharkPose.length).toBeLessThanOrEqual(6)
  })
})

describe('curious visits are chosen alike in every client', () => {
  it('picks the same player whatever order the roster arrives in', () => {
    const plan = planFor('archipelago', 7)
    const ids = [4, 17, 2, 99, 31]
    for (let fi = 0; fi < plan.families.length; fi++) {
      for (const t of [0, 5000, 1.7e9]) {
        const a = curiousPick(plan, fi, t, ids)
        const b = curiousPick(plan, fi, t, [...ids].reverse())
        expect(a).toBe(b)
        expect(ids).toContain(a)
      }
    }
  })
})

describe('a towed player never sees the anchor jump', () => {
  it('runs the display clock to catch up after a pause rather than jumping, while towed', () => {
    const plan = planFor('archipelago', 7)
    const fam = plan.families[0]
    const adult = fam.members.findIndex(m => m.adult)
    const clock = new WhaleSharkClock()
    const pose = newPose()
    const at = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }
    let room = 1.7e9
    clock.step(0, room, true)
    let last: typeof at | null = null
    const dt = 1 / 60
    for (let i = 0; i < 60 * 120; i++) {
      // A 45 second background pause, at 10 seconds in.
      room += i === 600 ? 45 : dt
      const t = clock.step(dt, room, true)
      whaleSharkPose(plan, 0, adult, t, pose)
      anchorOf(pose, 2, 0, 1.5, clock.rate, at)
      if (last) {
        const step = Math.hypot(at.x - last.x, at.y - last.y, at.z - last.z)
        // Never more than the shark's own speed at the fastest catch-up rate, plus a margin.
        expect(step).toBeLessThan((pose.speed * WhaleSharkClock.MAX_RATE + 2) * dt)
      }
      last = { ...at }
    }
    expect(Math.abs(clock.t - room)).toBeLessThan(1)
  })

  it('snaps across a large gap at once when not towed', () => {
    const clock = new WhaleSharkClock()
    clock.step(0, 100, false)
    expect(clock.step(1 / 60, 400, false)).toBe(400)
  })
})

describe('a breach is a real launch', () => {
  it('lifts an adult clear of the water and brings it back, every value finite', () => {
    const plan = planFor('archipelago', 7)
    const pose = newPose()
    let breaches = 0
    for (let fi = 0; fi < plan.families.length; fi++) {
      const fam = plan.families[fi]
      for (const e of fam.events) {
        if (e.mood !== 'breach') continue
        breaches++
        const len = fam.members[e.member].length
        let top = -Infinity, fastest = 0
        for (let k = 0; k * 0.02 <= e.duration; k++) {
          whaleSharkPose(plan, fi, e.member, e.start - fam.phase + k * 0.02, pose)
          expect([pose.x, pose.y, pose.z, pose.vx, pose.vy, pose.vz, pose.pitch, pose.bank].every(Number.isFinite)).toBe(true)
          top = Math.max(top, pose.y)
          fastest = Math.max(fastest, pose.vy)
        }
        // The centre a quarter of a length or more above the surface: the whole body clears it.
        expect(top - plan.sea).toBeGreaterThan(0.25 * len)
        // A launch, not a drift up.
        expect(fastest).toBeGreaterThan(6)
        // And back under afterwards.
        whaleSharkPose(plan, fi, e.member, e.start - fam.phase + e.duration + 1, pose)
        expect(pose.y).toBeLessThan(plan.sea)
      }
    }
    expect(breaches).toBeGreaterThan(0)
  })
})

describe('one body frame everywhere', () => {
  it('turns the body as the drawing and the cord anchor do', async () => {
    const { rotationOf } = await import('../../src/world/water/whaleSharks/bodies')
    const THREE = await import('three/webgpu')
    const pose = newPose()
    const at = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }
    for (const [yaw, pitch, bank] of [[0, 0, 0], [1.2, 0.3, -0.4], [-2.5, -0.5, 1.1], [3, 0.9, 0.2]]) {
      Object.assign(pose, { x: 0, y: 0, z: 0, yaw, pitch, bank })
      const q = rotationOf(pose)
      const quat = new THREE.Quaternion(q.x, q.y, q.z, q.w)
      for (const [a, s, u] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [2, -1, 0.5]]) {
        anchorOf(pose, a, s, u, 1, at)
        const v = new THREE.Vector3(s, u, a).applyQuaternion(quat)
        expect(v.x).toBeCloseTo(at.x, 6)
        expect(v.y).toBeCloseTo(at.y, 6)
        expect(v.z).toBeCloseTo(at.z, 6)
      }
    }
  })
})

describe('no two whale sharks move in step', () => {
  it('gives every member of a family its own tail beat and sway', () => {
    const plan = planFor('archipelago', 7)
    for (const fam of plan.families) {
      for (let i = 0; i < fam.members.length; i++) for (let j = i + 1; j < fam.members.length; j++) {
        const a = fam.members[i], b = fam.members[j]
        if (a.adult !== b.adult) continue
        expect(Math.abs(a.beat - b.beat) / a.beat, 'beat').toBeGreaterThan(0.02)
        expect(Math.abs(a.swayRate - b.swayRate) / a.swayRate, 'sway').toBeGreaterThan(0.02)
      }
    }
  })
})

describe('a whale shark never jumps', () => {
  it('ends every route on the stop it goes to, so arriving is seamless', () => {
    const plan = planFor('archipelago', 7)
    for (const fam of plan.families) {
      fam.legs.forEach((leg, k) => {
        if (leg.kind !== 'travel') return
        const next = fam.legs[(k + 1) % fam.legs.length]
        const ex = leg.path[leg.path.length - 2], ez = leg.path[leg.path.length - 1]
        const dx = ex - next.x - plan.size * Math.round((ex - next.x) / plan.size)
        const dz = ez - next.z - plan.size * Math.round((ez - next.z) / plan.size)
        expect(Math.hypot(dx, dz)).toBeLessThan(1e-6)
      })
    }
  })

  // A dash is a jump the eye reads as a teleport: cruising is 5 m/s, circling about 2, a solo or
  // curious excursion under 10. 18 m/s held over a tenth of a second is under two metres.
  it('never dashes: every shark under 18 m/s outside a breach, every moment of a cycle', () => {
    const plan = planFor('archipelago', 7)
    const pose = newPose()
    let worst = 0
    for (let fi = 0; fi < plan.families.length; fi++) {
      for (let t = 0; t < plan.cycle; t += 0.5) for (let mi = 0; mi < plan.families[fi].members.length; mi++) {
        whaleSharkPose(plan, fi, mi, t, pose)
        if (pose.mood !== 'breach') worst = Math.max(worst, pose.speed)
      }
    }
    expect(worst).toBeLessThan(18)
  }, 120_000)
})
