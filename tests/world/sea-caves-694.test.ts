/**
 * Underwater coral and crystal sea-cave invariants (#694 Part B):
 *
 * Bugs these catch:
 * 1. Sea caves spawning in inland lakes, rivers, oases, spring caverns (#689), dry worlds, or lava seas.
 * 2. Cave roofs poking above sea level or narrow tunnels trapping Hovercraft, Omega, or Buggy.
 * 3. Rock colliders drifting out of sync with the drawn rock shell or blocking the tunnel bore / Y-branch doorway.
 * 4. Lazy streaming regressing boot latency by eagerly building meshes/colliders when far away (#151).
 * 5. WGSL f16/f32 or GLSL ES 3.00 shader compilation / scope errors on rock, coral, or crystal materials.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import {
  SEA_CAVE_HEADROOM,
  SeaCaves,
  buildSeaCaveGeometry,
  buildSeaCaveLayout,
  createSeaCaveMaterials,
  isInlandWaterAt,
  waterSeaCaveGlow,
  worldSeaCaves,
} from '../../src/world/terrain/SeaCaves'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(worldSeaCaves.def.id, worldSeaCaves.def.default)
  params.set(waterSeaCaveGlow.def.id, waterSeaCaveGlow.def.default)
  shaderF16Enabled.value = true
})

describe('Underwater coral and crystal sea caves (#694)', () => {
  it('defines unified defaults (zero betaDefault per #680) with plain Inspector descriptions', () => {
    for (const p of [worldSeaCaves, waterSeaCaveGlow]) {
      expect((p.def as { betaDefault?: unknown }).betaDefault, p.def.id).toBeUndefined()
      expect(typeof DESCRIPTIONS[p.def.id], p.def.id).toBe('string')
      expect(DESCRIPTIONS[p.def.id].length, p.def.id).toBeGreaterThan(20)
    }
    expect(worldSeaCaves.def.default).toBe(1)
    expect(waterSeaCaveGlow.def.default).toBe(1)
  })

  it('places extensive submerged caves strictly in open ocean across ocean biomes and zero on dry or lava worlds (#689)', () => {
    for (const planetId of ['archipelago', 'alpine', 'ice', 'swamp'] as const) {
      applyPlanet(planetId, 7)
      snapSeaLevel()
      const data = generateTerrain(7, currentTerrainSettings())
      const sea = seaLevel()
      const sites = buildSeaCaveLayout(data, sea, Math.round(worldSeaKind.value))
      expect(sites.length, `${planetId} should place submerged sea caves`).toBeGreaterThanOrEqual(2)

      for (const site of sites) {
        expect(site.topY, `${planetId} roof strictly submerged`).toBeLessThanOrEqual(sea - SEA_CAVE_HEADROOM + 1e-3)
        expect(site.branches.length, `${planetId} has main tunnel`).toBeGreaterThanOrEqual(1)
        for (const br of site.branches) {
          for (const node of br.nodes) {
            const wx = site.x + node.x
            const wz = site.z + node.z
            expect(isInlandWaterAt(data, wx, wz, sea), `${planetId} spine must stay in open ocean`).toBe(false)
            expect(node.halfWidth * 2, `${planetId} drive-through width >= 10 m`).toBeGreaterThanOrEqual(10)
            expect(node.innerHeight, `${planetId} vault height >= 7 m`).toBeGreaterThanOrEqual(7)
          }
        }
      }
    }

    // Dry worlds (Moon, Mars) and lava seas (Volcanic) must never place coral/crystal sea caves.
    for (const dryOrLava of ['volcanic', 'moon', 'ares'] as const) {
      applyPlanet(dryOrLava, 7)
      snapSeaLevel()
      const data = generateTerrain(7, currentTerrainSettings())
      const sites = buildSeaCaveLayout(data, seaLevel(), Math.round(worldSeaKind.value))
      expect(sites.length, `${dryOrLava} must place 0 sea caves`).toBe(0)
    }
  })

  it('builds finite rock, coral, and crystal geometry with matching solid rock colliders and unobstructed drive-through bores', () => {
    applyPlanet('archipelago', 7)
    snapSeaLevel()
    const data = generateTerrain(7, currentTerrainSettings())
    const sites = buildSeaCaveLayout(data, seaLevel(), Math.round(worldSeaKind.value))
    expect(sites.length).toBeGreaterThanOrEqual(3)

    const site = sites.find(s => s.branches.length > 1) ?? sites[0]
    const built = buildSeaCaveGeometry(site)
    try {
      for (const [label, geo] of [
        ['rock', built.rockGeo],
        ['coral', built.coralGeo],
        ['crystal', built.crystalGeo],
      ] as const) {
        const pos = geo.getAttribute('position') as THREE.BufferAttribute
        const idx = geo.getIndex()!
        expect(pos.count, `${label} has vertices`).toBeGreaterThan(100)
        expect(idx.count, `${label} has triangles`).toBeGreaterThan(100)
        for (let i = 0; i < pos.array.length; i++) {
          expect(Number.isFinite(pos.array[i]), `${label} finite vertex`).toBe(true)
        }
      }

      // Collider vertex/index buffers must match the drawn rock shell bounds exactly.
      const rockBox = built.rockGeo.boundingBox!
      let minX = Infinity, minY = Infinity, minZ = Infinity
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
      for (let i = 0; i < built.colliderVertices.length; i += 3) {
        const x = built.colliderVertices[i], y = built.colliderVertices[i + 1], z = built.colliderVertices[i + 2]
        if (x < minX) minX = x; if (x > maxX) maxX = x
        if (y < minY) minY = y; if (y > maxY) maxY = y
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
      }
      expect(Math.abs(minX - rockBox.min.x)).toBeLessThan(1e-3)
      expect(Math.abs(maxX - rockBox.max.x)).toBeLessThan(1e-3)
      expect(Math.abs(minY - rockBox.min.y)).toBeLessThan(1e-3)
      expect(Math.abs(maxY - rockBox.max.y)).toBeLessThan(1e-3)
      expect(Math.abs(minZ - rockBox.min.z)).toBeLessThan(1e-3)
      expect(Math.abs(maxZ - rockBox.max.z)).toBeLessThan(1e-3)

      // Verify portal archway cap triangles face outward (never backface-culled from open sea).
      const mainBr = site.branches[0]
      const rPos = built.rockGeo.getAttribute('position') as THREE.BufferAttribute
      const rIdx = built.rockGeo.getIndex()!
      for (const [node, outSign] of [[mainBr.nodes[0], -1], [mainBr.nodes[mainBr.nodes.length - 1], 1]] as const) {
        const ox = node.tx * outSign, oz = node.tz * outSign
        let outFaces = 0, backFaces = 0
        for (let t = 0; t < rIdx.count; t += 3) {
          const a = rIdx.getX(t), b = rIdx.getX(t + 1), c = rIdx.getX(t + 2)
          const ax = rPos.getX(a), ay = rPos.getY(a), az = rPos.getZ(a)
          const bx = rPos.getX(b), by = rPos.getY(b), bz = rPos.getZ(b)
          const cx = rPos.getX(c), cy = rPos.getY(c), cz = rPos.getZ(c)
          // Check triangles strictly coplanar with this portal's cross-sectional plane (capPortal faces sit at d = 0)
          const da = Math.abs((ax - node.x) * ox + (az - node.z) * oz)
          const db = Math.abs((bx - node.x) * ox + (bz - node.z) * oz)
          const dc = Math.abs((cx - node.x) * ox + (cz - node.z) * oz)
          if (da > 1e-3 || db > 1e-3 || dc > 1e-3) continue
          const e1x = bx - ax, e1y = by - ay, e1z = bz - az
          const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
          const nx = e1y * e2z - e1z * e2y
          const ny = e1z * e2x - e1x * e2z
          const nz = e1x * e2y - e1y * e2x
          const len = Math.hypot(nx, ny, nz)
          if (len < 1e-6) continue
          const dot = (nx * ox + nz * oz) / len
          if (dot > 0.5) outFaces++
          else if (dot < -0.5) backFaces++
        }
        expect(outFaces, `portal sign ${outSign} must have outward-facing arch cap triangles`).toBeGreaterThanOrEqual(20)
        expect(backFaces, `portal sign ${outSign} must not have inverted backface-culled cap triangles`).toBe(0)
      }

      // Verify Rapier trimesh collider leaves the entire main tunnel & branch centerline unobstructed
      // while providing a solid vaulted rock ceiling overhead.
      const world = createWorld(9.81)
      try {
        world.createCollider(
          RAPIER.ColliderDesc.trimesh(built.colliderVertices, built.colliderIndices)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        )
        world.step()
        const filter = groups(GROUP_ALL, GROUP_TERRAIN)
        for (const br of site.branches) {
          for (let i = 0; i < br.nodes.length - 1; i++) {
            const a = br.nodes[i], b = br.nodes[i + 1]
            const yA = a.floorY + 2.4, yB = b.floorY + 2.4
            const dx = b.x - a.x, dy = yB - yA, dz = b.z - a.z
            const dist = Math.hypot(dx, dy, dz)
            const ray = new RAPIER.Ray({ x: a.x, y: yA, z: a.z }, { x: dx / dist, y: dy / dist, z: dz / dist })
            const block = world.castRay(ray, dist, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
            expect(block, `centerline segment ${i} (side=${br.isSideBranch}) must stay open`).toBeNull()
          }
          // Mid-tunnel upward ray must strike the solid rock ceiling within expected vault height.
          const mid = br.nodes[Math.floor(br.nodes.length * 0.5)]
          const upRay = new RAPIER.Ray({ x: mid.x, y: mid.floorY + 2.0, z: mid.z }, { x: 0, y: 1, z: 0 })
          const roofHit = world.castRay(upRay, mid.innerHeight + 4.0, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
          expect(roofHit, 'solid rock ceiling collider overhead').not.toBeNull()
          expect(roofHit!.timeOfImpact, 'ceiling clearance >= 4.5 m above y+2').toBeGreaterThan(4.5)
        }
      } finally {
        world.free()
      }
    } finally {
      built.rockGeo.dispose()
      built.coralGeo.dispose()
      built.crystalGeo.dispose()
    }
  })

  it('streams meshes and colliders lazily on approach and prunes distant colliders (#151)', () => {
    applyPlanet('archipelago', 7)
    snapSeaLevel()
    const data = generateTerrain(7, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(5000, 120, 5000)

    const caves = new SeaCaves(scene, world, sampler, cam, true)
    try {
      const sites = caves.sites()
      expect(sites.length).toBeGreaterThanOrEqual(2)
      // At boot with camera far away: zero meshes and zero colliders built eagerly.
      expect(caves.builtMeshCount).toBe(0)
      expect(caves.activeColliderCount).toBe(0)

      // Approaching the first cave materializes its meshes and activates its collider.
      const s0 = sites[0]
      cam.position.set(s0.x, s0.y + 5, s0.z)
      caves.update(1 / 60)
      expect(caves.builtMeshCount).toBeGreaterThanOrEqual(1)

      // Wrapping the camera across a toroidal tile seam must refresh frozen root + child world matrices.
      const caveRoot = scene.getObjectByName(`sea-cave-${s0.seed}`)
      expect(caveRoot, 'materialized sea-cave root in scene').toBeTruthy()
      expect(caveRoot!.matrixWorld.elements[12]).toBeCloseTo(s0.x, 3)
      expect(caveRoot!.matrixWorld.elements[14]).toBeCloseTo(s0.z, 3)

      const wrappedX = s0.x + data.size
      const wrappedZ = s0.z - data.size
      cam.position.set(wrappedX, s0.y + 5, wrappedZ)
      caves.update(1 / 60)
      expect(caveRoot!.matrixWorld.elements[12]).toBeCloseTo(wrappedX, 3)
      expect(caveRoot!.matrixWorld.elements[14]).toBeCloseTo(wrappedZ, 3)
      for (const child of caveRoot!.children) {
        expect(child.matrixWorld.elements[12]).toBeCloseTo(wrappedX, 3)
        expect(child.matrixWorld.elements[14]).toBeCloseTo(wrappedZ, 3)
      }

      // Return to base tile and verify lazy collider activation + distant pruning.
      cam.position.set(s0.x, s0.y + 5, s0.z)
      caves.update(1 / 60)
      caves.syncColliders(s0.x, s0.z)
      expect(caves.activeColliderCount).toBeGreaterThanOrEqual(1)

      // Moving far away prunes active colliders cleanly.
      caves.syncColliders(s0.x + data.size * 0.48, s0.z + data.size * 0.48)
      expect(caves.activeColliderCount).toBe(0)
    } finally {
      caves.dispose()
      world.free()
    }
  })

  it('compiles rock, coral, and crystal TSL materials cleanly across WGSL f16, WGSL f32, and GLSL ES 3.00', () => {
    applyPlanet('archipelago', 7)
    snapSeaLevel()
    const data = generateTerrain(7, currentTerrainSettings())
    const sites = buildSeaCaveLayout(data, seaLevel(), Math.round(worldSeaKind.value))
    const built = buildSeaCaveGeometry(sites[0])
    const mats = createSeaCaveMaterials()
    try {
      const pairs: [string, THREE.Mesh][] = [
        ['rock', new THREE.Mesh(built.rockGeo, mats.rock)],
        ['coral', new THREE.Mesh(built.coralGeo, mats.coral)],
        ['crystal', new THREE.Mesh(built.crystalGeo, mats.crystal)],
      ]
      for (const f16 of [true, false]) {
        shaderF16Enabled.value = f16
        for (const [name, mesh] of pairs) {
          const stages = buildStages(mesh, THREE.WGSLNodeBuilder)
          expect(stages.vertex.length, `${name} WGSL f16=${f16} vertex`).toBeGreaterThan(100)
          expect(stages.fragment.length, `${name} WGSL f16=${f16} fragment`).toBeGreaterThan(100)
          expect(shaderScopeErrors(stages.vertex, stages.fragment, 'wgsl'), `${name} WGSL f16=${f16} scope`).toEqual([])
        }
      }
      shaderF16Enabled.value = false
      for (const [name, mesh] of pairs) {
        const stages = buildStages(mesh, THREE.GLSLNodeBuilder)
        expect(stages.vertex.length, `${name} GLSL vertex`).toBeGreaterThan(100)
        expect(stages.fragment.length, `${name} GLSL fragment`).toBeGreaterThan(100)
        expect(shaderScopeErrors(stages.vertex, stages.fragment, 'glsl'), `${name} GLSL scope`).toEqual([])
      }
    } finally {
      built.rockGeo.dispose()
      built.coralGeo.dispose()
      built.crystalGeo.dispose()
      mats.dispose()
    }
  })
})
