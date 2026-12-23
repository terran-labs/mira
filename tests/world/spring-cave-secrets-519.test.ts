import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { sampleGrid } from '../../src/world/terrain/surface'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import { buildStillSurface } from '../../src/world/water/surface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

describe('legacy spring pools (#519)', () => {
  it('keeps spring cave pool liquid queries and drawn surfaces in agreement across the whole chamber (#629)', () => {
    const CASES = [
      ['archipelago', 8526],
      ['archipelago', 1],
      ['alpine', 1],
      ['volcanic', 1],
      ['ice', 1],
      ['swamp', 1],
    ] as const
    const roadClear = ROAD_FLAT_HALF + 1.5
    let checkedCaves = 0

    for (const [planet, seed] of CASES) {
      applyPlanet(planet, seed)
      params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const sampler = new HeightSampler(data)
      const caves = data.caves ?? []

      for (const c of caves) {
        checkedCaves++
        const wallT = Math.max(3.0, c.wallThick * 0.65)

        // 1. Every navigable chamber floor point below c.surfaceY returns c.surfaceY from the query.
        let floorChecked = 0
        for (let deg = 45; deg <= 315; deg += 15) {
          const rad = (deg * Math.PI) / 180
          for (let r = 1; r < c.poolRadius; r += 1) {
            const lx = Math.sin(rad) * r
            const lz = -c.poolCenterBack + Math.cos(rad) * r
            const wx = c.x + lx * c.dirZ + lz * c.dirX
            const wz = c.z - lx * c.dirX + lz * c.dirZ
            const ground = sampler.heightAt(wx, wz)
            if (ground < c.surfaceY) {
              floorChecked++
              expect(
                springCavePoolSurfaceAt(caves, wx, wz, -Infinity),
                `${planet} ${seed} chamber floor deg=${deg} r=${r}`,
              ).toBeCloseTo(c.surfaceY, 4)
            }
          }
        }
        expect(floorChecked, `${planet} ${seed} submerged floor samples`).toBeGreaterThan(20)

        // 2. Check road clearance and dry ground beyond the pool.
        let dryOutsideWall = 0
        for (let deg = 0; deg < 360; deg += 10) {
          const rad = (deg * Math.PI) / 180
          const lx = Math.sin(rad) * c.poolRadius
          const lz = -c.poolCenterBack + Math.cos(rad) * c.poolRadius
          const wx = c.x + lx * c.dirZ + lz * c.dirX
          const wz = c.z - lx * c.dirX + lz * c.dirZ
          const ground = sampler.heightAt(wx, wz)
          if (ground < c.surfaceY) {
            expect(sampleGrid(data, data.roadDist, wx, wz), `${planet} ${seed} rim clear of roads deg=${deg}`).toBeGreaterThanOrEqual(roadClear)
          }
          // Beyond the outer rock wall where the hillside rises above c.surfaceY, the query stays dry.
          const outR = c.chamberRadius + wallT + 2
          const ox = c.x + Math.sin(rad) * outR * c.dirZ + (-c.poolCenterBack + Math.cos(rad) * outR) * c.dirX
          const oz = c.z - Math.sin(rad) * outR * c.dirX + (-c.poolCenterBack + Math.cos(rad) * outR) * c.dirZ
          const outGround = sampler.heightAt(ox, oz)
          if (outGround > c.surfaceY) {
            dryOutsideWall++
            const surf = springCavePoolSurfaceAt(caves, ox, oz, -Infinity)
            expect(surf <= outGround, `${planet} ${seed} dry outside wall deg=${deg}`).toBe(true)
          }
        }
        expect(dryOutsideWall, `${planet} ${seed} dry outside wall checks`).toBeGreaterThan(0)

        // 3. Every drawn pool vertex sits flat at c.surfaceY (no mid-chamber lip cliff drop).
        for (const spacing of [3, 1]) {
          const geom = buildStillSurface(sampler, c.poolX, c.surfaceY, c.poolZ, c.poolRadius, spacing)
          const pos = geom.getAttribute('position')
          for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
            expect(y, `${planet} ${seed} drawn pool vertex y`).toBeCloseTo(c.surfaceY, 4)
            if (Math.hypot(x - c.poolX, z - c.poolZ) < c.poolRadius - 1e-3 && sampler.heightAt(x, z) < c.surfaceY) {
              expect(springCavePoolSurfaceAt(caves, x, z, -Infinity)).toBeCloseTo(y, 4)
            }
          }
          geom.dispose()
        }
      }

      // Specific regression check for #629: Archipelago seed 8526 rear chamber resting point.
      if (planet === 'archipelago' && seed === 8526) {
        const cave0 = caves[0]
        const rx = data.settings.waterwaysV2 ? cave0.poolX - cave0.dirX * (cave0.poolRadius * 0.55) : 101.5
        const rz = data.settings.waterwaysV2 ? cave0.poolZ - cave0.dirZ * (cave0.poolRadius * 0.55) : -413.4
        const ground = sampler.heightAt(rx, rz)
        expect(ground).toBeLessThan(cave0.surfaceY - 0.5)
        expect(springCavePoolSurfaceAt(caves, rx, rz, -Infinity)).toBeCloseTo(cave0.surfaceY, 4)
      }
    }
    expect(checkedCaves).toBeGreaterThanOrEqual(9)
  })

  it('compiles caveRock magma-only shader cleanly in WGSL and GLSL without cyan spring emissive (#660)', () => {
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const geom = new THREE.BoxGeometry(1, 1, 1)
    const count = geom.getAttribute('position').count
    geom.setAttribute('cavernData', new THREE.BufferAttribute(new Float32Array(count * 4), 4))
    const mesh = new THREE.Mesh(geom, rock.material)
    try {
      const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      expect(wgsl.fragment).not.toContain('0.16, 0.88')
      expect(wgsl.fragment).not.toContain('1.05')
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      expect(glsl.fragment).not.toContain('0.16, 0.88')
      expect(glsl.fragment).not.toContain('1.05')
    } finally {
      geom.dispose()
      rock.dispose()
      look.dispose()
    }
  })
})
