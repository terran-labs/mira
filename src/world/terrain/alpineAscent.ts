import { graniteBench } from './alpineGranite'
import { alpineTurnout } from './alpineTurnout'
import { ALPINE_VALLEY_START, alpineAscentActive, alpineValleyApproach } from './alpineValley'
import type { TerrainData, TerrainPass } from './generate'
import { terrainSnowHeight } from './alpineIce'
import { lavaSurfaceAt, type LavaPool } from './lava'
import { smoothstep } from './noise'
import { ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import type { Road, RoadPoint } from './roads'
import { HeightSampler } from './sampler'

export interface AlpineAscentRegion {
  crest: RoadPoint & { turnRadius: number }
  lookout: RoadPoint & { heading: number }
  lake: LavaPool | null
  road: Road
  route: RoadPoint[]
  stations: number[]
  length: number
  branches: AlpineRidgeBranch[]
}

export interface AlpineRidgeBranch {
  id: 'shoulder' | 'spine'
  junctionStation: number
  points: RoadPoint[]
  turnaround: RoadPoint & { turnRadius: number }
  length: number
}

type Point = Pick<RoadPoint, 'x' | 'z'>
const crestRadius = 17
const shoreClearance = ROAD_FLAT_HALF + ROAD_SHOULDER + 4
const valleyStart = ALPINE_VALLEY_START
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)

function lookoutPoint(crest: AlpineAscentRegion['crest'], destination: Point) {
  const length = Math.max(.001, distance(crest, destination))
  const dx = (destination.x - crest.x) / length, dz = (destination.z - crest.z) / length
  const reach = crest.turnRadius - 3
  return { x: crest.x + dx * reach, y: crest.y - .60, z: crest.z + dz * reach, heading: Math.atan2(-dx, -dz) }
}

/** Visibility against the physical terrain at body, driver and chase-camera heights.
 * The five endpoints sit within the lake so a single glint cannot pass the reveal check. */
export function alpineLakeSightlines(data: TerrainData, origin: RoadPoint, lake: LavaPool, heading: number) {
  const sampler = new HeightSampler(data)
  const positions = [
    { camera: 'bumper' as const, x: origin.x, y: origin.y + 1.05, z: origin.z },
    { camera: 'driver' as const, x: origin.x, y: origin.y + 1.75, z: origin.z },
    { camera: 'chase' as const, x: origin.x + Math.sin(heading) * 7, y: origin.y + 3.4, z: origin.z + Math.cos(heading) * 7 },
  ]
  const inset = lake.radius * .40
  const targets = [[0, 0], [inset, 0], [-inset, 0], [0, inset], [0, -inset]]
  return positions.map(from => {
    let visible = 0
    for (const [ox, oz] of targets) {
      const x = lake.x + ox, z = lake.z + oz
      const count = Math.max(2, Math.ceil(Math.hypot(x - from.x, z - from.z) / (data.cell * .5)))
      let unobstructed = true
      for (let i = 1; i < count; i++) {
        const t = i / count
        if (sampler.heightAt(from.x + (x - from.x) * t, from.z + (z - from.z) * t) >= from.y + (lake.surface - from.y) * t) {
          unobstructed = false
          break
        }
      }
      if (unobstructed) visible++
    }
    return { camera: from.camera, visible, total: targets.length }
  })
}

function nearest(points: readonly RoadPoint[], point: Point): number {
  let best = 0
  for (let i = 1; i < points.length; i++) {
    if (distance(points[i], point) < distance(points[best], point)) best = i
  }
  return best
}

function roadDistance(data: TerrainData, x: number, z: number): number {
  const col = Math.round((x + data.size / 2) / data.cell)
  const row = Math.round((z + data.size / 2) / data.cell)
  return data.roadDist[row * data.resolution + col] ?? Infinity
}

/** Visit only the local raster footprint. All edits remain on the game's existing collider grid. */
function editDisc(data: TerrainData, centre: Point, radius: number, edit: (x: number, z: number, i: number, r: number) => void) {
  const { size, resolution, cell } = data
  const firstX = Math.max(0, Math.ceil((centre.x - radius + size / 2) / cell))
  const lastX = Math.min(resolution - 1, Math.floor((centre.x + radius + size / 2) / cell))
  const firstZ = Math.max(0, Math.ceil((centre.z - radius + size / 2) / cell))
  const lastZ = Math.min(resolution - 1, Math.floor((centre.z + radius + size / 2) / cell))
  for (let row = firstZ; row <= lastZ; row++) for (let col = firstX; col <= lastX; col++) {
    const x = col * cell - size / 2, z = row * cell - size / 2
    const r = Math.hypot(x - centre.x, z - centre.z)
    if (r <= radius) edit(x, z, row * resolution + col, r)
  }
}

