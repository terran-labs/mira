/**
 * Blocking invariant test for #519: every procedural mountainside spring water/lava arch opens
 * into a real, drivable secret cave interior with Omega Leviathan clearance, solid floor and
 * ceiling, and a hidden glowing interior spring pool.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, createWorld } from '../../src/core/physics'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { buildSpringHood, springCaveArchLean, springCaveVaultSdf } from '../../src/world/terrain/caves/hoodVolume'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { sampleGrid } from '../../src/world/terrain/surface'
import { SpringCaves } from '../../src/world/terrain/SpringCaves'
import {
  MIN_SPRING_CAVE_ARCH_HEIGHT,
  MIN_SPRING_CAVE_CHAMBER_RADIUS,
  MIN_SPRING_CAVE_HALF_WIDTH,
  MIN_SPRING_CAVE_POOL_RADIUS,
  springCavePoolSurfaceAt,
} from '../../src/world/terrain/springCaveLayout'
import { buildStillSurface } from '../../src/world/water/surface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

/** True when any triangle of the trimesh collider intersects the vertical segment `[y0, y1]` at `(px, pz)`. */
function verticalBlocked(V: Float32Array, I: Uint32Array, px: number, y0: number, y1: number, pz: number): boolean {
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, d = I[i + 2] * 3
    const ax = V[a] - px, az = V[a + 2] - pz
    const bx = V[b] - px, bz = V[b + 2] - pz
    const dx = V[d] - px, dz = V[d + 2] - pz
    const w0 = bx * dz - bz * dx, w1 = dx * az - dz * ax, w2 = ax * bz - az * bx
    if ((w0 < 0 || w1 < 0 || w2 < 0) && (w0 > 0 || w1 > 0 || w2 > 0)) continue
    const sum = w0 + w1 + w2
    if (Math.abs(sum) < 1e-9) continue
    const y = (w0 * V[a + 1] + w1 * V[b + 1] + w2 * V[d + 1]) / sum
    if (y > y0 && y < y1) return true
  }
  return false
}

