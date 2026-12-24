/**
 * The narrowest, the widest and the tallest wheeled vehicles drive into every spring cave a road
 * vehicle can reach, as far as its pool, and out again (#819).
 *
 * The bug this catches: a cave that lets a vehicle in and not out (a crest its belly hangs on, a
 * mud wall behind its bumper, a boulder in the door), or one nobody can enter. Real wheels run on
 * the real ground with its holes cut and on the cave's own collider, and float in its water.
 * The caves have no centre line, so cave-drive-through-705 cannot drive them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, GROUP_ALL, GROUP_TERRAIN, groups } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { springPoolAt } from '../../src/world/terrain/caves/springCaves'
import { isSpringCave, springWay } from '../world/springWay'
import { harness } from './harness'

beforeAll(initPhysics)
afterAll(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }); params.set(terrainCaves.def.id, terrainCaves.def.default); snapSeaLevel() })

const VEHICLES: readonly [VehicleKind, number, string][] = [['buggy', 0, 'Buggy'], ['cyber', 3, 'Leviathan'], ['omega', 0, 'Omega']]
/** Three hills of Alpine rock, two of the Tropic's, the Mire's low ground. */
const WORLDS: readonly [string, number][] = [['alpine', 894493], ['archipelago', 751482], ['swamp', 3]]
/** Simulated seconds in and out; a careful driver takes 16 to 24. */
const SECONDS = 60

describe('spring caves let a vehicle in and out again (#819)', () => {
  for (const [planet, seed] of WORLDS) {
    it(`${planet} ${seed}`, () => {
      applyPlanet(planet, seed, { fresh: true, nameSeed: 1 }); snapSeaLevel(); params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data); applyRealHoleOpenings(data)
      const ground = new HeightSampler(data), heightAt = (x: number, z: number) => ground.heightAt(x, z)
      const gravity = Number(params.get('world.gravity')?.value ?? 9.81)
      const faults: string[] = []
      let driven = 0
      for (const [i, c] of data.caverns!.filter(isSpringCave).entries()) {
        const way = springWay(data, c, heightAt)?.reverse()
        if (!way) continue
        const { vertices, indices } = buildCavernVolume(data, c, 1).collider
        for (const [kind, config, name] of VEHICLES) {
          const h = harness(gravity, false)
          createTerrainColliders(h.world, data, c.x, c.z)
          h.world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(c.centreX, 0, c.centreZ))
          Object.assign(h.terrain, {
            size: data.size, heightAt,
            normalAt: (x: number, z: number, out: THREE.Vector3) => ground.normalAt(x, z, out),
            supportBelow: (x: number, y: number, z: number) => supportBelowAt(data, x, y, z, heightAt(x, z)).y,
            liquidHeightAt: (x: number, z: number) => springPoolAt(data.caverns!, x, z)?.surface ?? -Infinity,
            liquidKindAt: (x: number, z: number) => springPoolAt(data.caverns!, x, z) ? 'water' : null,
          })
          const input = new Input(new EventTarget() as unknown as Window), game = h.game as unknown as { input: Input; time: number }
          game.input = input; game.time = 0
          const [x0, y0, z0] = way[0], [x1, , z1] = way[Math.min(way.length - 1, 12)], start = new THREE.Vector3(x0, y0 + 1.5, z0)
          const v = createVehicle(h.game, h.terrain, kind, start, 0, config, false)
          v.isLocal = true
          const heading = () => { const q = v.body.rotation(); return Math.atan2(-(2 * (q.x * q.z + q.w * q.y)), -(1 - 2 * (q.x * q.x + q.y * q.y))) }
          v.teleport(start, Math.atan2(x1 - x0, z1 - z0) - heading())
          h.step(v, 60)
          let inward = true, out = false, gear = 1, held = 0, lastX = 0, lastZ = 0
          for (let t = 0; t < SECONDS * 50 && !out; t++) {
            const p = v.body.translation(), speed = v.body.linvel()
            let on = 0, near = Infinity
            for (const [k, [x, , z]] of way.entries()) { const d = (x - p.x) ** 2 + (z - p.z) ** 2; if (d < near) { near = d; on = k } }
            if (inward && on >= way.length - 6) inward = false
            else if (!inward && on <= 6) out = true
            const [gx, , gz] = way[Math.max(0, Math.min(way.length - 1, on + (inward ? 12 : -12)))]
            const turn = Math.atan2(gx - p.x, gz - p.z) - heading(), err = Math.atan2(Math.sin(turn), Math.cos(turn))
            // A driver backs up when the way is behind them or nothing moves, and goes on when it is ahead.
            if (held-- <= 0) {
              if (Math.hypot(p.x - lastX, p.z - lastZ) < 0.35) gear = -gear
              else if (Math.abs(err) < 1) gear = 1
              else if (Math.abs(err) > 2.2) gear = -1
              lastX = p.x; lastZ = p.z; held = 60
            }
            const steer = gear > 0 ? -err * 2.5 : Math.abs(err) > 1.6 ? (err > 0 ? err - Math.PI : err + Math.PI) * 2.5 : err * 2.5
            input.state.x = Math.max(-1, Math.min(1, steer))
            input.state.y = Math.hypot(speed.x, speed.z) < (inward ? 6 : 5) ? gear : 0
            h.step(v); game.time += 0.02
          }
          if (!out) faults.push(`${name}, cave ${i}: ${inward ? 'never reached the pool' : 'reached the pool and never came out'}`)
          driven++
          h.world.free()
        }
      }
      expect(faults, faults.join('\n')).toEqual([])
      expect(driven).toBeGreaterThanOrEqual(2 * VEHICLES.length)
    }, 120_000)
  }
})
