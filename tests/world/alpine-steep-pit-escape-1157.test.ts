/**
 * Alpine steep pit escape invariants (#1157).
 *
 * Bugs these catch:
 * 1. `alpineGeomorph` carving closed steep sinkholes into mountain feet (such as (-664, 992) on
 *    seed 373048, where a Buggy settled on 65-72 deg faces and could only leave in the Zorb).
 * 2. A Buggy at rest in the #1157 pit (or other former steep pits) failing to drive out under its
 *    own power with plain throttle and steering.
 */
import * as THREE from 'three/webgpu'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, createWorld, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet, decodeWorld } from '../../src/world/planets'
import { GEOMORPH } from '../../src/world/terrain/alpineGeo/geomorph'
import { alpineGeomorphPass } from '../../src/world/terrain/alpineGeo/pass'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain, shapePass, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function driveOutFromSpot(data: TerrainData, x: number, z: number): number {
  const sampler = new HeightSampler(data)
  const terrain = {
    size: data.size,
    wrapSize: data.size,
    heightAt: (px: number, pz: number) => sampler.heightAt(px, pz),
    normalAt: (px: number, pz: number, out: THREE.Vector3) => sampler.normalAt(px, pz, out),
  } as unknown as Terrain

  const settleWorld = createWorld(9.81)
  createTerrainCollider(settleWorld, data)
  const settleGame = { world: settleWorld, scene: new THREE.Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
  const probe = new MiraBuggy(settleGame, terrain, new THREE.Vector3(x, sampler.heightAt(x, z) + 1.2, z), 0)
  probe.isLocal = false
  for (let i = 0; i < 150; i++) { probe.fixedUpdate(FIXED_DT); settleWorld.step(); probe.postPhysics(FIXED_DT) }
  const sp = probe.body.translation()
  const settled = new THREE.Vector3(sp.x, sp.y, sp.z)
  settleWorld.free()

  let bestDist = 0
  for (let h = 0; h < 8; h++) {
    const yaw = (h / 8) * Math.PI * 2
    for (const steer of [0, 0.5, -0.5]) {
      const world = createWorld(9.81)
      createTerrainCollider(world, data)
      const game = { world, scene: new THREE.Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(settled.x, settled.y + 0.15, settled.z), yaw)
      buggy.isLocal = false
      for (let i = 0; i < 45; i++) { buggy.fixedUpdate(FIXED_DT); world.step(); buggy.postPhysics(FIXED_DT) }
      const p0 = buggy.body.translation()
      buggy.input.y = 1
      buggy.input.x = steer
      let maxD = 0
      for (let i = 0; i < 360; i++) {
        buggy.fixedUpdate(FIXED_DT)
        world.step()
        buggy.postPhysics(FIXED_DT)
        const p = buggy.body.translation()
        expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true)
        const d = Math.hypot(p.x - p0.x, p.z - p0.z)
        if (d > maxD) maxD = d
      }
      if (maxD > bestDist) bestDist = maxD
      world.free()
      if (bestDist >= 15) return bestDist
    }
  }
  return bestDist
}

describe('Alpine steep pit grading and Buggy escape (#1157)', () => {
  it.each([373048, 1, 4, 7, 4242])('seed %i: geomorph mountains leave zero inescapable steep local pits', seed => {
    applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
    const settings = currentTerrainSettings()
    const plain = generateTerrain(seed, settings, { passes: [shapePass] })
    const carved = generateTerrain(seed, settings, { passes: [shapePass, alpineGeomorphPass] })
    const { heights, resolution: n, cell } = carved
    const span = n - 1
    const maxStep = (GEOMORPH.pitEscapeSlope + 0.015) * cell
    let trapped = 0
    for (let j = 0; j < span; j++) {
      const row = j * n
      const up = (j === 0 ? span - 1 : j - 1) * n
      const dn = (j === span - 1 ? 0 : j + 1) * n
      for (let i = 0; i < span; i++) {
        const k = row + i
        const y = heights[k]
        if (y <= 1 || y === plain.heights[k]) continue
        const l = i === 0 ? span - 1 : i - 1
        const r = i === span - 1 ? 0 : i + 1
        const minRise = Math.min(heights[row + l] - y, heights[row + r] - y, heights[up + i] - y, heights[dn + i] - y)
        if (minRise > maxStep) trapped++
      }
    }
    expect(trapped).toBe(0)
  })

  it('Alpine 373048: Buggy drives out of the (-664, 992) pit and (-464, 816) cleft under its own power while the tall wall stays intact', () => {
    decodeWorld('alpine.373048~terrain.alpineRevision=2')
    const data = generateTerrain(373048, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    // Tall wall above the pit stays intact; only the trapped pit floor grades out.
    expect(sampler.heightAt(-594.8, 989.9)).toBeGreaterThan(155)
    expect(driveOutFromSpot(data, -664, 992)).toBeGreaterThanOrEqual(12)
    expect(driveOutFromSpot(data, -464, 816)).toBeGreaterThanOrEqual(12)
  }, 30_000)

  it('Alpine 7: Buggy drives out of the former steepest geomorph pit (936, 448) under its own power', () => {
    applyPlanet('alpine', 7, { nameSeed: 0, fresh: true })
    const data = generateTerrain(7, currentTerrainSettings())
    expect(driveOutFromSpot(data, 936, 448)).toBeGreaterThanOrEqual(12)
  }, 30_000)
})