describe('secret caves & hidden interior springs behind every mountainside arch (#519)', () => {
  const WORLDS = [
    ['alpine', 1],
    ['archipelago', 1],
    ['volcanic', 1],
    ['volcanic', 3],
    ['ice', 1],
    ['swamp', 1],
  ] as const

  it('guarantees every generated mountainside arch opens into a navigable Leviathan-sized secret cave with a glowing interior spring pool', () => {
    let checkedCaves = 0
    for (const [planet, seed] of WORLDS) {
      applyPlanet(planet, seed)
      params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const sampler = new HeightSampler(data)
      const caves = data.caves ?? []

      for (const c of caves) {
        checkedCaves++
        // 1. Dimensions comfortably clear Omega Leviathan (width ~2.8 m, height ~3.1 m, length 6.3 m).
        expect(c.halfWidth, `${planet} ${seed} halfWidth`).toBeGreaterThanOrEqual(MIN_SPRING_CAVE_HALF_WIDTH)
        expect(c.archHeight, `${planet} ${seed} archHeight`).toBeGreaterThanOrEqual(MIN_SPRING_CAVE_ARCH_HEIGHT)
        expect(c.chamberRadius, `${planet} ${seed} chamberRadius`).toBeGreaterThanOrEqual(MIN_SPRING_CAVE_CHAMBER_RADIUS)
        expect(c.chamberHeight, `${planet} ${seed} chamberHeight`).toBeGreaterThan(c.archHeight)
        expect(c.poolRadius, `${planet} ${seed} poolRadius`).toBeGreaterThanOrEqual(MIN_SPRING_CAVE_POOL_RADIUS)
        expect(c.depthBack, `${planet} ${seed} depthBack`).toBeGreaterThanOrEqual(18)

        // 2. Hidden interior spring pool floor is carved below liquid surface and returns real water/lava.
        const poolFloorY = sampler.heightAt(c.poolX, c.poolZ)
        expect(poolFloorY, `${planet} ${seed} interior pool floor`).toBeLessThan(c.surfaceY - 0.35)
        expect(springCavePoolSurfaceAt(caves, c.poolX, c.poolZ, -Infinity)).toBeCloseTo(c.surfaceY, 4)

        // Still water/lava mesh for the interior spring pool builds with finite vertices.
        const stillGeom = buildStillSurface(sampler, c.poolX, c.surfaceY, c.poolZ, c.poolRadius, 2)
        const pos = stillGeom.getAttribute('position')
        expect(pos.count).toBeGreaterThan(12)
        for (let i = 0; i < pos.count * 3; i++) expect(Number.isFinite(pos.array[i])).toBe(true)
        stillGeom.dispose()

        // 3. Welded 3D rock hood opens continuously from mouth (+depthFront) to chamber center (-poolCenterBack),
        // with zero obstacles in the Omega Leviathan drive envelope (+0.35..+3.5 m) and a solid roof overhead.
        const hood = buildSpringHood(data, sampler, c)
        expect(hood.joinGap).toBeLessThan(-0.05)

        const toWorld = (lx: number, lz: number) => ({
          x: c.x + lx * c.dirZ + lz * c.dirX,
          z: c.z - lx * c.dirX + lz * c.dirZ,
        })
        for (let lz = c.depthFront; lz >= -c.poolCenterBack; lz -= 2.5) {
          for (const lx of [-2.2, 0, 2.2]) {
            const p = toWorld(lx, lz)
            const floor = sampler.heightAt(p.x, p.z)
            expect(
              verticalBlocked(hood.positions, hood.indices, p.x - c.x, floor + 0.35, floor + 3.5, p.z - c.z),
              `${planet} ${seed} tunnel/chamber blocked at lx=${lx} lz=${lz}`,
            ).toBe(false)
          }
        }
        // Solid rock roof overhead at mouth and over the hidden spring chamber center.
        for (const lz of [0, -c.poolCenterBack]) {
          const p = toWorld(0, lz)
          const base = Math.max(sampler.heightAt(p.x, p.z), c.y)
          expect(
            verticalBlocked(hood.positions, hood.indices, p.x - c.x, base + 4.0, base + 45, p.z - c.z),
            `${planet} ${seed} missing cave ceiling at lz=${lz}`,
          ).toBe(true)
        }

        // 4. Cold water spring caves carry zero emissive glow (#660) and bake natural daylight fill/mouth masks
        // strictly on interior rock (zero on hill skin); hot lava caves carry positive magma glow and zero fill/mouth.
        let minGlow = Infinity, maxGlow = -Infinity, maxFill = 0, maxMouth = 0
        for (let i = 0; i < hood.glow.length; i++) {
          if (hood.glow[i] < minGlow) minGlow = hood.glow[i]
          if (hood.glow[i] > maxGlow) maxGlow = hood.glow[i]
          if (hood.fill[i] > maxFill) maxFill = hood.fill[i]
          if (hood.mouth[i] > maxMouth) maxMouth = hood.mouth[i]
          if (hood.skin[i] >= 0.999) {
            expect(hood.fill[i]).toBe(0)
            expect(hood.mouth[i]).toBe(0)
          }
        }
        if (c.hot) {
          expect(minGlow).toBeGreaterThanOrEqual(0)
          expect(maxGlow).toBeGreaterThan(0.2)
          expect(maxFill).toBe(0)
          expect(maxMouth).toBe(0)
        } else {
          expect(minGlow).toBe(0)
          expect(maxGlow).toBe(0)
          expect(maxFill).toBeGreaterThan(0.5)
          expect(maxMouth).toBeGreaterThan(0.5)
        }
      }
    }
    expect(checkedCaves).toBeGreaterThanOrEqual(8)
  })

  it('keeps unwelded SpringCaves Rapier colliders open all the way into the secret chamber', () => {
    applyPlanet('alpine', 1)
    params.set(terrainCaves.def.id, 0)
    const data = generateTerrain(1, currentTerrainSettings())
    sealSeam(data)
    expect((data.caves?.length ?? 0)).toBeGreaterThan(0)
    const cave = data.caves![0]
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(cave.x, cave.y + 4, cave.z + 20)
    const sys = new SpringCaves(scene, world, sampler, cam)
    try {
      world.step()
      // Horizontal ray along the centerline from the mouth straight into the secret chamber must be clear!
      const startX = cave.x + cave.dirX * (cave.depthFront + 1)
      const startZ = cave.z + cave.dirZ * (cave.depthFront + 1)
      const ray = new RAPIER.Ray(
        { x: startX, y: cave.y + 2.2, z: startZ },
        { x: -cave.dirX, y: 0, z: -cave.dirZ },
      )
      const hit = world.castRay(ray, cave.depthFront + cave.depthBack + 10, true)
      expect(hit).not.toBeNull()
      // Must travel past the mouth AND past the pool center before hitting the rear chamber wall.
      expect(hit!.timeOfImpact).toBeGreaterThan(cave.depthFront + cave.poolCenterBack + 4)
    } finally {
      sys.dispose()
      world.free()
    }
  })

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
        const yRel = c.surfaceY - c.y
        const wallT = Math.max(3.0, c.wallThick * 0.65)

        // 1. Every navigable chamber floor point below c.surfaceY returns c.surfaceY from the query.
        let floorChecked = 0
        for (let deg = 45; deg <= 315; deg += 15) {
          const rad = (deg * Math.PI) / 180
          for (let r = 1; r <= c.chamberRadius + 1; r += 1) {
            const lx = Math.sin(rad) * r
            const lz = -c.poolCenterBack + Math.cos(rad) * r
            if (springCaveVaultSdf(c, lx, lz, yRel) >= 0) break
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

        // 2. Pool rim stays inside the rock wall (no exterior cliff leak) and clear of road shoulders.
        let dryOutsideWall = 0
        for (let deg = 0; deg < 360; deg += 10) {
          const rad = (deg * Math.PI) / 180
          const lx = Math.sin(rad) * c.poolRadius
          const lz = -c.poolCenterBack + Math.cos(rad) * c.poolRadius
          const wx = c.x + lx * c.dirZ + lz * c.dirX
          const wz = c.z - lx * c.dirX + lz * c.dirZ
          const ground = sampler.heightAt(wx, wz)
          const vault = springCaveVaultSdf(c, lx, lz, yRel)
          if (ground < c.surfaceY) {
            expect(vault, `${planet} ${seed} rim inside rock wall deg=${deg}`).toBeLessThan(wallT - 0.8)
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

  it('shapes welded spring hoods asymmetrically by seed while preserving Leviathan headroom and #629 pool rim containment (#569 Part 2)', () => {
    // 1. Seeded arch lean spans [0.09, 0.21] in both directions across the 8-bit seed space.
    const baseCave = {
      x: 0, y: 10, z: 0, surfaceY: 11.5, frontSurfaceY: 11.4,
      dirX: 1, dirZ: 0, halfWidth: 5.6, archHeight: 6.2,
      depthBack: 28.7, depthFront: 3.6, poolCenterBack: 17.0,
      poolX: -17.0, poolZ: 0, chamberRadius: 11.7, chamberHeight: 8.8,
      poolRadius: 12.5, wallThick: 4.4, roofThick: 3.6, clearRadius: 20, hot: false, seed: 0,
    }
    let minAbsLean = Infinity, maxAbsLean = 0, negCount = 0, posCount = 0
    for (let s = 0; s < 256; s++) {
      const lean = springCaveArchLean({ ...baseCave, seed: s })
      const abs = Math.abs(lean)
      if (abs < minAbsLean) minAbsLean = abs
      if (abs > maxAbsLean) maxAbsLean = abs
      if (lean < 0) negCount++
      else posCount++
    }
    expect(minAbsLean).toBeCloseTo(0.09, 2)
    expect(maxAbsLean).toBeCloseTo(0.21, 2)
    expect(negCount).toBeGreaterThan(100)
    expect(posCount).toBeGreaterThan(100)

    // 2. Worst-case lean extremes (seed 0 -> -0.21, seed 255 -> +0.21) produce genuine left/right
    // vault asymmetry while keeping every #629 pool rim point safely in rock and every Leviathan
    // drive-envelope sample clear inside the vault.
    for (const seed of [0, 255]) {
      const c = { ...baseCave, seed }
      const wallT = Math.max(3.0, c.wallThick * 0.65)
      const yRel = c.surfaceY - c.y
      // Genuine arch crown asymmetry: same height on opposite shoulders reads distinctly different vault SDFs.
      const leftShoulder = springCaveVaultSdf(c, -c.halfWidth * 0.6, 0, c.archHeight * 0.72)
      const rightShoulder = springCaveVaultSdf(c, c.halfWidth * 0.6, 0, c.archHeight * 0.72)
      expect(Math.abs(leftShoulder - rightShoulder)).toBeGreaterThan(0.5)
      // Opposite chamber diagonals are skewed asymmetrically.
      const diagA = springCaveVaultSdf(c, 6, -c.poolCenterBack + 6, yRel)
      const diagB = springCaveVaultSdf(c, -6, -c.poolCenterBack + 6, yRel)
      expect(Math.abs(diagA - diagB)).toBeGreaterThan(0.35)
      // #629 containment: entire pool rim stays inside rock wall, and rear/flank vault stays above
      // peak negative rock relief (0.65 * (0.5 + 0.12) = 0.403 m) so zero dry edge sliver can open.
      for (let deg = 0; deg < 360; deg += 5) {
        const rad = (deg * Math.PI) / 180
        const lx = Math.sin(rad) * c.poolRadius
        const lz = -c.poolCenterBack + Math.cos(rad) * c.poolRadius
        const v = springCaveVaultSdf(c, lx, lz, yRel)
        expect(v, `seed ${seed} wall margin deg=${deg}`).toBeLessThan(wallT - 0.8)
        if (deg >= 60 && deg <= 300) {
          expect(v, `seed ${seed} relief-safe chamber margin deg=${deg}`).toBeGreaterThan(0.403)
        } else if (deg >= 45 && deg <= 315) {
          expect(v, `seed ${seed} no dry corner outside poolRadius deg=${deg}`).toBeGreaterThan(0)
        }
      }
      // Omega Leviathan drive clearance across the full tunnel and chamber centerline.
      for (const lx of [-2.2, 0, 2.2]) {
        for (const lz of [-c.poolCenterBack, -c.poolCenterBack * 0.5, 0, c.depthFront]) {
          expect(springCaveVaultSdf(c, lx, lz, 3.5), `seed ${seed} drive lx=${lx} lz=${lz}`).toBeLessThan(-0.8)
        }
      }
    }

    // 3. Real generated hood meshes show left/right brow reach asymmetry and keep joinGap < -0.05.
    applyPlanet('archipelago', 8526)
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(8526, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const caves = data.caves ?? []
    expect(caves.length).toBeGreaterThan(0)
    for (const c of caves) {
      const hood = buildSpringHood(data, sampler, c)
      const z1 = c.depthFront + 6 + Math.ceil(Math.abs(springCaveArchLean(c)) * c.halfWidth)
      expect(hood.joinGap).toBeLessThan(-0.05)
      let leftMaxZ = -Infinity, rightMaxZ = -Infinity, maxBrowRockZ = -Infinity
      for (let i = 0; i < hood.positions.length; i += 3) {
        const v = i / 3
        if (hood.skin[v] > 0.5) continue
        const dx = hood.positions[i], wy = hood.positions[i + 1], dz = hood.positions[i + 2]
        const ground = sampler.heightAt(c.x + dx, c.z + dz)
        // Exclude open stream-bed triangles ahead of the mouth where the hood has already met terrain.
        if (wy <= ground + 0.25) continue
        const lx = dx * c.dirZ - dz * c.dirX
        const lz = dx * c.dirX + dz * c.dirZ
        if (lz > maxBrowRockZ) maxBrowRockZ = lz
        const yRel = wy - c.y
        if (yRel < 1.5) continue
        if (lx < -1.5 && lx > -c.halfWidth) leftMaxZ = Math.max(leftMaxZ, lz)
        if (lx > 1.5 && lx < c.halfWidth) rightMaxZ = Math.max(rightMaxZ, lz)
      }
      expect(maxBrowRockZ, 'raised hood rock stays strictly behind z1 voxel box boundary').toBeLessThan(z1 - 0.5)
      expect(Math.abs(leftMaxZ - rightMaxZ)).toBeGreaterThan(0.25)
    }
  })
})
