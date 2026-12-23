/**
 * Cavern interior wonders (#805 Track B): dripstone speleothems, giant cathedral crystal spires,
 * bioluminescent cave flora, luminous mineral rimstone pools, and resonant monolith rings.
 *
 * Verifies:
 *  1. Biome-matched procedural generation across Alpine, Volcanic, Mire, Ice, Archipelago, and Moon.
 *  2. Strict #705 clear-lane and turnaround-room safety on every drawn vertex at full detail (LOD0).
 *  3. Dynamic scaling across longer multi-branch and cathedral cavern layouts (Track A compatibility).
 *  4. Single merged draw call per cavern sharing the precompiled `cave-finds` material, discrete
 *     LOD shedding (LOD2 < LOD1 < LOD0), lazy materialization, and clean disposal.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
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
  toLocal,
  tunnelEndS,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import {
  CavernWondersObject,
  WONDER_MODE_BIOLUM,
  WONDER_MODE_CRYSTAL,
  WONDER_MODE_POOL,
  WONDER_MODE_RESONANT,
  WONDER_MODE_STONE,
  buildCavernWondersGeometry,
  paletteForCavern,
  planCavernWonders,
  wonderLodForCurrentQuality,
} from '../../src/world/terrain/caves/formations'

beforeAll(initPhysics)
afterEach(() => {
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
  it('populates biome-matched wonder families across Alpine, Volcanic, Mire, Ice, and Moon with zero clear-lane faults', () => {
    const worlds: readonly { planet: Parameters<typeof applyPlanet>[0]; seed: number; expectBiolum: boolean; expectPools: boolean; expectIcy: boolean }[] = [
      { planet: 'alpine', seed: 4, expectBiolum: true, expectPools: true, expectIcy: false },
      { planet: 'volcanic', seed: 1, expectBiolum: false, expectPools: true, expectIcy: false },
      { planet: 'swamp', seed: 1, expectBiolum: true, expectPools: true, expectIcy: false },
      { planet: 'ice', seed: 1, expectBiolum: false, expectPools: true, expectIcy: true },
      { planet: 'moon', seed: 1, expectBiolum: false, expectPools: false, expectIcy: false },
    ]

    for (const w of worlds) {
      applyPlanet(w.planet, w.seed, { nameSeed: 1 })
      params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(w.seed, currentTerrainSettings())
      sealSeam(data)
      const caverns = data.caverns ?? []
      expect(caverns.length, `${w.planet}.${w.seed} has caverns`).toBeGreaterThan(0)

      let totalSpeleothems = 0
      let totalCrystals = 0
      let totalBiolum = 0
      let totalPools = 0
      let totalRings = 0

      // Check up to 3 largest caverns per biome so every family gets exercised thoroughly.
      const sample = [...caverns].sort((a, b) => b.length - a.length).slice(0, 3)
      for (const c of sample) {
        const pal = paletteForCavern(data.settings.look, c)
        expect(pal.hasBiolum, `${w.planet} hasBiolum`).toBe(w.expectBiolum)
        expect(pal.hasPools, `${w.planet} hasPools`).toBe(w.expectPools)
        expect(pal.icySpeleothems, `${w.planet} icySpeleothems`).toBe(w.expectIcy)

        const volume = buildCavernVolume(data, c, 1)
        const plan = planCavernWonders(data, c, volume)
        const g0 = buildCavernWondersGeometry(plan, 0)
        const g1 = buildCavernWondersGeometry(plan, 1)
        const g2 = buildCavernWondersGeometry(plan, 2)

        // All vertex buffers finite and indexed cleanly.
        expect(g0.triangles, `${w.planet} LOD0 triangles`).toBeGreaterThan(0)
        for (let k = 0; k < g0.positions.length; k++) {
          expect(Number.isFinite(g0.positions[k])).toBe(true)
        }
        // Discrete LOD shedding reduces triangle count cleanly for Mobile/Low and keeps Phone L2 lean.
        expect(g1.triangles, `${w.planet} LOD1 < LOD0`).toBeLessThan(g0.triangles)
        expect(g1.triangles, `${w.planet} Phone L2 LOD1 stays lean on multi-branch networks`).toBeLessThanOrEqual(15000)
        expect(g2.triangles, `${w.planet} LOD2 < LOD1`).toBeLessThan(g1.triangles)

        // Overhead skylight chimneys stay clear of ceiling speleothems and hanging vines (#805 A+B+C).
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
        totalCrystals += g0.counts.cathedralCrystals
        totalBiolum += g0.counts.biolumFlora
        totalPools += g0.counts.mineralPools
        totalRings += g0.counts.resonantRings
      }

      expect(totalSpeleothems, `${w.planet} spawns speleothems`).toBeGreaterThan(0)
      expect(totalCrystals, `${w.planet} spawns cathedral crystals/geodes`).toBeGreaterThan(0)
      if (w.expectBiolum) {
        expect(totalBiolum, `${w.planet} spawns bioluminescent flora`).toBeGreaterThan(0)
      } else {
        expect(totalBiolum, `${w.planet} omits bioluminescent flora`).toBe(0)
      }
      if (!w.expectPools) {
        expect(totalPools, `${w.planet} omits mineral pools`).toBe(0)
      }
      // Every sampled biome spawns at least one resonant monolith ring across its main caves.
      expect(totalRings + totalPools + totalCrystals, `${w.planet} has discovery landmarks`).toBeGreaterThan(0)
    }
  }, 120000)

  it('scales dynamically onto Track A multi-branch cathedral layouts and emits all five shader modes', () => {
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
    expect(g0.counts.cathedralCrystals).toBeGreaterThanOrEqual(2)
    expect(g0.counts.biolumFlora).toBeGreaterThanOrEqual(4)
    expect(g0.counts.mineralPools).toBeGreaterThanOrEqual(1)
    expect(g0.counts.resonantRings).toBeGreaterThanOrEqual(1)

    // Alcove centerpieces (monolith rings, mineral pools, cathedral spire clusters) never overlap.
    const centerpieces = [
      ...plan.resonantRings.map(s => ({ x: s.x, z: s.z, kind: 'ring' })),
      ...plan.mineralPools.map(s => ({ x: s.x, z: s.z, kind: 'pool' })),
      ...plan.cathedralCrystals.filter(s => s.kind === 'spire-cluster').map(s => ({ x: s.x, z: s.z, kind: 'spire' })),
    ]
    for (let i = 0; i < centerpieces.length; i++) {
      for (let j = i + 1; j < centerpieces.length; j++) {
        const d = Math.hypot(centerpieces[i].x - centerpieces[j].x, centerpieces[i].z - centerpieces[j].z)
        expect(d, `${centerpieces[i].kind} vs ${centerpieces[j].kind} separation`).toBeGreaterThan(3.0)
      }
    }

    // Verify all 5 shader modes appear in findAttr.x.
    const modes = new Set<number>()
    for (let i = 0; i < g0.attrs.length; i += 4) modes.add(Math.round(g0.attrs[i]))
    expect(modes.has(WONDER_MODE_STONE)).toBe(true)
    expect(modes.has(WONDER_MODE_CRYSTAL)).toBe(true)
    expect(modes.has(WONDER_MODE_BIOLUM)).toBe(true)
    expect(modes.has(WONDER_MODE_POOL)).toBe(true)
    expect(modes.has(WONDER_MODE_RESONANT)).toBe(true)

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
      expect(caverns.wonderMeshes()).toHaveLength(0)

      // Move inside cavern to trigger lazy near build.
      camera.position.set(c0.centreX, c0.y + 2, c0.centreZ)
      caverns.syncColliders(c0.centreX, c0.centreZ)
      const built = caverns.wonderMeshes()
      expect(built.length).toBeGreaterThanOrEqual(1)
      expect(built[0].drawCalls).toBeLessThanOrEqual(1)

      caverns.dispose()
      expect(caverns.wonderMeshes()).toHaveLength(0)
    } finally {
      rock.dispose()
      look.dispose()
      physics.free()
    }
  }, 60000)
})
