import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { lodWarmers } from '../../src/world/lod/lodWarm'
import { lodFadeSeconds } from '../../src/world/lod/lodTransitions'
import { applyPlanet } from '../../src/world/planets'
import { ArchipelagoFerns, buildFernGeometry, FERN_LOD, fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, terrainArchipelagoCascades } from '../../src/world/terrain/settings'
import {
  blendCascadeShelves,
  computeContainedHalfWidths,
  confluenceLine,
  createFallMaterial,
  drapedRivers,
  receivingWater,
  riverCrossing,
  riverPieces,
} from '../../src/world/water/falls'
import { qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { WEBGPU_MAX_VERTEX_BUFFERS, buildStages, countVertexBuffers, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
  params.set(shaderF16Enabled.def.id, shaderF16Enabled.def.default)
  applyPlanet('volcanic', 1)
  params.set(terrainArchipelagoCascades.def.id, terrainArchipelagoCascades.def.default)
})

describe('Archipelago stepped cascades and giant fern groves (#571)', () => {
  it('enables terrain.archipelagoCascades uniformly by default', () => {
    expect(terrainArchipelagoCascades.def.default).toBe(1)
    expect(currentTerrainSettings().archipelagoCascades).toBe(1)
  })

  it('feeds stepped shelf pools across Archipelago seeds without ending the river or pinching width', () => {
    for (const seed of [1, 12, 8526]) {
      applyPlanet('archipelago', seed)
      const data = generateTerrain(seed, currentTerrainSettings())
      const ground = new HeightSampler(data)
      const shelves = data.lava.pools.filter(p => p.cascadeShelf)
      expect(shelves.length, `seed ${seed} shelf count`).toBeGreaterThanOrEqual(2)
      const i = data.lava.rivers.findIndex(r => r.cascade)
      expect(i, `seed ${seed} cascade river`).toBeGreaterThanOrEqual(0)
      const river = data.lava.rivers[i]
      const lines = drapedRivers(data.lava, ground, 0, true)
      const stillAt = receivingWater(data.lava, 0)
      const blendAt = receivingWater(data.lava, 0, true)
      const last = lines[i].at(-1)!
      expect(last.y, `seed ${seed} continues past last shelf`).toBeLessThan(shelves.at(-1)!.surface)
      expect(last.y, `seed ${seed} meets receiving water`).toBeCloseTo(stillAt(last.x, last.z), 0)

      // Broad waterfall sheets and contained half-widths stay genuinely broad under waterwaysV2.
      const pieces = riverPieces(ground, river.points, river.width, stillAt, 9.81, 4, lines[i], true, true)
      expect(pieces.drops.length, `seed ${seed} cascade drops`).toBeGreaterThan(0)
      const halfWidths = computeContainedHalfWidths(ground, pieces.points, river.width * 0.5, blendAt, true)
      const meanHalf = halfWidths.reduce((s, h) => s + (h.left + h.right) * 0.5, 0) / halfWidths.length
      expect(meanHalf, `seed ${seed} broad contained width`).toBeGreaterThan(river.width * 0.38)

      // Confluence blending fades the ribbon smoothly inside shelf discs without shortening it.
      const blended = blendCascadeShelves(confluenceLine(pieces.points, blendAt), data.lava)
      expect(blended.length).toBeGreaterThanOrEqual(pieces.points.length)
      const insideShelf = blended.filter(pt =>
        shelves.some(s => Math.abs(pt.y - s.surface) <= 0.35 && Math.hypot(pt.x - s.x, pt.z - s.z) < s.radius * 0.45),
      )
      expect(insideShelf.length, `seed ${seed} points crossing shelf pools`).toBeGreaterThan(0)
      for (const pt of insideShelf) {
        expect(pt.fade).toBe(0)
        expect(pt.blend).toBe(1)
      }

      for (const shelf of shelves) {
        const bed = ground.heightAt(shelf.x, shelf.z)
        expect(lavaSurfaceAt(data.lava, shelf.x, shelf.z, 0, lines, bed)).toBeGreaterThan(bed)
        expect(shelf.radius * 2).toBeGreaterThan(river.width)
        // #521 basin rim containment: every non-channel rim point stays above shelf water surface.
        const crossing = riverCrossing(data.lava)
        sealSeam(data)
        const sealed = new HeightSampler(data)
        for (let k = 0; k < 120; k++) {
          const a = (k / 120) * Math.PI * 2
          const px = shelf.x + Math.cos(a) * shelf.radius
          const pz = shelf.z + Math.sin(a) * shelf.radius
          if (crossing(px, pz)) continue
          expect(sealed.heightAt(px, pz), `seed ${seed} shelf rim at (${px.toFixed(1)}, ${pz.toFixed(1)})`).toBeGreaterThanOrEqual(shelf.surface - 0.05)
        }
        // A raised shelf rim should never plug its own downstream outlet.
        for (let j = 1; j < river.points.length; j++) {
          const a = river.points[j - 1], b = river.points[j]
          if (b.y >= shelf.surface || Math.hypot(b.x - shelf.x, b.z - shelf.z) >= shelf.radius) continue
          const x = (a.x + b.x) * 0.5, z = (a.z + b.z) * 0.5
          expect(lavaSurfaceAt(data.lava, x, z, 0, lines, ground.heightAt(x, z)), `seed ${seed} shelf outlet`).toBeGreaterThan(ground.heightAt(x, z))
        }
      }

      const sites = fernSites(ground).flat()
      expect(sites.length, `seed ${seed} fern count`).toBeGreaterThan(0)
      for (const p of sites) {
        expect(p.y).toBeGreaterThan(lavaSurfaceAt(data.lava, p.x, p.z, 0))
        expect(distanceToPolyline(river.points, false, p.x, p.z)).toBeGreaterThanOrEqual(river.width * 0.5 + 2.1)
      }
      for (const s of pieces.sheets) s.dispose()
    }
  })

  it('keeps each fern level cheaper with finite vertices and <= 8 vertex buffers', () => {
    const near = buildFernGeometry('near'), middle = buildFernGeometry('middle'), far = buildFernGeometry('far')
    expect(middle.index!.count).toBeLessThan(near.index!.count)
    expect(far.index!.count).toBeLessThan(middle.index!.count)
    for (const geo of [near, middle, far]) {
      expect(Object.keys(geo.attributes).length + 2).toBeLessThanOrEqual(8)
      expect(Array.from(geo.getAttribute('position').array).every(Number.isFinite)).toBe(true)
      expect(Array.from(geo.getAttribute('normal').array).every(Number.isFinite)).toBe(true)
      expect(Array.from(geo.getAttribute('color').array).every(Number.isFinite)).toBe(true)
      geo.dispose()
    }
  })

  it('wraps fern stands toroidally toward the camera, updates matrixWorld, and applies mobile fog/shadow hygiene', () => {
    applyPlanet('archipelago', 8526)
    const data = generateTerrain(8526, currentTerrainSettings())
    const ground = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()

    // Desktop profile: full atmosphere fog, near shadow casting, receiveShadow enabled.
    params.set(qualityProfile.def.id, 2)
    lodWarmers.set(scene, { worldInView: true, warmHiddenMeshes(_meshes, ready) {
      ready()
      return () => {}
    } })
    const desktopFerns = new ArchipelagoFerns(scene, ground, camera)
    const desktopMeshes = [...desktopFerns.precompileMeshes()]
    expect(desktopMeshes.length).toBeGreaterThanOrEqual(4)
    const firstStand = desktopMeshes[0]
    expect(countVertexBuffers(firstStand).count).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
    const origX = firstStand.position.x
    const origZ = firstStand.position.z
    expect(firstStand.material).toBeInstanceOf(THREE.MeshStandardNodeMaterial)
    expect((firstStand.material as THREE.Material).userData.leanFog).toBeUndefined()
    // The stands never cast; the ferns' own casters do (plantShadows.ts).
    expect(desktopMeshes.some(m => m.castShadow)).toBe(true)
    expect(firstStand.castShadow).toBe(false)
    expect(firstStand.receiveShadow).toBe(true)

    const sites = fernSites(ground)[0], bank = sites[0]
    // Move camera one full tile away: toroidal wrap must move the stand to origX + size (NOT to cam.x!).
    camera.position.set(origX + data.size, bank.y + 1, origZ - data.size)
    desktopFerns.update()
    desktopFerns.update(lodFadeSeconds.value)
    desktopFerns.update(lodFadeSeconds.value)
    expect(firstStand.position.x).toBeCloseTo(origX + data.size, 3)
    expect(firstStand.position.z).toBeCloseTo(origZ - data.size, 3)
    expect(firstStand.matrixWorld.elements[12]).toBeCloseTo(origX + data.size, 3)
    expect(firstStand.matrixWorld.elements[14]).toBeCloseTo(origZ - data.size, 3)
    expect(firstStand.visible).toBe(true)

    // Moving from under a frond to across the valley must pass through the middle
    // shape, then settle on the distant one even if the camera stops moving.
    camera.position.set(origX, bank.y + 2 * FERN_LOD.reaches()[1], origZ)
    camera.fov = 90
    // The approach can still be finishing its middle to near fade when
    // the camera turns back. No crown may vanish while either fade completes.
    const solid = desktopMeshes.slice(0, 3) as THREE.InstancedMesh[]
    const fades = firstStand.parent!.children.filter(m => m.name.endsWith(' edge')).slice(0, 3) as THREE.InstancedMesh[]
    const levels = [...solid, ...fades]
    const pose = new THREE.Matrix4()
    let middle = false
    for (let frame = 0; frame <= solid.length * 2; frame++) {
      desktopFerns.update(frame ? lodFadeSeconds.value / 2 : 0)
      middle ||= solid[1].visible || fades[1].visible
      const coverage = new Map<string, number>()
      for (const mesh of levels) if (mesh.visible) {
        const fade = mesh.geometry.getAttribute('lodFade')
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, pose)
          const key = pose.elements[12] + ',' + pose.elements[14]
          // The mask stores progress for the arriving mesh and -1 - progress
          // for the leaving mesh, which keeps the complementary pixels.
          const value = fade?.getX(i) ?? 1
          const share = value < 0 ? 2 + value : value
          coverage.set(key, (coverage.get(key) ?? 0) + share)
        }
      }
      expect(coverage.size, 'fern count at frame ' + frame).toBe(sites.length)
      for (const site of sites) {
        const key = Math.fround(site.x - bank.x) + ',' + Math.fround(site.z - bank.z)
        expect(coverage.get(key), 'missing or doubled crown at frame ' + frame).toBeCloseTo(1, 6)
      }
    }
    expect(middle).toBe(true)
    expect(firstStand.visible).toBe(false)
    expect(desktopMeshes[1].visible).toBe(false)
    expect(desktopMeshes[2].visible).toBe(true)
    desktopFerns.dispose()

    // Mobile profile: leanFog='fx', shadows disabled on fern stands.
    params.set(qualityProfile.def.id, 1)
    const mobileFerns = new ArchipelagoFerns(scene, ground, camera)
    const mobileMeshes = [...mobileFerns.precompileMeshes()]
    expect(mobileMeshes.length).toBeGreaterThanOrEqual(4)
    expect((mobileMeshes[0].material as THREE.Material).userData.leanFog).toBe('fx')
    expect(mobileMeshes.some(m => m.castShadow)).toBe(false)
    expect(mobileMeshes[0].receiveShadow).toBe(false)
    // Both desktop and mobile precompile a cascade-fern-stand-near edge mesh with an owned masked material (#1972).
    const desktopEdge = desktopMeshes.find(m => m.name === 'cascade-fern-stand-near edge')
    const mobileEdge = mobileMeshes.find(m => m.name === 'cascade-fern-stand-near edge')
    expect(desktopEdge, 'desktop precompile includes edge mesh').toBeDefined()
    expect(mobileEdge, 'mobile precompile includes edge mesh').toBeDefined()
    expect((mobileEdge!.material as THREE.Material).userData.leanFog).toBe('fx')
    expect([...mobileFerns.precompileQualityMeshes()].some(m => m.name === 'cascade-fern-stand-near edge')).toBe(true)
    mobileFerns.dispose()
  })

  it('compiles fern and waterfall materials cleanly across WGSL f16, WGSL f32, and GLSL ES 3.00', () => {
    applyPlanet('archipelago', 8526)
    const data = generateTerrain(8526, currentTerrainSettings())
    const ground = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()

    const fallMat = createFallMaterial()
    const fallGeo = new THREE.PlaneGeometry(4, 8)
    const fallMesh = new THREE.Mesh(fallGeo, fallMat)

    for (const [profile, profileNum] of [['desktop', 2], ['mobile', 1]] as const) {
      params.set(qualityProfile.def.id, profileNum)
      const ferns = new ArchipelagoFerns(scene, ground, camera)
      const fernMesh = [...ferns.precompileMeshes()][0]
      expect(fernMesh).toBeDefined()

      for (const [label, mesh] of [[`ferns-${profile}`, fernMesh], [`fall-${profile}`, fallMesh]] as const) {
        for (const f16 of [true, false]) {
          params.set(shaderF16Enabled.def.id, f16)
          const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
          expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${label} wgsl f16=${f16}`).toEqual([])
        }
        params.set(shaderF16Enabled.def.id, false)
        const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} glsl`).toEqual([])
      }
      ferns.dispose()
    }
    fallGeo.dispose()
    fallMat.dispose()
  })
})
