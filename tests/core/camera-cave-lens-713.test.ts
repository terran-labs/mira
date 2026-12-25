/**
 * Issue 713: the chase and orbit cameras saw through a cave's wall (Archipelago 8526, v26.12.1409).
 *
 * What must stay true: in every kind of cave (hillside caverns, through tunnels, spring outlets,
 * volcano chambers, lava tubes, submarine caves, coastal grottos and welded spring caves), with
 * the vehicle on the lane or in the chamber and the camera orbited through every yaw, a spread of
 * pitches and zooms, at desktop and phone aspect, the lens and all four corners of its near plane
 * are in the open cavity: reachable from the vehicle without crossing rock, and with no rock
 * between the eye and any corner or along any edge of the near plane. Checked with plain rays,
 * independent of the ball sweep the camera itself uses.
 *
 * About ten seconds (five worlds are generated): it is the one test for this class of fault, and
 * the worlds are what put the caves there. Unfixed v26.12.1500 fails it in every world.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { ChaseCamera, type CameraVehicle } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { insetRoofAt } from '../../src/world/terrain/terrainInsets'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { centreline, chamberCentreS, hasChamber, tunnelEndS, toWorld, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { isSpringCave, springWay } from '../world/springWay'
import { isCoastalGrotto, isSubmergedCavern } from '../../src/world/terrain/caves/seaCaveLayout'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
})

const QUERY = groups(GROUP_ALL, GROUP_TERRAIN)

function kindOf(c: CavernPlacement): string {
  if (isSubmergedCavern(c)) return 'submarine'
  if (isCoastalGrotto(c)) return 'grotto'
  if (c.kind && c.kind !== 'cavern') return c.kind
  return c.through ? 'through-tunnel' : 'cavern'
}

function mockVehicle(): CameraVehicle {
  const object = new THREE.Object3D()
  const ridePosition = new THREE.Object3D()
  ridePosition.position.set(0, 0.94, 0)
  object.add(ridePosition)
  return {
    kind: 'buggy', camOffset: 3, object, ridePosition,
    zorb: { active: false, radius: 0 },
    body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }) },
  } as unknown as CameraVehicle
}

/** True if rock lies on the segment a to b, from either side (a one-sided face must not hide). */
function rockBetween(world: RAPIER.World, a: THREE.Vector3, b: THREE.Vector3): boolean {
  const d = b.clone().sub(a), len = d.length()
  if (len < 1e-4) return false
  d.divideScalar(len)
  const there = new RAPIER.Ray({ x: a.x, y: a.y, z: a.z }, { x: d.x, y: d.y, z: d.z })
  const back = new RAPIER.Ray({ x: b.x, y: b.y, z: b.z }, { x: -d.x, y: -d.y, z: -d.z })
  return Boolean(world.castRay(there, len, true, undefined, QUERY) || world.castRay(back, len, true, undefined, QUERY))
}

/** The eye and the four corners of the near plane, in world space. */
function nearCorners(camera: THREE.PerspectiveCamera): THREE.Vector3[] {
  const hh = camera.near * Math.tan(camera.fov * Math.PI / 360), hw = hh * camera.aspect
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
    new THREE.Vector3(sx * hw, sy * hh, -camera.near).applyQuaternion(camera.quaternion).add(camera.position))
}

interface Spot { kind: string; at: THREE.Vector3 }

/** `springs`: the springs' own caves (#819), opened in the hill as the game opens them; otherwise every other cave. */
function buildWorld(planet: string, seed: number, springs: boolean) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  snapSeaLevel()
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  data.caverns = (data.caverns ?? []).filter(c => !c.solved === !springs)
  if (springs) applyRealHoleOpenings(data)
  const ground = new HeightSampler(data)
  const physics = createWorld(9.81)
  const look = createTerrainMaterial(), rock = createCaveRock(look)
  const scene = new THREE.Scene()
  const caverns = new Caverns(scene, physics, ground, undefined, look, rock)
  createTerrainColliders(physics, data, 0, 0)
  physics.step()
  const free = () => { caverns.dispose(); rock.dispose(); look.dispose(); physics.free() }
  return { data, ground, physics, free }
}

/** Where a vehicle can stand: on the lane just inside the portal and in the chamber (or mid-bore). */
function spots(data: ReturnType<typeof generateTerrain>, ground: HeightSampler, world: RAPIER.World): Spot[] {
  const out: Spot[] = []
  const add = (kind: string, x: number, z: number, floor = ground.heightAt(x, z)) => {
    const at = new THREE.Vector3(x, floor + 0.6, z)
    // Only where the vehicle itself would be in open space: no rock round its middle.
    const ball = new RAPIER.Ball(0.5)
    const mid = { x: at.x, y: at.y + 0.3, z: at.z }
    if (world.intersectionWithShape(mid, { x: 0, y: 0, z: 0, w: 1 }, ball, undefined, QUERY,
      undefined, undefined, (c: RAPIER.Collider) => c.shapeType() !== RAPIER.ShapeType.HeightField)) return
    out.push({ kind, at })
  }
  const w = { x: 0, z: 0 }
  const perKind = new Map<string, number>()
  for (const c of data.caverns ?? []) {
    const kind = kindOf(c)
    const n = perKind.get(kind) ?? 0
    if (n >= 2) continue
    perKind.set(kind, n + 1)
    if (isSpringCave(c)) {
      const way = springWay(data, c, (x, z) => ground.heightAt(x, z))
      if (!way) { perKind.set(kind, n); continue }
      // Afloat in its pool, and on the way out under the roof.
      for (const k of [0, way.length >> 2]) add(kind, way[k][0], way[k][2], Math.max(way[k][1], c.solved.water - 0.5))
      continue
    }
    const lane = c.portal + 4
    const deep = hasChamber(c) && !c.through ? chamberCentreS(c) : tunnelEndS(c) * 0.5
    for (const s of [lane, deep]) {
      toWorld(c, s, centreline(c, s), w)
      add(kind, w.x, w.z)
    }
  }
  return out
}

