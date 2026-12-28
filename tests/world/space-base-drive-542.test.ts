/**
 * Every registered vehicle drives every route of every space base (#542, #552): up and down every
 * ramp, both ways along every skybridge and overpass, and through every room, and leaves again.
 *
 * The bug this catches: a base a player cannot drive, which is what made the owner turn them off
 * ("too broken to be usable", 13 December 2026). Three checks per route, each naming what it found:
 *  - grade: every ramp segment, sampled every 2 m, within the grammar's own drivable slope, and no
 *    step where a ramp meets the ground or the deck at its ends;
 *  - lane: a Leviathan-sized box swept along the route on its surface touches no collider;
 *  - drive: each vehicle, on the base's real collider over flat ground, follows the route at a careful
 *    pace from one end to the other without stalling or falling off.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, GROUP_ALL, GROUP_TERRAIN, groups } from '../../src/core/physics'
import type { VehicleKind } from '../../src/vehicles'
import { LEVIATHAN_CHASSIS, LEVIATHAN_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { LEVIATHAN_DRAWING_GROUND, LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { ARES_BASE_IDS, BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS, LEVIATHAN_ENVELOPE, MAX_DRIVABLE_RAMP_SLOPE_DEG, type DeckSpec, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { resolveRoads } from '../../src/world/architecture/roadLanding'
import { harness } from '../vehicles2/harness'
import { followRoute, resample, VEHICLES, type P } from './spaceBaseDriver'

beforeAll(initPhysics)

interface Route {
  label: string
  points: P[]
  /** Metres of road before a fitted ramp end that the lane sweep leaves out; see `routes`. */
  sweepStop?: number
}

/** Earth, Mars and the Moon: a base may stand on any world. */
const GRAVITIES = (process.env.BASE_GRAVITIES ?? '9.81').split(',').map(Number)
/** The Leviathan's body from its drawn shape, as the cave lane test measures it. */
const LANE_HALF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.belt[0])) + 0.35
const HALF_L = (LEVIATHAN_SHAPE.stations[LEVIATHAN_SHAPE.stations.length - 1].z - LEVIATHAN_SHAPE.stations[0].z) / 2
const SHOULDER = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.belt[1])) + LEVIATHAN_DRAWING_GROUND + 0.3
const CABIN_HALF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[0])) + 0.35
const ROOF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[1])) + LEVIATHAN_DRAWING_GROUND + 0.3
const UNDER = 0.45
const COLLIDER_LOD = 1
const MIN_DRIVE_NORMAL = Math.cos(MAX_DRIVABLE_RAMP_SLOPE_DEG * Math.PI / 180)
const TRACK_X = LEVIATHAN_CHASSIS.wheel.x
const AXLES = [...new Set(LEVIATHAN_WHEELS.map(wheel => wheel.axle * LEVIATHAN_CHASSIS.wheel.z))].sort((a, b) => a - b)

/** Seeds to build each design from; the blocking run uses one, wider sweeps set BASE_SEEDS. */
const SEEDS = (process.env.BASE_SEEDS ?? '42').split(',').map(Number)
const DISTRICTS = process.env.BASE_DISTRICTS === '1'

/**
 * Every design, and every design with its outer district. The districts are always swept, which costs
 * little and finds a rail across a lane; driving their long loops is slow and waits for BASE_DISTRICTS=1.
 */
