import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { caveDripstoneDensity } from '../../src/world/terrain/caves/formations'
import { fitHangingStone, laneFloor } from '../../src/world/terrain/caves/formations/types'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createCaveFindMaterial } from '../../src/world/terrain/caves/caveFinds'
import {
  CLEAR_LANE_HALF,
  CLEAR_LANE_TOP,
  type CavernPlacement,
  clearLaneDistance,
  floorAt,
  FLOOR_LIFT,
  toLocal,
  tunnelEndS,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import {
  CavernWondersObject,
  WONDER_MODE_STONE,
  buildCavernWondersGeometry,
  paletteForCavern,
  planCavernWonders,
  wonderLodForCurrentQuality,
} from '../../src/world/terrain/caves/formations'

beforeAll(initPhysics)
afterEach(() => {
  params.set(caveDripstoneDensity.def.id, caveDripstoneDensity.def.default)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  params.set(qualityLevel.def.id, qualityLevel.def.default)
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})
afterAll(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

/** Verify every drawn vertex in `positions` clears the main bore, branches, turn room, and magma pool. */
function assertClearOfLanes(c: CavernPlacement, positions: Float32Array, label: string): void {
  const local = { s: 0, t: 0 }
  const endS = tunnelEndS(c)
  const mp = c.magmaPool
  let worstFault: string | null = null
  for (let i = 0; i < positions.length; i += 3) {
    const wx = positions[i] + c.centreX
    const wy = positions[i + 1]
    const wz = positions[i + 2] + c.centreZ
    if (mp) {
      const md = Math.hypot(wx - mp.x, wz - mp.z)
      if (md < mp.radius + 0.5) {
        worstFault = `${label}: vertex at (${wx.toFixed(1)}, ${wy.toFixed(1)}, ${wz.toFixed(1)}) inside magma pool (d=${md.toFixed(2)}m)`
        break
      }
    }
    toLocal(c, wx, wz, local)
    const sc = Math.max(-c.apron, Math.min(endS, local.s))
    const floorY = floorAt(c, sc)
    if (wy < floorY + 0.45 || wy > floorY + CLEAR_LANE_TOP) continue
    const ld = clearLaneDistance(c, local.s, local.t)
    if (ld < CLEAR_LANE_HALF) {
      worstFault = `${label}: vertex at s=${local.s.toFixed(1)}, t=${local.t.toFixed(1)}, h=${(wy - floorY).toFixed(2)}m intrudes clear lane (d=${ld.toFixed(2)}m < ${CLEAR_LANE_HALF}m)`
      break
    }
  }
  expect(worstFault, worstFault ?? label).toBeNull()
}

describe('cavern interior wonders (#805 Track B)', () => {
  it('keeps the roof joint and raises the tip over a high shoulder in the lane (#1383)', () => {
    const c: CavernPlacement = {
      x: 0, z: 0, dirX: 1, dirZ: 0, y: 0, seed: 7, length: 50, bend: 0,
      apron: 8, portal: 4, tunnelHalf: 6, tunnelHeight: 8, chamberLong: 12, chamberWide: 12,
      chamberHeight: 10, centreX: 25, centreZ: 0, clearRadius: 50,
      ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: new Float32Array(), volcanic: new Float32Array() },
    }
    const data = generateTerrain(7, currentTerrainSettings(), { size: 1024, passes: [] })
    const ground = new HeightSampler(data)
    const stone = [0, 7, 0, 0, 4.25, 1.55]
    const tunnel = { ...c, realHole: true as const }
    const original = stone.slice()
    data.heights.fill(21)
    expect(fitHangingStone(tunnel, stone, 0, ground, () => 7)).toBe(true)
    expect(stone).toEqual(original)
    // Walk the mouth from below grade, through the join, to the intact hill.
    const floor = floorAt(tunnel, 0)
    for (const rise of [-1, 0, FLOOR_LIFT / 2, FLOOR_LIFT, 21]) {
      const y = laneFloor(tunnel, 0, 0, floor, floor + rise)
      expect(y - floor).toBeCloseTo(Math.min(FLOOR_LIFT, Math.max(0, rise)), 6)
    }
    data.heights.fill(1.43)
    expect(fitHangingStone(c, stone, 0, ground, () => 7)).toBe(true)
    expect(stone[1]).toBe(7)
    expect(stone[4]).toBeGreaterThan(1.43 + CLEAR_LANE_TOP)
    data.heights.fill(3.2)
    expect(fitHangingStone(c, stone, 0, ground, () => 7)).toBe(false)
  })

  it('populates biome-matched dripstone across Alpine, Mire and Ice with zero clear-lane faults', () => {
    params.set(caveDripstoneDensity.def.id, 1)
    const worlds: readonly { planet: Parameters<typeof applyPlanet>[0]; seed: number; expectIcy: boolean }[] = [
      { planet: 'alpine', seed: 4, expectIcy: false },
      { planet: 'swamp', seed: 1, expectIcy: false },
      { planet: 'ice', seed: 1, expectIcy: true },
    ]

    for (const w of worlds) {
      applyPlanet(w.planet, w.seed, { nameSeed: 1 })
      params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(w.seed, currentTerrainSettings())
      sealSeam(data)
      const caverns = data.caverns ?? []
      expect(caverns.length, `${w.planet}.${w.seed} has caverns`).toBeGreaterThan(0)

      let totalSpeleothems = 0

      // Check up to 3 largest caverns per biome so every family gets exercised thoroughly.
      const sample = [...caverns].sort((a, b) => b.length - a.length).slice(0, 3)
      for (const c of sample) {
        const pal = paletteForCavern(data.settings.look, c)
        expect(pal.icySpeleothems, `${w.planet} icySpeleothems`).toBe(w.expectIcy)

        const volume = buildCavernVolume(data, c, 1)
        params.set(caveDripstoneDensity.def.id, 0)
        expect(planCavernWonders(data, c, volume).speleothems).toHaveLength(0)
        params.set(caveDripstoneDensity.def.id, 1)
        const plan = planCavernWonders(data, c, volume)
        const g0 = buildCavernWondersGeometry(plan, 0)
        const g1 = buildCavernWondersGeometry(plan, 1)
        const g2 = buildCavernWondersGeometry(plan, 2)

        // All vertex buffers finite and indexed cleanly.
        // A negative skin would give the rock or portal collar a wet dripstone finish.
        expect(volume.rock.skin.every(x => x >= 0)).toBe(true)
        expect(g0.triangles, `${w.planet} LOD0 triangles`).toBeGreaterThan(0)
        for (let k = 0; k < g0.positions.length; k++) {
          expect(Number.isFinite(g0.positions[k])).toBe(true)
        }
        // Discrete LOD shedding reduces triangle count cleanly for Mobile/Low and keeps Phone L2 lean.
        expect(g1.triangles, `${w.planet} LOD1 < LOD0`).toBeLessThan(g0.triangles)
        expect(g1.triangles, `${w.planet} Phone L2 LOD1 stays lean on multi-branch networks`).toBeLessThanOrEqual(15000)
        expect(g2.triangles, `${w.planet} LOD2 < LOD1`).toBeLessThan(g1.triangles)

        // Overhead skylight chimneys stay clear of ceiling speleothems (#805 A+B+C).
        for (const sk of c.skylights ?? []) {
          const local = { s: 0, t: 0 }
          for (let i = 0; i < g0.positions.length; i += 3) {
            const wy = g0.positions[i + 1]
            if (wy <= sk.floorY + CLEAR_LANE_TOP) continue
            toLocal(c, g0.positions[i] + c.centreX, g0.positions[i + 2] + c.centreZ, local)
            const dSk = Math.hypot(local.s - sk.s, local.t - sk.t)
            expect(dSk, `${w.planet} skylight throat clear of hanging wonders`).toBeGreaterThan(sk.radius - 0.5)
          }
        }

        // Strict #705 clear-lane invariant on EVERY drawn vertex at full detail.
        assertClearOfLanes(c, g0.positions, `${w.planet}.${w.seed} cave (${c.x.toFixed(0)},${c.z.toFixed(0)})`)

        totalSpeleothems += g0.counts.speleothems
      }

      expect(totalSpeleothems, `${w.planet} spawns speleothems`).toBeGreaterThan(0)
    }
  }, 120000)

  it('leaves hot basalt vaults free of luminous dripstone', () => {
    params.set(caveDripstoneDensity.def.id, 1)
    applyPlanet('volcanic', 4, { nameSeed: 1, fresh: true })
    const data = generateTerrain(4, currentTerrainSettings())
    expect(data.settings.look).toBe(0)
    const c = data.caverns![0]
    const plan = planCavernWonders(data, c, buildCavernVolume(data, c, 1))
    expect(buildCavernWondersGeometry(plan, 1).triangles).toBe(0)
  })

  it('keeps branching caverns free of luminous props', () => {
    params.set(caveDripstoneDensity.def.id, 1)
    applyPlanet('alpine', 4, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    const base = (data.caverns ?? []).find(c => !c.through && c.chamberLong > 6) ?? data.caverns![0]
    expect(base).toBeDefined()

    // Synthesize a longer Track A-style multi-branch cathedral cavern based on real terrain ground.
    const multiBranch: CavernPlacement = {
      ...base,
      archetype: 'grand-cathedral',
      length: Math.max(base.length, 140),
      chamberLong: Math.max(base.chamberLong, 22),
      chamberWide: Math.max(base.chamberWide, 18),
      chamberHeight: Math.max(base.chamberHeight, 15),
      branches: [
        { startS: 38, startT: 0, dirS: 0.45, dirT: 0.89, length: 34, halfWidth: 4.8, height: 7.4, pocketRadius: 11, pocketHeight: 11 },
        { startS: 74, startT: 0, dirS: 0.35, dirT: -0.94, length: 38, halfWidth: 5.0, height: 7.8, pocketRadius: 12, pocketHeight: 12 },
        { startS: 108, startT: 0, dirS: 0.65, dirT: 0.76, length: 40, halfWidth: 5.2, height: 8.2, pocketRadius: 13, pocketHeight: 13 },
      ],
    }

    const volume = buildCavernVolume(data, multiBranch, 1)
    const plan = planCavernWonders(data, multiBranch, volume)
    const g0 = buildCavernWondersGeometry(plan, 0)

    expect(g0.counts.speleothems).toBeGreaterThanOrEqual(8)
    const modes = new Set<number>()
    for (let i = 0; i < g0.attrs.length; i += 4) modes.add(Math.round(g0.attrs[i]))
    expect(modes).toEqual(new Set([WONDER_MODE_STONE]))
    expect(g0.attrs.every((value, i) => i % 4 !== 1 || value === 0)).toBe(true)
    expect(g0.normals.every(Number.isFinite)).toBe(true)

    assertClearOfLanes(multiBranch, g0.positions, 'synthetic multi-branch cathedral')

    // Renders in strictly 1 merged draw call sharing `cave-finds` material.
    const mat = createCaveFindMaterial()
    const obj = new CavernWondersObject(plan, mat, multiBranch.centreX, multiBranch.centreZ, true, 0)
    try {
      expect(obj.drawCalls).toBe(1)
      expect(obj.levelMeshes).toHaveLength(1)
      expect((obj.levelMeshes[0].material as THREE.Material).name).toBe('cave-finds')
    } finally {
      obj.dispose()
      mat.dispose()
    }
  }, 60000)

  it('selects discrete LOD tiers by quality level/profile and prewarms/disposes lazily in Caverns', () => {
    params.set(caveDripstoneDensity.def.id, 1)
    params.set(qualityProfile.def.id, 2) // Desktop
    params.set(qualityLevel.def.id, 4)
    expect(wonderLodForCurrentQuality()).toBe(0)
    params.set(qualityLevel.def.id, 2)
    expect(wonderLodForCurrentQuality()).toBe(1)
    params.set(qualityLevel.def.id, 1)
    expect(wonderLodForCurrentQuality()).toBe(2)
    params.set(qualityProfile.def.id, 1) // Mobile
    params.set(qualityLevel.def.id, 4)
    expect(wonderLodForCurrentQuality()).toBe(1)

    applyPlanet('alpine', 4, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const full = generateTerrain(4, currentTerrainSettings())
    sealSeam(full)
    // Even if every cave had hasCrystals=false, Caverns still prewarms `cave-finds-warm` for wonders.
    const data = { ...full, caverns: (full.caverns ?? []).map(c => ({ ...c, hasCrystals: false })) }
    const c0 = data.caverns[0]
    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const camera = new THREE.PerspectiveCamera()
    // Place camera far away first so lazy mode builds zero wonders at boot.
    camera.position.set(c0.centreX + 900, 100, c0.centreZ + 900)
    try {
      const caverns = new Caverns(scene, physics, new HeightSampler(data), camera, look, rock, true, false)
      const warm = [...caverns.precompileMeshes()].find(m => m.name === 'cave-finds-warm')
      expect(warm, 'cave-finds-warm yielded for wonders even when hasCrystals=false').toBeDefined()
      params.set(qualityLevel.def.id, 2)
      expect([...caverns.precompileMeshes()].some(m => m.name === 'cave-finds-warm')).toBe(false)
      expect(caverns.wonderMeshes()).toHaveLength(0)

      // Move inside cavern to trigger lazy near build.
      camera.position.set(c0.centreX, c0.y + 2, c0.centreZ)
      caverns.syncColliders(c0.centreX, c0.centreZ)
      const built = caverns.wonderMeshes()
      expect(built.length).toBeGreaterThanOrEqual(1)
      scene.traverse(o => {
        if (o instanceof THREE.Mesh) {
          expect(o.name).not.toMatch(/cave-finds-lod|crystal|easter|glow-worm/)
          expect(o.userData.easterEggMotif).toBeUndefined()
        }
      })
      expect(built[0].drawCalls).toBe(1 + Number(!!c0.mineralPool))

      caverns.dispose()
      expect(caverns.wonderMeshes()).toHaveLength(0)
    } finally {
      rock.dispose()
      look.dispose()
      physics.free()
    }
  }, 60000)
})
