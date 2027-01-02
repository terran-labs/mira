/**
 * Issue #805 Track A: Deep multi-branch subterranean networks, interconnecting loops,
 * vaulted cathedral chambers, natural rock pillars, and skylight chimneys.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import {
  CLEAR_LANE_TOP, type CavernPlacement,
  cavernTotalLength, centreline, clearLaneDistance, floorAt, planDistance, rockField, rockFieldColumn, toWorld,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume, cavernGroundPlan } from '../../src/world/terrain/caves/cavernVolume'
import { planCutaway } from '../../src/ui/mapCutaways'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function buildWorld(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return data
}

function cachedWorld(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  return sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
}

describe('Deep multi-branch cavern networks, loops, cathedrals, and skylights (#805)', () => {
  it('keeps rockField() and rockFieldColumn() in exact parity across branches, sub-branches, loops, extra chambers, and skylights', () => {
    const cavern: CavernPlacement = {
      kind: 'cavern',
      x: 0, z: 0, y: 20, dirX: 1, dirZ: 0,
      length: 120, bend: 8, tunnelHalf: 6.5, tunnelHeight: 6.4,
      chamberS: 58, chamberLong: 24, chamberWide: 22, chamberHeight: 19,
      apron: 12, portal: 8, centreX: 60, centreZ: 6, clearRadius: 115, seed: 8051,
      ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: new Float32Array(), volcanic: new Float32Array() },
      descent: { startS: 82, levelS: 112, drop: 5.4, bend: 9, cathedral: true },
      branches: [
        { startS: 28, startT: 3, dirS: 0.4, dirT: -0.9165, length: 30, halfWidth: 5.0, height: 6.6, pocketRadius: 12.5, pocketHeight: 12.5 },
        { startS: 48, startT: 7, dirS: 0.36, dirT: 0.933, length: 32, halfWidth: 5.0, height: 6.6, pocketRadius: 13.0, pocketHeight: 19.5, cathedral: true },
      ],
      subBranches: [
        { startS: 37, startT: -17, dirS: 0.72, dirT: -0.694, length: 24, halfWidth: 4.8, height: 6.2, pocketRadius: 11.2, pocketHeight: 11.0, parentBranchIndex: 0 },
      ],
      loops: [
        {
          points: [
            { s: 40, t: -24.5 },
            { s: 65, t: -29 },
            { s: 90, t: -16 },
            { s: 96, t: 10 },
          ],
          halfWidth: 5.0,
          height: 6.6,
        },
      ],
      chambers: [
        { s: 65, t: -29, radiusLong: 13.5, radiusWide: 12.5, height: 17.5, pillar: { s: 65, t: -36.5, radius: 2.2 } },
      ],
      skylights: [
        { s: 65, t: -29, worldX: 65, worldZ: -29, radius: 5.2, floorY: 20, rimY: 50 },
      ],
    }

    const samplePoints: Array<[number, number, number]> = [
      [35, -12, 58],
      [40, -24.5, 58],
      [54, -33, 58],
      [65, -29, 50],
      [65, -36.5, 50],
      [82, -21, 58],
      [96, 10, 58],
      [58, 8, 58],
      [60, 36, 58],
    ]
    const y0 = 18
    const ny = 40
    const col = new Float32Array(ny)
    const out = { value: 0, skin: 0 }

    for (const [s, t, groundY] of samplePoints) {
      rockFieldColumn(cavern, s, t, y0, 1, ny, groundY, col, 0, 1)
      for (let iy = 0; iy < ny; iy++) {
        const y = y0 + iy
        rockField(cavern, s, t, y, groundY, out)
        if (Math.abs(out.value) < 6 || Math.abs(col[iy]) < 6) {
          expect(Math.abs(col[iy] - out.value), `parity at (${s}, ${t}, ${y})`).toBeLessThan(1e-5)
        } else {
          expect(Math.sign(col[iy]), `sign parity at (${s}, ${t}, ${y})`).toBe(Math.sign(out.value))
        }
      }
    }

    // Skylight shaft is carved open straight up to the surface while its floor stays drivable.
    const sk = cavern.skylights![0]
    for (let y = sk.floorY + 1; y <= sk.rimY - 1; y += 3) {
      rockField(cavern, sk.s, sk.t, y, sk.rimY, out)
      expect(out.value, `skylight open at y=${y}`).toBeLessThan(0)
    }

    // Loop corridor and extra chamber stay inside the clear-lane protection envelope.
    expect(clearLaneDistance(cavern, 65, -29)).toBeLessThan(0.1)
    expect(clearLaneDistance(cavern, 54, -33)).toBeLessThan(2.0)
    expect(planDistance(cavern, 65, -29)).toBeLessThan(0)
  })

  const biomeCases: Array<{
    id: string
    seed: number
    minMaxTotalLen: number
    minMaxBranchesAndSubs: number
    needLoop: boolean
    needSkylight: boolean
    needCathedral: boolean
  }> = [
    { id: 'alpine', seed: 4, minMaxTotalLen: 400, minMaxBranchesAndSubs: 5, needLoop: true, needSkylight: true, needCathedral: true },
    { id: 'volcanic', seed: 1, minMaxTotalLen: 350, minMaxBranchesAndSubs: 4, needLoop: true, needSkylight: true, needCathedral: true },
    { id: 'swamp', seed: 1, minMaxTotalLen: 500, minMaxBranchesAndSubs: 6, needLoop: true, needSkylight: true, needCathedral: true },
    { id: 'desert', seed: 1, minMaxTotalLen: 350, minMaxBranchesAndSubs: 4, needLoop: true, needSkylight: true, needCathedral: true },
    { id: 'archipelago', seed: 1, minMaxTotalLen: 185, minMaxBranchesAndSubs: 2, needLoop: true, needSkylight: false, needCathedral: false },
    { id: 'ice', seed: 1, minMaxTotalLen: 400, minMaxBranchesAndSubs: 5, needLoop: true, needSkylight: true, needCathedral: true },
  ]

  // One biome per test case so heavy CPU load never stacks 12 worldgens into one 60 s timeout (#1970).
  it.each(biomeCases)(
    'generates deep multi-branch cavern networks with loops, cathedrals, skylights, and deterministic checksum on $id (seed $seed)',
    (tc) => {
      const data = cachedWorld(tc.id, tc.seed)
      const caverns = data.caverns ?? []
      expect(caverns.length, `${tc.id}.${tc.seed} cavern count`).toBeGreaterThan(0)

      let maxTotalLen = 0
      let maxBranchesAndSubs = 0
      let totalLoops = 0
      let totalSkylights = 0
      let hasCathedral = false

      for (const c of caverns) {
        const len = cavernTotalLength(c)
        if (len > maxTotalLen) maxTotalLen = len
        const brCount = (c.branches?.length ?? 0) + (c.subBranches?.length ?? 0)
        if (brCount > maxBranchesAndSubs) maxBranchesAndSubs = brCount
        totalLoops += c.loops?.length ?? 0
        totalSkylights += c.skylights?.length ?? 0
        if (
          c.chamberHeight >= 18
          || (c.branches ?? []).some(b => b.cathedral || b.pocketHeight >= 18)
          || (c.chambers ?? []).some(ch => ch.height >= 15)
        ) {
          hasCathedral = true
        }

        // Gentle drivable floor grades (<= 18 deg) across the main bore and any descent.
        for (let s = 1; s <= c.length; s += 2) {
          const dt = centreline(c, s) - centreline(c, s - 1)
          const stepDist = Math.hypot(1, dt)
          const grade = Math.abs(floorAt(c, s) - floorAt(c, s - 1)) / stepDist
          expect(grade, `${tc.id}.${tc.seed} grade at s=${s}`).toBeLessThanOrEqual(0.33)
        }
      }

      expect(maxTotalLen, `${tc.id}.${tc.seed} max network length`).toBeGreaterThanOrEqual(tc.minMaxTotalLen)
      expect(maxBranchesAndSubs, `${tc.id}.${tc.seed} max branches+subBranches`).toBeGreaterThanOrEqual(tc.minMaxBranchesAndSubs)
      if (tc.needLoop) expect(totalLoops, `${tc.id}.${tc.seed} loops`).toBeGreaterThanOrEqual(1)
      if (tc.needSkylight) expect(totalSkylights, `${tc.id}.${tc.seed} skylights`).toBeGreaterThanOrEqual(1)
      if (tc.needCathedral) expect(hasCathedral, `${tc.id}.${tc.seed} vaulted cathedral`).toBe(true)

      // Minimap cutaway X-ray (#729) handles the flagship branching network cleanly.
      const flagship = [...caverns].sort((a, b) => cavernTotalLength(b) - cavernTotalLength(a))[0]
      const cut = planCutaway(flagship, data.size, 180)
      expect(cut.channels.length).toBe(1 + (flagship.branches?.length ?? 0))
      for (const ch of cut.channels) {
        expect(ch.points.length).toBeGreaterThanOrEqual(2)
        expect(Number.isFinite(ch.points[0].x) && Number.isFinite(ch.points[0].z)).toBe(true)
      }

      // Deterministic multiplayer checksum parity on fresh cold rebuild.
      const again = buildWorld(tc.id, tc.seed)
      expect(terrainChecksum(again), `${tc.id}.${tc.seed} determinism`).toBe(terrainChecksum(data))
      expect((again.caverns ?? []).length).toBe(caverns.length)
    },
    60_000,
  )

  it('punches skylight chimneys cleanly through the surface skin with drivable clear floors underneath', () => {
    const data = cachedWorld('volcanic', 1)
    const skyCavern = (data.caverns ?? []).find(c => (c.skylights?.length ?? 0) > 0)
    expect(skyCavern).toBeDefined()
    const sk = skyCavern!.skylights![0]

    const plan = cavernGroundPlan(data, skyCavern!)
    const g = skyCavern!.ground
    const half = data.size / 2
    const ix = Math.round((sk.worldX + half) / data.cell) - g.ix0
    const iz = Math.round((sk.worldZ + half) / data.cell) - g.iz0
    if (ix >= 0 && ix < plan.cellsX && iz >= 0 && iz < plan.cellsZ) {
      expect(plan.covered[iz * plan.cellsX + ix]).toBe(0)
    }

    const vol = buildCavernVolume(data, skyCavern!, 1)
    expect(vol.rock.indices.length).toBeGreaterThan(0)
    expect(vol.collider.indices.length).toBeGreaterThan(0)

    // No collider triangle blocks the driving clearance envelope on the floor under the skylight.
    const V = vol.collider.vertices
    const I = vol.collider.indices
    const w = { x: 0, z: 0 }
    toWorld(skyCavern!, sk.s, sk.t, w)
    const lx = w.x - skyCavern!.centreX
    const lz = w.z - skyCavern!.centreZ
    let blockedDrive = false
    for (let i = 0; i < I.length; i += 3) {
      const a = I[i] * 3, b = I[i + 1] * 3, d = I[i + 2] * 3
      const ax = V[a], az = V[a + 2], bx = V[b], bz = V[b + 2], cx = V[d], cz = V[d + 2]
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
      if (Math.abs(det) < 1e-8) continue
      const u = ((bz - cz) * (lx - cx) + (cx - bx) * (lz - cz)) / det
      const v = ((cz - az) * (lx - cx) + (ax - cx) * (lz - cz)) / det
      if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) continue
      const y = u * V[a + 1] + v * V[b + 1] + (1 - u - v) * V[d + 1]
      if (y > sk.floorY + 0.4 && y < sk.floorY + CLEAR_LANE_TOP) {
        blockedDrive = true
        break
      }
    }
    expect(blockedDrive).toBe(false)
  })
})
