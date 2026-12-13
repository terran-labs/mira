/**
 * Blocking invariant tests for #569 First-Principles Waterways Redesign:
 *   Pillar 1: Bank-seated rivers with zero open-air water edges / vertical skirt walls.
 *   Pillar 2: Larger vaulted spring caverns with calm central spring pools and dry drivable perimeter walkways.
 *   Pillar 3: Deterministic watershed routing connecting to ocean mouths, tributaries, or broad natural lakes.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainWaterwaysV2 } from '../../shared/previewParams'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { buildSpringHood } from '../../src/world/terrain/caves/hoodVolume'
import { riverSpeed } from '../../src/world/terrain/lava'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import { apronGeometry } from '../../src/world/terrain/volcanics'
import {
  clipRiverAboveLevel,
  computeContainedHalfWidths,
  confluenceLine,
  drapedRivers,
  receivingWater,
  seatLevel,
} from '../../src/world/water/falls'
import {
  RIVER_SKIRT,
  buildRiverSurface,
  buildStillSurface,
  createWaterSurface,
} from '../../src/world/water/surface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(terrainWaterwaysV2.def.id, terrainWaterwaysV2.def.default)
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

describe('first-principles waterways redesign (#569)', () => {
  it('keeps production default disabled while enabling waterwaysV2 on beta preview', () => {
    expect(terrainWaterwaysV2.def.default).toBe(0)
    expect(terrainWaterwaysV2.def.betaDefault).toBe(1)

    applyPlanet('alpine', 373048)
    const prodSettings = { ...currentTerrainSettings(), waterwaysV2: 0 }
    const prodData = generateTerrain(373048, prodSettings)
    for (const c of prodData.caves ?? []) {
      expect(c.outletHalfWidth).toBeUndefined()
    }
  })

  it('Pillar 1 & 3: seats river edges inside banks with zero open-air curtains and routes rivers to ocean, tributaries, or broad lakes', () => {
    const worlds: readonly (readonly [string, number])[] = [
      ['archipelago', 8526],
      ['archipelago', 1],
      ['alpine', 373048],
      ['alpine', 1],
      ['swamp', 1],
      ['volcanic', 1],
    ]

    let checkedRivers = 0
    let oceanRivers = 0

    for (const [planet, seed] of worlds) {
      applyPlanet(planet, seed)
      const settings = { ...currentTerrainSettings(), waterwaysV2: 1 }
      const data = generateTerrain(seed, settings)
      sealSeam(data)
      const sampler = new HeightSampler(data)
      const seaLevel = data.settings.dry ? -Infinity : 0
      const lines = drapedRivers(data.lava, sampler, seaLevel, true)
      const blendAt = receivingWater(data.lava, seaLevel, true)
      const bodyAt = receivingWater(
        {
          lake: data.lava.lake && data.lava.lake.surface > seaLevel + 0.02 ? data.lava.lake : null,
          rivers: data.lava.rivers,
          pools: data.lava.pools.filter((p) => p.surface > seaLevel + 0.02),
        },
        -Infinity,
      )

      // Pillar 3: No cramped <= 14 m terminal river box canyons on wet worlds.
      for (const p of data.lava.pools) {
        if (p.hotSpring) continue
        expect(p.radius, `${planet} ${seed} terminal lake radius`).toBeGreaterThanOrEqual(24)
      }

      for (const [ri, r] of data.lava.rivers.entries()) {
        const label = `${planet} ${seed} river ${ri}`
        expect(r.points.length, label).toBeGreaterThanOrEqual(2)
        checkedRivers++

        // Monotonic non-increasing river elevation along every point.
        for (let k = 1; k < r.points.length; k++) {
          expect(r.points[k].y, `${label} monotonic pt ${k}`).toBeLessThanOrEqual(r.points[k - 1].y + 1e-6)
        }

        if (r.seaMouth) {
          oceanRivers++
          expect(r.points[r.points.length - 1].y, `${label} seaMouth end`).toBeLessThanOrEqual(0.05)
        } else if (!r.tributary) {
          expect(r.pool.radius, `${label} terminal lake radius`).toBeGreaterThanOrEqual(24)
        }

        const rawLine = confluenceLine(lines[ri], blendAt, bodyAt)
        const riverLine = clipRiverAboveLevel(rawLine, seaLevel)
        if (riverLine.length < 2) continue

        const halfWidths = computeContainedHalfWidths(sampler, riverLine, r.width * 0.5, blendAt)
        const ribbon = buildRiverSurface(
          sampler,
          riverLine,
          r.width + 2.5,
          (slope) => riverSpeed(slope, 10),
          2,
          {
            seat: seatLevel(r, blendAt),
            minY: seaLevel,
            bankTucked: true,
            skirt: 1.25,
            halfWidths,
          },
        )
        const pos = ribbon.getAttribute('position')
        const edge = ribbon.getAttribute('edge')
        const uvAttr = ribbon.getAttribute('uv')
        const slopeAttr = ribbon.getAttribute('slope')
        const seatFn = seatLevel(r, blendAt)

        // Determine cross-section column count from the leading row (uv.y === 0).
        let cols = 0
        while (cols < pos.count && uvAttr.getY(cols) === 0) cols++
        const rows = cols > 0 ? Math.floor(pos.count / cols) : 0

        // Pillar 1: Every outer skirt vertex outside receiving water is strictly buried inside terrain (zero air curtains).
        for (let vi = 0; vi < pos.count; vi++) {
          const e = edge.getX(vi)
          if (e > RIVER_SKIRT + 1e-4) continue
          const x = pos.getX(vi)
          const y = pos.getY(vi)
          const z = pos.getZ(vi)
          const g = sampler.heightAt(x, z)
          const stillY = Math.max(blendAt(x, z), seatFn(x, z))
          const overReceiving = stillY >= y - 0.25 || y <= seaLevel + 0.05
          if (overReceiving) continue
          expect(g, `${label} outer skirt v${vi} buried in terrain`).toBeGreaterThanOrEqual(y - 0.05)
        }

        // Pillar 1 inner-edge containment: on non-waterfall, non-receiving-water cross-sections,
        // no inner-edge vertex sits at full width over an uncontained low flank.
        if (cols >= 3) {
          const minHalf = Math.min(r.width * 0.5, 1.0)
          const res = data.resolution
          const halfSize = data.size * 0.5
          const invCell = 1 / data.cell
          for (let row = 0; row < rows; row++) {
            const base = row * cols
            if (slopeAttr.getX(base) > 0.45) continue
            for (const [outerCol, innerCol] of [
              [0, 1],
              [cols - 1, cols - 2],
            ] as const) {
              const oi = base + outerCol
              const ii = base + innerCol
              const ox = pos.getX(oi), oz = pos.getZ(oi)
              const ix = pos.getX(ii), iy = pos.getY(ii), iz = pos.getZ(ii)
              const stillY = Math.max(blendAt(ox, oz), seatFn(ox, oz), blendAt(ix, iz), seatFn(ix, iz))
              if (stillY >= iy - 0.25 || iy <= seaLevel + 0.05) continue
              const gx = Math.min(res - 1, Math.max(0, Math.round((ix + halfSize) * invCell)))
              const gz = Math.min(res - 1, Math.max(0, Math.round((iz + halfSize) * invCell)))
              if (data.roadDist[gz * res + gx] <= 18) continue
              const outerGround = sampler.heightAt(ox, oz)
              const bankBeyond = sampler.heightAt(ix + (ox - ix) * 1.9, iz + (oz - iz) * 1.9)
              const pinched = Math.abs(uvAttr.getX(ii)) <= minHalf + 0.65
              const contained = Math.max(outerGround, bankBeyond) >= iy - 0.05 || pinched
              expect(contained, `${label} row ${row} col ${innerCol} inner edge contained`).toBe(true)
            }
          }
        }
        ribbon.dispose()
      }
    }

    expect(checkedRivers).toBeGreaterThan(0)
    expect(oceanRivers).toBeGreaterThan(0)
  })

  it('Pillar 2: carves larger vaulted spring caverns with calm central pools, dry drivable perimeter walkways, and welded hoods', () => {
    const worlds: readonly (readonly [string, number])[] = [
      ['alpine', 373048],
      ['archipelago', 8526],
      ['archipelago', 1],
      ['volcanic', 1],
      ['swamp', 1],
    ]

    let checkedCaves = 0
    let checkedColdCaves = 0

    for (const [planet, seed] of worlds) {
      applyPlanet(planet, seed)
      const settings = { ...currentTerrainSettings(), waterwaysV2: 1 }
      const data = generateTerrain(seed, settings)
      sealSeam(data)
      const sampler = new HeightSampler(data)
      const caves = data.caves ?? []

      for (const [ci, c] of caves.entries()) {
        const label = `${planet} ${seed} cave ${ci}`
        checkedCaves++

        // Enlarged vaulted proportions with central pool strictly inside the chamber.
        expect(c.chamberRadius, `${label} chamberRadius`).toBeGreaterThanOrEqual(13.5)
        expect(c.chamberHeight, `${label} chamberHeight`).toBeGreaterThanOrEqual(11.0)
        expect(c.poolRadius, `${label} poolRadius <= 0.62 * chamberRadius`).toBeLessThanOrEqual(c.chamberRadius * 0.62)
        expect(c.outletHalfWidth, `${label} outletHalfWidth`).toBeDefined()
        expect(c.outletHalfWidth!, `${label} outletHalfWidth range`).toBeGreaterThanOrEqual(2.5)

        // Central pool core is submerged and returns exact spring liquid surface.
        expect(sampler.heightAt(c.poolX, c.poolZ), `${label} pool center depth`).toBeLessThan(c.surfaceY - 0.5)
        expect(springCavePoolSurfaceAt(caves, c.poolX, c.poolZ, -Infinity), `${label} pool center surface`).toBeCloseTo(
          c.surfaceY,
          4,
        )

        // Dry drivable perimeter ring between poolRadius and chamberRadius (excluding the forward outlet sector).
        const ringR = (c.poolRadius + c.chamberRadius) * 0.5
        let ringSamples = 0
        let drySamples = 0
        for (let k = 0; k < 16; k++) {
          const ang = (k / 16) * Math.PI * 2
          const lx = Math.sin(ang) * ringR
          const cdz = Math.cos(ang) * ringR
          // Exclude the narrow forward outlet stream throat facing +lz toward the mouth.
          if (cdz > 0 && Math.abs(lx) <= (c.outletHalfWidth ?? 3.0) + 2.2) continue
          ringSamples++
          const lz = -c.poolCenterBack + cdz
          const wx = c.x + lx * c.dirZ + lz * c.dirX
          const wz = c.z - lx * c.dirX + lz * c.dirZ
          if (sampler.heightAt(wx, wz) >= c.surfaceY + 0.15) drySamples++
          expect(springCavePoolSurfaceAt(caves, wx, wz, -Infinity), `${label} perimeter dry query`).toBe(-Infinity)
        }
        expect(drySamples / Math.max(1, ringSamples), `${label} dry perimeter coverage`).toBeGreaterThanOrEqual(0.65)

        // Calm sheltered spring pool mesh encodes churn = -1 for wave damping with zero new pipelines.
        const stillGeom = buildStillSurface(sampler, c.poolX, c.surfaceY, c.poolZ, c.poolRadius + 0.85, 2, undefined, true)
        const churnAttr = stillGeom.getAttribute('churn')
        expect(churnAttr.count).toBeGreaterThan(0)
        expect(churnAttr.getX(0)).toBe(-1)
        stillGeom.dispose()

        // Welded hood volume stays cleanly joined (joinGap <= 0) and preserves #660 natural cold-cave lighting (glow === 0).
        const hood = buildSpringHood(data, sampler, c)
        expect(hood.positions.length, `${label} hood verts`).toBeGreaterThan(0)
        expect(hood.joinGap, `${label} hood joinGap`).toBeLessThanOrEqual(0)
        if (!c.hot) {
          checkedColdCaves++
          let maxGlow = 0
          for (let i = 0; i < hood.glow.length; i++) if (hood.glow[i] > maxGlow) maxGlow = hood.glow[i]
          expect(maxGlow, `${label} cold cave glow`).toBe(0)
        }
      }
    }

    expect(checkedCaves).toBeGreaterThan(0)
    expect(checkedColdCaves).toBeGreaterThan(0)
  })

  it('compiles calm spring pool damping cleanly across Desktop and Mobile WGSL/GLSL with zero scope errors', () => {
    const geo = apronGeometry({ size: 200, heightAt: () => -20 }, 100)
    const profiles = [
      { name: 'desktop', value: 2 },
      { name: 'mobile', value: 1 },
    ] as const

    for (const prof of profiles) {
      params.set(qualityProfile.def.id, prof.value)
      const sea = createWaterSurface('sea')
      const river = createWaterSurface('river')
      const seaMesh = new THREE.Mesh(geo, sea.material)
      const riverMesh = new THREE.Mesh(geo, river.material)
      try {
        for (const [label, mesh] of [
          [`${prof.name} sea`, seaMesh],
          [`${prof.name} river`, riverMesh],
        ] as const) {
          const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
          expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${label} WGSL`).toEqual([])
          const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} GLSL`).toEqual([])
        }
      } finally {
        sea.material.dispose()
        river.material.dispose()
      }
    }
    geo.dispose()
  })
})
