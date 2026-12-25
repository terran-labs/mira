/**
 * Every cave keeps a clear lane (#705, the owner, 14 December 2026: "You put a rock right in the
 * middle of this tunnel. How am I supposed to navigate it?").
 *
 * The bug this catches: something placed by any system (the cave's own rock, a chamber pillar, a
 * magma pool, dripstone, trees, reef boulders, kelp, vents, crabs, succulents, ferns,
 * mushroom grottos, Mars rocks, sunken structures) standing in the lane the widest vehicle needs to
 * drive or swim from a cave's mouth to its far end and back out.
 *
 * The lane is the cave's centreline from the outer end of its entry apron to the chamber centre
 * and on past its pillar (single-mouth caves) or to the outer end of the exit apron (through
 * caves), as wide and tall as
 * the Cyber Leviathan (the widest and longest vehicle, `LEVIATHAN_SHAPE`) plus a margin. The
 * carved rock is checked with the real collider and a Leviathan-sized box at every metre; placed
 * objects are checked as discs against the lane's plan footprint where they reach into its height.
 */
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { caveDripstoneDensity } from '../../src/world/terrain/caves/formations'
import { params } from '../../shared/params'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { KIND_VOLCANIC, currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LEVIATHAN_DRAWING_GROUND, LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import {
  CLEAR_LANE_HALF, CLEAR_LANE_TOP, TURN_ROOM_RADIUS, type CavernPlacement, centreline, chamberTurnRoom, chamberCentreS, floorAt, hasChamber, toLocal, toWorld, tunnelEndS,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { buildCavernWondersGeometry, planCavernWonders } from '../../src/world/terrain/caves/formations'
import { plantBankStones } from '../../src/world/terrain/LavaBankRocks'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { placeThermalVents } from '../../src/world/terrain/thermalVents'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { buildSpaceCrabLayout } from '../../src/world/terrain/SpaceCrabs'
import { buildMixedSucculentLayout } from '../../src/world/terrain/SucculentGroves'
import { fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { terrainCaves } from '../../shared/previewParams'
import { isRealHoleEligible } from '../../src/world/terrain/caves/realHoles'
import { solvedPlanAt } from '../../src/world/terrain/caves/springSolve'
import { type SpringCave, isSpringCave } from './springWay'

beforeAll(initPhysics)
beforeEach(() => { params.set(caveDripstoneDensity.def.id, 1) })
afterEach(() => {
  params.set(caveDripstoneDensity.def.id, caveDripstoneDensity.def.default)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})
afterAll(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }); snapSeaLevel() })

/** Leviathan footprint from its drawn shape: half width over the widest belt, half length. */
const LEV_HALF_W = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.belt[0]))
const LEV_HALF_L = (LEVIATHAN_SHAPE.stations[LEVIATHAN_SHAPE.stations.length - 1].z - LEVIATHAN_SHAPE.stations[0].z) / 2
/** Roof above the ground: the shape's heights are above the physics origin, which rides LEVIATHAN_DRAWING_GROUND up. */
const LEV_ROOF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[1])) + LEVIATHAN_DRAWING_GROUND
/** Side margin either side of the body, and a gap under it for suspension travel and floor relief. */
const SIDE_MARGIN = 0.35
const UNDER_GAP = 0.45
const LANE_HALF = LEV_HALF_W + SIDE_MARGIN
/** Top of the lane above the floor: the roof plus a margin for bounce over the floor's relief. */
const LANE_TOP = LEV_ROOF + 0.3
/**
 * The body narrows above its belt: full width up to its highest belt line, then the cabin, whose
 * half width (top[0]) is under the belt's, up to the roof. Both from LEVIATHAN_SHAPE, above the
 * ground, with margins; the cabin box still spans the belt's width with 0.23 m to spare.
 */
const LEV_SHOULDER = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.belt[1])) + LEVIATHAN_DRAWING_GROUND + 0.3
const CABIN_HALF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[0])) + SIDE_MARGIN

