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
import { Input } from '../../src/core/Input'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { LEVIATHAN_DRAWING_GROUND, LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS, MAX_DRIVABLE_RAMP_SLOPE_DEG, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

type P = readonly [number, number, number]
interface Route { label: string; points: P[] }

/** Every vehicle a player can drive, the Leviathan configuration included. */
const VEHICLES: readonly [VehicleKind, number, string][] = [
  ['buggy', 0, 'Buggy'], ['cyber', 0, 'Cyber'], ['cyber', 3, 'Leviathan'], ['omega', 0, 'Omega'], ['rey', 0, 'Rey'],
  ['hovercraft', 0, 'Hovercraft'], ['tank', 0, 'Tank'],
]
/** Earth, Mars and the Moon: a base may stand on any world. */
const GRAVITIES = (process.env.BASE_GRAVITIES ?? '9.81').split(',').map(Number)
/**
 * A careful driver's pace at Earth gravity. Grip scales with gravity, so on the Moon the same bend
 * holds at about 40 % of the speed; the driver slows by the square root of the gravity ratio, as a
 * player does, and never below a walking 2.5 m/s.
 */
const PACE = 6
const paceAt = (g: number) => Math.max(2.5, PACE * Math.sqrt(g / 9.81))
const ARRIVE = 3

/** The Leviathan's body from its drawn shape, as the cave lane test measures it. */
const LANE_HALF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.belt[0])) + 0.35
const HALF_L = (LEVIATHAN_SHAPE.stations[LEVIATHAN_SHAPE.stations.length - 1].z - LEVIATHAN_SHAPE.stations[0].z) / 2
const SHOULDER = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.belt[1])) + LEVIATHAN_DRAWING_GROUND + 0.3
const CABIN_HALF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[0])) + 0.35
const ROOF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[1])) + LEVIATHAN_DRAWING_GROUND + 0.3
const UNDER = 0.45

/** Seeds to build each design from; the blocking run uses one, wider sweeps set BASE_SEEDS. */
const SEEDS = (process.env.BASE_SEEDS ?? '42').split(',').map(Number)

function designs(): { id: string; plan: SpaceBasePlan }[] {
  const out: { id: string; plan: SpaceBasePlan }[] = []
  for (const seed of SEEDS) {
    const tag = SEEDS.length > 1 ? ` seed ${seed}` : ''
    for (const id of [...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS]) out.push({ id: id + tag, plan: generateWorldSpaceBase(id, 1, seed) })
    out.push({ id: 'arrival-court' + tag, plan: buildArrivalCourtPlan(2, seed, () => 0) })
  }
  return out
}

/** A polyline resampled every `step` metres along its plan length. */
function resample(points: readonly P[], step: number): P[] {
  const out: P[] = [points[0]]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    const len = Math.hypot(b[0] - a[0], b[2] - a[2])
    const n = Math.max(1, Math.ceil(len / step))
    for (let k = 1; k <= n; k++) { const t = k / n; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]) }
  }
  return out
}