function designs(): { id: string; plan: SpaceBasePlan; districtStart?: number; drives: boolean }[] {
  const out: ReturnType<typeof designs> = []
  for (const seed of SEEDS) {
    const tag = SEEDS.length > 1 ? ` seed ${seed}` : ''
    // The Moon's extended skybridge and detached conservatory use different
    // landings from the standard pavilion. Include them in lunar drive sweeps.
    if (GRAVITIES.includes(1.62)) {
      const core = generateWorldSpaceBase('pavilion-hangar', 7, seed)
      out.push({ id: 'lunar pavilion' + tag, plan: core, drives: true })
      out.push({
        id: 'lunar pavilion' + tag + ' district', plan: withSpaceBaseDistrict(core, core.archetype, () => 0),
        districtStart: core.primitives.length, drives: DISTRICTS,
      })
    }
    for (const id of [
      ...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS,
      ...ARES_BASE_IDS,
      'tropic-harbour',
      'shard-crown',
      'arrival-court',
    ] as const) {
      const ground = () => 0
      const plan = id === 'arrival-court' ? buildArrivalCourtPlan(2, seed, ground) : generateWorldSpaceBase(id, 1, seed)
      out.push({ id: id + tag, plan, drives: true })
      // What stands of the court in a narrow valley.
      if (id === 'arrival-court') for (const without of [['north ramp'], ['south ramp'], ['west', 'north ramp'], ['west', 'south ramp']] as const)
        out.push({ id: `${id} without ${without.join(' and ')}${tag}`, plan: buildArrivalCourtPlan(2, seed, ground, without), drives: true })
      out.push({
        id: id + tag + ' district', plan: withSpaceBaseDistrict(plan, id, ground), districtStart: plan.primitives.length,
        drives: DISTRICTS,
      })
    }
  }
  return out
}


/** Each drivable route in a plan, in both directions. */
function routes(plan: SpaceBasePlan, districtStart = plan.primitives.length): Route[] {
  const out: Route[] = []
  const roads = resolveRoads(plan.primitives, COLLIDER_LOD)
  const stations = plan.primitives.slice(districtStart).filter((p): p is DeckSpec => p.kind === 'deck' && p.guardRails === true)
  const add = (label: string, pts: P[]) => { out.push({ label, points: pts }, { label: `${label} (back)`, points: [...pts].reverse() }) }
  plan.primitives.forEach((p, i) => {
    const road = roads.get(i)
    const pts = road?.points.map(([x, y, z]): P => [x, y, z])
    if (p.kind === 'ramp') {
      if (!pts) throw new Error(`Missing resolved ramp ${i}`)
      // Fitting a ramp to its deck can carry the end metres past the authored tip, to where a driver
      // is already turning. Past that tip, sweep the lane only while the nose is still over the road:
      // straight on from the end may be a building on the deck (the oasis dome, ramp 12).
      const fitted = pts[pts.length - 1], before = pts[pts.length - 2], tipPoint = p.points[p.points.length - 1]
      const beyondTip = Math.hypot(fitted[0] - before[0], fitted[2] - before[2]) - Math.hypot(tipPoint[0] - before[0], tipPoint[2] - before[2])
      const plain = pts.length
      if (i >= districtStart && !p.openTip) {
        // Identify the station by the authored tip. A fitted end can move along the approach.
        const tip = pts[pts.length - 1], previous = pts[pts.length - 2]
        const deck = stations.find(d =>
          Math.hypot(tipPoint[0] - d.x, tipPoint[2] - d.z) < 0.1 && Math.abs(d.y - tipPoint[1]) < 0.1)
        if (deck) {
          const dx = tip[0] - previous[0], dz = tip[2] - previous[2]
          const spacing = Math.hypot(dx, dz)
          if (spacing === 0) throw new Error(`No landing direction for ramp ${i}`)
          // Move a full vehicle length onto the plaza before asking the driver to stop or reverse.
          // Its nose stays inside the perimeter, so crossing an external guard cannot pass this test.
          const distance = Math.min(LEVIATHAN_ENVELOPE.length + 0.7, deck.radius - HALF_L - 1)
          const runout: P = [deck.x + dx / spacing * distance, deck.y, deck.z + dz / spacing * distance]
          if ((runout[0] - tip[0]) * dx + (runout[2] - tip[2]) * dz > 0) pts.push(runout)
        }
      }
      // A jump kicker (open tip) is driven up only: it ends in the air by design.
      if (p.openTip) out.push({ label: `ramp ${i} (jump)`, points: pts })
      else {
        add(`ramp ${i}`, pts)
        // A runout onto a plaza is there to be swept in full.
        if (pts.length === plain) out[out.length - 2].sweepStop = Math.max(0, Math.min(HALF_L, beyondTip))
      }
    }
    else if (p.kind === 'skybridge' || p.kind === 'overpass') {
      if (!pts) throw new Error(`Missing resolved ${p.kind} ${i}`)
      if (p.kind === 'overpass' && p.closed) pts.push(pts[0])
      add(`${p.kind} ${i}`, pts)
    }
    else if (p.kind === 'room') {
      const dx = Math.sin(p.yaw), dz = Math.cos(p.yaw), h = p.length / 2 + 4
      add(`room ${i}`, [[p.x - dx * h, p.y, p.z - dz * h], [p.x + dx * h, p.y, p.z + dz * h]])
    }
  })
  return out
}

