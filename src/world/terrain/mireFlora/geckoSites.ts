import { Vector3 } from 'three/webgpu'
import type { CavernPlacement } from '../caves/cavernShape'
import { LOOK_MIRE } from '../SucculentGroves'
import { groundBefore, rockField, toLocal, toWorld } from '../caves/cavernShape'
import { tidalStoneHeight } from '../caves/tidalClub'
import { forestOccupancy } from '../forest'
import { builtOn, keepPlants, madeGround, roadCame, type WaterIn } from '../madeGround'
import { ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import type { Plant, Water } from './sites'
import type { LobeSite } from './lobeSites'

export const danceFloorRadius = 2.6
/** The whole gathering's reach round the middle of its ring, metres: a fan at the edge, with its tail. */
const GATHERING = 5.6

export interface Circle {
  kind: 'reef' | 'cave'
  x: number; y: number; z: number
  ground: Water
  /** The surveyed sea cave behind this circle, including its tide channel. */
  tidal?: CavernPlacement
  canStand?: (x: number, z: number, radius: number) => boolean
  /** Somebody has dug, poured, paved, planted or built here since the world was made: nobody plays until it is undone. */
  gone?: boolean
}

const RINGS = [0, danceFloorRadius, GATHERING].flatMap(r => Array.from({ length: r ? 12 : 1 }, (_, i) => [r * Math.cos(i * Math.PI / 6), r * Math.sin(i * Math.PI / 6)]))
/**
 * Which gatherings the ground still takes (#542). A band and its audience, its moss, its light and its tune are one thing:
 * they leave together, and none of them is looked for anew elsewhere. The caves and all the planet's own places keep their
 * ground (heldGround.ts), so only a bank can change.
 */
export function settleBands(now: HeightSampler, water: WaterIn, sites: readonly Circle[]): void {
  const made = madeGround(now), reefs = sites.filter(site => site.kind === 'reef')
  keepPlants(now.data, 'gecko bands', reefs, () => GATHERING)
  if (made === now) { for (const site of reefs) site.gone = false; return }
  const trees = forestOccupancy(now.data), treesWere = forestOccupancy(made.data)
  for (const site of reefs) {
    const { x, z } = site
    site.gone = roadCame(now, x, z, ROAD_FLAT_HALF + GATHERING) || builtOn(now.data, x, z, GATHERING)
      || trees.overlaps(x, z, GATHERING) && !treesWere.overlaps(x, z, GATHERING)
      || RINGS.some(([dx, dz]) => {
        const px = x + dx, pz = z + dz, h = now.heightAt(px, pz)
        return h !== made.heightAt(px, pz) || !(h > water(px, pz, now.data) + .12) && h > water(px, pz, made.data) + .12
      })
  }
}

/** Test the short path between the two seats too, in case it crosses a pool boundary. */
export function dryPath(start: Vector3, end: Vector3, water: Water) {
  const p = new Vector3()
  for (let i=0;i<=4;i++) {
    p.lerpVectors(start,end,i/4)
    if (!(p.y > water(p.x,p.z)+.3)) return false
  }
  return true
}

/** Every Mire world has one single vaulted Tidal Cathedral Gecko Rave (#1581, #1680).
 * Legacy bare-beach reef clusters and inland cave fallbacks are never spawned. */
export function* circleSteps(sampler: HeightSampler, water: Water, _plants: readonly Plant[] = [],
  _lobes: readonly LobeSite[] = [], _blooms: readonly { x: number; z: number }[] = [], _drawn?: Water) {
  const { data } = sampler, { size, cell } = data
  const sites: Circle[] = []
  if (Math.round(data.settings.look) !== LOOK_MIRE) return sites
  for (const c of data.caverns ?? []) {
    yield
    const hall = c.tidalHall
    if (!hall) continue
    const {s,t,sea} = hall
    const { x, z } = toWorld(c, s, t, { x: 0, z: 0 })
    const ground = (a: number, b: number) => {
      const lx = -(a - x) * c.dirZ + (b - z) * c.dirX
      const lz = -(a - x) * c.dirX - (b - z) * c.dirZ
      const stone = tidalStoneHeight(lx, lz)
      // Inside the sculpted cavern/causeway footprint, follow the exact sculpted stone surface
      // directly so steep outer hillside cells above the roof never leak into interior floor heights.
      return stone !== null ? sea + stone : sampler.heightAt(a, b)
    }
    const y = ground(x, z)
    if (!(y > water(x, z) + .3)) continue
    const inlet = toWorld(c, c.length, c.bend, { x: 0, z: 0 })
    if (!(sampler.heightAt(inlet.x,inlet.z) < water(inlet.x, inlet.z))) continue
    if (RINGS.some(([dx, dz]) => !(ground(x + dx, z + dz) > water(x + dx, z + dz) + .25))) continue
    const probe = { x:0,z:0 }, sample = {value:0,skin:0}, coord = {s:0,t:0}
    const field = (u: number, v: number, h: number) => {
      const p = toWorld(c, u, v, probe)
      return rockField(c, u, v, h, groundBefore(c, cell, size * .5, p.x, p.z), sample).value
    }
    // Leave enough headroom for a hop, including at the edge of the moss.
    if ([0, 1, 2, 3, 4, 5, 6, 7].some(i => {
      const a = i * Math.PI / 4
      const r = GATHERING
      return field(s + r * Math.cos(a), t + r * Math.sin(a), y + 1.3) > -.25
    })) continue
    const site: Circle = { kind: 'cave', x, y, z, ground }
    site.canStand = (a,b,r) => {
      const local = toLocal(c,a,b,coord)
      const h = ground(a,b)
      return h > water(a,b)+.25 && Math.abs(h-y) < .9 && field(local.s,local.t,h+.72) < -r
    }
    site.tidal = c
    sites.push(site)
    break
  }
  return sites
}