/** Each drivable route in a plan, in both directions. */
function routes(plan: SpaceBasePlan): Route[] {
  const out: Route[] = []
  const add = (label: string, pts: P[]) => { out.push({ label, points: pts }, { label: `${label} (back)`, points: [...pts].reverse() }) }
  plan.primitives.forEach((p, i) => {
    if (p.kind === 'ramp') {
      const pts = p.points.map(q => [q[0], q[1], q[2]] as P)
      // A jump kicker (open tip) is driven up only: it ends in the air by design.
      if (p.openTip) out.push({ label: `ramp ${i} (jump)`, points: pts })
      else add(`ramp ${i}`, pts)
    }
    else if (p.kind === 'skybridge') {
      // The drawn bridge arches 0.45 m up at mid-span (emitSkybridge); the route follows it.
      const pts: P[] = []
      for (let k = 0; k <= 16; k++) {
        const t = k / 16
        pts.push([p.from[0] + (p.to[0] - p.from[0]) * t, p.from[1] + (p.to[1] - p.from[1]) * t + Math.sin(t * Math.PI) * 0.45, p.from[2] + (p.to[2] - p.from[2]) * t])
      }
      add(`skybridge ${i}`, pts)
    }
    else if (p.kind === 'overpass') add(`overpass ${i}`, p.points.map(q => [q[0], q[1], q[2]] as P))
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

describe('every vehicle drives every route of every space base (#542)', () => {
  const all = designs()
  for (const { id, plan } of all) {
    describe(id, () => {
      const built = buildSpaceBaseGeometry(plan, 1, true)
      const rs = routes(plan)

      it('has routes to drive', () => { expect(rs.length).toBeGreaterThan(0) })

      it('every ramp is within the drivable grade, sampled every 2 m', () => {
        const faults = rs.filter(r => r.label.startsWith('ramp') && !r.label.endsWith('(back)')).flatMap(gradeFaults)
        expect(faults, faults.join('\n')).toEqual([])
      })

      it('a Leviathan-sized body fits along every route', () => {
        const h = harness(9.81, true)
        attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
        h.world.step()
        const body = new RAPIER.Cuboid(LANE_HALF, (SHOULDER - UNDER) / 2, HALF_L)
        const cabin = new RAPIER.Cuboid(CABIN_HALF, (ROOF - SHOULDER) / 2, HALF_L)
        const filter = groups(GROUP_ALL, GROUP_TERRAIN)
        const faults: string[] = []
        for (const r of rs.filter(r => !r.label.endsWith('(back)'))) {
          const pts = resample(r.points, 1)
          for (let i = 0; i + 1 < pts.length; i++) {
            const a = pts[i], b = pts[i + 1]
            // The box rests on the surface as a rigid vehicle does: pitched to the slope across its
            // own length (the route held level beyond its ends, as the ground or deck it meets) and
            // raised until it clears every surface point beneath it. A ramp passing under a bridge
            // is judged by the roof a climbing vehicle really has.
            const n = Math.round(HALF_L)
            const yAt = (k: number) => pts[Math.max(0, Math.min(pts.length - 1, k))][1]
            const slope = (yAt(i + n) - yAt(i - n)) / (2 * n)
            let base = -Infinity
            for (let k = -n; k <= n; k++) base = Math.max(base, yAt(i + k) - k * slope)
            const yaw = Math.atan2(b[0] - a[0], b[2] - a[2])
            const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.atan(slope), yaw, 0, 'YXZ'))
            const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
            const rot = { x: q.x, y: q.y, z: q.z, w: q.w }
            const at = (h0: number) => ({ x: a[0] + up.x * h0, y: base + up.y * h0, z: a[2] + up.z * h0 })
            const hit = h.world.intersectionWithShape(at((SHOULDER + UNDER) / 2), rot, body, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
              || h.world.intersectionWithShape(at((ROOF + SHOULDER) / 2), rot, cabin, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
            if (hit) { faults.push(`${r.label}: something in the lane at (${a[0].toFixed(0)}, ${a[1].toFixed(1)}, ${a[2].toFixed(0)})`); break }
          }
        }
        h.world.free()
        expect(faults, faults.join('\n')).toEqual([])
      })

      for (const g of GRAVITIES) {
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

/** Drives one vehicle along one route; returns null when it arrives, or what went wrong. */
function drive(built: ReturnType<typeof buildSpaceBaseGeometry>, r: Route, kind: VehicleKind, config: number, gravity: number): string | null {
  const h = harness(gravity, true)
  attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const path = resample(r.points, 1)
  const p0 = path[0], p1 = path[Math.min(4, path.length - 1)]
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(p0[0], p0[1] + 1.6, p0[2]), 0, config, false)
  v.isLocal = true
  const fwd = () => { const q = v.body.rotation(); return { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) } }
  const f0 = fwd()
  v.teleport(new THREE.Vector3(p0[0], p0[1] + 1.6, p0[2]), Math.atan2(p1[0] - p0[0], p1[2] - p0[2]) - Math.atan2(f0.x, f0.z))
  h.step(v, 50)
  let idx = 0, still = 0, result: string | null = 'ran out of time'
  // Time enough to cover the route three times over at the driver's pace, and never under a minute.
  const budget = Math.max(60, (3 * path.length) / paceAt(gravity)) * 50
  for (let i = 0; i < budget; i++) {
    const p = v.body.translation()
    while (idx < path.length - 1 && Math.hypot(path[idx][0] - p.x, path[idx][2] - p.z) < 5) idx++
    const end = path[path.length - 1]
    if (Math.hypot(end[0] - p.x, end[2] - p.z) < ARRIVE && Math.abs(p.y - end[1]) < 3) { result = null; break }
    if (r.label.endsWith('(jump)') && idx >= path.length - 2) { result = null; break }
    // Fell off: well below the route at the nearest point of it (not the point steered at ahead).
    let near = idx
    for (let k = Math.max(0, idx - 8); k <= idx; k++) {
      if (Math.hypot(path[k][0] - p.x, path[k][2] - p.z) < Math.hypot(path[near][0] - p.x, path[near][2] - p.z)) near = k
    }
    if (p.y < path[near][1] - 3) { result = `fell off near (${p.x.toFixed(0)}, ${p.y.toFixed(1)}, ${p.z.toFixed(0)}), route ${idx}/${path.length - 1}`; break }
    const t = path[idx], f = fwd()
    const err = Math.atan2(Math.sin(Math.atan2(t[0] - p.x, t[2] - p.z) - Math.atan2(f.x, f.z)), Math.cos(Math.atan2(t[0] - p.x, t[2] - p.z) - Math.atan2(f.x, f.z)))
    const vel = v.body.linvel()
    const speed = Math.hypot(vel.x, vel.z), pace = paceAt(gravity)
    input.state.y = speed < pace ? 1 : speed > pace * 1.4 ? -1 : 0
    input.state.x = Math.max(-1, Math.min(1, -err * 2.5))
    still = Math.hypot(vel.x, vel.z) < 0.3 ? still + 1 : 0
    if (still > 150) { result = `stopped at (${p.x.toFixed(0)}, ${p.y.toFixed(1)}, ${p.z.toFixed(0)}), route ${idx}/${path.length - 1}`; break }
    h.step(v)
    game.time += 0.02
  }
  h.world.free()
  return result
}