/** Grade faults on a ramp route: any 2 m stretch steeper than the grammar allows. */
function gradeFaults(r: Route): string[] {
  const f: string[] = []
  const pts = resample(r.points, 2)
  const max = Math.tan((MAX_DRIVABLE_RAMP_SLOPE_DEG * Math.PI) / 180)
  for (let i = 1; i < pts.length; i++) {
    const run = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2])
    if (run < 1e-6) { f.push(`${r.label}: a vertical step of ${Math.abs(pts[i][1] - pts[i - 1][1]).toFixed(2)} m`); continue }
    const g = Math.abs(pts[i][1] - pts[i - 1][1]) / run
    if (g > max + 1e-3) { f.push(`${r.label}: ${(Math.atan(g) * 180 / Math.PI).toFixed(1)} degrees near (${pts[i][0].toFixed(0)}, ${pts[i][2].toFixed(0)})`); break }
  }
  return f
}

const formatXYZ = ({ x, y, z }: RAPIER.Vector) => [x, y, z].map(v => v.toFixed(3)).join(', ')

/** The primary collider is one mesh. Report a few of its faces in the failing box's frame. */
function intersectingFaces(
  mesh: ReturnType<typeof buildSpaceBaseGeometry>['collider'],
  center: RAPIER.Vector,
  rotation: THREE.Quaternion,
  half: RAPIER.Vector,
): string {
  const inverse = rotation.clone().invert()
  const box = new THREE.Box3(new THREE.Vector3(-half.x, -half.y, -half.z), new THREE.Vector3(half.x, half.y, half.z))
  const triangle = new THREE.Triangle()
  const normal = new THREE.Vector3()
  const faces: string[] = []
  const localVertex = (vertex: THREE.Vector3, offset: number) => {
    vertex.fromArray(mesh.vertices, mesh.indices[offset] * 3)
    vertex.set(vertex.x - center.x, vertex.y - center.y, vertex.z - center.z).applyQuaternion(inverse)
  }
  for (let i = 0; i < mesh.indices.length; i += 3) {
    localVertex(triangle.a, i)
    localVertex(triangle.b, i + 1)
    localVertex(triangle.c, i + 2)
    if (!box.intersectsTriangle(triangle)) continue
    if (faces.length === 4) {
      faces.push('  additional faces omitted')
      break
    }
    const points = [triangle.a, triangle.b, triangle.c].map(p => `(${formatXYZ(p)})`).join(' ')
    faces.push(`  face ${i / 3}: box-local normal (${formatXYZ(triangle.getNormal(normal))}), vertices ${points}`)
  }
  return faces.join('\n') || '  no face overlap found in the primary mesh'
}

