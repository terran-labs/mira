/**
 * Every cave keeps a clear lane (#705, the owner, 14 December 2026: "You put a rock right in the
 * middle of this tunnel. How am I supposed to navigate it?").
 *
 * The bug this catches: something placed by any system (the cave's own rock, a chamber pillar, a
 * magma pool, crystals, an Easter egg, trees, reef boulders, kelp, vents, crabs, succulents, ferns,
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
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LEVIATHAN_DRAWING_GROUND, LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import {
  CLEAR_LANE_HALF, CLEAR_LANE_TOP, type CavernPlacement, centreline, chamberCentreS, floorAt, hasChamber, toLocal, toWorld, tunnelEndS,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { buildCavernCrystalData, createCrystalClusterGeometry } from '../../src/world/terrain/caves/cavernCrystals'
import { buildGrottoEasterEggGeometry, grottoEasterEggPlacement } from '../../src/world/terrain/caves/grottoEasterEggs'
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

beforeAll(initPhysics)
afterEach(() => { params.set(terrainCaves.def.id, terrainCaves.def.default) })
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

const CRYSTAL_VERTS = createCrystalClusterGeometry().getAttribute('position').array as Float32Array

/**
 * Where the lane runs in the cave's own (s) coordinate: from the outer end of the entry apron to
 * the outer end of the exit apron, or for a single-mouth cave six tenths of the way from the
 * chamber's centre to its back wall, past where its pillar stands.
 */
function laneSpan(c: CavernPlacement): [number, number] {
  if (c.through) return [-c.apron, tunnelEndS(c)]
  return [-c.apron, hasChamber(c) ? chamberCentreS(c) + 0.6 * c.chamberLong : c.length]
}

/** Plan distance (m) from (s, t) to the lane's centre line. */
function laneDistance(c: CavernPlacement, s: number, t: number): number {
  const [s0, s1] = laneSpan(c)
  const sc = s < s0 ? s0 : s > s1 ? s1 : s
  return Math.hypot(s - sc, t - centreline(c, sc))
}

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
  const banks = {
    strips: data.lava.rivers.map(r => ({ points: r.points, half: (r.width + 1.5) * 0.5 })),
    discs: [...data.lava.pools, ...(data.lava.lake ? [data.lava.lake] : [])].map(p => ({ x: p.x, z: p.z, radius: p.radius, surface: p.surface })),
    worldSize: data.size,
  }
  const bankGround = { size: data.size, heightAt: (x: number, z: number) => ground.heightAt(x, z), roadDistanceAt: () => 1e6, blocked: (x: number, z: number) => nearCavern(data, x, z, 4) }
  for (const st of plantBankStones(banks, bankGround, data.seed)) {
    out.push({ x: st.x, y: st.y, z: st.z, top: st.y + st.sy, radius: Math.max(st.sx, st.sz) * 0.55, what: 'lava bank stone' })
  }
  for (const f of fernSites(ground).flat()) out.push({ x: f.x, y: f.y, z: f.z, top: f.y + 1.5 * f.scale, radius: 0.8 * f.scale, what: 'fern' })
  return out
}