/**
 * Where the lane runs in the cave's own (s) coordinate: from the outer end of the entry apron to
 * the outer end of the exit apron, or for a single-mouth cave six tenths of the way from the
 * chamber's centre to its back wall, past where its pillar stands.
 */
function laneSpan(c: CavernPlacement): [number, number] {
  if (c.through) return [-c.apron, tunnelEndS(c)]
  return [-c.apron, hasChamber(c) ? chamberCentreS(c) : c.length]
}

/** A lane as a polyline in the cave's own (s, t) plane, one point a metre. */
type Lane = { s: number; t: number }[]

/** Every lane in a cave: its main bore, and each side gallery from its fork to its pocket's centre. */
function lanesOf(c: CavernPlacement): Lane[] {
  const [s0, s1] = laneSpan(c)
  const main: Lane = []
  for (let s = s0; s <= s1 + 1e-6; s += 1) main.push({ s, t: centreline(c, s) })
  const lanes = [main]
  for (const b of c.branches ?? []) {
    const lane: Lane = []
    for (let u = 0; u <= b.length + 1e-6; u += 1) lane.push({ s: b.startS + u * b.dirS, t: b.startT + u * b.dirT })
    lanes.push(lane)
  }
  return lanes
}

/** Plan distance (m) from (s, t) to the nearest lane's centre line; inside a turnaround room, under LANE_HALF. */
function laneDistance(c: CavernPlacement, lanes: readonly Lane[], s: number, t: number): number {
  const room = chamberTurnRoom(c)
  let best = room ? Math.hypot(s - room.s, t - room.t) - TURN_ROOM_RADIUS + LANE_HALF : Infinity
  for (const lane of lanes) {
    for (let i = 0; i + 1 < lane.length; i++) {
      const p = lane[i], q = lane[i + 1]
      const ds = q.s - p.s, dt = q.t - p.t, len2 = ds * ds + dt * dt
      const k = len2 > 0 ? Math.max(0, Math.min(1, ((s - p.s) * ds + (t - p.t) * dt) / len2)) : 0
      const d = Math.hypot(s - p.s - k * ds, t - p.t - k * dt)
      if (d < best) best = d
    }
  }
  return best
}

/**
 * Leviathan steering (src/vehicles/cyber/Cyber.ts, LEVIATHAN_WHEELS and its build): front axle
 * at z = -2.061 steering 27 degrees, trailing rear axle at z = +2.8325 steering 9 degrees the
 * other way. The body turns about a point on its axis (PIVOT_Z) at TURN_RADIUS from the centre.
 */
const FRONT_AXLE_Z = -2.061, REAR_AXLE_Z = 2.8325, FRONT_STEER = 27, REAR_STEER = 9
const TURN_RADIUS = (REAR_AXLE_Z - FRONT_AXLE_Z) / (Math.tan(FRONT_STEER * Math.PI / 180) + Math.tan(REAR_STEER * Math.PI / 180))
const PIVOT_Z = FRONT_AXLE_Z + TURN_RADIUS * Math.tan(FRONT_STEER * Math.PI / 180)
/** Body centre ahead of the pivot (m): the drawn body runs z = -3.2 (nose) to +4.0. */
const BODY_AHEAD = PIVOT_Z - (LEVIATHAN_SHAPE.stations[0].z + LEVIATHAN_SHAPE.stations[LEVIATHAN_SHAPE.stations.length - 1].z) / 2

interface Obstacle { x: number; z: number; y: number; top: number; radius: number; what: string }