function protectedSite(data: TerrainData, x: number, z: number, clearance: number) {
  const near = (p: Point, radius: number) => Math.hypot(x - p.x, z - p.z) < radius + clearance
  return near(alpineTurnout, 68)
    || data.layout.spawns.some(p => near(p, 22))
    || (data.monument != null && near(data.monument, data.monument.radius + 10))
    || data.caves?.some(c => near({ x: c.poolX, z: c.poolZ }, c.chamberRadius + c.depthBack + 10))
    || data.caverns?.some(c => near({ x: c.centreX, z: c.centreZ }, c.clearRadius + 5))
}

function wet(data: TerrainData, x: number, z: number): boolean {
  return Number.isFinite(lavaSurfaceAt(data.lava, x, z, -Infinity))
}

function faceLake(data: TerrainData, point: Point): boolean {
  const lake = data.lava.lake
  return lake != null && distance(point, lake) < lake.radius + 20
}

function rimLegs(rim: Road, join: number): RoadPoint[][] {
  if (!rim.closed) return [rim.points.slice(join), rim.points.slice(0, join + 1).reverse()]
  return [1, -1].map(direction => Array.from({ length: Math.ceil(rim.points.length * .60) },
    (_, i) => rim.points[(join + direction * i + rim.points.length) % rim.points.length]))
}

function planCrest(data: TerrainData, sampler: HeightSampler, approach: RoadPoint[], lake: LavaPool | null) {
  const rim = data.roads.find(road => road.kind === 'rim')
  if (!rim || rim.points.length < 2) return null
  const arrive = approach[approach.length - 1]
  const join = nearest(rim.points, arrive)
  if (distance(rim.points[join], arrive) > rim.width) return null
  let best: { rim: RoadPoint[]; road: Road; crest: AlpineAscentRegion['crest']; addedRoad: boolean; score: number } | undefined
  const snow = terrainSnowHeight(data)
  for (const leg of rimLegs(rim, join)) {
    // On an open rim start at its end. Nearby earlier departures are alternatives if
    // continuing the rim would cross the summit tarn or put the crest over a deep chute.
    for (const back of [1, 5, 10, 16]) {
      const index = leg.length - back
      if (index < 2) continue
      const anchor = leg[index], from = leg[Math.max(0, index - 3)]
      const span = distance(anchor, from)
      if (span < 1) continue
      const dx = (anchor.x - from.x) / span, dz = (anchor.z - from.z) / span
      const y0 = sampler.heightAt(anchor.x, anchor.z)
      for (const run of [78, 96, 108]) for (const bend of [-1.12, -.78, -.43, .43, .78, 1.12]) {
        const climbingRun = run - 14
        const rise = Math.min(climbingRun * .107, Math.max(6, snow + 4 - y0))
        const points: RoadPoint[] = []
        let score = back * .2
        let clear = true
        const radius = run / bend
        for (let i = 0; i <= run; i += 3) {
          const angle = i / radius
          const along = radius * Math.sin(angle), across = radius * (1 - Math.cos(angle))
          const x = anchor.x + along * dx - across * dz
          const z = anchor.z + along * dz + across * dx
          const y = y0 + rise * smoothstep(0, climbingRun, i)
          const point = { x, y, z }
          const clearance = i >= climbingRun ? crestRadius + data.cell : ROAD_FLAT_HALF
          if (Math.abs(x) + clearance + 16 > data.size / 2 || Math.abs(z) + clearance + 16 > data.size / 2
              || protectedSite(data, x, z, clearance) || faceLake(data, point) || wet(data, x, z)) {
            clear = false
            break
          }
          // Allow blending beside the departure. Beyond it keep clear of all stock roads.
          const oldRoad = roadDistance(data, x, z)
          if (i >= 36 && oldRoad < clearance + ROAD_FLAT_HALF + data.cell) {
            clear = false
            break
          }
          const lift = y - sampler.heightAt(x, z)
          // Prefer existing shelves with room to gain elevation. Penalize cliff cuts
          // more than a modest outer-bank fill, and reject deep chutes entirely.
          if (i > 9 && (lift < -9 || lift > 54)) {
            clear = false
            break
          }
          score += Math.abs(lift) * (lift < 0 ? 2.4 : 1)
          points.push(point)
        }
        if (!clear) continue
        const endpoint = points[points.length - 1]
        const crest = { ...endpoint, turnRadius: crestRadius }
        if (lake) {
          const lookout = lookoutPoint(crest, lake)
          for (const view of alpineLakeSightlines(data, lookout, lake, lookout.heading)) score -= view.visible * 20
          const sheltered = points[Math.max(0, points.length - 12)]
          for (const view of alpineLakeSightlines(data, sheltered, lake, lookout.heading)) score += view.visible * 4
        }
        if (!best || score < best.score) {
          best = { rim: leg.slice(0, index + 1), road: { kind: 'rim', surface: 'granite', closed: false,
            width: ROAD_WIDTH, points, fords: [] }, crest, score, addedRoad: true }
        }
      }
    }
  }
  if (best) return best
  // Some equivalent generators (for example the classic massif setting) have a
  // narrower rim. Use its snowy road end if there is room for the same turnaround.
  for (const leg of rimLegs(rim, join)) {
    if (leg.length < 3) continue
    const end = leg[leg.length - 1]
    const crest = { ...end, y: sampler.heightAt(end.x, end.z), turnRadius: crestRadius }
    if (crest.y <= snow || protectedSite(data, crest.x, crest.z, crestRadius)
        || faceLake(data, crest) || wet(data, crest.x, crest.z)) continue
    return { rim: leg, road: { ...rim, closed: false, points: leg.slice(-2) }, crest, addedRoad: false, score: Infinity }
  }
  return null
}

