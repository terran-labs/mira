/**
 * Verification suite for Lane 4 Mars Metropolis living solarpunk systems (#2086):
 *  - Elevated circular maglev transit loop, Calatrava V-piers, Zaha Hadid stations & deterministic pods
 *  - Illuminated turquoise water-reclamation canals, vaulted hydroponic agro-domes, MIT redwood arboretums
 *    & outer Foster + Partners / BIG sintered-regolith neighborhood clusters
 *  - Monumental Solar Supertree canopy towers, curved outer heliostat mirror crescents & boulevard lamps
 *
 * Holds player-facing invariants:
 *  - Zero grounded pier, canal, dome, pod, Supertree, heliostat, or lamp ever blocks a roadway (`isSiteClear`)
 *  - Elevated maglev viaduct clears undulating terrain and roads by >= 12 m everywhere
 *  - Gliding maglev trains are strictly deterministic across identical `roomTimeSec` (even at huge epoch times)
 *  - Combined steady-state draw calls across all three modules stay <= 10 at every LOD0..3
 *  - Triangle counts decrease monotonically across LOD0 > LOD1 > LOD2 > LOD3 > 0
 *  - Zero bitmap textures/samplers, `applyCurve` enabled on every material, and 100% transparent meshes
 *    registered via `registerAcrossWater` and cleanly unregistered in `dispose()`
 *  - Grounded Rapier colliders attach cleanly, wrap under `fixedUpdate`, and remove cleanly on `dispose()`
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { trackedAcrossWater, unsortedTransparent, waterSortOf } from '../../src/world/water/acrossSurface'
import { buildMaglevLoop } from '../../src/world/architecture/marsMetropolis/maglevLoop'
import { buildCanalsAndAgroDomes } from '../../src/world/architecture/marsMetropolis/canalsAndAgroDomes'
import { buildSolarSupertrees } from '../../src/world/architecture/marsMetropolis/solarSupertrees'

const APPROACH_ANGLES = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5] as const
const ROAD_HALF_WIDTH = 10.0

/** Synthetic Martian canyon bowl heightfield around (cx, cz). */
function marsCanyonHeight(x: number, z: number): number {
  const r = Math.hypot(x, z)
  const bowlSlope = Math.max(0, (r - 95) * 0.045)
  const undulation = Math.sin(x * 0.025) * 1.4 + Math.cos(z * 0.031) * 1.2
  return 12.0 + bowlSlope + undulation
}

/**
 * Synthetic road network: 4 cardinal radial approach boulevards (width 20 m) running outward from
 * the central conservatory court, so every grounded structure must yield to roadways.
 */
function isRoadClear(x: number, z: number, radius: number): boolean {
  const r = Math.hypot(x, z)
  if (r < 54) return false // central Grand Conservatory footprint
  for (const az of APPROACH_ANGLES) {
    const dx = Math.cos(az), dz = Math.sin(az)
    const along = x * dx + z * dz
    if (along < 45) continue
    const perp = Math.abs(-x * dz + z * dx)
    if (perp < ROAD_HALF_WIDTH + radius) return false
  }
  return true
}

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse(obj => {
    const m = obj as THREE.Mesh
    if (m.isMesh) out.push(m)
  })
  return out
}

function checkFiniteGeometry(geom: THREE.BufferGeometry, label: string): void {
  const pos = geom.getAttribute('position')
  const norm = geom.getAttribute('normal')
  expect(pos.count, `${label} vertex count`).toBeGreaterThan(0)
  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i)), `${label} pos.x[${i}]`).toBe(true)
    expect(Number.isFinite(pos.getY(i)), `${label} pos.y[${i}]`).toBe(true)
    expect(Number.isFinite(pos.getZ(i)), `${label} pos.z[${i}]`).toBe(true)
    if (norm) {
      const nx = norm.getX(i), ny = norm.getY(i), nz = norm.getZ(i)
      expect(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz), `${label} normal[${i}]`).toBe(true)
      expect(Math.hypot(nx, ny, nz), `${label} normal len[${i}]`).toBeGreaterThan(0.5)
    }
  }
}

