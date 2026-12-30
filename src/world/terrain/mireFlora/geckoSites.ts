import { Ray, Triangle, Vector3, type Mesh } from 'three/webgpu'
import type { CavernPlacement } from '../caves/cavernShape'
import { wrapDistance } from '../../../../shared/wrap'
import { LOOK_MIRE } from '../SucculentGroves'
import { centreline, chamberCentreS, floorAt, groundBefore, hasChamber, hasLiftedRockFloor, rockField, toLocal, toWorld } from '../caves/cavernShape'
import { isSubmergedCavern } from '../caves/seaCaveLayout'
import { forestOccupancy } from '../forest'
import { builtOn, keepPlants, madeGround, roadCame, type WaterIn } from '../madeGround'
import { ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import { stem, type Plant, type Water } from './sites'
import type { LobeSite } from './lobeSites'
import type { Perch } from './flora'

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
  wall?: Perch & { cave: CavernPlacement; meshId?: number; fitMs?: number }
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

/** Surface nets smooth away small cavities. Seat both ends on the drawn wall
 * once per level and retain only its id so a distant mesh can be evicted. */
export function fitWall(site: Circle, rock: Mesh, water?: Water) {
  const wall = site.wall
  if (!wall || wall.meshId === rock.id) return
  wall.meshId = rock.id
  const before = performance.now()
  const c = wall.cave, side = Math.sign(c.bend || 1)
  // The rock is translated by whole worlds. Its vertices stay relative to the
  // cavern centre, so this horizontal ray is identical in every wrapped copy.
  const ray = new Ray(new Vector3(site.x-c.centreX,site.y+1.75,site.z-c.centreZ),
    new Vector3(-side*c.dirZ,0,side*c.dirX))
  const { index, attributes: { position } } = rock.geometry
  const count = index?.count ?? position.count, y = ray.origin.y
  const a = new Vector3(), b = new Vector3(), d = new Vector3(), hit = new Vector3()
  const centre = new Vector3(), normal = new Vector3()
  let distance = 38*38
  for (let i=0;i<count;i+=3) {
    const u = index ? index.array[i] : i, v = index ? index.array[i+1] : i+1, w = index ? index.array[i+2] : i+2
    const low = position.getY(u), mid = position.getY(v), high = position.getY(w)
    if (Math.min(low,mid,high)>y || Math.max(low,mid,high)<y) continue
    a.fromBufferAttribute(position,u)
    b.fromBufferAttribute(position,v)
    d.fromBufferAttribute(position,w)
    if (!ray.intersectTriangle(a,b,d,false,hit)) continue
    const r = hit.distanceToSquared(ray.origin)
    if (r >= distance) continue
    distance = r
    centre.copy(hit)
    Triangle.getNormal(a,b,d,normal)
  }
  wall.fitMs = performance.now()-before
  if (distance === 38*38) return
  if (normal.dot(ray.direction) > 0) normal.negate()
  centre.addScaledVector(normal,.012)
  centre.x += c.centreX
  centre.z += c.centreZ
  const up = new Vector3(0, 1, 0).projectOnPlane(normal).normalize()
  const start = a.copy(centre).addScaledVector(up, -.18)
  const end = b.copy(centre).addScaledVector(up, .18)
  if (water && !dryPath(start,end,water)) return
  wall.normal.copy(normal)
  wall.start.copy(start)
  wall.end.copy(end)
}

export function* circleSteps(sampler: HeightSampler, water: Water, plants: readonly Plant[],
  lobes: readonly LobeSite[], blooms: readonly { x: number; z: number }[], drawn?: Water) {
  const { data } = sampler, { size, cell } = data
  const sites: Circle[] = []
  if (Math.round(data.settings.look) !== LOOK_MIRE) return sites
  const normal = new Vector3()
  let tidal: Circle | undefined
  for (const c of data.caverns ?? []) {
    yield
    if (isSubmergedCavern(c) || hasLiftedRockFloor(c)) continue
    const hall = c.tidalHall
    const s = hall?.s ?? (c.through && !hasChamber(c) ? c.length / 2 : chamberCentreS(c))
    const middle = centreline(c, s)
    const side = Math.sign(c.bend || 1)
    const t = hall?.t ?? (middle + side * Math.max(0, Math.min(6, c.chamberWide - 5)))
    const { x, z } = toWorld(c, s, t, { x: 0, z: 0 })
    const ground = (a: number, b: number) => c.realHole
      ? floorAt(c, toLocal(c, a, b, { s: 0, t: 0 }).s) + .06 : sampler.heightAt(a, b)
    const y = ground(x, z)
    if (!(y > water(x, z) + .3)) continue
    if (hall) {
      const inlet = toWorld(c, c.length, c.bend, { x: 0, z: 0 })
      if (tidal || !(ground(inlet.x, inlet.z) < water(inlet.x, inlet.z))) continue
      if (RINGS.some(([dx, dz]) => !(ground(x + dx, z + dz) > water(x + dx, z + dz) + .25))) continue
    }
    const field = (u: number, v: number, h: number) => {
      const p = toWorld(c, u, v, { x: 0, z: 0 })
      return rockField(c, u, v, h, groundBefore(c, cell, size * .5, p.x, p.z), { value: 0, skin: 0 }).value
    }
    // Leave enough headroom for a hop, including at the edge of the moss.
    if ([0, 1, 2, 3, 4, 5, 6, 7].some(i => {
      const a = i * Math.PI / 4
      const r = hall ? GATHERING : 2.8
      return field(s + r * Math.cos(a), t + r * Math.sin(a), y + 1.3) > -.25
    })) continue
    const site: Circle = { kind: 'cave', x, y, z, ground }
    site.canStand = (a,b,r) => {
      const local = toLocal(c,a,b,{s:0,t:0})
      const h = ground(a,b)
      return h > water(a,b)+.25 && Math.abs(h-y) < .9 && field(local.s,local.t,h+.72) < -r
    }
    // Keep the original reef search and the order of existing bands intact.
    if (hall) {
      site.tidal = c
      tidal = site
    } else sites.push(site)
    // Intersect the same solid field as the chamber mesher, on two adjacent
    // rays. The lizard travels between their contacts, belly toward the rock.
    const wall = (h: number) => {
      for (let r = 2; r < 38; r += .2) {
        if (field(s, t + side * r, h) < 0) continue
        const at = toWorld(c, s, t + side * (r - .12), { x: 0, z: 0 })
        return new Vector3(at.x, h, at.z)
      }
    }
    const start = wall(y + 1.5), end = wall(y + 1.94)
    if (start && end && start.distanceTo(end) < .7 && dryPath(start,end,water)) {
      site.wall = { start, end, normal: new Vector3(side * c.dirZ, 0, -side * c.dirX), cave: c }
    }
  }
  // Only contact with the visible surface may depend on the camera. Search,
  // order and score all use the same full-resolution terrain for every player.
  const ground = drawn ?? ((x: number, z: number) => sampler.heightAt(x, z))
  const occupied = structuralOccupancy(data)
  function reserve({x,z}: {x:number; z:number}, radius: number) {
    occupied.register({x,z,radius,category:'Mire plants',clearance:0})
  }
  for (const p of plants) reserve(p,stem(p.kind,p.scale))
  for (const p of lobes) reserve(p,p.radius)
  for (const p of blooms) reserve(p,1.4)
  let reefs = 0
  // Follow a lily pool up onto its bank, checking the entire dance floor.
  for (const p of plants) {
    if (reefs >= 6) break
    if (!p.floating) continue
    yield
    if (sites.some(q => wrapDistance(q.x, q.z, p.x, p.z, size) < 105)) continue
    for (let i = 0; i < 72; i++) {
      const a = i * 2.39996, r = 5 + i * .16
      const x = p.x + r * Math.cos(a), z = p.z + r * Math.sin(a)
      const y = sampler.heightAt(x, z), height = y - water(x, z)
      if (!(height > .38 && height < 1.6) || sampler.normalAt(x, z, normal).y < .97) continue
      if (occupied.overlaps(x,z,danceFloorRadius)) continue
      let clear = true
      for (let j = 0; j < 12; j++) {
        const px = x + danceFloorRadius * Math.cos(j * Math.PI / 6), pz = z + danceFloorRadius * Math.sin(j * Math.PI / 6)
        const h = sampler.heightAt(px,pz)
        if (!(h > water(px, pz) + .12) || Math.abs(h - y) > .68) { clear = false; break }
      }
      if (!clear) continue
      sites.push({ kind: 'reef', x, y, z, ground, canStand(a,b,r) {
        const h = sampler.heightAt(a,b)
        return h > water(a,b)+.22 && Math.abs(h-y)<1 && sampler.normalAt(a,b,normal).y>.94 && !occupied.overlaps(a,b,r)
      } })
      reefs++
      break
    }
  }
  if (tidal) sites.push(tidal)
  return sites
}