function roadSample(points: readonly RoadPoint[], x: number, z: number) {
  let nearestDistance = Infinity, height = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    const dx = b.x - a.x, dz = b.z - a.z
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)))
    const d = Math.hypot(x - a.x - dx * t, z - a.z - dz * t)
    if (d >= nearestDistance) continue
    nearestDistance = d
    height = a.y + (b.y - a.y) * t
  }
  return { distance: nearestDistance, height }
}

function cutCrest(
  data: TerrainData,
  road: Road,
  crest: AlpineAscentRegion['crest'],
  lookout: AlpineAscentRegion['lookout'] | null,
  form: 'crest' | AlpineRidgeBranch['id'] = 'crest',
  preserve?: (point: Point) => boolean,
): void {
  const first = road.points[0]
  const centre = { x: (first.x + crest.x) / 2, z: (first.z + crest.z) / 2 }
  const bankReach = form === 'spine' ? 34 : 49
  const bankGrade = form === 'shoulder' ? .60 : form === 'spine' ? 1.06 : .81
  const bounds = Math.max(...road.points.map(p => distance(p, centre))) + bankReach + crest.turnRadius
  editDisc(data, centre, bounds, (x, z, i) => {
    const p = { x, z }
    const ramp = roadSample(road.points, x, z)
    const end = distance(crest, p)
    const turning = end - (crest.turnRadius - ROAD_FLAT_HALF)
    const flat = Math.min(ramp.distance, Math.max(0, turning))
    if (flat >= bankReach || data.roadDist[i] <= ROAD_FLAT_HALF || preserve?.(p)
        || protectedSite(data, x, z, 6) || wet(data, x, z)) return
    const lakeward = lookout ? -(x - crest.x) * Math.sin(lookout.heading) - (z - crest.z) * Math.cos(lookout.heading) : 0
    const roll = .60 * smoothstep(4, crest.turnRadius - 3, lakeward)
    const y = turning < ramp.distance ? crest.y - roll : ramp.height
    const shoulder = Math.max(0, flat - ROAD_FLAT_HALF)
    const blend = smoothstep(bankReach, ROAD_FLAT_HALF + ROAD_SHOULDER, flat)
    const bench = graniteBench(0.59 + shoulder / bankReach * .16, 0, 1, x, y, z, data.size) * 45
    const cliff = y - shoulder * bankGrade + (bench - 28) * smoothstep(0, 16, shoulder)
    // A raised granite shoulder supports the outside of the new road. Beyond its
    // graded verge, retain higher existing rock and taper the fill into the slope.
    const target = flat <= ROAD_FLAT_HALF ? y : flat <= ROAD_FLAT_HALF + ROAD_SHOULDER
      ? data.heights[i] + (cliff - data.heights[i]) * smoothstep(ROAD_FLAT_HALF + ROAD_SHOULDER, ROAD_FLAT_HALF, flat)
      : data.heights[i]
    const bank = Math.max(0, cliff - data.heights[i]) * blend * smoothstep(ROAD_FLAT_HALF, ROAD_FLAT_HALF + ROAD_SHOULDER, flat)
    data.heights[i] = target + bank
    data.roadDist[i] = Math.min(data.roadDist[i], flat)
  })
}