/** Every placed object that can stand on or over the ground, from each system that places one. */
function placedObstacles(data: TerrainData, ground: HeightSampler, sea: number): Obstacle[] {
  const out: Obstacle[] = []
  const T = data.trees
  for (let i = 0; i < T.length; i += TREE_STRIDE) {
    const scale = T[i + 3]
    out.push({ x: T[i], y: T[i + 1], z: T[i + 2], top: T[i + 1] + 4 * scale, radius: scale * SceneryCatalog.tree.radius, what: 'tree' })
  }
  const reef = buildBenthicLayout(data, sea)
  for (let i = 0; i < reef.instances.length; i += BENTHIC_STRIDE) {
    // x, y, z, scale, yaw, kind, girth
    const x = reef.instances[i], y = reef.instances[i + 1], z = reef.instances[i + 2]
    out.push({ x, y, z, top: y + reef.instances[i + 3], radius: reef.instances[i + 6], what: 'reef' })
  }
  for (const b of reef.colliders) out.push({ x: b.x, y: b.y, z: b.z, top: b.y + 2 * b.scale, radius: b.girth, what: 'reef boulder' })
  const life = buildSeabedLifeLayout(data, sea, Math.round(worldSeaKind.value), false, true)
  for (const k of life.kelp) out.push({ x: k.x, y: k.y, z: k.z, top: k.y + k.height, radius: 0.4, what: 'kelp' })
  for (const k of life.cobbles) out.push({ x: k.x, y: k.y, z: k.z, top: k.y + k.scaleY, radius: k.scaleXZ, what: 'seabed cobble' })
  for (const k of life.seaweed) out.push({ x: k.x, y: k.y, z: k.z, top: k.y + 1.5, radius: 0.3, what: 'seaweed' })
  for (const v of life.vents) out.push({ x: v.x, y: v.y, z: v.z, top: v.y + v.height, radius: 1.5, what: 'seabed-life vent' })
  const sunken = buildSunkenLayout(data, sea)
  for (const s of sunken) out.push({ x: s.x, y: s.y - 4, z: s.z, top: s.y + 30, radius: s.radius, what: 'sunken structure' })
  for (const v of placeThermalVents(data, ground, sea, structuralOccupancy(data, sunken))) {
    out.push({ x: v.x, y: v.y, z: v.z, top: v.y + v.height, radius: 1.5, what: 'thermal vent' })
  }
  for (const r of plantMarsRocks(data, ground)) out.push({ x: r.x, y: r.y, z: r.z, top: r.y + 2 * r.sy, radius: r.radius, what: 'mars rock' })
  for (const s of buildSpaceCrabLayout(data, sea, Math.round(worldSeaKind.value))) {
    out.push({ x: s.homeX, y: s.y, z: s.homeZ, top: s.y + 1, radius: 1.2 * s.scale, what: 'space crab' })
  }
  const liquidTop = (x: number, z: number) => (data.lava ? lavaSurfaceAt(data.lava, x, z, sea) : sea)
  const wet = (x: number, z: number) => ground.heightAt(x, z) <= liquidTop(x, z)
  const n = new THREE.Vector3()
  const slopeAt = (x: number, z: number) => 1 - ground.normalAt(x, z, n).y
  const grottos = buildGrottoLayout(data, (x, z) => ground.heightAt(x, z), slopeAt, liquidTop, wet, 1, 0, 1)
  for (const g of grottos) {
    for (const p of g.plants) out.push({ x: p.x, y: p.y, z: p.z, top: p.y + 2 * p.scale, radius: 0.5 * p.scale, what: 'grotto mushroom' })
  }
  const succ = buildMixedSucculentLayout(data, ground, liquidTop, wet, grottos.map(g => ({ x: g.x, z: g.z })))
  // The trunk is solid; a vehicle passes under a canopy that clears it (minCanopyClearY).
  for (const p of [...succ.paddles, ...succ.rosettes]) out.push({ x: p.x, y: p.y, z: p.z, top: p.y + 3, radius: p.trunkRadius, what: 'succulent' })
  // Lava bank stones, planted on every lava river and pool bank with the cave guard volcanics.ts gives them.
  const hot = data.settings.kind === KIND_VOLCANIC
  const banks = {
    // Rivers of water, or of ice, have no such banks (volcanics.ts, `flowsAreLava`).
    strips: hot ? data.lava.rivers.map(r => ({ points: r.points, half: (r.width + 1.5) * 0.5 })) : [],
    discs: hot ? [...data.lava.pools, ...(data.lava.lake ? [data.lava.lake] : [])].map(p => ({ x: p.x, z: p.z, radius: p.radius, surface: p.surface })) : [],
    worldSize: data.size,
  }
  const bankGround = { size: data.size, heightAt: (x: number, z: number) => ground.heightAt(x, z), roadDistanceAt: () => 1e6, blocked: (x: number, z: number) => nearCavern(data, x, z, 4) }
  for (const st of plantBankStones(banks, bankGround, data.seed)) {
    out.push({ x: st.x, y: st.y, z: st.z, top: st.y + st.sy, radius: Math.max(st.sx, st.sz) * 0.55, what: 'lava bank stone' })
  }
  for (const f of fernSites(ground).flat()) out.push({ x: f.x, y: f.y, z: f.z, top: f.y + 1.5 * f.scale, radius: 0.8 * f.scale, what: 'fern' })
  return out
}

