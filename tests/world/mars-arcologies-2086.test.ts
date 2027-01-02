/**
 * Verification suite for Mars Metropolis Lane 3 (#2086):
 *  - Procedural TSL arcology shaders (zero bitmaps, shared fog, applyCurve, night modulation)
 *  - Vincent Callebaut Helical Bio-Towers & iconic ~140 m Central Solar Ring Spire
 *  - ABIBOO Studio Nüwa canyon-carved terraced arcologies (slope-conforming, zero floating corners)
 *  - Discrete LOD0..3 budgets (<= 6..8 combined draw calls, monotonic triangle reduction)
 *  - Strict road-clearance predicate (`isSiteClear`) enforcement
 *  - Water transparency sort registration (`registerAcrossWater` / `unregisterAcrossWater`)
 *  - Solid Rapier `GROUP_TERRAIN` plinth colliders & toroidal wrap `fixedUpdate`
 */
import { beforeAll, describe, expect, it } from 'vitest'
import type * as THREE from 'three/webgpu'
import { createWorld, GROUP_TERRAIN, initPhysics, RAPIER } from '../../src/core/physics'
import { lodKinds } from '../../src/world/lod/lodTransitions'
import { trackedAcrossWater, unsortedTransparent, waterSortOf } from '../../src/world/water/acrossSurface'
import { createArcologyMaterials } from '../../src/world/architecture/marsMetropolis/arcologyShaders'
import { buildHelicalSkyline, SOLAR_RING_SPIRE_DEFAULTS } from '../../src/world/architecture/marsMetropolis/helicalTowers'
import { buildCanyonArcologies } from '../../src/world/architecture/marsMetropolis/canyonArcologies'

beforeAll(async () => {
  await initPhysics()
})

/** Synthetic Martian crater-canyon heightfield: flat central basin rising steeply into ~25..30 deg rim walls. */
function martianCanyonHeight(x: number, z: number): number {
  const r = Math.hypot(x, z)
  // Inner citadel basin floor (~12 m), rising up canyon amphitheater walls past r = 130 m.
  const rimClimb = r > 130 ? Math.min(82, Math.pow((r - 130) / 145, 1.35) * 62) : 0
  const strataRidge = Math.sin(x * 0.022) * Math.cos(z * 0.019) * 3.2
  const flankSlope = Math.sin(Math.atan2(z, x) * 3) * Math.max(0, (r - 110) * 0.045)
  return 12 + rimClimb + strataRidge + flankSlope
}

function assertGeometryValid(mesh: THREE.Mesh): void {
  const geom = mesh.geometry
  const pos = geom.getAttribute('position')
  const norm = geom.getAttribute('normal')
  const idx = geom.getIndex()
  expect(pos, `${mesh.name} position attribute`).toBeDefined()
  expect(norm, `${mesh.name} normal attribute`).toBeDefined()
  expect(idx, `${mesh.name} index buffer`).toBeDefined()
  expect(pos.count, `${mesh.name} non-empty vertices`).toBeGreaterThan(0)
  expect(idx!.count, `${mesh.name} non-empty indices`).toBeGreaterThan(0)

  for (const [name, attr] of Object.entries(geom.attributes)) {
    const arr = attr.array as ArrayLike<number>
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) {
        throw new Error(`${mesh.name} attribute ${name}[${i}] is non-finite (${arr[i]})`)
      }
    }
  }
  const idxArr = idx!.array
  for (let i = 0; i < idxArr.length; i++) {
    if (idxArr[i] < 0 || idxArr[i] >= pos.count) {
      throw new Error(`${mesh.name} index[${i}]=${idxArr[i]} out of range [0, ${pos.count})`)
    }
  }
  // Sample normals to ensure unit-length non-degenerate orientation.
  const stride = Math.max(1, Math.floor(norm.count / 128))
  for (let i = 0; i < norm.count; i += stride) {
    const len = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i))
    expect(len, `${mesh.name} normal[${i}] length`).toBeGreaterThan(0.5)
    expect(len, `${mesh.name} normal[${i}] length`).toBeLessThan(1.5)
  }
}

