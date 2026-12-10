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
import { buildSpringHood } from '../../src/world/terrain/caves/hoodVolume'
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

        // 4. Water springs light rock near the pool and leave the outer rock and roof dark.
        let minGlow = Infinity, maxGlow = -Infinity
        for (let i = 0; i < hood.glow.length; i++) {
          if (hood.glow[i] < minGlow) minGlow = hood.glow[i]
          if (hood.glow[i] > maxGlow) maxGlow = hood.glow[i]
          if (!c.hot && hood.glow[i] < 0) {
            const y = hood.positions[i * 3 + 1]
            const x = hood.positions[i * 3] + c.x
            const z = hood.positions[i * 3 + 2] + c.z
            expect(Math.abs(y - c.surfaceY)).toBeLessThan(5.5)
            expect(Math.hypot(x - c.poolX, z - c.poolZ)).toBeLessThan(c.poolRadius + 5)
          }
        }
        if (c.hot) expect(maxGlow).toBeGreaterThan(0.2)
        else expect(minGlow).toBeLessThan(0)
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

  it('compiles caveRock bioluminescent/magma shader cleanly in WGSL and GLSL', () => {
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const geom = new THREE.BoxGeometry(1, 1, 1)
    const count = geom.getAttribute('position').count
    geom.setAttribute('cavernData', new THREE.BufferAttribute(new Float32Array(count * 4), 4))
    const mesh = new THREE.Mesh(geom, rock.material)
    try {
      const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      geom.dispose()
      rock.dispose()
      look.dispose()
    }
  })
})