function addRidges(data: TerrainData, sampler: HeightSampler, region: AlpineAscentRegion): void {
  const junction = region.route[region.route.length - 1]
  const towardLake = Math.atan2(-Math.sin(region.lookout.heading), -Math.cos(region.lookout.heading))
  const lookX = Math.sin(towardLake), lookZ = Math.cos(towardLake)
  const protectsReveal = (p: Point) => {
    const dx = p.x - region.crest.x, dz = p.z - region.crest.z
    const distanceFromCrest = Math.hypot(dx, dz)
    return distanceFromCrest > region.crest.turnRadius - 3
      && dx * lookX + dz * lookZ > distanceFromCrest * .80
  }

  for (const id of ['shoulder', 'spine'] as const) {
    const side = id === 'shoulder' ? -1 : 1
    const turnRadius = id === 'shoulder' ? 16 : 13
    let best: { road: Road; end: AlpineRidgeBranch['turnaround']; score: number } | undefined
    for (const angle of [1.38, 1.73, 2.02, 2.31, 2.60]) for (const run of [84, 108, 132]) {
      const heading = towardLake + side * angle
      const dx = Math.sin(heading), dz = Math.cos(heading)
      const points: RoadPoint[] = []
      let clear = true, score = 0
      for (let i = 0; i <= run; i += 3) {
        const u = i / run
        const bend = id === 'shoulder'
          ? side * 13 * smoothstep(.15, 1, u)
          : side * 23 * Math.sin(u * Math.PI * 1.28) * smoothstep(0, .34, u)
        const x = junction.x + dx * i - dz * bend
        const z = junction.z + dz * i + dx * bend
        const climb = smoothstep(12, run - 11, i) * (id === 'shoulder' ? 4.5 : 8)
        const roll = id === 'shoulder' ? Math.sin(u * Math.PI * 2) * smoothstep(.17, .30, u)
          * smoothstep(.83, .69, u) * 1.25 : 0
        const point = { x, y: junction.y + climb + roll, z }
        const clearance = i > run - 18 ? turnRadius : ROAD_FLAT_HALF
        if (Math.abs(x) + clearance + 16 >= data.size / 2 || Math.abs(z) + clearance + 16 >= data.size / 2
            || protectsReveal(point) || faceLake(data, point) || wet(data, x, z) || protectedSite(data, x, z, clearance)
            || (i >= 36 && roadDistance(data, x, z) < clearance + ROAD_FLAT_HALF + data.cell)) {
          clear = false
          break
        }
        const lift = point.y - sampler.heightAt(x, z)
        if (i > 24 && (lift < -10 || lift > (id === 'shoulder' ? 62 : 105))) {
          clear = false
          break
        }
        score += Math.abs(lift) * (lift < 0 ? 2.6 : 1)
        points.push(point)
      }
      if (!clear) continue
      score /= points.length
      if (!best || score < best.score) {
        best = {
          road: { kind: 'hill', surface: 'granite', closed: false, width: ROAD_WIDTH, points, fords: [] },
          end: { ...points[points.length - 1], turnRadius }, score,
        }
      }
    }
    if (!best) continue
    cutCrest(data, best.road, best.end, null, id, protectsReveal)
    data.roads.push(best.road)
    const points = best.road.points.map(p => ({ ...p, y: sampler.heightAt(p.x, p.z) }))
    let length = 0
    for (let i = 1; i < points.length; i++) length += distance(points[i], points[i - 1])
    region.branches.push({
      id, junctionStation: region.length, points, length,
      turnaround: { ...best.end, y: sampler.heightAt(best.end.x, best.end.z) },
    })
  }
}

