/**
 * Issue #662: Valley-to-valley through-mountain tunnels, interior cathedral caverns,
 * and a few procedural mineral finds (#724).
 *
 * Verifies:
 *  - Both through-tunnel archetypes (`grand-cathedral` + `tight-tunnel`) place cleanly alongside
 *    existing single-mouth caverns on qualifying worlds with drivable grade, rock overburden,
 *    and open valley aprons on both sides.
 *  - Unobstructed Rapier drive-through bore from Valley A -> Cathedral -> Valley B, plus solid
 *    exterior mountain-roof trimesh collider above the ridge (vehicles driving over the mountain
 *    stay on the roof, never snapping to the tunnel floor below).
 *  - Dual-portal lighting (`vFill` / `vMouth`) and dual-portal shelter (`nearCavern`).
 *  - A few mineral finds (clusters, geodes, quartz slabs) anchored strictly to interior rock walls/vaults
 *    (<= 8 WebGPU vertex buffers, WGSL f16 + WGSL f32 + GLSL ES 3.00 clean compile).
 *  - Lazy streaming (#151), toroidal seam-wrap `matrixWorld` updates for ground/rock/crystals,
 *    LOD culling of crystals outside the cavern, mobile `receiveShadow` gating, and clean teardown.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { caveDripstoneDensity } from '../../src/world/terrain/caves/formations'
import { params } from '../../shared/params'
import { terrainCaves, terrainCavityAO, terrainClipmap } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { centreline, chamberCentreS, floorAt, rockField, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume, cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import {
  CaveFindsObject, FIND_SPACING, FINDS_PER_CAVE, buildFindGeometry, createCaveFindMaterial, planCaveFinds,
} from '../../src/world/terrain/caves/caveFinds'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { uniform } from 'three/tsl'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { SEA_LEVEL } from '../../src/world/terrain/generate'

beforeAll(initPhysics)

afterEach(() => {
  params.set(caveDripstoneDensity.def.id, caveDripstoneDensity.def.default)
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  shaderF16Enabled.value = false
  params.set(qualityLevel.def.id, qualityLevel.def.default)
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

// Volcanic 6: a world with all three, a single-mouth cavern and both tunnel archetypes. (Volcanic 3
// lost its grand cathedral to #720: no site there gives a drivable approach to both mouths. Desert 1's planet base stands
// where its long tunnel ran, #1119, and left it a shorter one: Desert 4 has all three at full size.)
function buildWorld(planet: string, seed: number, caves = 1, fresh = false) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, caves)
  if (fresh) {
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    return { data, ground: new HeightSampler(data) }
  }
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  return { data, ground: new HeightSampler(data) }
}

describe('Valley-to-valley mountain tunnels & cathedral crystal caverns (#662)', () => {
  it('places both grand cathedral and tight exploratory through-tunnels alongside single-mouth caverns across qualifying worlds', () => {
    for (const [planet, seed] of [['volcanic', 6], ['desert', 4], ['obsidian', 3]] as const) {
      const { data, ground } = buildWorld(planet, seed, 1)
      const caverns = data.caverns ?? []
      const classic = caverns.find(c => !c.through)
      const grand = caverns.find(c => c.archetype === 'grand-cathedral')
      const tight = caverns.find(c => c.archetype === 'tight-tunnel')
      expect(classic, `${planet} ${seed} keeps single-mouth cavern`).toBeDefined()
      expect(grand, `${planet} ${seed} places grand cathedral through-tunnel`).toBeDefined()
      expect(tight, `${planet} ${seed} places tight exploratory through-bore`).toBeDefined()

      // Two mouths in order along the bore, and a grade every vehicle can climb.
      for (const tun of [grand!, tight!]) {
        expect(tun.through).toBe(true)
        expect(tun.portal).toBeGreaterThan(0)
        expect(tun.exitPortal!).toBeGreaterThan(tun.portal)
        expect(tun.exitPortal!).toBeLessThan(tun.length)
        expect(Math.abs(tun.exitY! - tun.y) / tun.length).toBeLessThanOrEqual(0.12)
      }

      // Carved floor inside both through-tunnels matches floorAt across the full mountain span.
      const w = { x: 0, z: 0 }
      for (const tun of [grand!, tight!]) {
        for (let s = tun.portal + 2; s <= tun.exitPortal! - 2; s += 8) {
          toWorld(tun, s, centreline(tun, s), w)
          expect(Math.abs(ground.heightAt(w.x, w.z) - floorAt(tun, s)), `${planet} ${tun.archetype} floor s=${s}`).toBeLessThan(0.05)
        }
      }
    }

    // Deterministic across rebuilds on the same seed.
    const a = buildWorld('volcanic', 6, 1).data
    const b = buildWorld('volcanic', 6, 1, true).data
    expect(terrainChecksum(a)).toBe(terrainChecksum(b))
    expect(a.caverns!.length).toBe(b.caverns!.length)
  })

  it('builds unobstructed drive-through Rapier bores, solid over-mountain roof colliders, and dual-portal shelter/lighting', () => {
    const { data, ground } = buildWorld('volcanic', 6, 1)
    const grand = data.caverns!.find(c => c.archetype === 'grand-cathedral')!
    const tight = data.caverns!.find(c => c.archetype === 'tight-tunnel')!
    expect(grand).toBeDefined()
    expect(tight).toBeDefined()

    for (const tun of [grand, tight]) {
      const vol = buildCavernVolume(data, tun, 1)
      const far = buildCavernVolume(data, tun, 2)
      expect(vol.rock.positions.every(Number.isFinite)).toBe(true)
      expect(vol.ground.positions.every(Number.isFinite)).toBe(true)
      expect(far.rock.indices.length).toBeLessThan(vol.rock.indices.length)

      // Dual-mouth lighting: zero fill outside BOTH portals and on exterior hill skin, > 0.9 inside.
      const P = vol.rock.positions
      const loc = { s: 0, t: 0 }
      let insideLit = 0
      for (let i = 0; i < vol.rock.fill.length; i++) {
        const f = vol.rock.fill[i]
        expect(f >= 0 && f <= 1).toBe(true)
        if (vol.rock.skin[i] >= 1) expect(f).toBe(0)
        toLocal(tun, P[i * 3] + tun.centreX, P[i * 3 + 2] + tun.centreZ, loc)
        if (loc.s < tun.portal - 3 || loc.s > tun.exitPortal! + 3) expect(f).toBe(0)
        if (loc.s > tun.portal + 12 && loc.s < tun.exitPortal! - 12 && f > 0.9) insideLit++
      }
      expect(insideLit, `${tun.archetype} dual-mouth interior fill`).toBeGreaterThan(0)

      // Rapier collision check: unobstructed bore from Valley A -> Cathedral -> Valley B AND solid roof over the ridge.
      const physics = createWorld(9.81)
      try {
        const desc = RAPIER.ColliderDesc.trimesh(vol.collider.vertices, vol.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setTranslation(tun.centreX, 0, tun.centreZ)
        physics.createCollider(desc)
        physics.step()
        const filter = groups(GROUP_ALL, GROUP_TERRAIN)
        const w0 = { x: 0, z: 0 }, w1 = { x: 0, z: 0 }

        // Continuous forward raycast along the entire valley-to-valley centreline at axle + roof clearance.
        for (let s = -tun.apron; s < tun.length + (tun.exitApron ?? tun.apron) - 4; s += 6) {
          toWorld(tun, s, centreline(tun, s), w0)
          toWorld(tun, s + 6, centreline(tun, s + 6), w1)
          const y0 = ground.heightAt(w0.x, w0.z) + 1.8
          const y1 = ground.heightAt(w1.x, w1.z) + 1.8
          const dx = w1.x - w0.x, dy = y1 - y0, dz = w1.z - w0.z
          const dist = Math.hypot(dx, dy, dz)
          const ray = new RAPIER.Ray({ x: w0.x, y: y0, z: w0.z }, { x: dx / dist, y: dy / dist, z: dz / dist })
          const hit = physics.castRay(ray, dist, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
          expect(hit, `${tun.archetype} centreline s=${s} must stay open`).toBeNull()
        }

        // Downward ray from above the mountain peak hits the solid exterior mountain roof (never dropping to tunnel floor).
        const midS = tun.archetype === 'grand-cathedral' ? chamberCentreS(tun) : tun.length * 0.5
        toWorld(tun, midS, centreline(tun, midS), w0)
        const expectedRoof = cavernRoofAt(data, tun, w0.x, w0.z)
        const tunnelFloor = ground.heightAt(w0.x, w0.z)
        expect(expectedRoof - tunnelFloor, `${tun.archetype} rock overburden above floor`).toBeGreaterThan(tun.tunnelHeight + 6)

        const downRay = new RAPIER.Ray({ x: w0.x, y: expectedRoof + 40, z: w0.z }, { x: 0, y: -1, z: 0 })
        const roofHit = physics.castRay(downRay, 120, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
        expect(roofHit, `${tun.archetype} solid mountain roof collider`).not.toBeNull()
        const hitY = expectedRoof + 40 - roofHit!.timeOfImpact
        expect(Math.abs(hitY - expectedRoof), `${tun.archetype} roof height matches groundBefore`).toBeLessThan(1.2)

        // Upward ray from inside the tunnel/cathedral strikes solid overhead rock ceiling.
        const upRay = new RAPIER.Ray({ x: w0.x, y: tunnelFloor + 1.5, z: w0.z }, { x: 0, y: 1, z: 0 })
        const ceilHit = physics.castRay(upRay, 60, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
        expect(ceilHit, `${tun.archetype} interior ceiling overhead`).not.toBeNull()
        expect(ceilHit!.timeOfImpact).toBeGreaterThan(3.0)

        // Dual-portal shelter: inside mid-tunnel is sheltered; above mountain roof and outside BOTH mouths are in daylight.
        expect(nearCavern(data, w0.x, w0.z, 0, tunnelFloor + 1.2)).toBe(true)
        expect(nearCavern(data, w0.x, w0.z, 0, expectedRoof + 1.5)).toBe(false)
        toWorld(tun, tun.portal - 3, 0, w0)
        expect(nearCavern(data, w0.x, w0.z, 0, ground.heightAt(w0.x, w0.z) + 1.2)).toBe(false)
        toWorld(tun, tun.exitPortal! + 3, 0, w0)
        expect(nearCavern(data, w0.x, w0.z, 0, ground.heightAt(w0.x, w0.z) + 1.2)).toBe(false)
      } finally {
        physics.free()
      }
    }
  })

  it('stands a few mineral finds inside the cavern, clear of the road through it, and compiles cleanly across WGSL f16/f32 and GLSL ES 3.00 (#724)', () => {
    const { data } = buildWorld('volcanic', 6, 1)
    const grand = data.caverns!.find(c => c.archetype === 'grand-cathedral')!
    const vol = buildCavernVolume(data, grand, 1)
    const finds = planCaveFinds(data, grand, vol)
    // The owner, 15 December 2026: vastly fewer. A grand cathedral never holds more than its stated few.
    expect(finds.length, 'grand cathedral finds').toBeGreaterThan(0)
    expect(finds.length, 'grand cathedral finds').toBeLessThanOrEqual(FINDS_PER_CAVE.grandCathedral)

    // Every find stands inside the portals, above the driving floor, apart from the others.
    const loc = { s: 0, t: 0 }
    for (const f of finds) {
      toLocal(grand, f.x + grand.centreX, f.z + grand.centreZ, loc)
      expect(loc.s).toBeGreaterThan(grand.portal + 4)
      expect(loc.s).toBeLessThan(grand.exitPortal! - 4)
      expect(f.y).toBeGreaterThan(floorAt(grand, Math.max(0, Math.min(grand.length, loc.s))) + 0.5)
      for (const g of finds) if (g !== f) expect(Math.hypot(f.x - g.x, f.y - g.y, f.z - g.z)).toBeGreaterThanOrEqual(FIND_SPACING)
    }

    const lod0 = buildFindGeometry(finds, 0), lod1 = buildFindGeometry(finds, 1)
    for (const g of [lod0, lod1]) {
      expect(g.positions.every(Number.isFinite) && g.normals.every(Number.isFinite) && g.attrs.every(Number.isFinite)).toBe(true)
    }
    expect(lod1.triangles, 'LOD1 lighter than LOD0').toBeLessThan(lod0.triangles)

    const mat = createCaveFindMaterial()
    const obj = new CaveFindsObject(finds, mat, grand.centreX, grand.centreZ, true)
    try {
      const mesh = obj.levelMeshes[0]
      // Four geometry attributes, well inside the eight WebGPU vertex buffers.
      expect(Object.keys(mesh.geometry.attributes).length).toBeLessThanOrEqual(8)
      for (const f16 of [true, false]) {
        shaderF16Enabled.value = f16
        const stages = buildStages(mesh, THREE.WGSLNodeBuilder)
        expect(stages.vertex.length, `WGSL f16=${f16} vertex`).toBeGreaterThan(100)
        expect(stages.fragment.length, `WGSL f16=${f16} fragment`).toBeGreaterThan(100)
        expect(shaderScopeErrors(stages.vertex, stages.fragment, 'wgsl'), `WGSL f16=${f16} scope`).toEqual([])
      }
      shaderF16Enabled.value = false
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(glsl.vertex.length, 'GLSL vertex').toBeGreaterThan(100)
      expect(glsl.fragment.length, 'GLSL fragment').toBeGreaterThan(100)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), 'GLSL scope').toEqual([])
    } finally {
      obj.dispose()
      mat.dispose()
    }
  })

  it('streams dripstone lazily, updates frozen matrixWorld across toroidal seams, and gates mobile shadows (#151)', () => {
    params.set(caveDripstoneDensity.def.id, 1)
    const { data, ground } = buildWorld('desert', 1, 1)
    const grand = data.caverns!.find(c => c.archetype === 'grand-cathedral')!
    const singleSlice = { ...data, caverns: [grand] }
    const sliceSampler = new HeightSampler(singleSlice)

    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    const farX = grand.centreX + 900
    const farZ = grand.centreZ + 900
    cam.position.set(farX, 40, farZ)

    try {
      const caverns = new Caverns(scene, physics, sliceSampler, cam, look, rock, true)
      expect(caverns.stats.count).toBe(1)
      expect(caverns.stats.near).toBe(0)
      expect(caverns.wonderMeshes()).toHaveLength(0)
      expect(physics.colliders.len()).toBe(0)

      // Approach grand cathedral tunnel: near meshes + dripstone + collider materialize lazily.
      caverns.syncColliders(grand.centreX, grand.centreZ)
      cam.position.set(grand.centreX, grand.y + 8, grand.centreZ)
      caverns.update()
      expect(caverns.stats.near).toBeGreaterThan(0)
      expect(caverns.solidCaves).toBe(1)
      const formations = caverns.wonderMeshes()
      expect(formations).toHaveLength(1)
      const dripstone = formations[0]
      expect(dripstone.visible).toBe(true)
      expect(dripstone.matrixWorld.elements[12]).toBeCloseTo(grand.centreX, 3)
      expect(dripstone.matrixWorld.elements[14]).toBeCloseTo(grand.centreZ, 3)

      // Wrap camera across toroidal tile seam (+size in X, -size in Z): frozen world matrices must update!
      const wrappedX = grand.centreX + data.size
      const wrappedZ = grand.centreZ - data.size
      cam.position.set(wrappedX, grand.y + 8, wrappedZ)
      caverns.update()
      expect(dripstone.matrixWorld.elements[12]).toBeCloseTo(wrappedX, 3)
      expect(dripstone.matrixWorld.elements[14]).toBeCloseTo(wrappedZ, 3)

      // Move outside LOD distance: formations are strictly hidden (LOD-culled outside the cavern).
      cam.position.set(farX, 40, farZ)
      caverns.update()
      expect(dripstone.visible).toBe(false)

      // Mobile profile (gfx.profile = 1) disables receiveShadow on ground, rock, and dripstone meshes (#151).
      params.set(qualityProfile.def.id, 1)
      caverns.rebuild()
      caverns.syncColliders(grand.centreX, grand.centreZ)
      cam.position.set(grand.centreX, grand.y + 8, grand.centreZ)
      caverns.update()
      for (const m of caverns.precompileMeshes()) expect(m.receiveShadow).toBe(false)
      for (const o of caverns.wonderMeshes()) for (const m of o.levelMeshes) expect(m.receiveShadow).toBe(false)

      caverns.dispose()
      expect(physics.colliders.len()).toBe(0)
      expect(scene.children).toHaveLength(0)
    } finally {
      rock.dispose()
      look.dispose()
      physics.free()
    }
  })

  it('expands valley-to-valley crystal tunnels to Alpine, Archipelago, Ice, and Mire with dry portals, water safety, and Alpine 373048 outlet preservation (#662)', () => {
    const w = { x: 0, z: 0 }
    for (const [planet, seed] of [['alpine', 7], ['archipelago', 7], ['ice', 7], ['swamp', 7]] as const) {
      const { data, ground } = buildWorld(planet, seed, 1)
      const caverns = data.caverns ?? []
      const crossings = caverns.filter(c => c.through && !c.yetiSanctuary)
      expect(crossings.some(c => c.archetype === 'grand-cathedral'), planet).toBe(true)
      for (const tun of crossings) {
        // Strict dry-portal and dry-floor invariant: both mouths, both aprons, and entire floor >= SEA_LEVEL + 3.0 m.
        expect(tun.y, `${planet} entry floor >= sea + 3 m`).toBeGreaterThanOrEqual(SEA_LEVEL + 3.0)
        expect(tun.exitY!, `${planet} exit floor >= sea + 3 m`).toBeGreaterThanOrEqual(SEA_LEVEL + 3.0)
        for (const s of [-12, 0, tun.portal, tun.length * 0.5, tun.exitPortal!, tun.length, tun.length + 12]) {
          toWorld(tun, s, centreline(tun, Math.max(0, Math.min(tun.length, s))), w)
          expect(ground.heightAt(w.x, w.z), `${planet} ${tun.archetype} dry ground s=${s}`).toBeGreaterThanOrEqual(SEA_LEVEL + 3.0)
          // Clear of rivers, cascade shelves, spring pools, and terminal pools across the tunnel span.
          for (const r of data.lava.rivers) {
            const minClear = r.cascade ? r.width * 0.5 + 32 : r.width * 0.5 + 20
            expect(distanceToPolyline(r.points, false, w.x, w.z), `${planet} river clearance`).toBeGreaterThan(minClear)
          }
          for (const p of data.lava.pools) {
            expect(Math.hypot(w.x - p.x, w.z - p.z), `${planet} pool clearance`).toBeGreaterThan(p.radius + 20)
          }
        }
        // Distinct biome-matched interior crystals anchored strictly inside interior rock.
        const vol = buildCavernVolume(data, tun, 1)
        const finds = planCaveFinds(data, tun, vol)
        expect(finds.length).toBeLessThanOrEqual(FINDS_PER_CAVE.maxChamber)
        expect(finds.every(f => Number.isFinite(f.colour.r + f.colour.g + f.colour.b))).toBe(true)
      }

    }

    // Alpine 373048 preserves #572 carved cliff spring outlet untouched alongside excavated sea caves.
    const a373 = buildWorld('alpine', 373048, 1).data
    expect((a373.caverns ?? []).length).toBeGreaterThanOrEqual(1)
    expect(a373.caverns![0].outletPilot).toBe(true)
    expect((a373.caverns ?? []).filter(c => c.outletPilot)).toHaveLength(1)

    // Verify unobstructed Rapier drive-through bore + solid exterior mountain roof + zero hanging
    // portal ground triangles on Archipelago 7, Alpine 7, and steep-cliff Ice 7.
    for (const planet of ['archipelago', 'alpine', 'ice'] as const) {
      const { data, ground } = buildWorld(planet, 7, 1)
      const grand = data.caverns!.find(c => c.archetype === 'grand-cathedral' && !c.yetiSanctuary)!
      const vol = buildCavernVolume(data, grand, 1)
      // The mouths as the game draws them, on a world of its own with its caves opened: the shared one stays as it was made.
      const opened = buildWorld(planet, 7, 1, true).data
      applyRealHoleOpenings(opened)
      const drawn = opened.caverns!.find(c => c.archetype === 'grand-cathedral' && !c.yetiSanctuary)!
      expect(drawn.realHole, `${planet} grand cathedral is a real hole`).toBe(true)
      const hillside = buildCavernVolume(opened, drawn, 1).ground
      // No corner of the hillside hangs in the air of either opening. Measured on eleven tunnels it reaches 0.2 m past the
      // lip at most, and a hill left uncut stands 1.5 m or more inside.
      const gP = hillside.positions, loc = { s: 0, t: 0 }, rock = { value: 0, skin: 0 }
      for (const i of new Set(hillside.indices)) {
        const y = gP[i * 3 + 1]
        toLocal(drawn, gP[i * 3] + drawn.centreX, gP[i * 3 + 2] + drawn.centreZ, loc)
        const { s, t } = loc, along = Math.max(0, Math.min(drawn.length, s))
        const nearMouth = (s > -4 && s < drawn.portal + 8) || (s > drawn.exitPortal! - 8 && s < drawn.length + 4)
        if (!nearMouth || Math.abs(t - centreline(drawn, along)) > drawn.tunnelHalf || y < floorAt(drawn, along) + 0.5) continue
        // Under 30 m of hill only the tunnel's own air is left in the field: below 0 inside it.
        const depth = -rockField(drawn, s, t, y, y + 30, rock).value
        expect(depth, `${planet} hillside must not hang into the mouth at s=${s.toFixed(1)} t=${t.toFixed(1)}`).toBeLessThan(0.5)
      }
      const physics = createWorld(9.81)
      try {
        physics.createCollider(
          RAPIER.ColliderDesc.trimesh(vol.collider.vertices, vol.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
            .setTranslation(grand.centreX, 0, grand.centreZ),
        )
        physics.step()
        const filter = groups(GROUP_ALL, GROUP_TERRAIN)
        const w0 = { x: 0, z: 0 }, w1 = { x: 0, z: 0 }
        for (let s = -grand.apron; s < grand.length + (grand.exitApron ?? grand.apron) - 2; s += 2) {
          toWorld(grand, s, centreline(grand, Math.max(0, Math.min(grand.length, s))), w0)
          toWorld(grand, s + 2, centreline(grand, Math.max(0, Math.min(grand.length, s + 2))), w1)
          const y0 = ground.heightAt(w0.x, w0.z) + 1.8
          const y1 = ground.heightAt(w1.x, w1.z) + 1.8
          const dx = w1.x - w0.x, dy = y1 - y0, dz = w1.z - w0.z
          const dist = Math.hypot(dx, dy, dz)
          const hit = physics.castRay(new RAPIER.Ray({ x: w0.x, y: y0, z: w0.z }, { x: dx / dist, y: dy / dist, z: dz / dist }), dist, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
          expect(hit, `${planet} grand-cathedral centreline s=${s} must stay open`).toBeNull()
        }
        const checkRoof = (s: number) => {
          toWorld(grand, s, centreline(grand, s), w0)
          const roofY = cavernRoofAt(data, grand, w0.x, w0.z)
          const hitRoof = physics.castRay(new RAPIER.Ray({ x: w0.x, y: roofY + 40, z: w0.z }, { x: 0, y: -1, z: 0 }), 120, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter)
          const label = `${planet} solid exterior mountain roof at s=${s}`
          expect(hitRoof, label).not.toBeNull()
          expect(Math.abs(40 - hitRoof!.timeOfImpact), label).toBeLessThan(1.2)
        }
        checkRoof(chamberCentreS(grand))
        // A chimney lip can cut into the ridge several metres off the chamber midpoint.
        for (let s = grand.portal + 12; s < grand.exitPortal! - 12; s += 2) checkRoof(s)
      } finally {
        physics.free()
      }
    }
  })

  it('keeps cave-rock WGSL strictly <= 16 inter-stage outputs (max @location <= 15) across Alpine, Archipelago, Ice, and Mire with Wave 39C deferral intact', async () => {
    const geo = new THREE.PlaneGeometry(16, 16, 2, 2)
    const count = geo.getAttribute('position').count
    geo.setAttribute('cavernData', new THREE.BufferAttribute(new Float32Array(count * 4).fill(0), 4))
    geo.setAttribute('caveFill', new THREE.BufferAttribute(new Float32Array(count), 1))
    geo.setAttribute('caveMouth', new THREE.BufferAttribute(new Float32Array(count), 1))

    const buildFull = (mesh: THREE.Mesh, f16: boolean) => {
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      Object.assign(renderer.backend, { renderer })
      renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
      ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
      renderer.shadowMap.enabled = true
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const sky = new THREE.HemisphereLight()
      const sun = new THREE.DirectionalLight()
      sun.castShadow = true
      const fogCol = uniform(new THREE.Color(0x88aacc))
      const sunDir = new THREE.Vector3(0.4, 0.5, 0.7).normalize()
      const sunCol = new THREE.Color(1, 0.96, 0.9)
      scene.fogNode = weatherFog(heightFog(fogCol, uniform(0.0002), {
        direction: () => sunDir, color: () => sunCol, sky: () => sky.color, fxColor: fogCol,
      }))
      scene.add(mesh, sky, sun)
      try {
        const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
          scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
        }
        b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky, sun]); b.fogNode = scene.fogNode
        b.build()
        return { vertex: b.vertexShader, fragment: b.fragmentShader }
      } finally {
        scene.remove(mesh)
      }
    }

    const varyingLocs = (wgsl: string) => {
      const m = wgsl.match(/struct\s+VaryingsStruct\s*\{([\s\S]*?)\}/)
      return m ? Array.from(m[1].matchAll(/@location\(\s*(\d+)\s*\)/g), x => Number(x[1])) : []
    }

    try {
      for (const prof of [2, 1] as const) {
        params.set(qualityProfile.def.id, prof)
        for (const [label, lookIdx, snowH, expectedKey] of [
          ['alpine', 2, 110, '-snow-alpine'],
          ['archipelago', 3, 1e6, ''],
          ['archipelago with snow', 3, 20, '-snow'],
          // Glacial's regolith uses the bare-ground variant; ice has its own surface treatment (#756).
          ['ice', 4, 20, ''],
          ['mire', 8, 1e6, ''],
        ] as const) {
          const look = createTerrainMaterial()
          look.setLook(lookIdx, false, false, snowH)
          const cave = createCaveRock(look)
          const mesh = new THREE.Mesh(geo, cave.material)
          mesh.receiveShadow = prof === 2
          try {
            expect(look.groundBiomeKey, `${label} groundBiomeKey`).toBe(expectedKey)
            expect(cave.material.customProgramCacheKey()).toBe(`cave-rock${expectedKey}`)
            const wgsl = buildFull(mesh, prof === 1)
            expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${label} prof=${prof} wgsl`).toEqual([])
            const locs = varyingLocs(wgsl.vertex)
            expect(locs.length, `${label} prof=${prof} @location count <= 16`).toBeLessThanOrEqual(16)
            expect(Math.max(...locs), `${label} prof=${prof} max @location <= 15`).toBeLessThanOrEqual(15)
            const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
            expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} prof=${prof} glsl`).toEqual([])
          } finally {
            cave.dispose()
            look.dispose()
          }
        }
      }

      // Wave 39C deferral check on Archipelago 7 (3 caverns: builds 1 synchronously, defers 2).
      const { data } = buildWorld('archipelago', 7, 1)
      const sampler = new HeightSampler(data)
      const scene = new THREE.Scene()
      const world = createWorld(9.81)
      const cam = new THREE.PerspectiveCamera()
      const look = createTerrainMaterial()
      const rock = createCaveRock(look)
      const caverns = new Caverns(scene, world, sampler, cam, look, rock, true, true)
      try {
        expect(caverns.stats.count).toBe(1)
        const yields: string[] = []
        await caverns.warmCpuDuringBatch(async (label) => { yields.push(label) })
        expect(caverns.stats.count).toBe(data.caverns!.length)
        expect(yields.length).toBeGreaterThan(0)
      } finally {
        caverns.dispose()
        rock.dispose()
        look.dispose()
        world.free()
      }
    } finally {
      geo.dispose()
    }
  }, 60_000)

  it('draws cavern ground with the cave rock\'s own material when the clipmap is on: one build fewer, on desktop and phone', () => {
    const savedClipmap = terrainClipmap.value, savedShade = terrainCavityAO.value
    try {
      params.set(terrainClipmap.def.id, 1)
      params.set(terrainCavityAO.def.id, 1)
      const { data } = buildWorld('archipelago', 7, 1)
      const sampler = new HeightSampler(data)
      for (const prof of [2, 1] as const) {
        params.set(qualityProfile.def.id, prof)
        const scene = new THREE.Scene(), world = createWorld(9.81), cam = new THREE.PerspectiveCamera()
        const look = createTerrainMaterial(), rock = createCaveRock(look)
        const caverns = new Caverns(scene, world, sampler, cam, look, rock, true, false)
        try {
          const groundMeshes = [...caverns.precompileMeshes()].filter(m => m.name.startsWith('cavern-ground'))
          expect(groundMeshes.length).toBe(data.caverns!.length)
          let darkest = 1
          for (const m of groundMeshes) {
            expect(m.material, `prof=${prof}`).toBe(rock.material)
            const light = m.geometry.getAttribute('cavernData') as THREE.BufferAttribute
            for (let i = 0; i < light.count; i++) {
              const l = light.getY(i)
              if (!(l >= 0 && l <= 1 + 1e-4)) throw Error(`cavern ground light ${l}, prof=${prof}`)
              darkest = Math.min(darkest, l)
            }
          }
          // The shade baked into the hollows reaches this ground too; without it the floor is evenly lit.
          expect(darkest, `prof=${prof} baked shade`).toBeLessThan(1)
        } finally {
          caverns.dispose()
          rock.dispose()
          look.dispose()
          world.free()
        }
      }
    } finally {
      params.set(terrainClipmap.def.id, savedClipmap)
      params.set(terrainCavityAO.def.id, savedShade)
    }
  }, 60_000)
})