/**
 * Worlds that between them hold every cave kind: Alpine 7 and 373048 each hold all eight,
 * Archipelago 8526 is the owner's report, Volcanic 1 and Badlands 3 add other rock and seeds.
 */import { LONG_SWEEPS, sweepName } from '../longSweeps'

/** The first three block a beta; the last two run with the long sweeps, with the every-kind check. */
const BLOCKING_WORLDS = 3
const WORLDS: readonly [string, number][] = [
  ['alpine', 373048], ['archipelago', 8526], ['volcanic', 1], ['alpine', 7], ['badlands', 3],
]

describe('the chase and orbit lens stays in the open cavity in every cave (#713)', () => {
  const kinds = new Set<string>()
  for (const springs of [false, true]) for (const [i, [planet, seed]] of WORLDS.entries()) {
    it.runIf(LONG_SWEEPS || i < BLOCKING_WORLDS)(sweepName(i >= BLOCKING_WORLDS, `${planet} ${seed}${springs ? ', springs' : ''}`), () => {
      const { data, ground, physics, free } = buildWorld(planet, seed, springs)
      const seen = new Set<string>()
      let poses = 0
      try {
        const list = spots(data, ground, physics)
        const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 4000)
        const game = { camera, world: physics, input: { suspended: false } } as unknown as Game
        const terrain = {
          heightAt: (x: number, z: number) => ground.heightAt(x, z),
          viewHeightAt: (x: number, z: number, y: number) => {
            const under = supportBelowAt(data, x, y, z, ground.heightAt(x, z)).y, roof = insetRoofAt(data, x, z)
            return roof - under > 1 && y > roof - 2 ? roof : under
          },
          liquidHeightAt: () => -Infinity,
          size: data.size,
        } as unknown as Terrain
        const chase = new ChaseCamera(game, terrain)
        const veh = mockVehicle()
        const inner = chase as unknown as { yaw: number; pitch: number; shownYaw: number; shownPitch: number; distance: number; pivot: THREE.Vector3 }
        for (const spot of list) {
          seen.add(spot.kind)
          veh.object.position.copy(spot.at)
          veh.object.updateMatrixWorld(true)
          chase.setVehicle(veh)
          for (const mode of [2, 0]) {
            params.set('camera.mode', mode)
            for (const distance of [4, 9.1, 16]) {
              params.set('camera.distance', distance)
              for (const pitch of [-0.35, 0.05, 0.6]) {
                for (let y = 0; y < 8; y++) {
                  const yaw = (y / 8) * Math.PI * 2
                  camera.aspect = y % 2 ? 390 / 844 : 1280 / 720
                  inner.yaw = inner.shownYaw = yaw
                  inner.pitch = inner.shownPitch = pitch
                  inner.distance = distance
                  chase.update(1 / 60)
                  // A second, longer frame: past #554's brief pass-by window behind a thin column.
                  chase.update(0.25)
                  camera.updateMatrixWorld(true)
                  const label = `${planet} ${seed} ${spot.kind} at ${spot.at.toArray().map(v => v.toFixed(1)).join(',')} mode ${mode} d ${distance} pitch ${pitch} yaw ${yaw.toFixed(2)} aspect ${camera.aspect.toFixed(2)}`
                  const anchor = spot.at.clone().setY(spot.at.y + 0.3)
                  const eye = camera.position.clone()
                  expect(Number.isFinite(eye.x + eye.y + eye.z), label).toBe(true)
                  // Reached from the vehicle along the camera's own path, without crossing rock.
                  const pivot = inner.pivot.clone()
                  const viaPivot = !rockBetween(physics, anchor, pivot) && !rockBetween(physics, pivot, eye)
                  expect(viaPivot || !rockBetween(physics, anchor, eye), `lens behind rock: ${label}`).toBe(true)
                  const corners = nearCorners(camera)
                  for (let i = 0; i < 4; i++) {
                    expect(rockBetween(physics, eye, corners[i]), `near corner ${i} in rock: ${label}`).toBe(false)
                    expect(rockBetween(physics, corners[i], corners[(i + 1) % 4]), `near edge ${i} cuts rock: ${label}`).toBe(false)
                  }
                  poses++
                }
              }
            }
          }
        }
        chase.dispose()
      } finally {
        free()
      }
      for (const k of seen) kinds.add(k)
      console.log(`#713 ${planet} ${seed}: ${[...seen].sort().join(', ') || 'no caves'}; ${poses} poses`)
    }, 180_000)
  }
  // Every kind of enclosed space must actually have been visited, or the test proves nothing.
  it('the worlds that ran put the camera in a cave', () => { expect(kinds.size).toBeGreaterThan(0) })
  it.runIf(LONG_SWEEPS)(sweepName(true, 'the worlds above put the camera in every cave kind'), () => {
    for (const kind of ['cavern', 'through-tunnel', 'spring-outlet', 'volcano-chamber', 'lava-tube', 'submarine', 'grotto']) {
      expect([...kinds], `no ${kind} visited`).toContain(kind)
    }
  })
})
