import { Ray, Triangle, Vector3, type Mesh } from 'three/webgpu'
import type { CavernPlacement } from '../caves/cavernShape'
import { wrapDistance } from '../../../../shared/wrap'
import { LOOK_MIRE } from '../SucculentGroves'
import { centreline, chamberCentreS, floorAt, groundBefore, hasChamber, hasLiftedRockFloor, rockField, toLocal, toWorld } from '../caves/cavernShape'
import { isSubmergedCavern } from '../caves/seaCaveLayout'
import { carried, type WaterIn } from '../madeGround'
import { ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import { stem, type Plant, type Water } from './sites'
import type { LobeSite } from './lobeSites'
import type { Perch } from './flora'

export const danceFloorRadius = 2.6

export interface Circle {
  kind: 'reef' | 'cave'
  x: number; y: number; z: number
  ground: Water
  wall?: Perch & { cave: CavernPlacement; meshId?: number; fitMs?: number }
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
  for (const c of data.caverns ?? []) {
    yield
    if (isSubmergedCavern(c) || hasLiftedRockFloor(c)) continue
    const s = c.through && !hasChamber(c) ? c.length / 2 : chamberCentreS(c)
    const middle = centreline(c, s)
    const side = Math.sign(c.bend || 1)
    const t = middle + side * Math.max(0, Math.min(6, c.chamberWide - 5))
    const { x, z } = toWorld(c, s, t, { x: 0, z: 0 })
    const ground = (a: number, b: number) => c.realHole
      ? floorAt(c, toLocal(c, a, b, { s: 0, t: 0 }).s) + .06 : sampler.heightAt(a, b)
    const y = ground(x, z)
    if (!(y > water(x, z) + .3)) continue
    const field = (u: number, v: number, h: number) => {
      const p = toWorld(c, u, v, { x: 0, z: 0 })
      return rockField(c, u, v, h, groundBefore(c, cell, size * .5, p.x, p.z), { value: 0, skin: 0 }).value
    }
    // Leave enough headroom for a hop, including at the edge of the moss.
    if ([0, 1, 2, 3, 4, 5, 6, 7].some(i => {
      const a = i * Math.PI / 4
      return field(s + 2.8 * Math.cos(a), t + 2.8 * Math.sin(a), y + 1.3) > -.25
    })) continue
    const site: Circle = { kind: 'cave', x, y, z, ground }
    sites.push(site)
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
  return yield* reefSteps(sampler,water,plants,lobes,blooms,drawn,sites,6)
}

const normal = new Vector3()
function floorFits(sampler: HeightSampler, water: Water, x: number, z: number, y: number) {
  const height = y - water(x,z)
  if (!(height > .38 && height < 1.6) || sampler.normalAt(x,z,normal).y < .97) return false
  for (let j = 0; j < 12; j++) {
    const px = x + danceFloorRadius * Math.cos(j * Math.PI / 6), pz = z + danceFloorRadius * Math.sin(j * Math.PI / 6)
    const h = sampler.heightAt(px,pz)
    if (!(h > water(px,pz) + .12) || Math.abs(h - y) > .68) return false
  }
  return true
}

/** The moss and its players can ride a gentle change of height together. */
export function reefStands(sampler: HeightSampler, level: WaterIn, x: number, z: number) {
  const lift = carried(sampler,level,x,z,{radius:danceFloorRadius,up:.97,dry:.38,road:ROAD_FLAT_HALF+danceFloorRadius})
  return lift !== null && floorFits(sampler,(u,v) => level(u,v,sampler.data),x,z,sampler.heightAt(x,z))
}

/** The same search replaces lost stages, keeping clear of the bands still playing. */
export function* reefSteps(sampler: HeightSampler, water: Water, plants: readonly Plant[],
  lobes: readonly LobeSite[], blooms: readonly { x:number; z:number }[], drawn: Water | undefined, sites: Circle[], count: number) {
  const {data} = sampler, {size} = data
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
    if (reefs >= count) break
    if (!p.floating) continue
    yield
    if (sites.some(q => wrapDistance(q.x, q.z, p.x, p.z, size) < 105)) continue
    for (let i = 0; i < 72; i++) {
      const a = i * 2.39996, r = 5 + i * .16
      const x = p.x + r * Math.cos(a), z = p.z + r * Math.sin(a)
      const y = sampler.heightAt(x,z)
      if (!floorFits(sampler,water,x,z,y) || occupied.overlaps(x,z,danceFloorRadius)) continue
      sites.push({ kind: 'reef', x, y, z, ground })
      reefs++
      break
    }
  }
  return sites
}
