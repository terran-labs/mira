import { describe, expect, it } from 'vitest'
import { legOn, planCreatures, turnOnSpot, type CreatureLeg, type CreatureMember, type CreaturePath, type CreatureStagger, type GroupSpec } from '../../src/world/creatures/plan'
import { REACH, creatureHip, creaturePose, legReach, newCreaturePose, pathSeat, settlePose, standPose, walkPose, type CreatureSeat } from '../../src/world/creatures/pose'
import { MULE_DEER, SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'

// A deer reaches for the water with one foreleg ahead (#1065). What a player would see as a bug: that hoof
// skating or snapping into place, a shuffle on the spot as the deer leaves, or the step turning up elsewhere.
const by = MULE_DEER.shore!, scale = .91
const flat = () => 0

function straight(length: number, ahead?: CreatureStagger): CreaturePath {
  const n = 241, ds = length / (n - 1)
  return { n, ds, length, x: Float64Array.from({ length: n }, (_, i) => i * ds), z: new Float64Array(n), hx: new Float64Array(n).fill(1), hz: new Float64Array(n), u: new Float64Array(n), ahead }
}

/** Where one foot comes down along a leg, from the print it leaves to the one it ends on. */
function prints(leg: CreatureLeg, foot: number, ahead?: CreatureStagger): number[] {
  const member: CreatureMember = { spec: { species: MULE_DEER, scale, lag: 0, side: 0 }, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: 1 }
  const start: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0, ahead }, pose = newCreaturePose(4), found: number[] = []
  const whole = leg.pre + leg.move + leg.post, frames = Math.ceil(whole * 240)
  for (let i = 0; i <= frames; i++) {
    walkPose(member, leg, whole * i / frames, start, flat, pose)
    const { x, stance } = pose.feet[foot]
    if (stance && x !== found[found.length - 1]) found.push(x)
  }
  return found
}