beforeAll(async () => {
  await initPhysics()
})

describe('Mars Metropolis Lane 4 living solarpunk systems (#2086)', () => {
  it('builds all three systems road-clear, within <= 10 combined draw calls, with strictly decreasing LOD0..3 triangles', () => {
    const opts = {
      center: { x: 0, y: 12, z: 0 },
      seed: 2086,
      heightAt: marsCanyonHeight,
      isSiteClear: isRoadClear,
      approachAngles: APPROACH_ANGLES,
    }
    const maglev = buildMaglevLoop(opts)
    const canals = buildCanalsAndAgroDomes(opts)
    const solar = buildSolarSupertrees(opts)

    try {
      // 1. Combined draw calls <= 10 at every LOD0..3
      for (let lod = 0; lod < 4; lod++) {
        const totalDraws =
          maglev.stats.drawCallsByLod[lod] +
          canals.stats.drawCallsByLod[lod] +
          solar.stats.drawCallsByLod[lod]
        expect(totalDraws, `combined draw calls at LOD${lod}`).toBeLessThanOrEqual(10)
      }

      // 2. Monotonically decreasing triangle counts across LOD0 > LOD1 > LOD2 > LOD3 > 0
      for (const [name, sys] of [['maglev', maglev], ['canals', canals], ['solar', solar]] as const) {
        const [t0, t1, t2, t3] = sys.stats.trianglesByLod
        expect(t0, `${name} LOD0 > LOD1`).toBeGreaterThan(t1)
        expect(t1, `${name} LOD1 > LOD2`).toBeGreaterThan(t2)
        expect(t2, `${name} LOD2 > LOD3`).toBeGreaterThan(t3)
        expect(t3, `${name} LOD3 > 0`).toBeGreaterThan(0)
      }

      // 3. Elevated maglev ring specs: radius 110..135 m, >= 12 m clearance everywhere, road-clear piers, 6..8 trains, 3 stations
      expect(maglev.placements.ringRadius).toBeGreaterThanOrEqual(110)
      expect(maglev.placements.ringRadius).toBeLessThanOrEqual(135)
      expect(maglev.placements.minGroundClearance).toBeGreaterThanOrEqual(12.0)
      expect(maglev.placements.trainCount).toBeGreaterThanOrEqual(6)
      expect(maglev.placements.trainCount).toBeLessThanOrEqual(8)
      expect(maglev.placements.stations.length).toBe(3)
      expect(maglev.placements.piers.length).toBeGreaterThanOrEqual(12)
      for (const p of maglev.placements.piers) {
        expect(isRoadClear(p.x, p.z, p.radius), `maglev pier (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) road clearance`).toBe(true)
      }

      // 4. Canals, agro-domes & sintered-regolith neighborhood clusters: all road-clear and rich
      expect(canals.placements.canalArcs.length).toBeGreaterThanOrEqual(2)
      expect(canals.placements.agroDomes.length).toBeGreaterThanOrEqual(8)
      expect(canals.placements.agroDomes.length).toBeLessThanOrEqual(14)
      expect(canals.placements.agroDomes.some(d => d.kind === 'arboretum')).toBe(true)
      expect(canals.placements.agroDomes.some(d => d.kind === 'geodesic')).toBe(true)
      expect(canals.placements.agroDomes.some(d => d.kind === 'barrel')).toBe(true)
      for (const d of canals.placements.agroDomes) {
        expect(d.radius).toBeGreaterThanOrEqual(10)
        expect(d.radius).toBeLessThanOrEqual(20)
        expect(isRoadClear(d.x, d.z, d.radius), `agro-dome (${d.x.toFixed(1)}, ${d.z.toFixed(1)}) road clearance`).toBe(true)
      }
      expect(canals.placements.sinteredPods.length).toBeGreaterThanOrEqual(40)
      expect(canals.placements.sinteredPods.length).toBeLessThanOrEqual(80)
      for (const pod of canals.placements.sinteredPods) {
        expect(Math.hypot(pod.x, pod.z)).toBeLessThanOrEqual(246)
        expect(isRoadClear(pod.x, pod.z, pod.radius), `sintered pod road clearance`).toBe(true)
      }

      // 5. Solar Supertrees (6..10, h=24..38 m), curved heliostat crescents (r=225..275 m), boulevard lamps
      expect(solar.placements.supertrees.length).toBeGreaterThanOrEqual(6)
      expect(solar.placements.supertrees.length).toBeLessThanOrEqual(10)
      for (const t of solar.placements.supertrees) {
        expect(t.height).toBeGreaterThanOrEqual(24)
        expect(t.height).toBeLessThanOrEqual(38)
        expect(isRoadClear(t.x, t.z, t.trunkBaseRadius), `supertree road clearance`).toBe(true)
      }
      expect(solar.placements.heliostats.length).toBeGreaterThanOrEqual(60)
      for (const h of solar.placements.heliostats) {
        expect(h.radius).toBeGreaterThanOrEqual(225)
        expect(h.radius).toBeLessThanOrEqual(275)
        expect(isRoadClear(h.x, h.z, 3.5), `heliostat road clearance`).toBe(true)
      }
      expect(solar.placements.boulevardLamps.length).toBeGreaterThanOrEqual(16)
      for (const l of solar.placements.boulevardLamps) {
        expect(isRoadClear(l.x, l.z, 1.0), `solar lamp road clearance`).toBe(true)
      }

      // 6. Geometry integrity, 0 bitmaps, applyCurve, and 100% water-sorted transparent meshes
      const scene = new THREE.Scene()
      scene.add(maglev.group, canals.group, solar.group)
      const allMeshes = collectMeshes(scene)
      expect(allMeshes.length).toBeGreaterThan(0)

      let transparentCount = 0
      for (const mesh of allMeshes) {
        checkFiniteGeometry(mesh.geometry, mesh.name)
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const m of mats) {
          const std = m as THREE.MeshStandardNodeMaterial & { curved?: boolean }
          expect(std.curved, `${mesh.name} material must use applyCurve`).toBe(true)
          expect(std.map, `${mesh.name} zero bitmap map`).toBeNull()
          expect(std.normalMap, `${mesh.name} zero normalMap`).toBeNull()
          expect(std.roughnessMap, `${mesh.name} zero roughnessMap`).toBeNull()
          expect(std.metalnessMap, `${mesh.name} zero metalnessMap`).toBeNull()
          expect(std.emissiveMap, `${mesh.name} zero emissiveMap`).toBeNull()
          expect(std.alphaMap, `${mesh.name} zero alphaMap`).toBeNull()
          if (m.transparent) {
            transparentCount++
            expect(waterSortOf(mesh), `${mesh.name} must register with registerAcrossWater`).toBe('tracked')
          }
        }
      }
      expect(transparentCount).toBeGreaterThanOrEqual(10)
      expect(unsortedTransparent(scene)).toEqual([])
    } finally {
      maglev.dispose()
      canals.dispose()
      solar.dispose()
    }
  })

  it('drives gliding maglev trains deterministically from roomTimeSec (including large epoch clocks) and transitions LODs cleanly', () => {
    const a = buildMaglevLoop({ center: { x: 0, y: 10, z: 0 }, heightAt: marsCanyonHeight, isSiteClear: isRoadClear })
    const b = buildMaglevLoop({ center: { x: 0, y: 10, z: 0 }, heightAt: marsCanyonHeight, isSiteClear: isRoadClear })
    const camNear = { x: 122, y: 26, z: 0 }
    const camFar = { x: 900, y: 180, z: 0 }

    try {
      const epochT = 1_800_000_123.456
      a.draw(1 / 60, camNear, 0.85, epochT)
      b.draw(1 / 60, camNear, 0.85, epochT)

      const trainsA = a.group.getObjectByName('mars-maglev-trains-lod0') as THREE.InstancedMesh
      const trainsB = b.group.getObjectByName('mars-maglev-trains-lod0') as THREE.InstancedMesh
      expect(trainsA.visible).toBe(true)
      expect(trainsA.count).toBe(24)

      const matA = new THREE.Matrix4()
      const matB = new THREE.Matrix4()
      const posA = new THREE.Vector3()
      const posB = new THREE.Vector3()

      for (let i = 0; i < trainsA.count; i++) {
        trainsA.getMatrixAt(i, matA)
        trainsB.getMatrixAt(i, matB)
        posA.setFromMatrixPosition(matA)
        posB.setFromMatrixPosition(matB)
        expect(posA.distanceTo(posB), `car ${i} deterministic multiplayer match`).toBeLessThan(1e-6)
        expect(Number.isFinite(posA.x) && Number.isFinite(posA.y) && Number.isFinite(posA.z)).toBe(true)
        const r = Math.hypot(posA.x, posA.z)
        expect(Math.abs(r - a.placements.ringRadius)).toBeCloseTo(2.35, 2)
      }

      // Advance time by 2 seconds: trains must glide forward smoothly
      a.draw(1 / 60, camNear, 0.85, epochT + 2.0)
      trainsA.getMatrixAt(0, matA)
      const movedPos = new THREE.Vector3().setFromMatrixPosition(matA)
      trainsB.getMatrixAt(0, matB)
      const prevPos = new THREE.Vector3().setFromMatrixPosition(matB)
      expect(movedPos.distanceTo(prevPos)).toBeGreaterThan(20)

      // Pull camera far out and tick through fade duration -> switches cleanly to LOD3
      for (let step = 0; step < 90; step++) {
        a.draw(0.05, camFar, 0.5, epochT + 2.0 + step * 0.05)
      }
      expect(a.group.getObjectByName('mars-maglev-solid-lod3')?.visible).toBe(true)
      expect(a.group.getObjectByName('mars-maglev-solid-lod0')?.visible).toBe(false)
      expect(a.group.getObjectByName('mars-maglev-trains-lod3')?.visible).toBe(true)
      expect(a.group.getObjectByName('mars-maglev-glass-lod0')?.visible).toBe(false)
    } finally {
      a.dispose()
      b.dispose()
    }
  })

  it('attaches solid Rapier colliders, wraps them cleanly in fixedUpdate, and unregisters everything on dispose', () => {
    const beforeTracked = trackedAcrossWater().size
    const world = createWorld(3.72)
    const opts = {
      center: { x: 100, y: 12, z: -80 },
      seed: 2086,
      heightAt: marsCanyonHeight,
      isSiteClear: (x: number, z: number, r: number) => isRoadClear(x - 100, z + 80, r),
      world,
      wrapSize: 2048,
      approachAngles: APPROACH_ANGLES,
    }
    const maglev = buildMaglevLoop(opts)
    const canals = buildCanalsAndAgroDomes(opts)
    const solar = buildSolarSupertrees(opts)

    try {
      expect(maglev.colliders.length).toBeGreaterThan(0)
      expect(canals.colliders.length).toBeGreaterThan(0)
      expect(solar.colliders.length).toBeGreaterThan(0)

      const firstPierBefore = maglev.colliders[0].translation()
      maglev.fixedUpdate({ x: 2148, y: 12, z: -80 })
      canals.fixedUpdate({ x: 2148, y: 12, z: -80 })
      solar.fixedUpdate({ x: 2148, y: 12, z: -80 })
      const firstPierAfter = maglev.colliders[0].translation()
      expect(firstPierAfter.x - firstPierBefore.x).toBeCloseTo(2048, 3)

      expect(trackedAcrossWater().size).toBeGreaterThan(beforeTracked)

      // Dispose and verify zero transparent tracking leaks & idempotent double-dispose
      maglev.dispose()
      canals.dispose()
      solar.dispose()
      maglev.dispose()
      canals.dispose()
      solar.dispose()

      expect(trackedAcrossWater().size).toBe(beforeTracked)
      expect(world.colliders.len()).toBe(0)
    } finally {
      world.free()
    }
  })
})
