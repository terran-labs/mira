import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { planCaveFinds } from '../../src/world/terrain/caves/caveFinds'
import { grottoEasterEggPlacement } from '../../src/world/terrain/caves/grottoEasterEggs'
import { isSubmergedCavern } from '../../src/world/terrain/caves/seaCaveLayout'
import {
  LAKE_CAVE_MIN_CROWN_DEPTH,
  LAKE_CAVE_SEPARATION,
  findUnderwaterLakeCaves,
  type LakeCaveBasin,
} from '../../src/world/terrain/caves/lakeCaves'
import { buildLakeFloorLayout } from '../../src/world/terrain/LakeFloorScenery'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { wrapDelta } from '../../shared/wrap'

afterAll(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

function alpineRev1(seed: number) {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  return generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 1, caves: 1 })
}

describe('Secret underwater lake caves (#762)', () => {
  it('carves 1 to 2 secret submerged granite lake caves across Alpine rev-1 seeds with crystals, sanctum, and zero glow', () => {
    for (const seed of [373048, 1, 4242, 90210, 680636]) {
      const data = alpineRev1(seed)
      const frame = sierraBasinFrame(data)
      const sampler = new HeightSampler(data)
      const lakeCaves = (data.caverns ?? []).filter(isSubmergedCavern)
      const shelters = (data.caverns ?? []).filter(c => c.shelter)
      const lakeFloor = buildLakeFloorLayout(data, sampler)

      expect(lakeCaves.length, `seed ${seed} submerged lake cave count`).toBeGreaterThanOrEqual(1)
      expect(lakeCaves.length, `seed ${seed} submerged lake cave count`).toBeLessThanOrEqual(2)

      for (const c of lakeCaves) {
        // Secret underwater mouth: floor well underwater, crown strictly <= -1.5 m below lake surface.
        expect(c.y, `seed ${seed} mouth floor`).toBeLessThan(-7.0)
        expect(c.y + c.tunnelHeight, `seed ${seed} mouth crown submerged`).toBeLessThanOrEqual(-LAKE_CAVE_MIN_CROWN_DEPTH)
        expect(c.y + c.chamberHeight, `seed ${seed} chamber ceiling submerged`).toBeLessThanOrEqual(-0.8)

        // Wide enough for Leviathan / Hovercraft / Buggy exploration and 180-degree turnaround.
        expect(c.tunnelHalf).toBeGreaterThanOrEqual(7.5)
        expect(c.tunnelHeight).toBeGreaterThanOrEqual(7.2)
        expect(c.chamberWide).toBeGreaterThanOrEqual(15.0)
        expect(c.chamberLong).toBeGreaterThanOrEqual(16.0)

        // Clear of arrival pad, shelter, and beaver lodge.
        const dPad = Math.hypot(wrapDelta(c.centreX, frame.pad.x, data.size), wrapDelta(c.centreZ, frame.pad.z, data.size))
        expect(dPad, `seed ${seed} clear of arrival pad`).toBeGreaterThan(frame.pad.keepOut + 30)
        for (const sh of shelters) {
          const dSh = Math.hypot(wrapDelta(c.centreX, sh.centreX, data.size), wrapDelta(c.centreZ, sh.centreZ, data.size))
          expect(dSh, `seed ${seed} clear of above-water shelter`).toBeGreaterThanOrEqual(LAKE_CAVE_SEPARATION)
        }
        for (const lodge of lakeFloor.lodges) {
          const lc = lodge.anchor.lodgeCenter
          const dLodge = Math.hypot(wrapDelta(c.x, lc.x, data.size), wrapDelta(c.z, lc.z, data.size))
          expect(dLodge, `seed ${seed} mouth clear of beaver lodge`).toBeGreaterThan(30)
        }

        // Builds clean Surface Nets rock + collider with zero volcanic lava-glow emission (#724).
        const vol = buildCavernVolume(data, c, 2)
        expect(vol.rock.indices.length, `seed ${seed} rock tris`).toBeGreaterThan(0)
        expect(vol.collider.indices.length, `seed ${seed} collider tris`).toBeGreaterThan(0)
        let maxGlow = 0
        for (let i = 0; i < vol.rock.glow.length; i++) if (vol.rock.glow[i] > maxGlow) maxGlow = vol.rock.glow[i]
        expect(maxGlow, `seed ${seed} cold granite lake cave emits zero rock glow`).toBe(0)

        // Crystal finds (#724) and back-chamber sanctum Easter egg (#705) fit cleanly inside.
        expect(c.hasCrystals).toBe(true)
        const finds = planCaveFinds(data, c, vol)
        expect(finds.length, `seed ${seed} mineral finds`).toBeGreaterThanOrEqual(1)
        const egg = grottoEasterEggPlacement(c)
        expect(egg, `seed ${seed} underwater sanctum Easter egg`).not.toBeNull()
        expect(egg!.y + egg!.maxHeight).toBeLessThan(c.y + c.chamberHeight)
      }
    }
  }, 90_000)

  it('reuses existing cavern pipelines on mobile with zero extra materials or shadow-casting clipmap insets', () => {
    params.set(qualityProfile.def.id, 1) // mobile
    const data = alpineRev1(373048)
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const look = createTerrainMaterial()
    const clipMat = new THREE.MeshStandardNodeMaterial({ name: 'terrain-clipmap-stub' })
    const caveRock = createCaveRock(look)
    const fakeWorld = {} as unknown as import('@dimforge/rapier3d-compat').World
    const caverns = new Caverns(scene, fakeWorld, sampler, camera, look, caveRock, true, false, () => clipMat)
    try {
      const mats = new Set<THREE.Material>()
      for (const mesh of caverns.precompileMeshes()) {
        mats.add(mesh.material as THREE.Material)
        if (mesh.name.startsWith('cavern-ground-') || mesh.name.startsWith('cavern-outer-rock-')) {
          expect(mesh.material).toBe(clipMat)
          expect(mesh.castShadow).toBe(false)
          expect(mesh.receiveShadow).toBe(true)
        }
      }
      // Strictly existing clipmap + caveRock + cave-finds (#724) + cavern-crystals (#726) materials
      // during precompile (zero new underwater-lake-cave pipelines).
      expect(mats.size).toBeLessThanOrEqual(4)
      expect(mats.has(clipMat)).toBe(true)
      expect(mats.has(caveRock.material)).toBe(true)
      for (const m of mats) {
        expect(
          m === clipMat || m === caveRock.material || m.name === 'cave-finds' || m.name === 'cavern-crystals',
          `unexpected precompiled cavern material: ${m.name}`,
        ).toBe(true)
      }
    } finally {
      caverns.dispose()
      caveRock.dispose()
      clipMat.dispose()
      look.dispose()
    }
  })

  it('supports elevated multi-lake basins via LakeCaveBasin waterY', () => {
    const elevY = 36.0
    const data = generateTerrain(373048, {
      ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, dry: 0, alpineAscent: 1, alpineRelief: 4, caves: 1,
    }, { size: 1024, resolution: 257, passes: [] })
    // Carve an elevated alpine tarn (radius 95 m, 18 m deep) surrounded by steep 40 m granite walls.
    const half = data.size / 2
    const step = data.size / (data.resolution - 1)
    for (let gz = 0; gz < data.resolution; gz++) {
      const wz = -half + gz * step
      for (let gx = 0; gx < data.resolution; gx++) {
        const wx = -half + gx * step
        const r = Math.hypot(wx, wz)
        let h: number
        if (r < 68) h = elevY - 18
        else if (r < 118) h = elevY - 18 + (r - 68) * 0.85
        else h = elevY + 24.5 + Math.min(20, (r - 118) * 0.2)
        data.heights[gz * data.resolution + gx] = h
      }
    }
    const basin: LakeCaveBasin = { centre: { x: 0, z: 0 }, radius: 95, waterY: elevY }
    const caves = findUnderwaterLakeCaves(data, basin, [], 2)
    expect(caves.length).toBeGreaterThanOrEqual(1)
    expect(caves[0].y).toBeLessThan(elevY - 8)
    expect(caves[0].y + caves[0].tunnelHeight).toBeLessThanOrEqual(elevY - LAKE_CAVE_MIN_CROWN_DEPTH)
  })

  it('keeps Alpine revision 0 completely untouched (zero submerged lake caves)', () => {
    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const rev0 = generateTerrain(373048, { ...currentTerrainSettings(), alpineRevision: 0, caves: 1 })
    expect(rev0.caverns ?? []).toEqual([])
  })

  it('carves secret submerged lake caves and an above-water lakeside cliff shelter across elevated Alpine rev-2 lakes', () => {
    for (const seed of [373048, 1, 4242, 680636]) {
      applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
      const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 2, landlocked: 1, caves: 1 })
      const lakes = data.inlandLakes ?? []
      expect(lakes.length, `seed ${seed} rev-2 inland lakes`).toBeGreaterThanOrEqual(3)

      const lakeCaves = (data.caverns ?? []).filter(isSubmergedCavern)
      const shelters = (data.caverns ?? []).filter(c => c.shelter)
      expect(lakeCaves.length, `seed ${seed} rev-2 submerged lake caves`).toBeGreaterThanOrEqual(1)
      expect(lakeCaves.length, `seed ${seed} rev-2 submerged lake cave cap`).toBeLessThanOrEqual(2)
      expect(shelters.length, `seed ${seed} rev-2 lakeside cliff shelter`).toBe(1)

      for (const c of lakeCaves) {
        const nearestLake = lakes.slice().sort((a, b) =>
          Math.hypot(wrapDelta(c.x, a.x, data.size), wrapDelta(c.z, a.z, data.size))
          - Math.hypot(wrapDelta(c.x, b.x, data.size), wrapDelta(c.z, b.z, data.size)),
        )[0]
        const waterY = nearestLake.surface
        expect(waterY, `seed ${seed} elevated lake surface`).toBeGreaterThan(5)
        expect(c.y, `seed ${seed} cave floor below elevated lake surface`).toBeLessThan(waterY - 8.0)
        expect(c.y + c.tunnelHeight, `seed ${seed} cave mouth crown submerged below lake`).toBeLessThanOrEqual(waterY - LAKE_CAVE_MIN_CROWN_DEPTH)
        expect(c.y + c.chamberHeight, `seed ${seed} cave chamber submerged below lake`).toBeLessThanOrEqual(waterY - 0.8)
        expect(c.hasCrystals).toBe(true)

        const vol = buildCavernVolume(data, c, 2)
        expect(vol.rock.indices.length, `seed ${seed} rock tris`).toBeGreaterThan(0)
        let maxGlow = 0
        for (let i = 0; i < vol.rock.glow.length; i++) if (vol.rock.glow[i] > maxGlow) maxGlow = vol.rock.glow[i]
        expect(maxGlow, `seed ${seed} cold granite cave zero glow`).toBe(0)
        expect(grottoEasterEggPlacement(c), `seed ${seed} underwater sanctum`).not.toBeNull()
      }

      const sh = shelters[0]
      expect(sh.profile).toBe('karst-ledge')
      expect(sh.y, `seed ${seed} shelter above elevated primary lake`).toBeGreaterThan(10)
    }
  }, 90_000)
})
