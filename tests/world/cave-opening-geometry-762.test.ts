/**
 * Core cave opening geometry and floor-seam invariants (#762).
 *
 * Bugs these hold off across Alpine cliff shelters and general planetary caverns:
 *  1. Protruding uncarved hillside shards in front of or beside the mouth: `cavernGroundPlan`
 *     must enclose every hillside patch cell where the cavity or collar breaches the surface so
 *     `cavern-ground` never leaves raw 4 m hillside triangles sticking out of the opening.
 *  2. Hard horizontal floor edge across the cave mouth: cold caverns and shelters let the driven
 *     terrain heightfield serve as one continuous floor (`hasLiftedRockFloor` false) instead of
 *     floating a 6 cm rock floor sheet split abruptly at `skin = 0.5`.
 *  3. Saw-tooth jagged mouth rims: `splitOuterRock` clips straddling triangles exactly along the
 *     `OUTER_ROCK_ISO` contour with finite positions and unit normals, keeping zero extra mobile
 *     pipelines (`castShadow = false`, `receiveShadow = true` on clipmap insets).
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { Caverns, OUTER_ROCK_ISO } from '../../src/world/terrain/caves/Caverns'
import { buildCavernVolume, cavernGroundPlan } from '../../src/world/terrain/caves/cavernVolume'
import { floorAt, hasLiftedRockFloor, planDistance, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { smoothstep } from '../../src/world/terrain/noise'

afterAll(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function buildWorld(planet: string, seed: number): TerrainData {
  applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
  params.set(terrainCaves.def.id, 1)
  const settings = { ...currentTerrainSettings(), caves: 1, ...(planet === 'alpine' ? { alpineRevision: 1 } : {}) }
  return generateTerrain(seed, settings)
}

const WORLDS: readonly (readonly [string, number])[] = [
  ['alpine', 680636],
  ['alpine', 373048],
  ['alpine', 1],
  ['volcanic', 6],
]

describe('core cave opening geometry and floor seam (#762)', () => {
  for (const [planet, seed] of WORLDS) {
    it(`${planet} ${seed}: zero protruding hillside mouth shards and seamless floor`, () => {
      const data = buildWorld(planet, seed)
      const caverns = data.caverns ?? []
      expect(caverns.length, `${planet} ${seed} has caverns`).toBeGreaterThan(0)

      for (const c of caverns) {
        const plan = cavernGroundPlan(data, c)
        const g = c.ground
        const gNx = g.nx
        const sMinIn = plan.s0 + 3, sMaxIn = plan.s1 - 3, tMinIn = plan.t0 + 3, tMaxIn = plan.t1 - 3
        const maxFloorY = c.through && c.exitY !== undefined ? Math.max(c.y, c.exitY) : c.y
        const maxYTop = maxFloorY + plan.maxCavityH + (c.through ? 22 : 12) + (c.through ? 44 : 26)

        // 1. Every hillside cell breached near the mouth lies inside the meshed volume box so
        // `cavern-ground` never slams an uncarved 4 m hillside triangle across the opening.
        let protrudingCells = 0
        for (let iz = 1; iz < plan.cellsZ - 1; iz++) {
          for (let ix = 1; ix < plan.cellsX - 1; ix++) {
            if (!plan.covered[iz * plan.cellsX + ix]) continue
            const a = iz * gNx + ix, b = a + 1, c0 = a + gNx, d0 = c0 + 1
            if (Math.min(plan.pv[a], plan.pv[b], plan.pv[c0], plan.pv[d0]) >= 2.5) continue
            const hi = Math.max(g.heights[a], g.heights[b], g.heights[c0], g.heights[d0])
            const lo = Math.min(g.heights[a], g.heights[b], g.heights[c0], g.heights[d0])
            const minS = Math.min(plan.ps[a], plan.ps[b], plan.ps[c0], plan.ps[d0])
            const maxS = Math.max(plan.ps[a], plan.ps[b], plan.ps[c0], plan.ps[d0])
            const fMin = Math.min(floorAt(c, minS), floorAt(c, maxS))
            const fMax = Math.max(floorAt(c, minS), floorAt(c, maxS))
            if (hi <= fMin + 0.15 || lo >= fMax + c.tunnelHeight + 4 || hi >= maxYTop - 1) continue
            const inside =
              plan.ps[a] >= sMinIn && plan.ps[a] <= sMaxIn && plan.pt[a] >= tMinIn && plan.pt[a] <= tMaxIn &&
              plan.ps[b] >= sMinIn && plan.ps[b] <= sMaxIn && plan.pt[b] >= tMinIn && plan.pt[b] <= tMaxIn &&
              plan.ps[c0] >= sMinIn && plan.ps[c0] <= sMaxIn && plan.pt[c0] >= tMinIn && plan.pt[c0] <= tMaxIn &&
              plan.ps[d0] >= sMinIn && plan.ps[d0] <= sMaxIn && plan.pt[d0] >= tMinIn && plan.pt[d0] <= tMaxIn
            if (!inside) protrudingCells++
          }
        }
        expect(protrudingCells, `${planet} ${seed} ${c.kind} covered mouth cells outside volume box`).toBe(0)

        // 2. Cold caverns and shelters never float a horizontal rock floor sheet over the heightfield.
        if (!hasLiftedRockFloor(c)) {
          const vol = buildCavernVolume(data, c, 2)
          const idx = vol.rock.indices, pos = vol.rock.positions, nor = vol.rock.normals
          const loc = { s: 0, t: 0 }
          let floatingFloorTris = 0
          for (let i = 0; i < idx.length; i += 3) {
            const a = idx[i], b = idx[i + 1], d = idx[i + 2]
            const ny = (nor[a * 3 + 1] + nor[b * 3 + 1] + nor[d * 3 + 1]) / 3
            if (ny <= 0.95) continue
            const mx = c.centreX + (pos[a * 3] + pos[b * 3] + pos[d * 3]) / 3
            const my = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[d * 3 + 1]) / 3
            const mz = c.centreZ + (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[d * 3 + 2]) / 3
            toLocal(c, mx, mz, loc)
            if (planDistance(c, loc.s, loc.t) < -1 && Math.abs(my - floorAt(c, loc.s)) < 0.25) {
              floatingFloorTris++
            }
          }
          expect(floatingFloorTris, `${planet} ${seed} ${c.kind} floating floor tris`).toBe(0)
        }
      }
    }, 60_000)
  }

  it('clips cavern-outer-rock cleanly along OUTER_ROCK_ISO with zero straddling saw-tooth triangles', () => {
    const prevProfile = qualityProfile.value
    params.set(qualityProfile.def.id, 1) // mobile
    for (const [planet, seed] of [['alpine', 680636], ['volcanic', 6]] as const) {
      const data = buildWorld(planet, seed)
      const sampler = new HeightSampler(data)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const look = createTerrainMaterial()
      const clipMat = new THREE.MeshStandardNodeMaterial({ name: 'terrain-clipmap-stub' })
      const caveRock = createCaveRock(look)
      const fakeWorld = {} as unknown as import('@dimforge/rapier3d-compat').World
      const caverns = new Caverns(scene, fakeWorld, sampler, camera, look, caveRock, true, false, () => clipMat)
      try {
        let checkedOuter = 0, checkedRock = 0
        for (const mesh of caverns.precompileMeshes()) {
          if (mesh.name.startsWith('cavern-outer-rock-')) {
            checkedOuter++
            expect(mesh.material).toBe(clipMat)
            expect(mesh.receiveShadow).toBe(true)
            expect(mesh.castShadow).toBe(false)
            const pos = mesh.geometry.getAttribute('position')
            const frame = mesh.geometry.getAttribute('insetFrame')
            for (let i = 0; i < pos.count; i++) {
              expect(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i))).toBe(true)
              const nl = Math.hypot(frame.getX(i), frame.getY(i), frame.getZ(i))
              expect(nl).toBeGreaterThan(0.95)
              expect(nl).toBeLessThan(1.05)
            }
          }
          if (mesh.name.startsWith('cavern-rock-')) {
            checkedRock++
            const idx = mesh.geometry.getIndex()!
            const dataAttr = mesh.geometry.getAttribute('cavernData')
            const norAttr = mesh.geometry.getAttribute('normal')
            // No interior rock triangle may cross well above OUTER_ROCK_ISO (exact iso-contour clip).
            // Only those it draws: the rest cast the shadow of the outer rock.
            let straddling = 0
            const drawn = (mesh.geometry.userData.caveInnerIndices as number | undefined) ?? idx.count
            for (let i = 0; i < drawn; i += 3) {
              const vs = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)]
              for (const vi of vs) {
                const score = dataAttr.getX(vi) * smoothstep(-0.28, 0.08, norAttr.getY(vi))
                if (score > OUTER_ROCK_ISO + 0.02) { straddling++; break }
              }
            }
            expect(straddling, `${planet} ${seed} ${mesh.name} unclipped outer-score vertices`).toBe(0)
          }
        }
        expect(checkedOuter, `${planet} ${seed} outer rock meshes`).toBeGreaterThan(0)
        expect(checkedRock, `${planet} ${seed} cave rock meshes`).toBeGreaterThan(0)
      } finally {
        caverns.dispose()
        caveRock.dispose()
        clipMat.dispose()
        look.dispose()
      }
    }
    params.set(qualityProfile.def.id, prevProfile)
  }, 60_000)
})
