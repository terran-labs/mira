import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { MAX_DRIVABLE_RAMP_TAN } from '../../src/world/architecture/grammar'
import { trackedAcrossWater, unsortedTransparent, waterSortOf } from '../../src/world/water/acrossSurface'
import {
  buildGrandConservatory,
  CONSERVATORY_METRICS,
  domeHeightAtRadius,
  portalArchHeightAtOffset,
} from '../../src/world/architecture/marsMetropolis/grandConservatory'
import { overlookHeightAtFraction } from '../../src/world/architecture/marsMetropolis/forestVortex'

beforeAll(initPhysics)

describe('Mars Metropolis Grand Conservatory & Indoor Forest Light-Vortex (#2086)', () => {
  it('provides 4 cardinal drive-through portals >= 14 m wide x >= 9.5 m high with zero collider snags', () => {
    const world = createWorld(9.81)
    const scene = new THREE.Scene()
    const conservatory = buildGrandConservatory({
      origin: { x: 0, y: 0, z: 0 },
      world,
      scene,
      seed: 2086,
    })

    try {
      world.step()
      expect(conservatory.portalSpecs).toHaveLength(4)
      expect(conservatory.colliders.length).toBeGreaterThanOrEqual(4)

      for (const spec of conservatory.portalSpecs) {
        expect(spec.clearWidth).toBeGreaterThanOrEqual(14.0)
        expect(spec.crownHeight).toBeGreaterThanOrEqual(9.5)
        expect(spec.laneEdgeHeightAt7m).toBeGreaterThanOrEqual(9.5)
        expect(spec.approachMaxSlopeTan).toBeLessThanOrEqual(MAX_DRIVABLE_RAMP_TAN)
      }

      // Sweep an oversized 14.0 m wide x 9.0 m tall vehicle clearance box (y = 0.5..9.5 m)
      // along every cardinal portal axis from outside (r = 62 m) into the interior promenade (r = 22 m).
      const rot = { x: 0, y: 0, z: 0, w: 1 }
      for (let p = 0; p < 4; p++) {
        const ang = p * Math.PI * 0.5
        const ca = Math.cos(ang), sa = Math.sin(ang)
        const alongX = Math.abs(ca) > 0.5
        const probeHalfExtents = alongX
          ? new RAPIER.Cuboid(1.5, 4.45, 6.95)
          : new RAPIER.Cuboid(6.95, 4.45, 1.5)

        for (let r = 62; r >= 22; r -= 2.5) {
          const cx = ca * r
          const cz = sa * r
          const pose = { x: cx, y: 5.0, z: cz } // spans y = 0.55..9.45 m, width = 13.9 m
          for (const col of conservatory.colliders) {
            expect(
              col.intersectsShape(probeHalfExtents, pose, rot),
              `portal ${p} at r=${r} m collided inside 14 m x 9.5 m clearance envelope`,
            ).toBe(false)
          }

          // Confirm continuous drivable surface directly underneath the portal & promenade lane.
          const downRay = new RAPIER.Ray({ x: cx, y: 1.5, z: cz }, { x: 0, y: -1, z: 0 })
          const roadHit = conservatory.colliders[0].castRay(downRay, 3.0, true)
          expect(roadHit, `missing drivable deck on portal ${p} at r=${r} m`).toBeGreaterThan(0)
          expect(roadHit).toBeLessThan(2.5)
        }
      }
    } finally {
      conservatory.dispose()
      world.free()
    }
  })

  it('keeps all approach aprons, scenic 2nd-level overlook ramps, and reflecting basin egress <= MAX_DRIVABLE_RAMP_TAN', () => {
    const world = createWorld(9.81)
    // Simulate sloped Martian canyon terrain dropping -4.5 m across the conservatory footprint.
    const slopedGround = (lx: number, lz: number) => -0.055 * lx + 0.032 * lz - 1.2
    const conservatory = buildGrandConservatory({
      origin: { x: 120, y: 18, z: -80 },
      world,
      localGroundY: slopedGround,
      seed: 2086,
    })

    try {
      world.step()
      expect(conservatory.rampSpecs.length).toBeGreaterThanOrEqual(6)
      for (const ramp of conservatory.rampSpecs) {
        expect(ramp.maxSlopeTan, `${ramp.name} exceeds MAX_DRIVABLE_RAMP_TAN`).toBeLessThanOrEqual(MAX_DRIVABLE_RAMP_TAN)
        expect(ramp.width).toBeGreaterThanOrEqual(5.5)
      }

      // Verify continuous drivable collider support along the 2nd-level scenic overlook gallery loop (UP -> Balcony -> DOWN).
      const M = CONSERVATORY_METRICS
      const quadrantSpan = Math.PI * 0.5 - 2 * M.portalHalfAngle
      const aStart = M.portalHalfAngle
      const midR = (M.overlookInner + M.overlookOuter) * 0.5
      for (let i = 1; i < 16; i++) {
        const u = i / 16
        const ang = aStart + u * quadrantSpan
        const expectedY = 18 + overlookHeightAtFraction(u)
        const wx = 120 + Math.cos(ang) * midR
        const wz = -80 + Math.sin(ang) * midR
        const ray = new RAPIER.Ray({ x: wx, y: expectedY + 1.2, z: wz }, { x: 0, y: -1, z: 0 })
        const hit = conservatory.colliders[0].castRay(ray, 2.5, true)
        expect(hit, `missing overlook deck hit at u=${u.toFixed(2)}`).toBeGreaterThan(0)
        expect(Math.abs(1.2 - hit)).toBeLessThan(0.18)
      }

      // Verify reflecting basin center is drivable and gently sloped back out (Game Principle #3).
      const basinRay = new RAPIER.Ray({ x: 120, y: 18 + 1.0, z: -80 }, { x: 0, y: -1, z: 0 })
      const basinHit = conservatory.colliders[0].castRay(basinRay, 4.0, true)
      expect(basinHit).toBeGreaterThan(0)
      expect(Math.abs(18 + 1.0 - basinHit - (18 + M.basinFloorY))).toBeLessThan(0.15)
    } finally {
      conservatory.dispose()
      world.free()
    }
  })

  it('ships discrete LOD0..LOD3 with <= 4 draw calls, finite geometry, strictly decreasing triangles, and interior-contained canopy', () => {
    const conservatory = buildGrandConservatory({ seed: 2086 })
    try {
      expect(conservatory.stats).toHaveLength(4)
      for (const s of conservatory.stats) {
        expect(s.drawCalls).toBeGreaterThanOrEqual(2)
        expect(s.drawCalls).toBeLessThanOrEqual(4)
        expect(s.triangles).toBeGreaterThan(200)
      }
      // Strictly decreasing triangle complexity across LOD0 -> LOD1 -> LOD2 -> LOD3
      expect(conservatory.stats[0].triangles).toBeGreaterThan(conservatory.stats[1].triangles)
      expect(conservatory.stats[1].triangles).toBeGreaterThan(conservatory.stats[2].triangles)
      expect(conservatory.stats[2].triangles).toBeGreaterThan(conservatory.stats[3].triangles)

      // Check discrete LOD transitions at required thresholds (< 220 m, < 520 m, > 520 m, > 1100 m)
      const checkDist = (d: number, expectedLod: number) => {
        conservatory.draw(0.016, { x: d, y: 12, z: 0 }, 0.35, 10.5)
        expect(conservatory.activeLod()).toBe(expectedLod)
        const visibleGroups = conservatory.group.children.filter(c => c.visible)
        expect(visibleGroups).toHaveLength(1)
        expect(visibleGroups[0].name).toBe(`mars-grand-conservatory-lod${expectedLod}`)
      }
      checkDist(80, 0)
      checkDist(340, 1)
      checkDist(760, 2)
      checkDist(1380, 3)
      checkDist(120, 0)

      // Validate finite geometry attributes, valid index ranges, zero bitmaps, applyCurve, and canopy containment
      const domeRadius = CONSERVATORY_METRICS.domeRadius
      conservatory.group.traverse(obj => {
        const mesh = obj as THREE.Mesh
        if (!mesh.isMesh) return
        const geom = mesh.geometry
        const pos = geom.getAttribute('position')
        const norm = geom.getAttribute('normal')
        const idx = geom.getIndex()
        expect(pos.count).toBeGreaterThan(0)
        expect(norm.count).toBe(pos.count)
        for (let i = 0; i < pos.array.length; i++) expect(Number.isFinite(pos.array[i])).toBe(true)
        for (let i = 0; i < norm.array.length; i++) expect(Number.isFinite(norm.array[i])).toBe(true)
        if (idx) {
          for (let i = 0; i < idx.array.length; i++) expect(idx.array[i]).toBeLessThan(pos.count)
        }

        // Every procedural canopy vertex stays cleanly inside the dome envelope (zero branches poking through glass!)
        if (mesh.name.includes('-foliage-')) {
          for (let v = 0; v < pos.count; v++) {
            const r = Math.hypot(pos.getX(v), pos.getZ(v))
            const y = pos.getY(v)
            expect(r).toBeLessThan(domeRadius + 0.5)
            if (r < domeRadius - 1.5) {
              expect(y).toBeLessThanOrEqual(domeHeightAtRadius(r) + 1.5)
            }
          }
        }

        const mat = mesh.material as THREE.Material & { curved?: boolean; map?: unknown }
        expect(mat.curved, `${mesh.name} material must apply planet curve`).toBe(true)
        expect(mat.map ?? null, `${mesh.name} must use 100% procedural shaders with 0 bitmaps`).toBeNull()
      })
    } finally {
      conservatory.dispose()
    }
  })

  it('registers all transparent meshes for water sorting (#736), wraps colliders cleanly, and disposes with zero leaks', () => {
    const world = createWorld(9.81)
    const scene = new THREE.Scene()
    const conservatory = buildGrandConservatory({
      origin: { x: 960, y: 12, z: -980 },
      world,
      scene,
      wrapSize: 2048,
      seed: 2086,
    })

    // Every transparent glass and vortex mesh must be tracked by AcrossSurface
    expect(conservatory.transparentMeshes.length).toBeGreaterThanOrEqual(7)
    expect(unsortedTransparent(conservatory.group)).toEqual([])
    for (const mesh of conservatory.transparentMeshes) {
      expect(waterSortOf(mesh)).toBe('tracked')
      expect(trackedAcrossWater().get(mesh)).toBe('above')
    }

    // Toroidal wrap keeps group & colliders aligned across world seam
    conservatory.draw(0.016, { x: -1020, y: 20, z: 1020 }, 0.8, 42.0)
    conservatory.fixedUpdate({ x: -1020, y: 20, z: 1020 })
    expect(conservatory.group.position.x).toBe(-1088)
    expect(conservatory.group.position.z).toBe(1068)
    for (const col of conservatory.colliders) {
      expect(col.translation().x).toBe(-1088)
      expect(col.translation().z).toBe(1068)
    }

    // Dispose cleanly unregisters every transparent mesh, detaches from scene, and frees colliders
    const trackedMeshes = [...conservatory.transparentMeshes]
    conservatory.dispose()
    for (const mesh of trackedMeshes) {
      expect(trackedAcrossWater().has(mesh)).toBe(false)
    }
    expect(conservatory.group.parent).toBeNull()
    expect(world.colliders.len()).toBe(0)
    world.free()
  })

  it('keeps portal arch height >= 9.5 m across the full 14 m central vehicle lane', () => {
    for (let lat = -7.0; lat <= 7.0; lat += 0.5) {
      expect(portalArchHeightAtOffset(lat)).toBeGreaterThanOrEqual(9.5)
    }
  })
})
