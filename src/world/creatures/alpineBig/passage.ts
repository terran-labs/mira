import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { legDistance, type CreatureGroup } from '../plan'
import { roundStep, seatOnPath, settlePose, type CreatureGround, type CreaturePose } from '../pose'

export const parked = (v: WorldPerson) => (v.vx ?? 0) ** 2 + (v.vz ?? 0) ** 2 < .5 ** 2

// Each excursion begins and ends with all four standing in the same prints.
// The calves' two laps and the walk to water can each be missed independently.
const lap = 1, water = 2, home = 4
const meadow = (phase: number) => phase <= 3 || (phase >= 28 && phase <= 38) || phase >= 136
const bank = (phase: number) => phase >= 79 && phase <= 87

/** A parked car can outlast a whole trip. Keep the file together on the
 * original ground, including the last calf, without pushing the car away. */
export function meadowPassage(group: CreatureGroup, ground: CreatureGround, size: number) {
  const { members, cycle } = group
  const radii = members.map(({ spec }) => spec.species.radius * spec.scale)
  const centre = members[0]
  const cars: WorldPerson[] = []
  const checked = new Map<number, { x: number; z: number; hull: number; mask: number }>()
  const seat = { x: 0, z: 0, hx: 1, hz: 0 }
  let last = NaN, previous = NaN, shown = 0, pace = 1

  function blocks(v: WorldPerson) {
    const x = centre.x + wrapDelta(centre.x, v.x, size), z = centre.z + wrapDelta(centre.z, v.z, size)
    if ((x-centre.x)**2 + (z-centre.z)**2 > 32**2 || Math.abs(v.y - ground(x, z)) > 4) return 0
    const hull = v.hull ?? v.radius ?? 2
    const last = checked.get(v.id)
    if (last && last.hull === hull && last.x === x && last.z === z) return last.mask
    let blocked = 0
    for (let i = 0; i < members.length; i++) {
      const m = members[i], keep = (radii[i] + hull + .2) ** 2
      if ((x-m.x)**2 + (z-m.z)**2 < keep) blocked |= home
      for (const leg of m.legs) {
        const bit = leg.start < 28 ? lap : water
        if (blocked & bit || leg.still) continue
        // Samples are at most 8 cm apart. Include both ends of a walk.
        const p = leg.path
        for (let k = 0; k < p.n; k++) {
          if ((x-p.x[k])**2 + (z-p.z[k])**2 < keep) { blocked |= bit; break }
        }
      }
    }
    checked.set(v.id, { x, z, hull, mask: blocked })
    return blocked
  }

  // If somebody brakes across a walk already in progress, look ahead along
  // the actual bend, not along the tangent of a running calf.
  function room(phase: number) {
    for (let ahead = 0; ahead <= 1; ahead += .125) {
      for (let i = 0; i < members.length; i++) {
        const step = roundStep(group, i, phase + ahead, seat)
        if (!step) continue
        const { leg, into } = step
        seatOnPath(leg.path, legDistance(leg, into - leg.pre), seat)
        for (const v of cars) {
          const gap = radii[i] + (v.hull ?? v.radius ?? 2) + .2
          if (wrapDelta(seat.x, v.x, size)**2 + wrapDelta(seat.z, v.z, size)**2 < gap ** 2) return ahead
        }
      }
    }
    return 1
  }

  function advance(t: number, phase: number, vehicles: readonly WorldPerson[]) {
    let blocked = 0
    cars.length = 0
    if (checked.size > vehicles.length + 8) checked.clear()
    for (const v of vehicles) {
      if (!parked(v)) continue
      const mask = blocks(v)
      if (mask) { blocked |= mask; cars.push(v) }
    }
    const dt = t - last
    last = t
    const cold = !(dt >= 0 && dt <= 1)
    const onTime = shown === previous
    previous = phase
    if (cold) {
      pace = 1
      if (blocked & home) return shown = 83
      shown = 0
    }
    if (!blocked && (cold || onTime)) return shown = phase

    // Rejoin only on matching feet. Clearing a track midway through a
    // skipped outing must not teleport the family to the other end of it.
    if (meadow(shown) && !(blocked & home)) {
      if ((blocked & lap || (!onTime && shown === 3)) && phase > 3 && phase < 28) return shown = 3
      if ((blocked & water || (!onTime && shown === 37)) && phase > 38 && phase < 136) return shown = 37
    }
    if (bank(shown) && ((blocked & (home | water)) || (!onTime && shown === 83 && !bank(phase)))) return shown = 83
    const distance = (phase - shown + cycle) % cycle
    if (cold || (meadow(shown) && meadow(phase)) || (bank(shown) && bank(phase)) ||
        (!cars.length && distance <= dt * 1.01 && pace === 1)) {
      pace = 1
      return shown = phase
    }
    // With an unchanged park the witness who joins later gets the same
    // skipped excursion. Only a car arriving after departure can stop a step.
    if (onTime && !(blocked & (phase < 28 ? lap : water))) return shown = phase
    const clear = cars.length ? room(shown) : 1
    pace = Math.min(1, pace + dt * 2, Math.max(0, (clear - .125) * 1.5))
    return shown = (shown + Math.min(distance, dt * pace, Math.max(0, clear - .125))) % cycle
  }

  function settle(i: number, p: CreaturePose) {
    if (pace === 1 || !p.moving) return
    p.speed *= pace
    p.sway.bob *= pace
    p.sway.rock *= pace
    for (const foot of p.feet) if (!foot.stance) {
      foot.y += (ground(foot.x, foot.z) - foot.y) * (1 - pace)
      foot.lift *= pace
      if (!pace) foot.stance = 1
    }
    settlePose(members[i], ground, p)
  }
  // A link can choose a new hour without advancing the room clock. Never
  // answer that query with the herd's position in the previous light.
  return { advance, settle, at: (t: number, phase: number) => last === t && phase === previous ? shown : phase }
}