/** Obstacles on the actual cave floor and ceiling. */
function caveObstacles(data: TerrainData, c: CavernPlacement, volume: ReturnType<typeof buildCavernVolume>): Obstacle[] {
  const out: Obstacle[] = []
  const plan = planCavernWonders(data, c, volume)
  for (const lod of [0, 1, 2] as const) {
    const g = buildCavernWondersGeometry(plan, lod)
    for (let k = 0; k < g.positions.length; k += 3) {
      const x = g.positions[k] + c.centreX, y = g.positions[k + 1], z = g.positions[k + 2] + c.centreZ
      out.push({ x, y, z, top: y, radius: 0, what: 'dripstone' })
    }
  }
  if (c.magmaPool) {
    const mp = c.magmaPool
    out.push({ x: mp.x, y: mp.surface - 2, z: mp.z, top: mp.surface + 1, radius: mp.radius, what: 'magma pool' })
  }
  return out
}

function kindOf(c: CavernPlacement): string {
  const sea = c as CavernPlacement & { submerged?: boolean; coastalGrotto?: boolean }
  if (sea.submerged) return 'submarine cave'
  if (sea.coastalGrotto) return 'coastal grotto'
  return c.kind ?? (c.through ? 'through-tunnel' : 'cavern')
}

/** Every blocked point along one cave's lanes, and every room it cannot turn in, as readable strings. */
function laneFaults(data: TerrainData, ground: HeightSampler, c: CavernPlacement, placed: readonly Obstacle[], turnRooms: string[]): string[] {
  const faults: string[] = []
  const volume = buildCavernVolume(data, c, 1)
  const label = `${kindOf(c)} at (${c.x.toFixed(0)}, ${c.z.toFixed(0)})`
  const lanes = lanesOf(c)
  const obstacles = [...placed, ...caveObstacles(data, c, volume)]

  const physics = createWorld(9.81)
  try {
    // The rock alone where the game cuts the mouth out of the hill itself (#705): the copy of the hill
    // this list starts with is not there, and on a cliff its 4 m cells hang down across the doorway.
    const vertices = volume.collider.vertices
    const indices = isRealHoleEligible(c) ? volume.collider.indices.slice(volume.ground.indices.length) : volume.collider.indices
    physics.createCollider(
      RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setTranslation(c.centreX, 0, c.centreZ),
    )
    physics.step()
    // Two boxes: the full-width body up to its shoulder, and the cabin up to its roof.
    const body = new RAPIER.Cuboid(LANE_HALF, (LEV_SHOULDER - UNDER_GAP) / 2, LEV_HALF_L)
    const cabin = new RAPIER.Cuboid(CABIN_HALF, (LANE_TOP - LEV_SHOULDER) / 2 + 0.01, LEV_HALF_L)
    const filter = groups(GROUP_ALL, GROUP_TERRAIN)
    const a = { x: 0, z: 0 }, b = { x: 0, z: 0 }, m = { x: 0, z: 0 }
    /** True where a Leviathan-sized box centred at world (x, z), heading yaw, touches carved rock. */
    const blockedAt = (x: number, z: number, yaw: number): boolean => {
      const fx = Math.sin(yaw), fz = Math.cos(yaw)
      // The body rides on the highest of its ends and middle, so a crest or dip does not read as rock.
      const floor = Math.max(ground.heightAt(x - fx * LEV_HALF_L, z - fz * LEV_HALF_L), ground.heightAt(x + fx * LEV_HALF_L, z + fz * LEV_HALF_L), ground.heightAt(x, z))
      const rot = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }
      return Boolean(physics.intersectionWithShape({ x, y: floor + (LEV_SHOULDER + UNDER_GAP) / 2, z }, rot, body, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter))
        || Boolean(physics.intersectionWithShape({ x, y: floor + (LANE_TOP + LEV_SHOULDER) / 2, z }, rot, cabin, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter))
    }

    // 1. The carved rock: a Leviathan box at every metre of every lane touches no collider triangle.
    const half = Math.ceil(LEV_HALF_L)
    lanes.forEach((lane, li) => {
      // A branch is entered from its parent's bore: its body starts at the fork, not before it.
      for (let i = half; i + half < lane.length; i++) {
        const p = lane[i - half], q = lane[i + half], o = lane[i]
        toWorld(c, p.s, p.t, a); toWorld(c, q.s, q.t, b); toWorld(c, o.s, o.t, m)
        if (blockedAt(m.x, m.z, Math.atan2(b.x - a.x, b.z - a.z))) {
          faults.push(`${label}: carved rock in ${li ? `branch ${li}` : 'the lane'} at s=${o.s.toFixed(0)} t=${o.t.toFixed(0)}`)
        }
      }
    })

    // 2. Room to turn: the Leviathan turns round in every dead-end chamber and branch pocket in a
    // few full-lock moves, forward and back, without touching rock or anything placed. Submerged, it
    // drives the bed; the Hovercraft sub, which swims there too, turns on its own axis.
    const rooms: { s: number; t: number; dirS: number; dirT: number; what: string; held: boolean }[] = []
    if (hasChamber(c) && !c.through) {
      const cs = chamberCentreS(c)
      rooms.push({ s: cs, t: centreline(c, cs), dirS: 1, dirT: 0, what: 'chamber', held: true })
    }
    for (const [bi, br] of (c.branches ?? []).entries()) {
      rooms.push({ s: br.startS + br.dirS * br.length, t: br.startT + br.dirT * br.length, dirS: br.dirS, dirT: br.dirT, what: `branch ${bi + 1} pocket`, held: true })
    }
    for (const room of rooms) {
      toWorld(c, room.s, room.t, a)
      toWorld(c, room.s + room.dirS, room.t + room.dirT, b)
      const turned = turnsRound(a.x, a.z, Math.atan2(b.x - a.x, b.z - a.z), blockedAt, obstacles, ground)
      const line = `${label}: ${room.what} ${turned ? 'turns round' : `has no room to turn (stopped by ${turnBlocker.what})`}`
      turnRooms.push(line)
      if (!turned && room.held) faults.push(line)
    }
    // 3. The forks: from the main bore the Leviathan turns at full lock into each branch, and from
    // its pocket turns back out toward the mouth, starting the turn wherever it fits.
    for (const [bi, br] of (c.branches ?? []).entries()) {
      const yawOf = (ds: number, dt: number) => {
        toWorld(c, br.startS, br.startT, a); toWorld(c, br.startS + ds, br.startT + dt, b)
        return Math.atan2(b.x - a.x, b.z - a.z)
      }
      const local = { s: 0, t: 0 }
      // Into the branch: from the bore a body length and more before the fork, heading down the bore.
      const s0 = br.startS - 2 * LEV_HALF_L - 6
      toWorld(c, s0, centreline(c, s0), a); toWorld(c, s0 + 1, centreline(c, s0 + 1), b)
      const inTo = forkDrive(a.x, a.z, Math.atan2(b.x - a.x, b.z - a.z), yawOf(br.dirS, br.dirT), blockedAt, (x, z) => {
        toLocal(c, x, z, local)
        const u = (local.s - br.startS) * br.dirS + (local.t - br.startT) * br.dirT
        const v = -(local.s - br.startS) * br.dirT + (local.t - br.startT) * br.dirS
        return u >= LEV_HALF_L + 2 && u <= br.length && Math.abs(v) < br.halfWidth - LANE_HALF
      })
      // Back out: from the pocket's centre, heading back up the gallery, until heading for the mouth.
      const ex = br.startS + br.dirS * br.length, et = br.startT + br.dirT * br.length
      toWorld(c, ex, et, a); toWorld(c, ex - br.dirS, et - br.dirT, b)
      const outOf = forkDrive(a.x, a.z, Math.atan2(b.x - a.x, b.z - a.z), yawOf(-1, 0), blockedAt, (x, z) => {
        toLocal(c, x, z, local)
        return local.s < br.startS - LEV_HALF_L && Math.abs(local.t - centreline(c, local.s)) < c.tunnelHalf - LANE_HALF
      })
      if (!inTo) faults.push(`${label}: no full-lock turn into branch ${bi + 1} from the bore`)
      if (!outOf) faults.push(`${label}: no full-lock turn out of branch ${bi + 1} toward the mouth`)
    }
  } finally {
    physics.free()
  }

  // 4. Placed objects: none reaches into a lane's plan footprint between its floor and top.
  const local = { s: 0, t: 0 }
  const reach = c.clearRadius + 30
  for (const o of obstacles) {
    const dx = o.x - c.centreX, dz = o.z - c.centreZ
    if (dx * dx + dz * dz > reach * reach) continue
    toLocal(c, o.x, o.z, local)
    if (laneDistance(c, lanes, local.s, local.t) >= LANE_HALF + o.radius) continue
    const g = ground.heightAt(o.x, o.z)
    if (o.top < g + UNDER_GAP || o.y >= g + LANE_TOP) continue
    if (faults.some(f => f.startsWith(`${label}: ${o.what} in`))) continue
    faults.push(`${label}: ${o.what} in a lane at s=${local.s.toFixed(1)} t=${local.t.toFixed(1)} r=${o.radius.toFixed(1)}`)
  }
  return faults
}