describe('one foreleg ahead at the water', () => {
  it.each([['walking', MULE_DEER.walk], ['trotting', MULE_DEER.fast]] as const)('lands with the last step and leaves with a real one, %s', (_, gait) => {
    const leg = (ahead?: CreatureStagger) => legOn(straight(9, ahead), gait, scale, gait.speed * scale, 0)
    for (const foot of [0, 1]) {
      const square = prints(leg(), foot), arriving = prints(leg({ foot, by }), foot), leaving = prints(leg(), foot, { foot, by })
      // Every print on the way there is the one it would have made anyway, but for the last.
      expect(arriving.slice(0, -1)).toEqual(square.slice(0, -1))
      expect(arriving[arriving.length - 1] - square[square.length - 1]).toBeCloseTo(by * scale, 9)
      // It leaves from where it stood, goes forward, and is on its usual prints from there on.
      expect(leaving[0] - square[0]).toBeCloseTo(by * scale, 9)
      expect(leaving[1] - leaving[0], 'the first step away').toBeGreaterThan(.45 * by * scale)
      expect(leaving.length).toBeGreaterThanOrEqual(square.length - 1)
      expect(leaving.slice(1)).toEqual(square.slice(1 - leaving.length))
      // The other forefoot knows nothing of it.
      expect(prints(leg({ foot, by }), 1 - foot, { foot, by })).toEqual(prints(leg(), 1 - foot))
    }
  })

  it('is there while the family drinks and nowhere else on its round, and nothing planted moves', () => {
    const world = { seed: 5, water: 0, ground: (x: number, z: number) => .05 * (z + 18) + .12 * Math.sin(x * .21) }
    // Neither may pick its place at the water by how far its lips reach, or the two would walk different rounds.
    const family = (shore?: number): GroupSpec & { shallows?: undefined } => ({
      ...SIERRA_DEER_FAMILY, home: { x: 0, z: 0, radius: 30 }, shallows: undefined,
      members: SIERRA_DEER_FAMILY.members.map(member => ({ ...member, species: { ...member.species, shore } })),
    })
    const plan = planCreatures(world, [family(by)]), square = planCreatures(world, [family()]), herd = plan.groups[0]
    expect(herd.stops.filter(stop => stop.activity === 'drink')).toHaveLength(1)
    for (const [m, member] of herd.members.entries()) {
      const size = member.spec.scale, seat: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0 }
      const there = member.legs.filter(leg => leg.path.ahead)
      expect(there.map(leg => herd.stops[leg.to].activity)).toEqual(['drink'])
      pathSeat(there[0].path, true, seat)
      const { foot } = seat.ahead!
      expect(member.spec.species.legs[foot].fore).toBe(true)
      let pose = newCreaturePose(4), old = newCreaturePose(4), drank = 0, dip = 0
      const plain = newCreaturePose(4)
      for (let i = 0; i < herd.cycle * 30; i++) {
        const label = `member ${m}, ${(i / 30).toFixed(2)} s`
        creaturePose(plan, 0, m, i / 30, world.ground, pose)
        creaturePose(square, 0, m, i / 30, world.ground, plain)
        if ((['x', 'z', 'yaw', 'pitch', 'roll', 'drink'] as const).some(k => pose[k] !== plain[k])) throw Error(`The body went another way, ${label}`)
        dip = Math.max(dip, Math.abs(pose.y - plain.y))
        for (const [f, print] of pose.feet.entries()) {
          const usual = plain.feet[f], prior = old.feet[f]
          const same = print.x === usual.x && print.y === usual.y && print.z === usual.z && print.stance === usual.stance
          if (!same && (f !== foot || pose.graze || pose.look || pose.rest)) throw Error(`Foot ${f} is off its usual print, ${label}`)
          if (!print.stance) continue
          if (print.y !== world.ground(print.x, print.z)) throw Error(`Foot ${f} is planted off the ground, ${label}`)
          if (i && prior.stance && (print.x !== prior.x || print.z !== prior.z)) throw Error(`Planted foot ${f} moved, ${label}`)
        }
        if (pose.drink) {
          drank++
          const off = Math.hypot(pose.feet[foot].x - plain.feet[foot].x - by * size * seat.hx, pose.feet[foot].z - plain.feet[foot].z - by * size * seat.hz)
          if (off > 1e-9) throw Error(`The foreleg is ${off} m from its step, ${label}`)
        }
        const swap = old; old = pose; pose = swap
      }
      expect(drank, 'seconds at the water').toBeGreaterThan(5 * 30)
      expect(dip, 'the trunk stays up over the leg that reaches').toBeLessThan(.03)
    }
  })

  it('comes off a steep bank without the body bobbing up with the hoof', () => {
    // The leading hoof stands far below the shoulder here, so the leg holds the trunk down while it drinks.
    const bank = (x: number) => -.32 * x - .06 * Math.max(0, Math.min(1, (x - .3) / .15)), foot = 0
    const member: CreatureMember = { spec: { species: MULE_DEER, scale, lag: 0, side: 0 }, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: 1 }
    const start: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0, ahead: { foot, by } }, pose = newCreaturePose(4)
    const round = turnOnSpot(member.spec, 0, 0, 1, 0, -1, 0, 0)!
    standPose(member, start, bank, pose)
    settlePose(member, bank, pose)
    const low = pose.y
    let last = low, most = 0
    for (let into = 0; into < round.pre + round.move + round.post; into += 1 / 30) {
      walkPose(member, round, into, start, bank, pose)
      settlePose(member, bank, pose)
      most = Math.max(most, Math.abs(pose.y - last))
      last = pose.y
      const hip = { x: 0, y: 0, z: 0 }, leg = MULE_DEER.legs[foot], at = pose.feet[foot]
      creatureHip(pose, member, foot, hip)
      expect(Math.hypot(hip.x - at.x, hip.y - at.y - leg.ankle * scale, hip.z - at.z)).toBeLessThan(legReach(leg) * scale * (REACH + .001))
    }
    expect(last - low, 'the bank does hold it down').toBeGreaterThan(.03)
    expect(most, 'between two frames').toBeLessThan(.03)
  })
})
