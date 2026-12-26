import { Raycaster, Vector3, type Mesh } from 'three/webgpu'
import type { CavernPlacement } from '../caves/cavernShape'
import { wrapDistance } from '../../../../shared/wrap'
import { LOOK_MIRE } from '../SucculentGroves'
import { centreline, chamberCentreS, floorAt, groundBefore, hasChamber, hasLiftedRockFloor, rockField, toLocal, toWorld } from '../caves/cavernShape'
import { isSubmergedCavern } from '../caves/seaCaveLayout'
import type { HeightSampler } from '../sampler'
import type { Plant, Water } from './grove'
import type { Perch } from './flora'

export interface Circle {
  kind: 'reef' | 'cave'
  x: number; y: number; z: number
  ground: Water
  wall?: Perch & { cave: CavernPlacement; meshId?: number }
}

/** Surface nets smooth away small cavities. Seat both ends on the drawn wall
 * once per level and retain only its id so a distant mesh can be evicted. */
export function fitWall(site: Circle, rock: Mesh) {
  const wall = site.wall
  if (!wall || wall.meshId === rock.id) return
  wall.meshId = rock.id
  rock.updateWorldMatrix(true, false)
  const c = wall.cave, side = Math.sign(c.bend || 1)
  const dx = rock.position.x - c.centreX, dz = rock.position.z - c.centreZ
  const ray = new Raycaster(new Vector3(), new Vector3(-side * c.dirZ, 0, side * c.dirX), 0, 38)
  ray.ray.origin.set(site.x + dx, site.y + 1.75, site.z + dz)
  const hit = ray.intersectObject(rock, false)[0]
  if (!hit?.face) return
  const normal = wall.normal.copy(hit.face.normal)
  if (normal.dot(ray.ray.direction) > 0) normal.negate()
  const centre = hit.point.addScaledVector(normal, .012)
  centre.x -= dx
  centre.z -= dz
  const up = new Vector3(0, 1, 0).projectOnPlane(normal).normalize()
  wall.start.copy(centre).addScaledVector(up, -.18)
  wall.end.copy(centre).addScaledVector(up, .18)
}

export function* circleSteps(sampler: HeightSampler, water: Water, plants: readonly Plant[], drawn?: Water) {
  const { data } = sampler, { size, cell } = data
  const sites: Circle[] = []
  if (Math.round(data.settings.look) !== LOOK_MIRE) return sites
  const normal = new Vector3()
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
    if (start && end && start.distanceTo(end) < .7) {
      site.wall = { start, end, normal: new Vector3(side * c.dirZ, 0, -side * c.dirX), cave: c }
    }
  }
  const ground = drawn ?? ((x: number, z: number) => sampler.heightAt(x, z))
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
      const y = ground(x, z), height = y - water(x, z)
      if (!(height > .38 && height < 1.6) || sampler.normalAt(x, z, normal).y < .97) continue
      if (plants.some(q => !q.floating && wrapDistance(q.x, q.z, x, z, size) < 4)) continue
      let clear = true
      for (let j = 0; j < 12; j++) {
        const px = x + 2.6 * Math.cos(j * Math.PI / 6), pz = z + 2.6 * Math.sin(j * Math.PI / 6)
        if (!(ground(px, pz) > water(px, pz) + .12) || Math.abs(ground(px, pz) - y) > .68) clear = false
      }
      if (!clear) continue
      sites.push({ kind: 'reef', x, y, z, ground })
      reefs++
      break
    }
  }
  return sites
}