/** Objects the cave itself places: its crystals, Easter egg and magma pool. */
function caveObstacles(data: TerrainData, c: CavernPlacement, volume: ReturnType<typeof buildCavernVolume>): Obstacle[] {
  const out: Obstacle[] = []
  if (c.hasCrystals) {
    // Each cluster's drawn vertices through its instance matrix: a tip that leans into the lane counts.
    const cry = buildCavernCrystalData(data, c, volume)
    const m4 = new THREE.Matrix4(), p = new THREE.Vector3()
    for (let i = 0; i < cry.count; i++) {
      m4.fromArray(cry.matrices, i * 16)
      for (let k = 0; k < CRYSTAL_VERTS.length; k += 3) {
        p.set(CRYSTAL_VERTS[k], CRYSTAL_VERTS[k + 1], CRYSTAL_VERTS[k + 2]).applyMatrix4(m4)
        out.push({ x: p.x + c.centreX, y: p.y, z: p.z + c.centreZ, top: p.y, radius: 0, what: `cave crystal ${i}` })
      }
    }
  }
  const egg = grottoEasterEggPlacement(c)
  if (egg) {
    // The sanctum's drawn vertices, placed as createGrottoEasterEggMesh places them.
    const pos = buildGrottoEasterEggGeometry(egg).getAttribute('position')
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), egg.yaw), p = new THREE.Vector3()
    for (let k = 0; k < pos.count; k++) {
      p.fromBufferAttribute(pos, k).applyQuaternion(q)
      out.push({ x: egg.x + p.x, y: egg.y + p.y, z: egg.z + p.z, top: egg.y + p.y, radius: 0, what: 'grotto Easter egg' })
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

/** Every blocked point along one cave's lane, as readable strings. */
function laneFaults(data: TerrainData, ground: HeightSampler, c: CavernPlacement, placed: readonly Obstacle[]): string[] {
  const faults: string[] = []
  const volume = buildCavernVolume(data, c, 1)
  const label = `${kindOf(c)} at (${c.x.toFixed(0)}, ${c.z.toFixed(0)})`

  // 1. The carved rock: a Leviathan box at every metre of the lane touches no collider triangle.
  const physics = createWorld(9.81)
  try {
    physics.createCollider(
      RAPIER.ColliderDesc.trimesh(volume.collider.vertices, volume.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setTranslation(c.centreX, 0, c.centreZ),
    )
    physics.step()
    const box = new RAPIER.Cuboid(LANE_HALF, (LANE_TOP - UNDER_GAP) / 2, LEV_HALF_L)
    const filter = groups(GROUP_ALL, GROUP_TERRAIN)
    const [s0, s1] = laneSpan(c)
    const a = { x: 0, z: 0 }, b = { x: 0, z: 0 }, m = { x: 0, z: 0 }
    // The body's centre runs from one half length inside each end of the lane.
    for (let s = s0 + LEV_HALF_L; s <= s1 - LEV_HALF_L + 1e-6; s += 1) {
      toWorld(c, s - LEV_HALF_L, centreline(c, s - LEV_HALF_L), a)
      toWorld(c, s + LEV_HALF_L, centreline(c, s + LEV_HALF_L), b)
      toWorld(c, s, centreline(c, s), m)
      // The body rides on the highest of its ends and middle, so a crest or dip does not read as rock.
      const floor = Math.max(ground.heightAt(a.x, a.z), ground.heightAt(b.x, b.z), ground.heightAt(m.x, m.z))
      const yaw = Math.atan2(b.x - a.x, b.z - a.z)
      const rot = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }
      const pos = { x: (a.x + b.x) / 2, y: floor + (LANE_TOP + UNDER_GAP) / 2, z: (a.z + b.z) / 2 }
      if (physics.intersectionWithShape(pos, rot, box, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)) {
        faults.push(`${label}: carved rock in the lane at s=${s.toFixed(0)}`)
      }
    }
  } finally {
    physics.free()
  }

  // 2. Placed objects: none reaches into the lane's plan footprint between its floor and top.
  const local = { s: 0, t: 0 }
  const reach = c.clearRadius + 30
  for (const o of [...placed, ...caveObstacles(data, c, volume)]) {
    const dx = o.x - c.centreX, dz = o.z - c.centreZ
    if (dx * dx + dz * dz > reach * reach) continue
    toLocal(c, o.x, o.z, local)
    const d = laneDistance(c, local.s, local.t)
    if (d >= LANE_HALF + o.radius) continue
    const [s0, s1] = laneSpan(c)
    const floor = floorAt(c, Math.max(s0, Math.min(s1, local.s)))
    const laneFloor = Math.min(floor, ground.heightAt(o.x, o.z))
    if (o.top < laneFloor + UNDER_GAP || o.y >= Math.max(floor, ground.heightAt(o.x, o.z)) + LANE_TOP) continue
    if (faults.some(f => f.startsWith(`${label}: ${o.what} in`))) continue
    faults.push(`${label}: ${o.what} in the lane at s=${local.s.toFixed(1)} t=${(local.t - centreline(c, local.s)).toFixed(1)} r=${o.radius.toFixed(1)}`)
  }
  return faults
}

/** Worlds that between them hold every cave kind phases 1 to 3 place, Mars and Badlands included. */
const WORLDS: readonly [string, number][] = [
  ['archipelago', 7], ['archipelago', 8526], ['alpine', 7], ['alpine', 373048],
  ['volcanic', 1], ['volcanic', 3], ['volcanic', 4], ['volcanic', 7],
  ['ice', 7], ['desert', 7], ['swamp', 7], ['ares', 1], ['badlands', 3],
]

describe('every cave keeps a clear lane for the widest vehicle (#705)', () => {
  it('the lane the caves are built to keep is wide enough for the widest vehicle', () => {
    expect(LANE_HALF).toBeLessThanOrEqual(CLEAR_LANE_HALF)
    expect(LANE_TOP).toBeLessThanOrEqual(CLEAR_LANE_TOP)
  })
  const kinds = new Set<string>()
  for (const [planet, seed] of WORLDS) {
    it(`${planet} ${seed}`, () => {
      applyPlanet(planet, seed, { nameSeed: 1 })
      snapSeaLevel()
      params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const ground = new HeightSampler(data)
      const placed = placedObstacles(data, ground, seaLevel())
      const faults: string[] = []
      for (const c of data.caverns ?? []) {
        kinds.add(kindOf(c))
        faults.push(...laneFaults(data, ground, c, placed))
      }
      expect(faults, faults.join('\n')).toEqual([])
    }, 120_000)
  }
  it('the worlds above hold every cave kind', () => {
    for (const k of ['cavern', 'through-tunnel', 'spring-outlet', 'submarine cave', 'coastal grotto', 'volcano-chamber']) {
      expect([...kinds], k).toContain(k)
    }
  })
})
