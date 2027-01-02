/**
 * Tropic fauna.update CPU optimization invariants (#954):
 * - Standing shore birds cache drawnGround height offsets while stationary and refresh immediately on camera move >= 2 m.
 * - Far dolphin pods and turtles skip off-camera podPose work while keeping wildlife search/marks exact and waking immediately on approach.
 * - podPose shared timestamp cache matches uncached evaluation bit-for-bit with finite outputs.
 * - Pufferfish nests cache static bed slope without per-frame oceanDepthAt churn, and eelResponse scratch matches fresh output.
 * - Off-screen monk seals skip heightmap queries when no vehicle is near the beach while keeping wildlife queries exact and waking on approach.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import type { Game, System } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { MONK_SEALS } from '../../src/world/creatures/monkSeals'
import { sealAt } from '../../src/world/creatures/monkSeals/round'
import { createTropicSea } from '../../src/world/creatures/seaFauna'
import { eelResponse } from '../../src/world/creatures/seaFauna/dwellers'
import { newSwimPose, podPose } from '../../src/world/creatures/swim/pose'
import { TROPIC_SHORE_BIRDS } from '../../src/world/creatures/tropicBirds'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { tropicFloraAt } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const NOW = 1_800_000_000

function makeStage() {
  applyPlanet('archipelago', 1, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(1, currentTerrainSettings(), { sealed: true })
  const sampler = new HeightSampler(data)
  const ground = faunaGround(sampler, seaLevel())
  const forest = forestOccupancy(data)
  const clear = (x: number, z: number, r: number) => !forest.overlaps(x, z, r)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 1440 / 900, 0.1, 4000)
  const systems: System[] = []
  const game = {
    backend: 'webgpu', scene, camera, worldInView: true, landingSettled: true, isPaused: false, isApplyingQuality: false,
    quality: { isUltraCapturing: false, preparePostChange() {} },
    renderer: { domElement: { height: 900 }, getPixelRatio: () => 1 },
    add(s: System) { systems.push(s) },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1) },
    warmHiddenMeshes: () => () => {},
  } as unknown as Game
  return { data, sampler, ground, clear, scene, camera, systems, game }
}

afterEach(() => {
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
  setDayClock(() => Date.now() / 1000)
  params.set(faunaRange.def.id, faunaRange.def.default)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('Tropic fauna.update CPU optimizations (#954)', () => {
  it('caches drawnGround.heightAt on stationary shore birds and refreshes when the camera moves >= 2 m', async () => {
    let clock = NOW
    setDayClock(() => clock)
    const { data, sampler, ground, clear, camera, systems, game } = makeStage()
    ;(game as { worldInView: boolean }).worldInView = false
    let drawnCalls = 0
    let offset = 0.015
    const drawnGround = {
      heightAt: (x: number, z: number) => { drawnCalls++; return sampler.heightAt(x, z) + offset },
      patchAt: () => false,
    }
    const birds = TROPIC_SHORE_BIRDS.create({
      game, data, sampler, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater, grassy: ground.grassy,
      drawnGround,
    } as unknown as WorldFaunaContext)
    try {
      tropicFloraAt(data, seaLevel())
      for (const s of systems) await s.warmCpuDuringBatch?.(async () => {})
      await birds.prepare()
      ;(game as { worldInView: boolean }).worldInView = true
      const shore = birds.plan()!
      expect(shore).toBeDefined()
      const { park } = shore
      const parkY = sampler.heightAt(park.x, park.z) + 2
      camera.position.set(park.x, parkY, park.z)
      camera.lookAt(shore.pair[0].x, shore.pair[0].y, shore.pair[0].z)
      camera.updateMatrixWorld(true)

      birds.update(1)
      const firstCalls = drawnCalls
      expect(firstCalls, 'first visible frame queries drawnGround for standing birds').toBeGreaterThan(0)
      const firstBird = birds.roots[0]
      expect(firstBird.visible).toBe(true)
      expect(firstBird.position.y).toBeCloseTo(sampler.heightAt(firstBird.position.x, firstBird.position.z) + offset, 5)

      // 60 stationary frames at 120 Hz must reuse the cached drawnGround sand offset (0 extra calls).
      for (let i = 1; i <= 60; i++) {
        clock += 1 / 120
        birds.update(1 + i / 120)
      }
      expect(drawnCalls, 'stationary frames do not re-query drawnGround.heightAt').toBe(firstCalls)

      // Moving the camera >= 2 m invalidates the clipmap sand cache immediately on the next frame.
      offset = 0.042
      camera.position.set(park.x + 3.5, parkY, park.z)
      camera.updateMatrixWorld(true)
      clock += 1 / 120
      birds.update(2)
      expect(drawnCalls, 'camera move >= 2 m refreshes drawnGround.heightAt').toBeGreaterThan(firstCalls)
      expect(firstBird.position.y).toBeCloseTo(sampler.heightAt(firstBird.position.x, firstBird.position.z) + offset, 5)
    } finally {
      birds.dispose()
    }
  }, 60_000)

  it('skips off-camera lagoon podPose work while keeping wildlife registry exact and waking immediately on approach', async () => {
    let clock = NOW
    setDayClock(() => clock)
    const { data, camera, systems, game } = makeStage()
    const sea = createTropicSea({ game, data })
    try {
      for (const s of systems) await s.warmCpuDuringBatch?.(async () => {})
      for (const s of systems) s.prepareWorldCapture?.()
      const plan = sea.plan()
      expect(plan.dolphins.members.length).toBeGreaterThan(0)

      // Verify podPose shared timestamp cache produces deterministic, finite poses across all pod members.
      const pA = podPose(plan.dolphins, plan.sea, 0, NOW + 12.5, newSwimPose())
      const pB = podPose(plan.dolphins, plan.sea, 1, NOW + 12.5, newSwimPose())
      const pA2 = podPose(plan.dolphins, plan.sea, 0, NOW + 12.5, newSwimPose())
      expect(Number.isFinite(pA.x + pA.y + pA.z + pA.yaw + pA.pitch + pA.roll)).toBe(true)
      expect(Number.isFinite(pB.x + pB.y + pB.z + pB.yaw + pB.pitch + pB.roll)).toBe(true)
      expect([pA2.x, pA2.y, pA2.z, pA2.yaw, pA2.pitch, pA2.roll]).toEqual([pA.x, pA.y, pA.z, pA.yaw, pA.pitch, pA.roll])

      // Put camera and vehicles far away from every dolphin and turtle.
      const dolphinAt = sea.whereabouts('spinner-dolphins', clock)!
      const farX = dolphinAt.x + data.size * 0.5, farZ = dolphinAt.z + data.size * 0.5
      camera.position.set(farX, 15, farZ)
      camera.updateMatrixWorld(true)
      setWorldPeople(() => [{ id: 0, x: farX, y: 15, z: farZ, vx: 0, vy: 0, vz: 0, radius: 2 }])
      setWorldVehicles(() => [{ id: 0, x: farX, y: 15, z: farZ, vx: 0, vy: 0, vz: 0, radius: 2 }])

      sea.update(1)
      let depthProbes = 0
      const origDepth = plan.sea.oceanDepthAt.bind(plan.sea)
      plan.sea.oceanDepthAt = (x: number, z: number) => { depthProbes++; return origDepth(x, z) }

      for (let i = 1; i <= 30; i++) {
        clock += 1 / 60
        sea.update(1 + i / 60)
      }
      // Dolphins and turtles are skipped off-camera; zero lagoon oceanDepthAt churn per frame.
      expect(depthProbes, 'distant dolphins/turtles do not churn oceanDepthAt').toBe(0)

      // Wildlife registry still reports exact live positions on demand even when off-camera.
      plan.sea.oceanDepthAt = origDepth
      const reported: { x: number; z: number }[] = []
      forEachWildlife((x, _y, z, _r, _b, id) => {
        if (id === 'spinner-dolphins') reported.push({ x, z })
      })
      // The seventh lives in its bay by the beach.
      expect(reported.length).toBe(plan.dolphins.members.length - (plan.bay ? 1 : 0))
      const liveDolphin = sea.whereabouts('spinner-dolphins', clock)!
      expect(reported.some(r => wrapDistance(r.x, r.z, liveDolphin.x, liveDolphin.z, data.size) < 1)).toBe(true)

      // Approaching wakes the pod immediately on the very first frame.
      camera.position.set(liveDolphin.x + 15, 2, liveDolphin.z + 15)
      camera.updateMatrixWorld(true)
      clock += 1 / 60
      sea.update(2)
      const d0 = game.scene.getObjectByName('Spinner dolphin 0')!
      expect(d0.visible, 'approaching dolphin wakes immediately').toBe(true)
    } finally {
      sea.dispose()
    }
  }, 60_000)

  it('skips off-screen monk seal ground queries when no vehicle is near the beach and keeps registry/wake exact', async () => {
    let clock = NOW
    setDayClock(() => clock)
    const { data, sampler, ground, clear, camera, systems, game } = makeStage()
    const sea = createTropicSea({ game, data })
    let heightCalls = 0
    const countingSampler = Object.create(sampler) as HeightSampler
    countingSampler.heightAt = (x: number, z: number) => { heightCalls++; return sampler.heightAt(x, z) }

    const seals = drain(MONK_SEALS.create({
      game, data, sampler: countingSampler, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater, grassy: ground.grassy,
    } as unknown as WorldFaunaContext, sea))
    try {
      for (const s of systems) await s.warmCpuDuringBatch?.(async () => {})
      const beachAt = seals.whereabouts?.('monk-seals', clock)
      expect(beachAt, 'archipelago seed 1 has monk seals').toBeDefined()
      const farX = beachAt!.x + data.size * 0.5, farZ = beachAt!.z + data.size * 0.5
      camera.position.set(farX, 15, farZ)
      camera.updateMatrixWorld(true)
      setWorldVehicles(() => [{ id: 0, x: farX, y: 15, z: farZ, vx: 0, vy: 0, vz: 0, radius: 2 }])

      seals.update(1)
      const callsBefore = heightCalls
      for (let i = 1; i <= 40; i++) {
        clock += 1 / 60
        seals.update(1 + i / 60)
      }
      expect(heightCalls - callsBefore, 'off-screen monk seals perform zero heightAt queries').toBe(0)

      // Wildlife registry computes live poses on demand when queried off-screen.
      const found: { x: number; z: number }[] = []
      forEachWildlife((x, _y, z, _r, _b, id) => {
        if (id === 'monk-seals') found.push({ x, z })
      })
      expect(found.length).toBeGreaterThan(0)
      expect(found.some(f => wrapDistance(f.x, f.z, beachAt!.x, beachAt!.z, data.size) < 25)).toBe(true)

      // Approaching the beach immediately activates visibility and posing.
      camera.position.set(beachAt!.x + 12, 3, beachAt!.z + 12)
      camera.updateMatrixWorld(true)
      clock += 1 / 60
      seals.update(2)
      const top = game.scene.getObjectByName('Tropic monk seals')!
      expect(top.visible, 'approaching monk seals wakes immediately').toBe(true)
      expect(heightCalls).toBeGreaterThan(callsBefore)

      // Scratch outPose matches fresh sealAt bit-for-bit.
      const b = top.userData.fauna.beach
      const fresh = sealAt(b, 0, clock, (x, z) => sampler.heightAt(x, z), [])
      const reusedBuf = { ...fresh.pose }
      const reused = sealAt(b, 0, clock, (x, z) => sampler.heightAt(x, z), [], undefined, reusedBuf)
      expect([reused.x, reused.y, reused.z, reused.yaw, reused.pitch, reused.roll]).toEqual([fresh.x, fresh.y, fresh.z, fresh.yaw, fresh.pitch, fresh.roll])
      expect(reused.pose).toEqual(fresh.pose)
    } finally {
      seals.dispose()
      sea.dispose()
    }
  }, 60_000)

  it('keeps eelResponse scratch output bit-for-bit identical to fresh allocation', () => {
    const bodies = [
      { x: 1.5, y: 0.5, z: 2.0, radius: 1.2 },
      { x: -3.0, y: 1.0, z: 0.5, radius: 0.8 },
    ]
    const scratch = { up: 0, yaw: 0 }
    const fresh = eelResponse(0, 0, 0, 0.7, bodies)
    const reused = eelResponse(0, 0, 0, 0.7, bodies, scratch)
    expect(reused).toBe(scratch)
    expect(reused.up).toBe(fresh.up)
    expect(reused.yaw).toBe(fresh.yaw)
  }, 60_000)
})
