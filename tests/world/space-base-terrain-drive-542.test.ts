/**
 * Every ground entry of every space base is reachable from open ground in a real world, by every
 * vehicle, at that world's own gravity (#542).
 *
 * The bug this catches: a base that cannot be entered from the world it stands in. Measured on
 * 15 December 2026: with only the plinth graded, 91 of 119 ground-entry ramps had terrain over the
 * lane at the toe, 22 by more than 2 m, and some approach slopes reached 65 degrees, while every
 * route was clean on the flat test ground. Each vehicle starts on the graded approach 22 m beyond a
 * ramp's toe, drives in along the approach lane and up the ramp to its top, on the world's real terrain
 * collider and the base's real collider as the game seats it. The lightest and the longest vehicle also
 * start at rest at the top and drive off again. The bases are the ones a default world gives a player.
 *
 * One world per planet (seed 1, or the first seed of 1 to 3 that places a base); BASE_WORLD_SEEDS
 * widens the sweep.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { anchorRampPointsToTerrain, attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'
import { APPROACH_REACH } from '../../src/world/terrain/caves/mouthApproach'
import { harness } from '../vehicles2/harness'
import { followRoute, VEHICLES, type P } from './spaceBaseDriver'

beforeAll(initPhysics)

/**
 * How far out (m) each drive starts beyond the ramp's planned toe: inside the shortest approach
 * lane the site grading makes (APPROACH_REACH), so every start is on ground the base graded. Beyond it is the
 * world's own terrain, which a Hovercraft, for one, cannot always climb.
 */
const START_OUT = APPROACH_REACH - 2

interface World { planet: string; seed: number; data: TerrainData; ground: HeightSampler; gravity: number }

function world(planet: string, seed: number): World {
  applyPlanet(planet, seed, { nameSeed: 1 })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  const gravity = Number(params.get('world.gravity')?.value ?? 9.81)
  return { planet, seed, data, ground: new HeightSampler(data), gravity }
}

function worlds(): World[] {
  const seeds = process.env.BASE_WORLD_SEEDS?.split(',').map(Number)
  const out: World[] = []
  for (const planet of RECIPE_IDS) {
    if (seeds) { for (const seed of seeds) out.push(world(planet, seed)); continue }
    for (const seed of [1, 2, 3]) {
      const w = world(planet, seed)
      // A planet with no base on any of the three still goes in, so its test can say so.
      if ((w.data.spaceBases ?? []).length || seed === 3) { out.push(w); break }
    }
  }
  return out
}

interface Entry { label: string; base: SpaceBasePlacement; points: P[] }

/** Every ground entry of a base: open ground out beyond the toe, the toe, then up the ramp. */
function entries(w: World, b: SpaceBasePlacement): Entry[] {
  const plan = b.plan ?? generateWorldSpaceBase(b.archetype, b.look, b.seed)
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw)
  const toW = (lx: number, ly: number, lz: number): P => [b.x + lx * c + lz * s, b.y + ly, b.z - lx * s + lz * c]
  const localGround = (lx: number, lz: number) => { const [x, , z] = toW(lx, 0, lz); return w.ground.heightAt(x, z) - b.y }
  const out: Entry[] = []
  plan.primitives.forEach((p, i) => {
    if (p.kind !== 'ramp' || p.openTip || (!p.groundEntry && p.points[0][1] > 1.5)) return
    // Measured from the planned toe, as the site grading measures its lanes; the game's toe apron
    // (anchorRampPointsToTerrain) may reach a few metres beyond it, and the lane stops short of it.
    const pts = p.terrainSeated ? p.points : anchorRampPointsToTerrain(p.points, p.halfWidth, localGround, p.groundEntry)
    const a = p.points[0], n = p.points[1], l = Math.hypot(a[0] - n[0], a[2] - n[2]) || 1
    const dx = (a[0] - n[0]) / l, dz = (a[2] - n[2]) / l
    const apron = Math.hypot(pts[0][0] - a[0], pts[0][2] - a[2])
    const lane: P[] = []
    for (let u = START_OUT; u > apron + 1; u -= 2) {
      const lx = a[0] + dx * u, lz = a[2] + dz * u
      lane.push(toW(lx, localGround(lx, lz), lz))
    }
    out.push({ label: `${b.archetype} ramp ${i}`, base: b, points: [...lane, ...pts.map(q => toW(q[0], q[1], q[2]))] })
  })
  return out
}

describe('every vehicle reaches every space base entry from open ground on real worlds (#542)', () => {
  for (const w of worlds()) {
    const bases = w.data.spaceBases ?? []
    it(`${w.planet} ${w.seed}: ${bases.length} base(s) at ${w.gravity} m/s²`, () => {
      const faults: string[] = []
      expect(bases.length, 'a default world without a base').toBeGreaterThan(0)
      for (const b of bases) {
        const c = Math.cos(b.yaw), s = Math.sin(b.yaw)
        const localGroundY = (lx: number, lz: number) => w.ground.heightAt(b.x + lx * c + lz * s, b.z - lx * s + lz * c) - b.y
        const built = buildSpaceBaseGeometry(b.plan ?? generateWorldSpaceBase(b.archetype, b.look, b.seed), 1, true, localGroundY)
        for (const e of entries(w, b)) {
          const back = { label: `${e.label} (back)`, points: [...e.points].reverse() }
          for (const [kind, config, name, route] of [
            ...VEHICLES.map(v => [...v, e] as const),
            ...VEHICLES.filter(v => v[2] === 'Buggy' || v[2] === 'Leviathan').map(v => [...v, back] as const),
          ]) {
            const h = harness(w.gravity, false)
            createTerrainCollider(h.world, w.data, b.x, b.z)
            attachSpaceBaseCollider(h.world, built, { x: b.x, y: b.y, z: b.z }, b.yaw)
            const terrain = h.terrain as unknown as Record<string, unknown>
            terrain.size = w.data.size
            terrain.heightAt = (x: number, z: number) => w.ground.heightAt(x, z)
            terrain.normalAt = (x: number, z: number, o: THREE.Vector3) => w.ground.normalAt(x, z, o)
            terrain.liquidHeightAt = () => -Infinity
            terrain.liquidKindAt = () => null
            const res = followRoute(h, route.points, route.label, kind, config, w.gravity)
            h.world.free()
            if (res) faults.push(`${name} on ${route.label}: ${res}`)
          }
        }
      }
      expect(faults, faults.join('\n')).toEqual([])
    }, 900_000)
  }
})