function planLake(data: TerrainData, sampler: HeightSampler, approach: readonly RoadPoint[]): LavaPool | null {
  if (data.settings.dry > 0) return null
  const ground = sampler.heightAt(valleyStart.x, valleyStart.z)
  const eye = ground + 2.4
  const firstRoadPoint = approach.find(point => distance(point, valleyStart) > 5) ?? approach[1]
  const towardX = firstRoadPoint.x - valleyStart.x, towardZ = firstRoadPoint.z - valleyStart.z
  const towardLength = Math.hypot(towardX, towardZ)
  let best: { pool: LavaPool; score: number } | undefined
  for (const reach of [66, 76, 96, 116, 140, 160]) for (let direction = 0; direction < 28; direction++) {
    const angle = direction * Math.PI / 14
    const dx = Math.cos(angle), dz = Math.sin(angle)
    const x = valleyStart.x + dx * reach, z = valleyStart.z + dz * reach
    for (const radius of [36, 28, 22, 18]) {
      const influence = radius + 14
      if (Math.abs(x) + influence > data.size / 2 || Math.abs(z) + influence > data.size / 2) continue
      if (protectedSite(data, x, z, influence) || reach - radius < 26) continue
      const floor = sampler.heightAt(x, z)
      const surface = Math.min(ground - 1.2, floor + 2.2)
      if (surface < 2 || floor - surface > 8) continue
      let clear = true, rimCost = 0
      for (let j = 0; j < 16; j++) {
        const a = j * Math.PI / 8
        for (const r of [radius * .5, radius, influence]) {
          const px = x + r * Math.cos(a), pz = z + r * Math.sin(a)
          if (roadDistance(data, px, pz) < shoreClearance || wet(data, px, pz)) clear = false
          if (r === radius) rimCost += Math.abs(sampler.heightAt(px, pz) - surface)
        }
      }
      if (!clear || roadDistance(data, x, z) < shoreClearance || wet(data, x, z)) continue
      // View from the arrival toward the near half of the proposed water.
      const viewRun = reach - radius * .45
      let occluded = 0
      for (let d = 12; d < reach - radius - 4; d += 6) {
        const y = eye + (surface - eye) * d / viewRun
        occluded = Math.max(occluded, sampler.heightAt(valleyStart.x + dx * d, valleyStart.z + dz * d) - y)
      }
      const angleScore = towardLength > 0 ? 1 - (towardX * dx + towardZ * dz) / towardLength : 1
      const score = rimCost / 16 + occluded * 22 + angleScore * 4 + reach * .024 - radius * .15
      if (!best || score < best.score) best = { pool: { x, z, radius, surface }, score }
    }
  }
  return best?.pool ?? null
}

function cutLake(data: TerrainData, lake: LavaPool): void {
  const influence = lake.radius + 14
  editDisc(data, lake, influence, (x, z, i, r) => {
    if (data.roadDist[i] < shoreClearance || wet(data, x, z)) return
    const phase = Math.atan2(z - lake.z, x - lake.x)
    const shore = lake.radius - data.cell - 1.5 * (1 + Math.sin(phase * 3 + .9) * Math.cos(phase * 2))
    const y = lake.surface + Math.max(-3.6, (r - shore) * .27)
    const amount = smoothstep(influence, lake.radius, r)
    data.heights[i] += (y - data.heights[i]) * amount
  })
  data.lava.pools.push(lake)
}

export const alpineAscentPass: TerrainPass = {
  name: 'alpineAscent',
  run(data) {
    if (!alpineAscentActive(data)) return
    const approach = alpineValleyApproach(data)
    if (approach.length < 2) return
    const sampler = new HeightSampler(data)
    const lake = planLake(data, sampler, approach)
    const plan = planCrest(data, sampler, approach, lake)
    if (!plan) return
    const { road, crest } = plan
    const lookout = lookoutPoint(crest, lake ?? valleyStart)
    cutCrest(data, road, crest, lookout)
    if (plan.addedRoad) data.roads.push(road)
    if (lake) cutLake(data, lake)
    const arrivalHeight = sampler.heightAt(valleyStart.x, valleyStart.z)
    editDisc(data, valleyStart, 22, (_x, _z, i, r) => {
      const apron = smoothstep(22, 13, r)
      data.heights[i] += (arrivalHeight - data.heights[i]) * apron
    })
    const route = [...approach, ...plan.rim, ...(plan.addedRoad ? road.points : [])].filter((p, i, points) => i === 0 || distance(p, points[i - 1]) > .5)
      .map(p => ({ ...p, y: sampler.heightAt(p.x, p.z) }))
    const stations = [0]
    for (let i = 1; i < route.length; i++) stations.push(stations[i - 1] + distance(route[i - 1], route[i]))
    lookout.y = sampler.heightAt(lookout.x, lookout.z)
    data.alpineAscent = { crest, lookout, lake, road, route, stations, length: stations[stations.length - 1], branches: [] }
    addRidges(data, sampler, data.alpineAscent)
  },
}