/** A spring's cave (#819) has no lane; spring-cave-drive-819 drives it. Nothing placed may stand on its floor or before its door. */
function springFaults(data: TerrainData, ground: HeightSampler, c: SpringCave, placed: readonly Obstacle[]): string[] {
  const m = c.mouths![0], faults: string[] = []
  for (const o of placed) {
    const dx = o.x - m.x, dz = o.z - m.z, out = dx * m.outX + dz * m.outZ, side = Math.abs(dz * m.outX - dx * m.outZ)
    const before = out > 0 && out < 12 && side < LANE_HALF + o.radius
    const within = solvedPlanAt(c.solved, o.x, o.z) < o.radius && o.y < ground.heightAt(o.x, o.z) - 1
    if (before || within) faults.push(`spring cave at (${m.x.toFixed(0)}, ${m.z.toFixed(0)}): ${o.what} ${within ? 'on its floor' : `${out.toFixed(0)} m before its door`}`)
  }
  return faults
}

/**
 * Drive forward: straight for some distance, then at full lock (either way) until heading `target`,
 * then straight until `arrived` says the body is where it should be. Tries every turning point a
 * half metre apart along the first straight; true if any path never touches rock.
 */
function forkDrive(
  x: number, z: number, yaw: number, target: number,
  blockedAt: (x: number, z: number, yaw: number) => boolean,
  arrived: (x: number, z: number) => boolean,
): boolean {
  const STEP = 0.25
  // How far the first straight run gets before rock stops it: no turn can start beyond that.
  let reach = 0
  while (reach < 40 && !blockedAt(x + Math.sin(yaw) * reach, z + Math.cos(yaw) * reach, yaw)) reach += STEP
  if (reach === 0) return false
  for (let first = 0; first < reach; first += 0.5) {
    for (const side of [1, -1]) {
      let bx = x + Math.sin(yaw) * first, bz = z + Math.cos(yaw) * first, h = yaw
      let ok = true
      // The turn, about the pivot, until the heading reaches the target.
      let px = bx - Math.sin(h) * BODY_AHEAD, pz = bz - Math.cos(h) * BODY_AHEAD
      let turned = 0
      const diff = () => Math.atan2(Math.sin(target - h), Math.cos(target - h))
      while (ok && Math.abs(diff()) > STEP / TURN_RADIUS && turned < Math.PI * 1.1) {
        if (Math.sign(diff()) !== side) { ok = false; break }
        const cx = px + Math.cos(h) * TURN_RADIUS * side, cz = pz - Math.sin(h) * TURN_RADIUS * side
        const nh = h + (STEP / TURN_RADIUS) * side
        px = cx - Math.cos(nh) * TURN_RADIUS * side; pz = cz + Math.sin(nh) * TURN_RADIUS * side; h = nh
        turned += STEP / TURN_RADIUS
        bx = px + Math.sin(h) * BODY_AHEAD; bz = pz + Math.cos(h) * BODY_AHEAD
        if (blockedAt(bx, bz, h)) ok = false
      }
      if (!ok) continue
      // The straight run out of the turn, until the body is home.
      for (let d = 0; d <= 30; d += STEP) {
        const qx = bx + Math.sin(h) * d, qz = bz + Math.cos(h) * d
        if (blockedAt(qx, qz, h)) break
        if (arrived(qx, qz)) return true
      }
    }
  }
  return false
}