describe('every vehicle drives every route of every space base (#542)', () => {
  const all = designs()
  for (const { id, plan, districtStart, drives } of all) {
    describe(id, () => {
      const built = buildSpaceBaseGeometry(plan, COLLIDER_LOD, true)
      const rs = routes(plan, districtStart)

      it('has routes to drive', () => { expect(rs.length).toBeGreaterThan(0) })

      it('every ramp and overpass is within the drivable grade, sampled every 2 m', () => {
        const faults = rs
          .filter(r => (r.label.startsWith('ramp') || r.label.startsWith('overpass')) && !r.label.endsWith('(back)'))
          .flatMap(gradeFaults)
        expect(faults, faults.join('\n')).toEqual([])
      })

      it('a Leviathan-sized body fits along every route', () => {
        const h = harness(9.81, true)
        const baseCollider = attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
        h.world.step()
        const body = new RAPIER.Cuboid(LANE_HALF, (SHOULDER - UNDER) / 2, HALF_L)
        const cabin = new RAPIER.Cuboid(CABIN_HALF, (ROOF - SHOULDER) / 2, HALF_L)
        const filter = groups(GROUP_ALL, GROUP_TERRAIN)
        // Guard rails have a collision group of their own; a vehicle touches them like anything else.
        const touch = groups(GROUP_ALL, GROUP_ALL)
        const faults: string[] = []
        for (const r of rs.filter(r => !r.label.endsWith('(back)'))) {
          const pts = resample(r.points, 1)
          // Measured back along the road: a spiral's lower turns pass right under its end.
          let stop = pts.length - 1
          for (let left = r.sweepStop ?? 0; stop > 0; stop--) {
            left -= Math.hypot(pts[stop][0] - pts[stop - 1][0], pts[stop][2] - pts[stop - 1][2])
            if (left < 0) break
          }
          for (let i = 0; i < stop; i++) {
            const a = pts[i], b = pts[i + 1]
            // The box rests on the surface as a rigid vehicle does: pitched to the slope across its
            // own length (the route held level beyond its ends, as the ground or deck it meets) and
            // raised until it clears every surface point beneath it. A ramp passing under a bridge
            // is judged by the roof a climbing vehicle really has.
            const yaw = Math.atan2(b[0] - a[0], b[2] - a[2])
            const forwardX = Math.sin(yaw), forwardZ = Math.cos(yaw)
            const along = (p: P) => (p[0] - a[0]) * forwardX + (p[2] - a[2]) * forwardZ
            const support: [number, number][] = [[0, a[1]]]
            const endHeight = (direction: number) => {
              let last = 0, y = a[1]
              const end = direction * HALF_L
              for (let k = i + direction; k >= 0 && k < pts.length; k += direction) {
                const at = along(pts[k])
                if (at * direction >= HALF_L) {
                  y += (pts[k][1] - y) * ((end - last) / (at - last))
                  break
                }
                support.push([at, pts[k][1]])
                last = at
                y = pts[k][1]
              }
              support.push([end, y])
              return y
            }
            const rear = endHeight(-1), front = endHeight(1)
            const slope = (front - rear) / (2 * HALF_L)
            const centerline = Math.max(...support.map(([distance, y]) => y - distance * slope))
            const trackHeight = (x: number, z: number) => {
              const expected = centerline + z * slope
              const ray = new RAPIER.Ray({
                x: a[0] + x * forwardZ + z * forwardX,
                y: expected + UNDER,
                z: a[2] - x * forwardX + z * forwardZ,
              }, { x: 0, y: -1, z: 0 })
              const hit = h.world.castRayAndGetNormal(ray, UNDER * 2, false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
              // Open ends may put a wheel beyond the generated deck. Keep the original
              // route support there, and never use a wall as a driving surface.
              return hit && hit.normal.y >= MIN_DRIVE_NORMAL ? ray.origin.y - hit.timeOfImpact : expected
            }
            const tracks = AXLES.map(z => ({ z, left: trackHeight(-TRACK_X, z), right: trackHeight(TRACK_X, z) }))
            const firstAxle = tracks[0], lastAxle = tracks[tracks.length - 1]
            const pitch = (lastAxle.left + lastAxle.right - firstAxle.left - firstAxle.right) /
              (2 * (lastAxle.z - firstAxle.z))
            const camber = tracks.reduce((sum, axle) => sum + axle.right - axle.left, 0) / (tracks.length * 2 * TRACK_X)
            const forward = new THREE.Vector3(forwardX, pitch, forwardZ).normalize()
            const up = forward.clone().cross(new THREE.Vector3(forwardZ, camber, -forwardX)).normalize()
            const right = up.clone().cross(forward)
            const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, forward))
            const base = Math.max(
              ...support.map(([distance, y]) => y - distance * pitch),
              ...tracks.flatMap(({ z, left, right }) => [left + TRACK_X * camber - z * pitch, right - TRACK_X * camber - z * pitch]),
            )
            const rot = { x: q.x, y: q.y, z: q.z, w: q.w }
            const at = (h0: number) => ({ x: a[0] + up.x * h0, y: base + up.y * h0, z: a[2] + up.z * h0 })
            const bodyAt = at((SHOULDER + UNDER) / 2)
            const cabinAt = at((ROOF + SHOULDER) / 2)
            const hitAt = (center: RAPIER.Vector, shape: RAPIER.Cuboid) =>
              h.world.intersectionWithShape(center, rot, shape, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, touch)
            const bodyHit = hitAt(bodyAt, body)
            const cabinHit = bodyHit ? null : hitAt(cabinAt, cabin)
            if (bodyHit || cabinHit) {
              const detail = (name: string, hit: RAPIER.Collider | null, center: RAPIER.Vector, half: RAPIER.Vector) => {
                if (!hit) return `${name}: clear`
                const collisionGroups = `0x${(hit.collisionGroups() >>> 0).toString(16).padStart(8, '0')}`
                const primary = hit.handle === baseCollider.handle
                const label = `${name}: ${primary ? 'base mesh' : 'other collider'} groups=${collisionGroups}, center (${formatXYZ(center)}), half extents (${formatXYZ(half)})`
                return primary ? label + '\n' + intersectingFaces(built.collider, center, q, half) : label
              }
              faults.push([
                `${r.label}: sample ${i} of ${pts.length} at (${a.map(v => v.toFixed(3)).join(', ')}), seat Y ${base.toFixed(3)}, yaw ${yaw.toFixed(3)}, pitch ${(-Math.atan(pitch)).toFixed(3)}, camber ${Math.atan(camber).toFixed(3)} rad`,
                detail('body', bodyHit, bodyAt, { x: LANE_HALF, y: (SHOULDER - UNDER) / 2, z: HALF_L }),
                detail('cabin', bodyHit ? hitAt(cabinAt, cabin) : cabinHit, cabinAt, { x: CABIN_HALF, y: (ROOF - SHOULDER) / 2, z: HALF_L }),
              ].join('\n'))
              break
            }
          }
        }
        h.world.free()
        expect(faults, faults.join('\n')).toEqual([])
      })

      if (drives) for (const g of GRAVITIES) {
        it(`every vehicle drives every route at ${g} m/s²`, () => {
          const faults: string[] = []
          for (const r of rs) for (const [kind, config, name] of VEHICLES) {
            const res = drive(built, r, kind, config, g)
            if (res) faults.push(`${name} on ${r.label} at ${g}: ${res}`)
          }
          expect(faults, faults.join('\n')).toEqual([])
        }, 600_000)
      }
    })
  }
})

/** Drives one vehicle along one route of a base on flat ground. */
function drive(built: ReturnType<typeof buildSpaceBaseGeometry>, r: Route, kind: VehicleKind, config: number, gravity: number): string | null {
  const h = harness(gravity, true)
  attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
  const result = followRoute(h, r.points, r.label, kind, config, gravity)
  h.world.free()
  return result
}
