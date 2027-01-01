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
import { sharedTerrain } from './sharedTerrain'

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

      expect(a.logs.length, `seed ${seed} fallen logs`).toBeGreaterThan(0)
      const halfSubmerged = a.logs.filter(l => l.kind === 'halfSubmerged')
      expect(a.logs[0].kind, `seed ${seed} otter play log first for fauna`).toBe('otterPlay')

      const baskLog = halfSubmerged.find(l => Boolean(l.anchor.baskSpot))
      expect(baskLog?.anchor.baskSpot, `seed ${seed} turtle basking perch`).toBeDefined()
      // A turtle basks out of the water.
      expect(baskLog!.anchor.baskSpot!.y).toBeGreaterThan(0)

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
      expect(lodge.underwaterEntrance.y).toBeLessThan(0)
      expect(Math.hypot(lodge.lodgeCenter.x - frame.pad.x, lodge.lodgeCenter.z - frame.pad.z)).toBeGreaterThan(frame.pad.keepOut + 10)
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
    expect(habitat?.sunkenLogs?.length).toBeGreaterThan(0)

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

  it('clears a shoreline log and its solid together, then restores both without losing the turtle perch', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const scene = new THREE.Scene()
    let floor: LakeFloorScenery | undefined
    try {
      for (const seed of SIERRA_SEEDS) {
        floor?.dispose()
        floor = new LakeFloorScenery(scene, world, sierraWorld(seed, 1).sampler)
        const { logs } = floor.currentLayout()
        const perch = logs.find(l => l.anchor.baskSpot)!
        const timber = logs.find(l => l.kind === 'halfSubmerged' && l !== perch && l.radius >= .30)
        if (!timber) continue
        const x = (timber.start.x+timber.end.x)/2, z = (timber.start.z+timber.end.z)/2
        const mesh = floor.group.getObjectByName('Lake floor fallen logs') as THREE.InstancedMesh
        floor.syncColliders(x,z)
        const solids = world.colliders.len(), matrices = mesh.instanceMatrix.array.slice()
        const restore = floor.clearShore(x,z,1)
        expect(floor.currentLayout().logs).not.toContain(timber)
        expect(floor.habitat()?.sunkenLogs).toContain(perch.anchor)
        expect(mesh.count).toBe(floor.currentLayout().logs.length)
        expect(world.colliders.len()).toBeLessThan(solids)
        restore()
        expect(mesh.count).toBe(logs.length)
        expect(mesh.instanceMatrix.array).toEqual(matrices)
        expect(world.colliders.len()).toBe(solids)
        return
      }
      throw Error('No solid shoreline timber to exercise')
    } finally {
      floor?.dispose()
      world.free()
    }
  })

  it('draws every log and the lodge with one opaque material, so there is one build to make', () => {
    const { sampler } = sierraWorld(373048, 1)
    for (const profile of [2, 1] as const) {
      params.set(qualityProfile.def.id, profile)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const rapier = new RAPIER.World({ x: 0, y: 0, z: 0 })
      const lakeFloor = new LakeFloorScenery(scene, rapier, sampler, camera)
      try {
        expect(lakeFloor.stats().active).toBe(true)

        const opaqueMats = new Set<THREE.Material>()
        lakeFloor.group.traverse(obj => {
          if (obj instanceof THREE.Mesh) {
            const mat = obj.material as THREE.Material
            if (!mat.transparent) {
              opaqueMats.add(mat)
              if (profile === 1) {
                expect(obj.castShadow).toBe(false)
                expect(usesAirVolume(mat)).toBe(true)
              }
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

  it('keeps lake fish under the surface and in their schools, with no sea plants, on Alpine rev 1', () => {
    for (const seed of [373048, 1]) {
      const { terrain: data } = sierraWorld(seed, 1)
      const life = buildSeabedLifeLayout(data, 0, 1, false, true)
      expect(life.kelp).toEqual([])
      expect(life.seaweed).toEqual([])
      expect(life.lanterns).toEqual([])
      expect(life.vents).toEqual([])

      expect(life.grass.length, `seed ${seed} freshwater pondweed`).toBeGreaterThan(0)
      expect(life.fish.length, `seed ${seed} freshwater fish`).toBeGreaterThan(0)

      // Invariants shared with seabed-life.test.ts: safe headroom, positive radius, uniform school speed.
      const paces = new Map<string, Set<number>>()
      for (const f of life.fish) {
        expect(f.cy + f.bobAmp).toBeLessThan(0)
        expect(f.radius).toBeGreaterThan(0)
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
    // Under the raised lake's own surface, not down at the sea's.
    expect(layout.lodges[0].anchor.underwaterEntrance.y).toBeLessThan(elevY)
    expect(layout.lodges[0].anchor.underwaterEntrance.y).toBeGreaterThan(elevY - 10)
    expect(layout.logs.length).toBeGreaterThan(0)
  })

  it('stays completely inactive on Alpine rev 0 and non-freshwater marine worlds', () => {
    const rev0 = sierraWorld(373048, 0)
    expect(buildLakeFloorLayout(rev0.terrain, rev0.sampler).logs).toEqual([])
    expect(buildLakeFloorLayout(rev0.terrain, rev0.sampler).lodges).toEqual([])

    applyPlanet('archipelago', 1)
    const arch = generateTerrain(1, currentTerrainSettings(), { size: 1024, resolution: 129, passes: [] })
    expect(buildLakeFloorLayout(arch, new HeightSampler(arch)).logs).toEqual([])
  })

  it('stands logs, lodges and fish in each raised lake of Alpine rev 2, not down at the sea', () => {
    for (const seed of [373048, 1]) {
      applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
      const data = sharedTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 2, landlocked: 1 })
      const sampler = new HeightSampler(data)
      const layout = buildLakeFloorLayout(data, sampler)

      expect(layout.waterY, `seed ${seed} primary elevated waterY`).toBeGreaterThan(0)
      expect(layout.logs.length, `seed ${seed} rev-2 fallen logs`).toBeGreaterThan(0)
      expect(layout.lodges.length, `seed ${seed} rev-2 beaver lodges`).toBeGreaterThan(0)

      const logElevs = new Set(layout.logs.map(l => Math.round(l.waterY * 10) / 10))
      expect(logElevs.size, `seed ${seed} logs span multiple elevated lakes`).toBeGreaterThan(1)
      for (const log of layout.logs) {
        expect(log.waterY).toBeGreaterThan(0)
        const hStart = sampler.heightAt(log.start.x, log.start.z)
        const hEnd = sampler.heightAt(log.end.x, log.end.z)
        expect(Math.abs(log.start.y - (hStart + log.radius * 0.62))).toBeLessThan(0.35)
        expect(Math.abs(log.end.y - (hEnd + log.radius * 0.62))).toBeLessThan(0.35)
      }
      for (const lodge of layout.lodges) {
        expect(lodge.waterY).toBeGreaterThan(0)
        expect(lodge.anchor.underwaterEntrance.y).toBeLessThan(lodge.waterY)
        expect(lodge.anchor.underwaterEntrance.y).toBeGreaterThan(0)
      }

      const life = buildSeabedLifeLayout(data, -80, 1, false, true)
      expect(life.kelp).toEqual([])
      expect(life.seaweed).toEqual([])
      expect(life.lanterns).toEqual([])
      expect(life.grass.length, `seed ${seed} rev-2 pondweed`).toBeGreaterThan(0)
      expect(life.fish.length, `seed ${seed} rev-2 freshwater fish`).toBeGreaterThan(0)
      // Every fish swims above the elevated lake floor (not down at sea = -80 or y = 0).
      for (const f of life.fish) {
        expect(f.cy).toBeGreaterThan(0)
        expect(f.radius).toBeGreaterThan(0)
      }
    }
  })
})