/**
 * A three-point turn, and as many more moves as it takes up to eight, inside the turnaround room
 * (TURN_ROOM_RADIUS round the start): full lock forward one way, then back the other, each move
 * until the room's edge, rock or a placed object stops it. True once the heading has come round
 * by 170 degrees or more.
 */
/** What stopped the last move of the last turn tried, for the failure message. */
const turnBlocker = { what: '' }

function turnsRound(
  x: number, z: number, yaw: number,
  blockedAt: (x: number, z: number, yaw: number) => boolean,
  obstacles: readonly Obstacle[], ground: HeightSampler,
): boolean {
  const near = obstacles.filter(o => Math.hypot(o.x - x, o.z - z) < 30)
  const hits = (bx: number, bz: number, h: number): boolean => {
    const fx = Math.sin(h), fz = Math.cos(h)
    // The whole body stays inside the room the chamber reserves for turning.
    for (const a of [-LEV_HALF_L, LEV_HALF_L]) {
      for (const b of [-LANE_HALF, LANE_HALF]) {
        if (Math.hypot(bx + fx * a + fz * b - x, bz + fz * a - fx * b - z) > TURN_ROOM_RADIUS) { turnBlocker.what = 'the room\'s edge'; return true }
      }
    }
    if (blockedAt(bx, bz, h)) { turnBlocker.what = 'rock'; return true }
    for (const o of near) {
      const dx = o.x - bx, dz = o.z - bz
      const along = dx * fx + dz * fz, across = dx * fz - dz * fx
      if (Math.abs(along) > LEV_HALF_L + o.radius || Math.abs(across) > LANE_HALF + o.radius) continue
      const g = ground.heightAt(o.x, o.z)
      if (o.top >= g + UNDER_GAP && o.y < g + LANE_TOP) { turnBlocker.what = o.what; return true }
    }
    return false
  }
  // Pivot position from the body centre: the pivot sits BODY_AHEAD behind it along the heading.
  let px = x - Math.sin(yaw) * BODY_AHEAD, pz = z - Math.cos(yaw) * BODY_AHEAD, h = yaw
  if (hits(x, z, h)) return false
  const start = yaw
  const STEP = 0.25
  for (let move = 0; move < 8; move++) {
    const dir = move % 2 === 0 ? 1 : -1 // forward on even moves, back on odd
    const side = dir // forward turning left, backing turning right: both turn the heading the same way
    let moved = 0
    for (let k = 0; k < 400; k++) {
      const dh = (STEP / TURN_RADIUS) * side
      // The pivot runs on a circle of TURN_RADIUS about the turn centre beside it.
      const cx = px + Math.cos(h) * TURN_RADIUS * side, cz = pz - Math.sin(h) * TURN_RADIUS * side
      const nh = h + dh * dir
      const npx = cx - Math.cos(nh) * TURN_RADIUS * side, npz = cz + Math.sin(nh) * TURN_RADIUS * side
      const bx = npx + Math.sin(nh) * BODY_AHEAD, bz = npz + Math.cos(nh) * BODY_AHEAD
      if (hits(bx, bz, nh)) break
      px = npx; pz = npz; h = nh; moved++
      const turnedBy = Math.abs(Math.atan2(Math.sin(h - start), Math.cos(h - start)))
      if (turnedBy >= (170 * Math.PI) / 180) return true
    }
    if (moved === 0 && move > 0) return false
  }
  return false
}

