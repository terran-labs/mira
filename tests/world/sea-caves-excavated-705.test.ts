/**
 * Terrain-excavated underwater sea caves & coastal tide-grottos invariants (#705 Phase 2):
 *
 * Bugs these catch:
 * 1. Ocean worlds failing to excavate real submarine caves with > 3 m terrain overburden,
 *    groundBefore < sea - 2, and Hovercraft/Omega/Jet swim-through clearance (half >= 7.5, height >= 7.5, chamberWide >= 15).
 * 2. Dry or lava-sea worlds spawning ocean sea caves, or toggling world.seaCaves / terrain.caves = 0 leaking cuts.
 * 3. Coastal tide-grottos clipping ceilings (< 6.5 m dry air headroom), breaking minimap land roofs, or violating #521 rims.
 * 4. Kelp, corals, seabed flora, or thermal vents piercing excavated sea-cave roofs.
 * 5. Caverns.ts exceeding the 4-entry LRU VRAM/collider cap when exploring worlds with 5+ caverns.
 * 6. Shader scope errors on the live dripstone material.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { caveDripstoneDensity } from '../../src/world/terrain/caves/formations'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { SEA_LEVEL, generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { Caverns, NEAR_LRU_CAP } from '../../src/world/terrain/caves/Caverns'
import { buildCavernVolume, cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'
import { FINDS_PER_CAVE, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'
import {
  grottoEasterEggPlacement,
} from '../../src/world/terrain/caves/grottoEasterEggs'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { centreline, floorAt, groundBefore, hasChamber, toWorld } from '../../src/world/terrain/caves/cavernShape'
import {
  COASTAL_GROTTO_FLOOR,
  COASTAL_GROTTO_MIN_AIR_HEADROOM,
  COASTAL_GROTTO_MIN_ROOF,
  SEA_CAVE_SUBMERGED_HEADROOM,
  type SeaCavernPlacement,
  isCoastalGrotto,
  isSubmergedCavern,
  waterSeaCaveGlow,
  worldSeaCaves,
} from '../../src/world/terrain/caves/seaCaveLayout'
import { MAP_GRID, bakeMapColours } from '../../src/world/terrain/mapColours'
import { BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { placeThermalVents } from '../../src/world/terrain/thermalVents'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)

afterEach(() => {
  params.set(caveDripstoneDensity.def.id, caveDripstoneDensity.def.default)
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  params.set(worldSeaCaves.def.id, worldSeaCaves.def.default)
  params.set(waterSeaCaveGlow.def.id, waterSeaCaveGlow.def.default)
  shaderF16Enabled.value = true
})

describe('Terrain-excavated underwater sea caves and coastal tide-grottos (#705 Phase 2)', () => {
  it('excavates submarine caves with > 3 m overburden and swim-through clearance on ocean worlds, and 0 on dry or lava worlds', () => {
    const w = { x: 0, z: 0 }
    for (const planetId of ['archipelago', 'alpine', 'ice', 'swamp'] as const) {
      applyPlanet(planetId, 7, { nameSeed: 1 })
      snapSeaLevel()
      const data = sharedTerrain(7, currentTerrainSettings(), { sealed: true })
      const caverns = data.caverns ?? []
      const subCaves = caverns.filter(isSubmergedCavern) as SeaCavernPlacement[]
      expect(subCaves.length, `${planetId} excavates submarine sea caves`).toBeGreaterThan(0)

      for (const sc of subCaves) {
        expect(sc.tunnelHalf, `${planetId} bore half-width >= 7.5 m`).toBeGreaterThanOrEqual(7.5)
        expect(sc.tunnelHeight, `${planetId} bore height >= 7.5 m`).toBeGreaterThanOrEqual(7.5)
        if (hasChamber(sc)) {
          expect(sc.chamberWide, `${planetId} chamber width >= 15 m`).toBeGreaterThanOrEqual(15)
        }
        expect(sc.y, `${planetId} mouth floor under water`).toBeLessThan(SEA_LEVEL)

        // Verify real terrain overburden > 3 m AND strictly submerged roof (< sea - 2) along interior span.
        const endS = sc.through && sc.exitPortal !== undefined ? sc.exitPortal - 4 : sc.length
        for (let ls = sc.portal + 4; ls <= endS; ls += 6) {
          toWorld(sc, ls, centreline(sc, ls), w)
          const roof = groundBefore(sc, data.cell, data.size / 2, w.x, w.z)
          const fl = floorAt(sc, ls)
          expect(roof, `${planetId} submerged roof < sea - 2 at s=${ls}`).toBeLessThanOrEqual(SEA_LEVEL - SEA_CAVE_SUBMERGED_HEADROOM + 0.25)
          expect(roof - (fl + sc.tunnelHeight), `${planetId} solid overburden > 3 m at s=${ls}`).toBeGreaterThanOrEqual(3.0)
        }
      }
      // The same caves for every player: one world made twice.
      if (planetId === 'archipelago') {
        const again = generateTerrain(7, currentTerrainSettings())
        sealSeam(again)
        expect(terrainChecksum(again)).toBe(terrainChecksum(data))
      }
    }

    // A dry world and a lava sea must never excavate ocean sea caves.
    for (const dryOrLava of ['volcanic', 'moon'] as const) {
      applyPlanet(dryOrLava, 7, { nameSeed: 1 })
      snapSeaLevel()
      const data = sharedTerrain(7, currentTerrainSettings())
      const subOrGrotto = (data.caverns ?? []).filter(c => isSubmergedCavern(c) || isCoastalGrotto(c))
      expect(subOrGrotto.length, `${dryOrLava} must excavate 0 ocean sea caves`).toBe(0)
    }

    // world.seaCaves = 0 disables excavation cleanly.
    applyPlanet('archipelago', 7, { nameSeed: 1 })
    params.set(worldSeaCaves.def.id, 0)
    const disabled = generateTerrain(7, currentTerrainSettings())
    expect((disabled.caverns ?? []).filter(c => isSubmergedCavern(c) || isCoastalGrotto(c))).toHaveLength(0)
  })

  it('excavates coastal tide-grottos with dry air headroom >= 6.5 m, cliff roof >= sea + 8 m, and dry minimap roof shading', () => {
    let foundGrotto = false
    const w = { x: 0, z: 0 }
    for (const [planetId, seed] of [['alpine', 7], ['archipelago', 7], ['ice', 7], ['swamp', 7]] as const) {
      applyPlanet(planetId, seed, { nameSeed: 1 })
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
      const sampler = new HeightSampler(data)
      const grotto = (data.caverns ?? []).find(isCoastalGrotto)
      if (!grotto) continue
      foundGrotto = true
      expect(grotto.y).toBeCloseTo(SEA_LEVEL + COASTAL_GROTTO_FLOOR, 2)
      expect(grotto.y + grotto.tunnelHeight - SEA_LEVEL).toBeGreaterThanOrEqual(COASTAL_GROTTO_MIN_AIR_HEADROOM)
      toWorld(grotto, grotto.length, grotto.bend, w)
      const roof = cavernRoofAt(data, grotto, w.x, w.z)
      expect(roof, `${planetId} grotto cliff roof >= sea + 8`).toBeGreaterThanOrEqual(SEA_LEVEL + COASTAL_GROTTO_MIN_ROOF)
      expect(sampler.heightAt(w.x, w.z), `${planetId} carved grotto floor below sea`).toBeLessThan(SEA_LEVEL - 3.5)

      // Minimap must paint dry cliff land over the coastal grotto roof instead of pure deep-sea blue.
      const mapWith = bakeMapColours(data, sampler, { sea: SEA_LEVEL, lava: false, frozen: false, snow: 999 })
      const mapWithoutCaverns = bakeMapColours({ ...data, caverns: [] }, sampler, { sea: SEA_LEVEL, lava: false, frozen: false, snow: 999 })
      const ix = Math.min(MAP_GRID - 1, Math.max(0, Math.floor((w.x / data.size + 0.5) * MAP_GRID)))
      const iz = Math.min(MAP_GRID - 1, Math.max(0, Math.floor((w.z / data.size + 0.5) * MAP_GRID)))
      expect(mapWith[iz * MAP_GRID + ix]).not.toBe(mapWithoutCaverns[iz * MAP_GRID + ix])
    }
    expect(foundGrotto, 'at least one ocean world places a coastal tide-grotto').toBe(true)
  })

  it('builds unobstructed Rapier swim-through colliders, interior crystals, and keeps #521 rims + seabed scenery clear', () => {
    applyPlanet('archipelago', 7, { nameSeed: 1 })
    snapSeaLevel()
    const data = sharedTerrain(7, currentTerrainSettings(), { sealed: true })
    const sea = seaLevel()
    const sampler = new HeightSampler(data)
    const subCaves = (data.caverns ?? []).filter(isSubmergedCavern)
    expect(subCaves.length).toBeGreaterThan(0)

    // 1. Rapier trimesh + floor swim-through bore check + a few interior mineral finds (#724).
    const sc = subCaves[0]
    const vol = buildCavernVolume(data, sc, 1)
    const finds = planCaveFinds(data, sc, vol)
    expect(finds.length).toBeLessThanOrEqual(FINDS_PER_CAVE.sea)

    const physics = createWorld(9.81)
    try {
      physics.createCollider(
        RAPIER.ColliderDesc.trimesh(vol.collider.vertices, vol.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setTranslation(sc.centreX, 0, sc.centreZ),
      )
      physics.step()
      const filter = groups(GROUP_ALL, GROUP_TERRAIN)
      const wA = { x: 0, z: 0 }, wB = { x: 0, z: 0 }
      const endS = sc.through && sc.exitPortal !== undefined ? sc.exitPortal : sc.length - 4
      for (let s = Math.max(0, sc.portal - 6); s < endS - 6; s += 8) {
        const sNext = Math.min(endS, s + 8)
        toWorld(sc, s, centreline(sc, s), wA)
        toWorld(sc, sNext, centreline(sc, sNext), wB)
        const yA = floorAt(sc, s) + 3.0, yB = floorAt(sc, sNext) + 3.0
        const dx = wB.x - wA.x, dy = yB - yA, dz = wB.z - wA.z
        const dist = Math.hypot(dx, dy, dz)
        const ray = new RAPIER.Ray({ x: wA.x, y: yA, z: wA.z }, { x: dx / dist, y: dy / dist, z: dz / dist })
        expect(physics.castRay(ray, dist, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter), `clear bore s=${s}`).toBeNull()
      }
      // Upward ray inside the cave hits the solid terrain roof overhead with >= 4 m clearance.
      const midS = sc.through && sc.exitPortal !== undefined ? (sc.portal + sc.exitPortal) * 0.5 : sc.length
      toWorld(sc, midS, centreline(sc, midS), wA)
      const upRay = new RAPIER.Ray({ x: wA.x, y: floorAt(sc, midS) + 2.0, z: wA.z }, { x: 0, y: 1, z: 0 })
      const roofHit = physics.castRay(upRay, Math.max(sc.tunnelHeight, sc.chamberHeight) + 6, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
      expect(roofHit, 'solid rock ceiling collider overhead').not.toBeNull()
      expect(roofHit!.timeOfImpact).toBeGreaterThan(4.0)
    } finally {
      physics.free()
    }

    // 2. Seabed life, benthic reefs, and thermal vents must stay clear of excavated cavern roofs/bores.
    const reef = buildBenthicLayout(data, sea)
    for (let i = 0; i < reef.instances.length; i += BENTHIC_STRIDE) {
      expect(nearCavern(data, reef.instances[i], reef.instances[i + 2], 10), 'reef clear of excavated sea cave').toBe(false)
    }
    const life = buildSeabedLifeLayout(data, sea, 1, false, true)
    for (const k of life.kelp) {
      expect(nearCavern(data, k.x, k.z, 8), 'kelp clear of excavated sea cave').toBe(false)
    }
    const occ = structuralOccupancy(data, buildSunkenLayout(data, sea))
    const vents = placeThermalVents(data, sampler, sea, occ)
    for (const v of vents) {
      expect(nearCavern(data, v.x, v.z, 12), 'thermal vent clear of excavated sea cave').toBe(false)
    }

    // 3. #521 basin rim containment stays intact on inland pools/lakes.
    const bodies = data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools
    for (const b of bodies) {
      if (b.surface <= 0.05) continue
      for (let k = 0; k < 60; k++) {
        const a = (k / 60) * Math.PI * 2
        const px = b.x + Math.cos(a) * b.radius
        const pz = b.z + Math.sin(a) * b.radius
        let onRiver = false
        for (const r of data.lava.rivers) {
          if (distanceToPolyline(r.points, false, px, pz) < r.width * 0.75 + 8) { onRiver = true; break }
        }
        if (onRiver) continue
        expect(sampler.heightAt(px, pz)).toBeGreaterThanOrEqual(b.surface - 0.05)
      }
    }
  })

  it('enforces the 4-entry LRU cap on built near-meshes and Rapier colliders in lazy mode and compiles shared shaders cleanly', () => {
    params.set(caveDripstoneDensity.def.id, 1)
    applyPlanet('archipelago', 7, { nameSeed: 1 })
    snapSeaLevel()
    const data = sharedTerrain(7, currentTerrainSettings(), { sealed: true })
    const cavernsList = data.caverns ?? []
    expect(cavernsList.length, 'more caverns than the cap').toBeGreaterThan(NEAR_LRU_CAP)

    const ground = new HeightSampler(data)
    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(5000, 120, 5000)

    const caverns = new Caverns(scene, physics, ground, cam, look, rock, true, false)
    try {
      expect(caverns.nearBuiltCount).toBe(0)
      expect(physics.colliders.len()).toBe(0)

      // Visit every cavern sequentially: built near volumes & Rapier colliders stay capped at NEAR_LRU_CAP (4).
      const checked = new WeakSet<THREE.BufferGeometry>()
      for (let i = 0; i < cavernsList.length; i++) {
        const c = cavernsList[i]
        cam.position.set(c.centreX, c.y + 4, c.centreZ)
        caverns.syncColliders(c.centreX, c.centreZ)
        caverns.update()
        // Include the final collar blend at both distances, before the next visit evicts this cave.
        scene.traverse(o => {
          if (!(o instanceof THREE.Mesh) || o.material !== rock.material || o.name.startsWith('cavern-dripstone-')) return
          const geo = o.geometry as THREE.BufferGeometry
          if (checked.has(geo)) return
          checked.add(geo)
          const data = geo.getAttribute('cavernData')
          let min = Infinity
          for (let v = 0; v < data.count; v++) min = Math.min(min, data.getX(v))
          expect(min, o.name).toBeGreaterThanOrEqual(0)
        })
        expect(caverns.nearBuiltCount).toBeLessThanOrEqual(NEAR_LRU_CAP)
        expect(caverns.solidCaves).toBeLessThanOrEqual(NEAR_LRU_CAP)
      }
      expect(caverns.nearBuiltCount).toBe(NEAR_LRU_CAP)

      // Returning to cavern 0 re-materializes it cleanly without exceeding the LRU cap.
      const c0 = cavernsList[0]
      cam.position.set(c0.centreX, c0.y + 4, c0.centreZ)
      caverns.syncColliders(c0.centreX, c0.centreZ)
      caverns.update()
      expect(caverns.nearBuiltCount).toBeLessThanOrEqual(NEAR_LRU_CAP)
      expect(caverns.solidCaves).toBeLessThanOrEqual(NEAR_LRU_CAP)
      // An old discovery site must stay free of decorative glowing meshes.
      const eggCavern = cavernsList.find(c => grottoEasterEggPlacement(c) !== null)
      expect(eggCavern, 'world has a mapped grotto').toBeDefined()
      cam.position.set(eggCavern!.centreX, eggCavern!.y + 4, eggCavern!.centreZ)
      caverns.syncColliders(eggCavern!.centreX, eggCavern!.centreZ)
      caverns.update()
      scene.traverse(o => expect(o.userData.easterEggMotif).toBeUndefined())
      // 27 December 2026, #775. Decoration must not compile an expensive
      // shader in play. The roof already loops over rock and ground colour.
      // Dripstone must reuse that exact material and vertex layout, while
      // the separate mineral finds shader must still have no loops.
      const meshes = caverns.wonderMeshes().flatMap(group => group.levelMeshes)
      const stones = meshes.filter(m => m.name.startsWith('cavern-dripstone-'))
      const finds = meshes.filter(m => m.geometry.hasAttribute('findAttr'))
      expect(stones.length).toBeGreaterThan(0)
      expect(finds.length).toBeGreaterThan(0)
      expect(stones.length + finds.length).toBe(meshes.length)
      const roofs = scene.getObjectsByProperty('name', 'cavern-rock-1m') as THREE.Mesh[]
      const layout = (g: THREE.BufferGeometry) => Object.entries(g.attributes).map(([name, a]) =>
        [name, a.itemSize, a.array.constructor.name, a.normalized])
      for (const stone of stones) {
        const roof = roofs.find(m => m.userData === stone.userData)
        expect(roof).toBeDefined()
        expect(stone.material).toBe(rock.material)
        expect(layout(stone.geometry)).toEqual(layout(roof!.geometry))
        expect(stone.geometry.index?.array.constructor).toBe(roof!.geometry.index?.array.constructor)
      }
      for (const find of finds) expect(find.material).toBe(finds[0].material)
      for (const mesh of [stones[0], finds[0]]) {
        const geo = mesh.geometry
        const baseMat = new THREE.MeshStandardNodeMaterial()
        const baseMesh = new THREE.Mesh(geo, baseMat)
        try {
          for (const f16 of [true, false]) {
            shaderF16Enabled.value = f16
            const baseWgsl = buildStages(baseMesh, THREE.WGSLNodeBuilder)
            const baseTexCount = (baseWgsl.fragment.match(/@binding\(\d+\)[^;]*texture_/g) ?? []).length
            const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
            expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `wgsl f16=${f16}`).toEqual([])
            // #772: zero extra sampled texture bindings beyond a bare MeshStandardNodeMaterial.
            const texCount = (wgsl.fragment.match(/@binding\(\d+\)[^;]*texture_/g) ?? []).length
            expect(texCount, `wgsl f16=${f16} extra sampled textures`).toBe(baseTexCount)
            if (mesh === finds[0]) expect(wgsl.fragment).not.toMatch(/\b(for|loop)\s*[({]/)
            // Curved-planet deformation (`applyCurve(mat)`) wired into vertex stage.
            expect(wgsl.vertex).toMatch(/nodeUniform|curve|invR/i)
          }
          const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), 'glsl').toEqual([])
        } finally {
          baseMat.dispose()
        }
      }
    } finally {
      caverns.dispose()
      rock.dispose()
      look.dispose()
      physics.free()
    }

    // 5-cavern active-mover occupancy & nearBuildD hysteresis must never thrash or evict an occupied cavern (#705).
    const clusterGround = new HeightSampler(data)
    const clusterScene = new THREE.Scene()
    const clusterPhysics = createWorld(9.81)
    const clusterLook = createTerrainMaterial()
    const clusterRock = createCaveRock(clusterLook)
    const clusterCam = new THREE.PerspectiveCamera()
    clusterCam.position.set(5000, 120, 5000)
    const clusterCavernsSys = new Caverns(clusterScene, clusterPhysics, clusterGround, clusterCam, clusterLook, clusterRock, true, false)
    try {
      // Place 4 active movers occupying real caverns 0..3.
      const movers: RAPIER.RigidBody[] = []
      for (let i = 0; i < 4; i++) {
        const ci = cavernsList[i]
        const rb = clusterPhysics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(ci.centreX, ci.y + 2, ci.centreZ))
        movers.push(rb)
      }
      // Build caverns 0..3 via active movers, then move player repeatedly right into cavern 4:
      // all 4 mover-occupied caverns 0..3 must NEVER be evicted, and repeated syncColliders calls must NOT thrash!
      const c4 = cavernsList[4]
      clusterCam.position.set(c4.centreX + 600, c4.y + 2, c4.centreZ + 600)
      clusterCavernsSys.syncColliders(c4.centreX + 600, c4.centreZ + 600, movers)
      expect(clusterCavernsSys.nearBuiltCount).toBe(NEAR_LRU_CAP)
      const msBefore = clusterCavernsSys.stats.ms
      for (let step = 0; step < 4; step++) {
        const px = c4.centreX + step * 8
        clusterCam.position.set(px, c4.y + 2, c4.centreZ)
        clusterCavernsSys.syncColliders(px, c4.centreZ, movers)
      }
      expect(clusterCavernsSys.nearBuiltCount).toBe(NEAR_LRU_CAP)
      expect(clusterCavernsSys.stats.ms).toBe(msBefore) // zero thrash rebuilds while all 4 slots are mover-occupied!
      expect(clusterCavernsSys.solidCaves).toBeGreaterThan(NEAR_LRU_CAP) // The player still needs a roof and walls in the fifth cave.
    } finally {
      clusterCavernsSys.dispose()
      clusterRock.dispose()
      clusterLook.dispose()
      clusterPhysics.free()
    }
  })
})
