import type { TerrainData } from '../../terrain/generate'
import type { HeightSampler } from '../../terrain/sampler'
import {
  centreline, chamberPillarLocal, CLEAR_LANE_HALF, CLEAR_LANE_TOP,
  FLOOR_LIFT, floorAt as caveFloor, toWorld,
} from '../../terrain/caves/cavernShape'
import { findYetiHomeCavern } from '../../terrain/caves/yetiHomeCave'
import { planCaveVillagers } from '../../creatures/glacialFauna/caveVillagers'
import { dry } from '../life/site'
import { approachPosts, planInteriorVillage } from './layout'

/** Available to resident planning before the scenery or physics bodies exist.
 * Use inside and floorAt only along the approach and within this hall.
 * `built`: only while planning round a player's pieces, whether one reaches a disc (ways.ts). */
export function yetiHallAccess(data: TerrainData, sampler: Pick<HeightSampler, 'heightAt'>, built?: (x: number, z: number, r: number) => boolean) {
  const c = findYetiHomeCavern(data)
  if (!c?.yetiSanctuary) return
  const home = c.yetiSanctuary
  const village = planInteriorVillage(c)!
  const residents = planCaveVillagers(c)!
  const hearth = { x: village.hearthX, y: residents.hearthY, z: village.hearthZ }
  const depth = (x: number, z: number) => (x - c.x) * c.dirX + (z - c.z) * c.dirZ
  const inside = (x: number, z: number) => depth(x, z) >= -1e-6
  const floorAt = (x: number, z: number) => {
    const s = depth(x, z)
    if (s >= 0) return caveFloor(c, s) + FLOOR_LIFT
    const snow = sampler.heightAt(x, z)
    // The mouth cuts the hillside out to the end of the apron. The
    // heightfield here is the uncut hill, above the walkable rock floor.
    return s < -c.apron ? snow : Math.min(snow, caveFloor(c, s) + FLOOR_LIFT)
  }
  const point = (s: number, t = centreline(c, s)) => {
    const { x, z } = toWorld(c, s, t, { x: 0, z: 0 })
    return { x, y: floorAt(x, z), z }
  }

  // Fixed obstacles only. The planner reserves the three guest seats itself.
  const obstacles = [...village.huts, ...village.posts].map(p => ({ x: p.worldX, z: p.worldZ, radius: p.radius }))
  obstacles.push({ ...hearth, radius: 1.27 })
  obstacles.push({ x: village.second.worldX, z: village.second.worldZ, radius: 1.27 })
  for (const v of residents.villagers) obstacles.push({ x: v.member.x, z: v.member.z, radius: 1.425 * v.scale })
  for (const p of approachPosts(c)) obstacles.push({ ...point(p.s, p.t), radius: .65 })
  const pillar = chamberPillarLocal(c)
  if (pillar) obstacles.push({ ...point(pillar.s, pillar.t), radius: 5.5 })
  for (const { pillar: p } of c.chambers ?? []) {
    if (p) obstacles.push({ ...point(p.s, p.t), radius: p.radius + 2.25 })
  }
  const clear = (x: number, z: number, radius: number) => {
    for (const p of obstacles) {
      if ((p.x - x) ** 2 + (p.z - z) ** 2 < (radius + p.radius) ** 2) return false
    }
    return true
  }

  const { startS, startT } = home.snowApproach ?? { startS: -c.apron, startT: 0 }
  const lane: ReturnType<typeof point>[] = []
  for (let s = startS; s < 0; s++) lane.push(point(s, startT * s / startS))
  const sillIndex = lane.length
  const turn = home.hearthS - 7
  for (let s = 0; s < turn; s++) lane.push(point(s))
  lane.push(point(turn))

  // Farthest first. Each visitor follows the shared aisle, then turns off
  // towards the fire without crossing the seats of earlier arrivals.
  // A bend can bring an end seat too close to a seated villager. In
  // that case continue down the same side of the aisle by one place.
  const seats = []
  for (const offset of [0, 3.15, -3.15, 6.3, -6.3]) {
    const s = home.hearthS + offset
    const path = [lane[lane.length - 1]]
    for (let u = turn + 1; u < s; u++) path.push(point(u))
    const t = centreline(c, s)
    const across = Math.max(3.15, (home.hearthT - t) * home.side - 3.4)
    for (let v = 0; v < across; v++) path.push(point(s, t + v * home.side))
    const seat = point(s, t + across * home.side)
    path.push(seat)
    const dx = hearth.x - seat.x, dz = hearth.z - seat.z, length = Math.hypot(dx, dz)
    if (path.some(p => !clear(p.x, p.z, 1.475))) continue
    seats.push({ ...seat, hx: dx / length, hz: dz / length, path, offset })
    if (seats.length === 3) break
  }
  seats.sort((a, b) => b.offset - a.offset)
  // Only the open approach crosses a player's water or pieces. A river or a house above the hall is on its roof.
  const rivers = data.lava.rivers.filter(r => r.player), pools = data.lava.pools.filter(p => p.player)
  const poured = { size: data.size, lava: { rivers, pools, lake: null } }
  const bank = rivers.length || pools.length || built ? (x: number, z: number, r: number) =>
    inside(x, z) || (dry(poured, x, z, r) && !built?.(x, z, r)) : undefined
  return { bank, lane, sillIndex, sill: lane[sillIndex], halfWidth: CLEAR_LANE_HALF,
    headroom: CLEAR_LANE_TOP - FLOOR_LIFT, hearth, seats, inside, floorAt, clear }
}
