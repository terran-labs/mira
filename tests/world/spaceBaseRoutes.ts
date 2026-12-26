import { Triangle, Vector3 } from 'three/webgpu'
import { expect } from 'vitest'
import type { TerrainData } from '../../src/world/terrain/generate'
import { withinPolyline } from '../../src/world/terrain/raster'
import { PAD_DECK_RADIUS } from '../../src/world/terrain/roadConstants'
import { landingSurfaces, resolveRoads } from '../../src/world/architecture/roadLanding'
import type { RoadPoint } from '../../src/world/architecture/roadRibbon'
import { HeightSampler } from '../../src/world/terrain/sampler'

function inside(rim: readonly RoadPoint[], tip: RoadPoint): boolean {
  return rim.length > 0 && rim.every((a, j) => {
    const b = rim[(j + 1) % rim.length]
    return (b[0] - a[0]) * (tip[2] - a[2]) - (b[2] - a[2]) * (tip[0] - a[0]) >= -1e-5
  })
}

// Check the fitted geometry. A nearby pillar or a road directly below a bridge cannot receive it.
export function checkBaseRoutes(data: TerrainData) {
  const sampler = new HeightSampler(data)
  expect(data.spaceBases?.length).toBeGreaterThan(0)
  for (const base of data.spaceBases!) {
    if (!base.plan?.arrivalDisc || !base.featured) throw Error('Missing fitted arrival')
    const plan = base.plan, pad = base.featured, disc = base.plan.arrivalDisc
    for (const road of data.roads) {
      expect(withinPolyline(road.points, road.closed, pad.x, pad.z, PAD_DECK_RADIUS + road.width / 2), road.kind).toBe(false)
    }
    const c = Math.cos(base.yaw), s = Math.sin(base.yaw)
    for (const p of plan.primitives) {
      if (p.kind !== 'avenue') continue
      const line = p.points.map(([x, , z]) => ({ x, z }))
      expect(withinPolyline(line, false, disc.x, disc.z, PAD_DECK_RADIUS + p.halfWidth), 'pad on avenue').toBe(false)
      for (const spot of pad.spots) {
        const dx = spot.x - base.x, dz = spot.z - base.z
        expect(withinPolyline(line, false, dx * c - dz * s, dz * c + dx * s, p.halfWidth), 'arrival on avenue').toBe(false)
      }
    }
    const roads = resolveRoads(plan.primitives, 1)
    const decks = landingSurfaces(plan.primitives, 1)
    const face = new Triangle(), near = new Vector3()
    for (const [i, { points }] of roads) {
      const p = plan.primitives[i]
      if (p.kind === 'overpass' && p.closed) continue
      for (const end of [0, points.length - 1]) {
        const tip = points[end], [x, y, z] = tip
        if (p.kind === 'ramp') {
          if (end && p.openTip) continue
          const ground = sampler.heightAt(base.x + x * c + z * s, base.z - x * s + z * c)
          if (base.y + y <= ground + 0.35) continue
        }
        if (decks.some(d => Math.abs(d.y - y) < 0.15 && inside(d.outer, tip) && !inside(d.inner, tip))) continue
        const target = new Vector3(...tip)
        const connected = [...roads].some(([j, other]) => j !== i && other.sections.some(section =>
          section.some(([a, b, c]) => {
            face.a.set(...a)
            face.b.set(...b)
            face.c.set(...c)
            return face.closestPointToPoint(target, near).distanceTo(target) < 0.15
          })))
        expect(connected, `${p.kind} ${i} ends in air at ${tip}`).toBe(true)
      }
    }
  }
}