/** Worlds that between them hold every cave kind phases 1 to 4 place, the Moon's lava tubes included. */
const WORLDS: readonly [string, number][] = [
  ['archipelago', 8526], ['alpine', 373048], ['volcanic', 1], ['moon', 1], ['badlands', 3],
  ['archipelago', 7], ['alpine', 7], ['volcanic', 3], ['volcanic', 4], ['volcanic', 7],
  ['ice', 7], ['desert', 7], ['swamp', 7], ['ares', 1],
]
/** The first row blocks a beta; the rest run with the long sweeps, with the every-kind check (#1103). */
const BLOCKING_WORLDS = 5

describe('every cave keeps a clear lane for the widest vehicle (#705)', () => {
  it('the lane the caves are built to keep is wide enough for the widest vehicle', () => {
    expect(LANE_HALF).toBeLessThanOrEqual(CLEAR_LANE_HALF)
    expect(LANE_TOP).toBeLessThanOrEqual(CLEAR_LANE_TOP)
  })
  const kinds = new Set<string>()
  for (const [i, [planet, seed]] of WORLDS.entries()) {
    it.runIf(LONG_SWEEPS || i < BLOCKING_WORLDS)(sweepName(i >= BLOCKING_WORLDS, `${planet} ${seed}`), () => {
      applyPlanet(planet, seed, { nameSeed: 1 })
      snapSeaLevel()
      params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const ground = new HeightSampler(data)
      const placed = placedObstacles(data, ground, seaLevel())
      const faults: string[] = [], turnRooms: string[] = []
      for (const c of data.caverns ?? []) {
        kinds.add(kindOf(c))
        if (c.branches?.length) kinds.add('branch')
        faults.push(...isSpringCave(c) ? springFaults(data, ground, c, placed) : laneFaults(data, ground, c, placed, turnRooms))
      }
      console.log(`${planet} ${seed} turning:\n  ${turnRooms.join('\n  ')}`)
      expect(faults, faults.join('\n')).toEqual([])
    }, 120_000)
  }
  // Without this a blocking run would pass on worlds that had lost their caves.
  it('the worlds that ran hold caves', () => { expect(kinds.size).toBeGreaterThan(0) })
  it.runIf(LONG_SWEEPS)(sweepName(true, 'the worlds above hold every cave kind'), () => {
    for (const k of ['cavern', 'through-tunnel', 'spring-outlet', 'submarine cave', 'coastal grotto', 'volcano-chamber', 'burrow', 'branch']) {
      expect([...kinds], k).toContain(k)
    }
  })
})