describe('Mars Metropolis Lane 3: procedural shaders, helical bio-towers, Solar Ring Spire & canyon arcologies (#2086)', () => {
  it('builds 100% procedural TSL materials with zero bitmap textures, shared fog, and applyCurve', () => {
    const mats = createArcologyMaterials({ applyPlanetCurve: true })
    try {
      const all = [mats.solid, mats.windows, mats.glass, mats.foliage]
      const keys = new Set<string>()
      for (const mat of all) {
        expect(mat.map).toBeNull()
        expect(mat.normalMap).toBeNull()
        expect(mat.roughnessMap).toBeNull()
        expect(mat.metalnessMap).toBeNull()
        expect(mat.emissiveMap).toBeNull()
        expect(mat.aoMap).toBeNull()
        expect(mat.alphaMap).toBeNull()
        expect(mat.fog).toBe(true)
        expect(mat.flatShading).toBe(false)
        expect((mat as unknown as { curved?: boolean }).curved).toBe(true)
        keys.add(mat.customProgramCacheKey())
      }
      expect(keys.size).toBe(4)
      expect(mats.glass.transparent).toBe(true)
      expect(mats.glass.depthWrite).toBe(false)
      expect(mats.solid.transparent).toBe(false)
      expect(mats.windows.transparent).toBe(false)
      expect(mats.foliage.transparent).toBe(false)
    } finally {
      mats.dispose()
    }
  })

  it('builds Vincent Callebaut helical bio-towers and ~140 m Central Solar Ring Spire with valid geometry and LOD0..3 budgets', () => {
    const skyline = buildHelicalSkyline({
      center: { x: 0, z: 0 },
      heightAt: martianCanyonHeight,
      seed: 2086,
      towerCount: 14,
    })
    try {
      expect(skyline.solarSpire).not.toBeNull()
      expect(skyline.solarSpire!.height).toBeCloseTo(SOLAR_RING_SPIRE_DEFAULTS.height, 1)
      expect(skyline.solarSpire!.height).toBeGreaterThanOrEqual(135)
      expect(skyline.solarSpire!.ringRadius).toBeGreaterThanOrEqual(38)
      expect(skyline.solarSpire!.plinthBottomY).toBeLessThanOrEqual(skyline.solarSpire!.groundMinY - 5)

      expect(skyline.towers.length).toBeGreaterThanOrEqual(10)
      for (const t of skyline.towers) {
        expect(t.height).toBeGreaterThanOrEqual(55)
        expect(t.height).toBeLessThanOrEqual(115)
        expect(t.radius).toBeGreaterThanOrEqual(11)
        expect(t.radius).toBeLessThanOrEqual(18)
        expect(t.twistDeg).toBeGreaterThanOrEqual(60)
        expect(t.twistDeg).toBeLessThanOrEqual(110)
        expect(t.plinthBottomY).toBeLessThanOrEqual(t.groundMinY - 5)
      }

      // Inspect every mesh in the group for finite geometry & unit normals.
      skyline.group.traverse(obj => {
        if ((obj as THREE.Mesh).isMesh) assertGeometryValid(obj as THREE.Mesh)
      })

      // Compact draw call budget & monotonic LOD0 > LOD1 > LOD2 > LOD3 triangle reduction.
      expect(skyline.lodStats).toHaveLength(4)
      for (const s of skyline.lodStats) {
        expect(s.drawCalls).toBeGreaterThanOrEqual(3)
        expect(s.drawCalls).toBeLessThanOrEqual(4)
        expect(s.triangles).toBeGreaterThan(0)
      }
      expect(skyline.lodStats[0].triangles).toBeGreaterThan(skyline.lodStats[1].triangles)
      expect(skyline.lodStats[1].triangles).toBeGreaterThan(skyline.lodStats[2].triangles)
      expect(skyline.lodStats[2].triangles).toBeGreaterThan(skyline.lodStats[3].triangles)
    } finally {
      skyline.dispose()
    }
  })

  it('builds slope-conforming Nüwa canyon terraced arcologies with zero floating corners and <= 8 combined draw calls', () => {
    const sharedMaterials = createArcologyMaterials({ applyPlanetCurve: true })
    const skyline = buildHelicalSkyline({
      center: { x: 0, z: 0 },
      heightAt: martianCanyonHeight,
      materials: sharedMaterials,
      seed: 2086,
    })
    const arcologies = buildCanyonArcologies({
      center: { x: 0, z: 0 },
      heightAt: martianCanyonHeight,
      materials: sharedMaterials,
      seed: 2086,
      count: 10,
    })
    try {
      expect(arcologies.arcologies.length).toBeGreaterThanOrEqual(8)
      for (const a of arcologies.arcologies) {
        expect(a.width).toBeGreaterThanOrEqual(30)
        expect(a.width).toBeLessThanOrEqual(65)
        expect(a.tiers).toBeGreaterThanOrEqual(4)
        expect(a.tiers).toBeLessThanOrEqual(10)
        // Foundation sinks deeply below the lowest sampled ground under the curved footprint.
        expect(a.foundationBottomY).toBeLessThanOrEqual(a.minGroundY - 5.5)
        // Terraces climb strictly upward up the canyon slope.
        for (let t = 1; t < a.tierElevations.length; t++) {
          expect(a.tierElevations[t]).toBeGreaterThan(a.tierElevations[t - 1])
        }
      }

      arcologies.group.traverse(obj => {
        if ((obj as THREE.Mesh).isMesh) assertGeometryValid(obj as THREE.Mesh)
      })

      // Monotonic LOD reduction across LOD0..3.
      expect(arcologies.lodStats).toHaveLength(4)
      expect(arcologies.lodStats[0].triangles).toBeGreaterThan(arcologies.lodStats[1].triangles)
      expect(arcologies.lodStats[1].triangles).toBeGreaterThan(arcologies.lodStats[2].triangles)
      expect(arcologies.lodStats[2].triangles).toBeGreaterThan(arcologies.lodStats[3].triangles)

      // Combined active draw calls for BOTH monumental skylines + canyon arcologies stay <= 8 at LOD0 and <= 6 at LOD3!
      expect(skyline.lodStats[0].drawCalls + arcologies.lodStats[0].drawCalls).toBeLessThanOrEqual(8)
      expect(skyline.lodStats[2].drawCalls + arcologies.lodStats[2].drawCalls).toBeLessThanOrEqual(7)
      expect(skyline.lodStats[3].drawCalls + arcologies.lodStats[3].drawCalls).toBeLessThanOrEqual(6)
    } finally {
      arcologies.dispose()
      skyline.dispose()
      sharedMaterials.dispose()
    }
  })

  it('strictly obeys caller-provided isSiteClear(x, z, radius) road-clearance predicate with zero road touches', () => {
    // Define a cross-canyon boulevard along X=0 (half-width 22 m) + Z=0 (half-width 22 m) + ring highway at r=190 m (half-width 14 m).
    const isSiteClear = (x: number, z: number, radius: number): boolean => {
      if (Math.abs(x) < 22 + radius) return false
      if (Math.abs(z) < 22 + radius) return false
      const r = Math.hypot(x, z)
      if (Math.abs(r - 190) < 14 + radius) return false
      return true
    }

    const skyline = buildHelicalSkyline({
      center: { x: 0, z: 0 },
      heightAt: martianCanyonHeight,
      isSiteClear,
      seed: 2086,
      towerCount: 12,
    })
    const arcologies = buildCanyonArcologies({
      center: { x: 0, z: 0 },
      heightAt: martianCanyonHeight,
      isSiteClear,
      seed: 2086,
      count: 10,
    })
    try {
      if (skyline.solarSpire) {
        expect(isSiteClear(skyline.solarSpire.x, skyline.solarSpire.z, skyline.solarSpire.footRadius)).toBe(true)
      }
      expect(skyline.towers.length).toBeGreaterThan(0)
      for (const t of skyline.towers) {
        expect(isSiteClear(t.x, t.z, t.footRadius)).toBe(true)
      }
      expect(arcologies.arcologies.length).toBeGreaterThan(0)
      for (const a of arcologies.arcologies) {
        expect(isSiteClear(a.x, a.z, 6)).toBe(true)
      }
    } finally {
      arcologies.dispose()
      skyline.dispose()
    }
  })

  it('registers every transparent glass mesh with registerAcrossWater and cleanly unregisters on dispose (#736)', () => {
    const beforeTracked = trackedAcrossWater().size
    const skyline = buildHelicalSkyline({ center: { x: 0, z: 0 }, heightAt: martianCanyonHeight })
    const arcologies = buildCanyonArcologies({ center: { x: 0, z: 0 }, heightAt: martianCanyonHeight })

    expect(unsortedTransparent(skyline.group)).toEqual([])
    expect(unsortedTransparent(arcologies.group)).toEqual([])

    let glassCount = 0
    for (const grp of [skyline.group, arcologies.group]) {
      grp.traverse(o => {
        const m = o as THREE.Mesh
        if (m.isMesh && !Array.isArray(m.material) && m.material.transparent) {
          glassCount++
          expect(waterSortOf(m)).toBe('tracked')
        }
      })
    }
    expect(glassCount).toBeGreaterThanOrEqual(5) // LOD0/1/2 tower glass + LOD0/1 arcology glass
    expect(trackedAcrossWater().size).toBe(beforeTracked + glassCount)

    skyline.dispose()
    arcologies.dispose()
    expect(trackedAcrossWater().size).toBe(beforeTracked)
  })

  it('attaches solid GROUP_TERRAIN Rapier plinth colliders, wraps them in fixedUpdate, and removes them on dispose', () => {
    const world = createWorld(3.72)
    const skyline = buildHelicalSkyline({
      center: { x: 0, z: 0 },
      heightAt: martianCanyonHeight,
      world,
      worldSize: 2048,
      towerCount: 6,
    })
    const arcologies = buildCanyonArcologies({
      center: { x: 0, z: 0 },
      heightAt: martianCanyonHeight,
      world,
      worldSize: 2048,
      count: 4,
    })
    try {
      expect(skyline.colliders.length).toBeGreaterThanOrEqual(skyline.towers.length + 2)
      expect(arcologies.colliders.length).toBe(arcologies.arcologies.length * 2)
      for (const c of [...skyline.colliders, ...arcologies.colliders]) {
        const membership = (c.collisionGroups() >>> 16) & 0xffff
        expect(membership & GROUP_TERRAIN).toBe(GROUP_TERRAIN)
      }

      world.step()

      // Cast a horizontal ray into the first helical tower's plinth and verify a solid Rapier hit!
      const tower = skyline.towers[0]
      const probeY = tower.podiumTopY + 5
      const startX = tower.x - tower.radius * 3
      const ray = new RAPIER.Ray({ x: startX, y: probeY, z: tower.z }, { x: 1, y: 0, z: 0 })
      const hit = world.castRay(ray, tower.radius * 4, true)
      expect(hit).not.toBeNull()
      expect(hit!.timeOfImpact).toBeGreaterThan(0)
      expect(hit!.timeOfImpact).toBeLessThan(tower.radius * 2.5)

      // Crossing the toroidal world seam moves colliders by +2048 m in X cleanly.
      const beforeX = skyline.colliders[0].translation().x
      skyline.fixedUpdate({ x: 1900, y: 20, z: 0 })
      const afterX = skyline.colliders[0].translation().x
      expect(Math.round(afterX - beforeX)).toBe(2048)

      // Dispose removes every collider cleanly from the Rapier world.
      const totalBeforeDispose = world.colliders.len()
      expect(totalBeforeDispose).toBe(skyline.colliders.length + arcologies.colliders.length)
      skyline.dispose()
      arcologies.dispose()
      expect(world.colliders.len()).toBe(0)
    } finally {
      skyline.dispose()
      arcologies.dispose()
      world.free()
    }
  })

  it('registers LOD kinds with rising reaches and switches smoothly across LOD0..3 in draw()', () => {
    const kinds = lodKinds()
    for (const id of ['mars.helicalSkyline', 'mars.canyonArcologies']) {
      const kind = kinds.find(k => k.id === id)
      expect(kind, `registered LOD kind ${id}`).toBeDefined()
      const reaches = kind!.reaches()
      expect(reaches.length).toBe(3)
      expect(reaches[0]).toBeGreaterThan(0)
      expect(reaches[1]).toBeGreaterThan(reaches[0])
      expect(reaches[2]).toBeGreaterThan(reaches[1])
    }

    const skyline = buildHelicalSkyline({ center: { x: 0, z: 0 }, heightAt: martianCanyonHeight, towerCount: 6 })
    try {
      // Near view -> LOD0 visible, night uniform updated cleanly.
      skyline.draw(0.016, { x: 0, y: 30, z: 45 }, 0.85, 123.4)
      expect(skyline.materials.uniforms.night.value).toBeCloseTo(0.85, 3)
      expect(skyline.materials.uniforms.time.value).toBeCloseTo(123.4, 3)
      const lod0Mesh = skyline.group.children.find(c => c.name === 'mars-skyline-solid-LOD0')!
      const lod3Mesh = skyline.group.children.find(c => c.name === 'mars-skyline-solid-LOD3')!
      expect(lod0Mesh.visible).toBe(true)
      expect(lod3Mesh.visible).toBe(false)

      // Distant orbital/horizon view -> step past fade seconds so LOD3 becomes active.
      for (let i = 0; i < 60; i++) {
        skyline.draw(0.05, { x: 0, y: 600, z: 1650 }, 0.25, 130 + i * 0.05)
      }
      expect(lod3Mesh.visible).toBe(true)
      expect(lod0Mesh.visible).toBe(false)
    } finally {
      skyline.dispose()
    }
  })
})
