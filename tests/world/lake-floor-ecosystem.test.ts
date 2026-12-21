import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { usesAirVolume } from '../../src/world/weather/fog'
import {
  LakeFloorScenery,
  buildLakeFloorLayout,
  type LakeBasinDescriptor,
} from '../../src/world/terrain/LakeFloorScenery'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { SIERRA_SEEDS, sierraWorld } from './sierraWorlds'

beforeAll(async () => {
  await RAPIER.init()
})

afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
  setDayClock(() => Date.now() / 1000)
  applyPlanet('volcanic', 1)
})

describe('Core underwater lake-floor ecosystem (#762)', () => {
  it('places grounded fallen logs, sunlit basking perches, beaver lodge & dam, and bubble vents across Alpine rev-1 seeds', () => {
    for (const seed of SIERRA_SEEDS) {
      const { terrain: data, frame, sampler } = sierraWorld(seed, 1)
      const a = buildLakeFloorLayout(data, sampler)
      const b = buildLakeFloorLayout(data, sampler)
      expect(a, `seed ${seed} deterministic`).toEqual(b)

      expect(a.logs.length, `seed ${seed} fallen logs`).toBeGreaterThanOrEqual(12)
      const halfSubmerged = a.logs.filter(l => l.kind === 'halfSubmerged')
      const deepLogs = a.logs.filter(l => l.kind === 'deep')
      expect(halfSubmerged.length, `seed ${seed} half-submerged shoreline logs`).toBeGreaterThanOrEqual(2)
      expect(deepLogs.length, `seed ${seed} deep drop-off logs`).toBeGreaterThanOrEqual(4)
      expect(a.logs[0].kind, `seed ${seed} otter play log first for fauna`).toBe('otterPlay')

      const baskLog = halfSubmerged.find(l => Boolean(l.anchor.baskSpot))
      expect(baskLog?.anchor.baskSpot, `seed ${seed} turtle basking perch`).toBeDefined()
      expect(baskLog!.anchor.baskSpot!.y).toBeGreaterThanOrEqual(0.08)
      expect(baskLog!.anchor.baskSpot!.y).toBeLessThanOrEqual(0.40)

      // Every log stays clear of the arrival pad and sits grounded near the lake bed (never floating).
      for (const log of a.logs) {
        const mx = (log.start.x + log.end.x) * 0.5
        const mz = (log.start.z + log.end.z) * 0.5
        const dPad = Math.hypot(mx - frame.pad.x, mz - frame.pad.z)
        expect(dPad, `seed ${seed} log clear of arrival pad`).toBeGreaterThan(frame.pad.keepOut + 6)
        const hStart = sampler.heightAt(log.start.x, log.start.z)
        const hEnd = sampler.heightAt(log.end.x, log.end.z)
        expect(Math.abs(log.start.y - (hStart + log.radius * 0.62))).toBeLessThan(0.35)
        expect(Math.abs(log.end.y - (hEnd + log.radius * 0.62))).toBeLessThan(0.35)
      }

      // Beaver lodge + woven stick dam with submerged plunge tunnel entrance.
      expect(a.lodges.length, `seed ${seed} beaver lodge`).toBe(1)
      const lodge = a.lodges[0].anchor
      expect(lodge.lodgeRadius).toBeGreaterThanOrEqual(1.8)
      expect(lodge.underwaterEntrance.y).toBeLessThan(-0.5)
      expect(lodge.lodgeInterior?.y).toBeLessThan(-0.55)
      expect(Math.hypot(lodge.lodgeCenter.x - frame.pad.x, lodge.lodgeCenter.z - frame.pad.z)).toBeGreaterThan(frame.pad.keepOut + 10)
      expect(a.bubbles.length, `seed ${seed} spring bubble vents`).toBeGreaterThanOrEqual(2)
    }
  })

  it('connects real beaver lodge, otter play log, and turtle basking log directly into worldFauna', () => {
    const { frame, ground, sampler, world } = sierraWorld(373048, 1)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const rapier = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const lakeFloor = new LakeFloorScenery(scene, rapier, sampler, camera)
    setDayClock(() => 1_800_000_000)
    const habitat = lakeFloor.habitat()
    expect(habitat?.beaverLodge).toBeDefined()
    expect(habitat?.sunkenLogs?.length).toBeGreaterThanOrEqual(12)

    camera.position.set(frame.origin.x, 2, frame.origin.z)
    const fauna = createAlpineFauna({ scene, camera } as Game, ground, () => 0, true, world.clear, frame, undefined, habitat)
    try {
      fauna.update(1.0)
      expect(fauna.freshwater?.beaverLodge).toBe(habitat!.beaverLodge)
      const baskLog = habitat!.sunkenLogs!.find(l => Boolean(l.baskSpot))!
      expect(fauna.freshwater?.turtleBask?.x).toBeCloseTo(baskLog.baskSpot!.x, 4)
      expect(fauna.freshwater?.turtleBask?.z).toBeCloseTo(baskLog.baskSpot!.z, 4)
      const otterLog = habitat!.sunkenLogs![0]
      expect(fauna.freshwater?.otterHome?.x).toBeCloseTo((otterLog.start.x + otterLog.end.x) * 0.5, 4)
      expect(fauna.freshwater?.otterHome?.z).toBeCloseTo((otterLog.start.z + otterLog.end.z) * 0.5, 4)
    } finally {
      fauna.dispose()
      lakeFloor.dispose()
      rapier.free()
    }
  })

  it('respects draw-call, triangle, and mobile single-pipeline budgets', () => {
    const { sampler } = sierraWorld(373048, 1)
    for (const [profile, maxTris] of [[2, 28_000], [1, 14_500]] as const) {
      params.set(qualityProfile.def.id, profile)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const rapier = new RAPIER.World({ x: 0, y: 0, z: 0 })
      const lakeFloor = new LakeFloorScenery(scene, rapier, sampler, camera)
      try {
        const st = lakeFloor.stats()
        expect(st.active).toBe(true)
        expect(st.draws).toBeLessThanOrEqual(3)
        expect(st.triangles).toBeLessThanOrEqual(maxTris)

        const opaqueMats = new Set<THREE.Material>()
        lakeFloor.group.traverse(obj => {
          if (obj instanceof THREE.Mesh) {
            const mat = obj.material as THREE.Material
            if (!mat.transparent) {
              opaqueMats.add(mat)
              if (profile === 1) {
                expect(obj.castShadow).toBe(false)
                expect(mat.userData.leanFog).toBe('fx')
                expect(usesAirVolume(mat)).toBe(true)
              }
            } else if (profile === 1) {
              expect(mat.userData.leanFog).toBe('fx')
            }
          }
        })
        // All fallen logs + beaver lodge & dam share 1 single opaque timber material!
        expect(opaqueMats.size).toBe(1)
      } finally {
        lakeFloor.dispose()
        rapier.free()
      }
    }
  })

  it('populates abundant freshwater fish across 3 depth bands and lush pondweed on Alpine rev 1 without marine flora', () => {
    for (const seed of [373048, 1]) {
      const { terrain: data } = sierraWorld(seed, 1)
      const life = buildSeabedLifeLayout(data, 0, 1, false, true)
      expect(life.kelp).toEqual([])
      expect(life.seaweed).toEqual([])
      expect(life.lanterns).toEqual([])
      expect(life.vents).toEqual([])

      expect(life.grass.length, `seed ${seed} freshwater pondweed`).toBeGreaterThanOrEqual(250)
      expect(life.fish.length, `seed ${seed} freshwater fish`).toBeGreaterThanOrEqual(300)

      // Verify all 3 depth/size bands are represented: shallow minnows, mid-water trout/char, deep lake trout.
      const minnows = life.fish.filter(f => f.scale < 0.42)
      const midTrout = life.fish.filter(f => f.scale >= 0.45 && f.scale <= 0.76)
      const deepTrout = life.fish.filter(f => f.scale >= 0.80)
      expect(minnows.length, `seed ${seed} shallow minnow clouds`).toBeGreaterThanOrEqual(60)
      expect(midTrout.length, `seed ${seed} mid-water trout/char`).toBeGreaterThanOrEqual(80)
      expect(deepTrout.length, `seed ${seed} deep lake trout`).toBeGreaterThanOrEqual(24)

      // Invariants shared with seabed-life.test.ts: safe headroom, positive radius, uniform school speed.
      const paces = new Map<string, Set<number>>()
      for (const f of life.fish) {
        expect(f.cy + f.bobAmp).toBeLessThanOrEqual(-0.5 + 1e-4)
        expect(f.radius).toBeGreaterThan(1.0)
        const key = `${f.cx},${f.cz}`
        paces.set(key, (paces.get(key) ?? new Set()).add(f.speed))
      }
      for (const set of paces.values()) expect(set.size).toBe(1)
    }
  })

  it('supports elevated multi-lake basins via custom LakeBasinDescriptor[]', () => {
    const elevY = 36.0
    const data = generateTerrain(373048, {
      ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, dry: 0, alpineAscent: 1, alpineRelief: 4,
    }, { size: 1024, resolution: 129, passes: [] })
    // Carve an elevated circular alpine tarn centered at (0, 0) with radius 42 m, gentle banks, and 10 m deep center.
    const half = data.size / 2
    const step = data.size / (data.resolution - 1)
    for (let gz = 0; gz < data.resolution; gz++) {
      const wz = -half + gz * step
      for (let gx = 0; gx < data.resolution; gx++) {
        const wx = -half + gx * step
        const r = Math.hypot(wx, wz)
        const h = r < 42 ? elevY - 10 * (1 - (r / 42) ** 2) : elevY + Math.min(4, (r - 42) * 0.25)
        data.heights[gz * data.resolution + gx] = h
      }
    }
    const sampler = new HeightSampler(data)
    const basin: LakeBasinDescriptor = {
      centre: { x: 0, z: 0 },
      radius: 42,
      waterY: elevY,
    }
    const layout = buildLakeFloorLayout(data, sampler, [basin])
    expect(layout.waterY).toBe(elevY)
    expect(layout.lodges.length).toBe(1)
    expect(layout.lodges[0].anchor.underwaterEntrance.y).toBeLessThan(elevY - 0.5)
    expect(layout.lodges[0].anchor.underwaterEntrance.y).toBeGreaterThan(elevY - 2.0)
    expect(layout.logs.length).toBeGreaterThanOrEqual(8)
  })

  it('stays completely inactive on Alpine rev 0 and non-freshwater marine worlds', () => {
    const rev0 = sierraWorld(373048, 0)
    expect(buildLakeFloorLayout(rev0.terrain, rev0.sampler).logs).toEqual([])
    expect(buildLakeFloorLayout(rev0.terrain, rev0.sampler).lodges).toEqual([])

    applyPlanet('archipelago', 1)
    const arch = generateTerrain(1, currentTerrainSettings(), { size: 1024, resolution: 129, passes: [] })
    expect(buildLakeFloorLayout(arch, new HeightSampler(arch)).logs).toEqual([])
  })

  it('populates elevated Alpine rev-2 multi-lake basins with logs, beaver lodges, 3-band fish, and pondweed at true lake waterY', () => {
    for (const seed of [373048, 1]) {
      applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
      const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 2, landlocked: 1 })
      const sampler = new HeightSampler(data)
      const layout = buildLakeFloorLayout(data, sampler)

      expect(layout.waterY, `seed ${seed} primary elevated waterY`).toBeGreaterThan(5)
      expect(layout.logs.length, `seed ${seed} rev-2 fallen logs`).toBeGreaterThanOrEqual(14)
      expect(layout.lodges.length, `seed ${seed} rev-2 beaver lodges`).toBeGreaterThanOrEqual(1)
      expect(layout.lodges.length, `seed ${seed} rev-2 lodge cap`).toBeLessThanOrEqual(2)
      expect(layout.bubbles.length, `seed ${seed} rev-2 bubble vents`).toBeGreaterThanOrEqual(3)

      const logElevs = new Set(layout.logs.map(l => Math.round(l.waterY * 10) / 10))
      expect(logElevs.size, `seed ${seed} logs span multiple elevated lakes`).toBeGreaterThanOrEqual(3)
      for (const log of layout.logs) {
        expect(log.waterY).toBeGreaterThan(5)
        const hStart = sampler.heightAt(log.start.x, log.start.z)
        const hEnd = sampler.heightAt(log.end.x, log.end.z)
        expect(Math.abs(log.start.y - (hStart + log.radius * 0.62))).toBeLessThan(0.35)
        expect(Math.abs(log.end.y - (hEnd + log.radius * 0.62))).toBeLessThan(0.35)
      }
      for (const lodge of layout.lodges) {
        expect(lodge.waterY).toBeGreaterThan(5)
        expect(lodge.anchor.underwaterEntrance.y).toBeLessThan(lodge.waterY - 0.35)
        expect(lodge.anchor.underwaterEntrance.y).toBeGreaterThan(lodge.waterY - 2.2)
      }

      // 3-band freshwater fish and olive-emerald pondweed populate elevated rev-2 lakes (sea = -80).
      const life = buildSeabedLifeLayout(data, -80, 1, false, true)
      expect(life.kelp).toEqual([])
      expect(life.seaweed).toEqual([])
      expect(life.lanterns).toEqual([])
      expect(life.grass.length, `seed ${seed} rev-2 pondweed`).toBeGreaterThanOrEqual(300)
      expect(life.fish.length, `seed ${seed} rev-2 freshwater fish`).toBeGreaterThanOrEqual(400)
      expect(life.fish.filter(f => f.scale < 0.42).length, `seed ${seed} rev-2 minnows`).toBeGreaterThanOrEqual(80)
      expect(life.fish.filter(f => f.scale >= 0.45 && f.scale <= 0.76).length, `seed ${seed} rev-2 mid trout`).toBeGreaterThanOrEqual(100)
      expect(life.fish.filter(f => f.scale >= 0.80).length, `seed ${seed} rev-2 deep lake trout`).toBeGreaterThanOrEqual(20)
      // Every fish swims above the elevated lake floor (not down at sea = -80 or y = 0).
      for (const f of life.fish) {
        expect(f.cy).toBeGreaterThan(0)
        expect(f.radius).toBeGreaterThan(1.0)
      }

      // Draw & mobile triangle budgets hold across multi-lake rev 2.
      params.set(qualityProfile.def.id, 1) // mobile
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const rapier = new RAPIER.World({ x: 0, y: 0, z: 0 })
      const lakeFloor = new LakeFloorScenery(scene, rapier, sampler, camera)
      try {
        const st = lakeFloor.stats()
        expect(st.draws).toBeLessThanOrEqual(4)
        expect(st.triangles).toBeLessThanOrEqual(19_000)
      } finally {
        lakeFloor.dispose()
        rapier.free()
        params.set(qualityProfile.def.id, qualityProfile.def.default)
      }
    }
  })
})
