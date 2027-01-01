/** Cave households share the outdoor family's coats, gestures and shield.
 * They never enter its networked walking round. */
import type { CreatureMember } from '../plan'
import type { CreatureGround, CreaturePose } from '../pose'
import { FLOOR_LIFT, type CavernPlacement, floorAt, toLocal, toWorld } from '../../terrain/caves/cavernShape'
import { planInteriorVillage } from '../../yetiCamp/cave/layout'
import { YETI, YETI_ADOLESCENT, YETI_YOUNG, type YetiAge } from './yetiSpecies'

export interface CaveVillagerSpec {
  readonly age: YetiAge
  readonly name: string
  readonly salt: number
  readonly scale: number
  readonly member: CreatureMember
  readonly mode: 'seated' | 'standing'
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

export function planCaveVillagers(cavern: CavernPlacement | undefined): CaveVillagerPlan | null {
  if (!cavern?.yetiSanctuary) return null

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

  // A half circle on the rugs keeps the lane side of the fire clear.
  const seatRadius = 3.55 // Leave room for the seated adults’ sleeves when they turn.
  const plan = planInteriorVillage(cavern)!
  const places: [YetiAge, string, number, number, number, number, number, boolean][] = []
  const seats = [
    ['adult', 'weaver', .98, -1.51],
    ['young', 'child', .45, -.92],
    ['elder', 'elder', .94, -.35],
    ['adolescent', 'lantern keeper', .73, .34],
    ['adult', 'hearth keeper', 1, .98],
    ['young', 'younger child', .42, 1.57],
  ] as const
  for (const [age, role, scale, angle] of seats) {
    places.push([age, role, scale, hearthS + seatRadius * Math.sin(angle),
      hearthT + side * seatRadius * Math.cos(angle), hearthX, hearthZ, true])
  }
  const other = plan.second
  for (const [age, role, scale, angle] of [
    ['elder', 'storyteller', .96, -1.19], ['young', 'listener', .47, -.44],
    ['adult', 'potter', 1, .26], ['adolescent', 'apprentice', .76, 1.14],
  ] as const) {
    places.push([age, role, scale, hearthS + seatRadius * Math.sin(angle),
      hearthT - other.lx - side * seatRadius * Math.cos(angle), other.worldX, other.worldZ, true])
  }

  // Stand beside the jamb, leaving the full width of the path open.
  const lodge = plan.huts.find(h => h.index === 0)
  if (lodge) {
    const x = 2.28, z = 3.82
    const s = lodge.s + z * Math.cos(lodge.yaw) - x * Math.sin(lodge.yaw)
    const t = lodge.t - z * Math.sin(lodge.yaw) - x * Math.cos(lodge.yaw)
    places.push(['adult', 'host', 1.02, s, t, hearthX, hearthZ, false])
  }
  for (const [index, [age, role, scale, s, t, fx, fz, seated]] of places.entries()) {
    const p = worldAt(s, t)
    const dx = fx - p.x, dz = fz - p.z, d = Math.hypot(dx, dz)
    const hx = dx / d, hz = dz / d
    const species = age === 'young' ? YETI_YOUNG : age === 'adolescent' ? YETI_ADOLESCENT : YETI
    const salt = 0x127201 + index
    const member = makeMember(species, scale, salt, p.x, p.z)
    villagers.push({
      age, name: 'Cavern Yeti ' + role, salt, scale, member, mode: seated ? 'seated' : 'standing', ground,
      poseAt(t, out) {
        out.x = p.x; out.z = p.z; out.y = ground(p.x, p.z)
        out.hx = hx; out.hz = hz; out.yaw = Math.atan2(-hz, hx)
        out.pitch = out.roll = out.speed = out.stride = out.sway.bob = out.sway.rock = 0
        out.moving = false; out.sway.led = undefined
        out.since = out.until = 30; out.rest = seated ? 1 : 0; out.look = out.graze = out.drink = 0
        for (const [i, leg] of species.legs.entries()) {
          const foot = out.feet[i]
          foot.x = p.x + (leg.footX * hx - leg.footZ * hz) * scale
          foot.z = p.z + (leg.footX * hz + leg.footZ * hx) * scale
          foot.y = ground(foot.x, foot.z)
          foot.hx = hx; foot.hz = hz; foot.stance = 1; foot.swing = foot.lift = 0
        }
        const play = age === 'young' ? .45 + .4 * Math.sin(t * .42 + index) : 0
        return { sit: seated ? 1 : 0, play, lookAtFire: seated }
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
