/**
 * Procedural sci-fi Space Bases, Buckminster Fuller Geodesic Domes & Biosphere Greenhouse tests (#542).
 *
 * Verifies:
 *  - deterministic seeded generation and genuine multi-seed distinctness across all 4 archetypes;
 *  - multi-structure skybridges, futuristic guard railings, Buckminster geodesic domes (16-24 m
 *    hero domes + companions), and lush biosphere interiors (terraces, ferns, succulents, blossoms,
 *    swirling interior atmosphere mist, fluttering butterflies);
 *  - Omega Leviathan clearance & ramp/skybridge slope invariants across seeds;
 *  - live world placement (`world.spaceBases`): host == guest exact
 *    determinism, zero overlap with spawns/water/roads/monuments, smooth terrain plinth seating;
 *  - live `SpaceBaseSystem`: <= 4 draw calls per station, `precompileMeshes()` warm-up coverage,
 *    zero DynamicDrawUsage, `WATER_RENDER_ORDER` registration, Rapier drivable deck/dome collision;
 *  - full WGSL (including reserved keyword check!) & GLSL shader compilation for all 4 TSL shaders.
 */
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import {
  BASE_ARCHETYPE_IDS,
  LEVIATHAN_MIN_CEILING,
  LEVIATHAN_MIN_HALF_WIDTH,
  MAX_DRIVABLE_RAMP_SLOPE_DEG,
  SpaceBaseSystem,
  attachSpaceBaseCollider,
  auditStructureClearance,
  buildBiosphereButterflyGeometry,
  buildBiosphereMistGeometry,
  buildGlassBuffer,
  buildMergedSolidBuffer,
  buildSpaceBaseGeometry,
  buildSpaceBaseThreeGroup,
  createBiosphereButterflyMaterial,
  createBiosphereMistMaterial,
  createGeodesicGlassMaterial,
  createSpaceBaseSolidMaterial,
  exportSpaceBaseObj,
  generateBaseArchetype,
  selectSpaceBaseArchetype,
  type BaseArchetypeId,
} from '../../src/world/architecture'
import { BEACON_KEY, nightLevel } from '../../src/world/architecture/baseNight'
import { applyPlanet } from '../../src/world/planets'
import {
  SPAWN_BLEND_RADIUS,
  defaultPasses,
  generateTerrain,
  terrainChecksum,
} from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { uniform } from 'three/tsl'

beforeAll(initPhysics)

const SEEDS = [101, 207, 314, 420, 589, 777, 902, 1337]

const WGSL_RESERVED_KEYWORDS = new Set([
  'abstract', 'active', 'alignas', 'alignof', 'as', 'asm', 'asm_fragment', 'async', 'attribute',
  'auto', 'await', 'become', 'cast', 'catch', 'class', 'co_await', 'co_return', 'co_yield',
  'coherent', 'column_major', 'common', 'compile', 'compile_fragment', 'concept', 'const_cast',
  'consteval', 'constexpr', 'constinit', 'crate', 'debugger', 'decltype', 'delete', 'demote',
  'demote_to_helper', 'do', 'dynamic_cast', 'enum', 'explicit', 'export', 'extends', 'extern',
  'external', 'filter', 'final', 'finally', 'friend', 'from', 'fxgroup', 'get', 'goto', 'groupshared',
  'highp', 'impl', 'implements', 'import', 'inline', 'instanceof', 'interface', 'layout', 'lowp',
  'macro', 'macro_rules', 'match', 'mediump', 'meta', 'mod', 'module', 'move', 'mut', 'mutable',
  'namespace', 'new', 'nil', 'noexcept', 'noinline', 'nointerpolation', 'non_coherent', 'noncoherent',
  'noperspective', 'null', 'nullptr', 'of', 'operator', 'package', 'packoffset', 'partition', 'pass',
  'patch', 'pixelfragment', 'precise', 'precision', 'premerge', 'priv', 'protected', 'pub', 'public',
  'readonly', 'ref', 'regardless', 'register', 'reinterpret_cast', 'require', 'resource', 'restrict',
  'self', 'set', 'shared', 'sizeof', 'smooth', 'snorm', 'static', 'static_assert', 'static_cast',
  'std', 'subroutine', 'super', 'target', 'template', 'this', 'thread_local', 'throw', 'trait',
  'try', 'type', 'typedef', 'typeid', 'typename', 'typeof', 'union', 'unless', 'unorm', 'unsafe',
  'unsized', 'use', 'using', 'varying', 'virtual', 'volatile', 'wgsl', 'where', 'with', 'writeonly',
  'yield',
])

function wgslReservedKeywordErrors(src: string, stage: string): string[] {
  const errs: string[] = []
  const declRe = /\b(?:var(?:<[^>]*>)?|let|const|fn)\s+(\w+)/g
  for (const m of src.matchAll(declRe)) {
    if (WGSL_RESERVED_KEYWORDS.has(m[1])) errs.push(`${stage} declares WGSL reserved keyword '${m[1]}'`)
  }
  const paramRe = /\(\s*([^)]*)\)/g
  for (const m of src.matchAll(paramRe)) {
    for (const pm of m[1].matchAll(/\b(\w+)\s*:/g)) {
      if (WGSL_RESERVED_KEYWORDS.has(pm[1])) errs.push(`${stage} parameter uses WGSL reserved keyword '${pm[1]}'`)
    }
  }
  return errs
}

describe('procedural sci-fi space bases & biosphere domes (#542)', () => {
  it('generates deterministically for any archetype and seed', () => {
    for (const archetype of BASE_ARCHETYPE_IDS) {
      const a = generateBaseArchetype(archetype, 101)
      const b = generateBaseArchetype(archetype, 101)
      expect(a).toEqual(b)
      const geomA = buildSpaceBaseGeometry(a)
      const geomB = buildSpaceBaseGeometry(b)
      expect(geomA.triangleCount).toBe(geomB.triangleCount)
      expect(geomA.bounds).toEqual(geomB.bounds)
      expect(geomA.biosphereDomes).toEqual(geomB.biosphereDomes)
    }
  })

  it('produces genuinely distinct layouts across different seeds for every archetype', () => {
    for (const archetype of BASE_ARCHETYPE_IDS) {
      const p1 = generateBaseArchetype(archetype, 101)
      const p2 = generateBaseArchetype(archetype, 207)
      expect(JSON.stringify(p1.primitives)).not.toEqual(JSON.stringify(p2.primitives))
      const g1 = buildSpaceBaseGeometry(p1)
      const g2 = buildSpaceBaseGeometry(p2)
      const diffBounds =
        Math.abs(g1.bounds.max[0] - g2.bounds.max[0]) +
        Math.abs(g1.bounds.max[1] - g2.bounds.max[1]) +
        Math.abs(g1.bounds.max[2] - g2.bounds.max[2]) +
        Math.abs(g1.triangleCount - g2.triangleCount)
      expect(diffBounds).toBeGreaterThan(0.5)
    }
  })

  it.each(BASE_ARCHETYPE_IDS)('%s holds Omega Leviathan clearance, multi-structure railings & Buckminster biosphere invariants', (archetype: BaseArchetypeId) => {
    for (const seed of SEEDS) {
      const plan = generateBaseArchetype(archetype, seed)
      const issues = auditStructureClearance(plan)
      expect(issues, `${archetype} seed=${seed} clearance issues: ${issues.map(i => i.message).join('; ')}`).toEqual([])

      let skybridges = 0
      let railedPrimitives = 0
      let biosphereDomes = 0

      for (const prim of plan.primitives) {
        if (prim.kind === 'ramp' || prim.kind === 'overpass' || prim.kind === 'skybridge') {
          expect(prim.halfWidth).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          if (prim.guardRails) railedPrimitives++
          if (prim.kind === 'skybridge') skybridges++
        }
        if (prim.kind === 'deck' && prim.guardRails) railedPrimitives++
        if (prim.kind === 'room') {
          expect(prim.ceilingHeight).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
          expect(prim.portalHalfWidth).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          expect(prim.portalHeight).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
        }
        if (prim.kind === 'arch') {
          expect(prim.halfSpan).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          expect(prim.height).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
        }
        if (prim.kind === 'dome' && prim.biosphere) {
          biosphereDomes++
          expect(prim.subdivisions).toBeGreaterThanOrEqual(2)
          expect(prim.biosphere.ferns).toBeGreaterThanOrEqual(6)
          expect(prim.biosphere.succulents).toBeGreaterThanOrEqual(5)
          expect(prim.biosphere.butterflies).toBeGreaterThanOrEqual(10)
        }
      }

      expect(skybridges, `${archetype} connects structures via elevated skybridge`).toBeGreaterThanOrEqual(1)
      expect(railedPrimitives, `${archetype} includes futuristic guard railings`).toBeGreaterThanOrEqual(3)
      expect(biosphereDomes, `${archetype} includes multiple Buckminster biosphere domes`).toBeGreaterThanOrEqual(2)
    }
    expect(MAX_DRIVABLE_RAMP_SLOPE_DEG).toBeLessThanOrEqual(26)
  })

  // The bug this catches: the smallest dome a seed gives on Mire, 3.6 m, wore a third of its flowers outside the glass (#1172).
  // Asked of the flat panes themselves, which stand inside the round the dome is drawn from.
  it.each([3.6, 4.2, 4.7, 5.8, 8, 10.8])('keeps every plant inside a glasshouse of %f m', radius => {
    const out: string[] = []
    for (let seed = 1; seed <= 40; seed++) {
      const { meshes } = buildSpaceBaseGeometry({ ...generateBaseArchetype(BASE_ARCHETYPE_IDS[0], 1), primitives: [
        { kind: 'dome', x: 0, y: 0, z: 0, radius, subdivisions: 2, biosphere: { seed, terraces: 3, ferns: 7, succulents: 6, blossoms: 8, butterflies: 10 } },
      ] })
      const g = meshes.glass, panes: number[][] = []
      for (let i = 0; i < g.indices.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map(k => [0, 1, 2].map(v => g.positions[g.indices[i + k] * 3 + v]))
        const u = b.map((v, k) => v - a[k]), w = c.map((v, k) => v - a[k])
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n)
        const d = (n[0] * a[0] + n[1] * a[1] + n[2] * a[2]) / l
        if (Math.abs(d) > radius / 2) panes.push([...n.map(v => v / l * Math.sign(d)), Math.abs(d)])
      }
      expect(panes.length).toBeGreaterThan(20)
      for (const role of ['foliage', 'accent', 'blossom', 'soil'] as const) {
        const p = meshes[role]?.positions ?? []
        let far = 0
        for (let i = 0; i < p.length; i += 3) for (const [x, y, z, d] of panes) far = Math.max(far, p[i] * x + p[i + 1] * y + p[i + 2] * z - d)
        if (far > 0) out.push(`${role}, seed ${seed}: ${far.toFixed(2)} m out`)
      }
    }
    expect(out).toEqual([])
  })

  it('builds finite merged solid, glass, biosphere flora, OBJ export, and drivable Rapier colliders', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      for (const archetype of BASE_ARCHETYPE_IDS) {
        const plan = generateBaseArchetype(archetype, 101)
        const built = buildSpaceBaseGeometry(plan)
        expect(built.triangleCount).toBeGreaterThan(800)
        expect(built.meshes.foliage.indices.length).toBeGreaterThan(300)
        expect(built.meshes.soil.indices.length).toBeGreaterThan(60)
        expect(built.meshes.blossom.indices.length).toBeGreaterThan(60)
        expect(built.meshes.glass.indices.length).toBeGreaterThan(100)
        expect(built.biosphereDomes.length).toBeGreaterThanOrEqual(2)

        for (let i = 0; i < built.collider.vertices.length; i++) {
          expect(Number.isFinite(built.collider.vertices[i])).toBe(true)
        }

        const solid = buildMergedSolidBuffer(built)
        expect(solid.getAttribute('position').count).toBeGreaterThan(500)
        expect(solid.getAttribute('color').count).toBe(solid.getAttribute('position').count)
        expect(solid.getAttribute('aSurface').count).toBe(solid.getAttribute('position').count)
        solid.dispose()

        const glass = buildGlassBuffer(built)
        expect(glass).not.toBeNull()
        glass!.dispose()

        const group = buildSpaceBaseThreeGroup(built)
        expect(group.children.length).toBeGreaterThanOrEqual(7)

        const obj = exportSpaceBaseObj(built, true)
        expect(obj).toContain('o base_shell')
        expect(obj).toContain('o base_foliage')
        expect(obj).toContain('o leviathan_accent')

        const col = attachSpaceBaseCollider(world, built, { x: 0, y: 0, z: 0 })
        world.step()
        // Raycast downward onto drivable deck/room center
        const target = plan.primitives.find(p => p.kind === 'deck' || p.kind === 'room')!
        const ray = new RAPIER.Ray({ x: target.x, y: 60, z: target.z }, { x: 0, y: -1, z: 0 })
        const hit = world.castRay(ray, 120, true, undefined, groups(GROUP_ALL, GROUP_TERRAIN))
        expect(hit, `${archetype} collider missed deck raycast`).not.toBeNull()

        // Raycast downward onto a sealed biosphere dome: must collide externally (non-enterable)
        const bioDome = built.biosphereDomes[0]
        const domeRay = new RAPIER.Ray({ x: bioDome.x, y: bioDome.y + bioDome.radius + 12, z: bioDome.z }, { x: 0, y: -1, z: 0 })
        const domeHit = world.castRay(domeRay, 30, true, undefined, groups(GROUP_ALL, GROUP_TERRAIN))
        expect(domeHit, `${archetype} sealed biosphere dome must block exterior raycast`).not.toBeNull()
        expect(domeHit!.timeOfImpact).toBeLessThan(15)

        world.removeCollider(col, false)
      }
    } finally {
      world.free()
    }
  })

  it('registers world.spaceBases as world-scoped, so host and guest build the same bases', () => {
    expect(worldSpaceBases.def.id).toBe('world.spaceBases')
    expect(worldSpaceBases.def.scope).toBe('world')
    expect(params.get('world.spaceBases')).toBe(worldSpaceBases)
  })

  // Night lighting is emissive work in the materials a base already has (baseNight.ts). Bugs these would
  // catch: lights left on in daylight, an extra draw after dusk, a beacon lamp hanging clear of its base.
  it('is dark by day and lit from sunset, with no extra draw and its beacon on the base', () => {
    expect([nightLevel(1), nightLevel(0), nightLevel(NaN)]).toEqual([0, 1, 0])
    expect(nightLevel(0.5)).toBeGreaterThan(0)
    expect(nightLevel(0.5)).toBeLessThan(1)
    applyPlanet('desert', 1)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), scene = new THREE.Scene()
    const system = new SpaceBaseSystem(scene, world, new HeightSampler(generateTerrain(1, currentTerrainSettings())))
    try {
      system.setDaylight(1)
      system.update(0.016)
      const draws = system.drawCallCount()
      system.setDaylight(0)
      system.update(0.016)
      expect(system.drawCallCount()).toBe(draws)
      const roots = scene.getObjectByName('space-bases')!.children
      expect(roots.length).toBeGreaterThan(0)
      for (const root of roots) {
        const beacon = root.userData[BEACON_KEY] as THREE.Vector4 | undefined
        if (!beacon) continue
        root.updateMatrixWorld(true)
        const at = root.localToWorld(new THREE.Vector3(beacon.x, beacon.y, beacon.z))
        expect(new THREE.Box3().setFromObject(root).expandByScalar(0.01).containsPoint(at)).toBe(true)
      }
    } finally { system.dispose(); world.free() }
  })

  it('leaves the terrain untouched at spaceBases=0 and places deterministic clear stations at spaceBases=1', () => {
    // 1. Off (spaceBases: 0): zero stations and exact checksum parity without spaceBasesPass.
    applyPlanet('swamp', 17)
    const prodSettings = { ...currentTerrainSettings(), spaceBases: 0 }
    const prodData = generateTerrain(17, prodSettings)
    const withoutPass = generateTerrain(17, prodSettings, {
      passes: defaultPasses().filter(p => p.name !== 'spaceBases'),
    })
    expect(prodData.spaceBases ?? []).toEqual([])
    expect(terrainChecksum(prodData)).toBe(terrainChecksum(withoutPass))

    // 2. Overlooks (spaceBases: 1): deterministic host == guest across diverse biomes, clear of spawns/water/monument.
    // A site whose ramps could not be reached without cliffs is refused (#542 site grading), so a
    // steep world may place none (alpine 23 has one candidate, and it is refused); together the
    // five place at least one a world.
    let placed = 0
    for (const planetId of ['swamp', 'alpine', 'archipelago', 'desert', 'volcanic'] as const) {
      applyPlanet(planetId, 23)
      const betaSettings = { ...currentTerrainSettings(), spaceBases: 1 }
      const host = generateTerrain(23, betaSettings)
      const guest = generateTerrain(23, betaSettings)
      expect(host.spaceBases).toEqual(guest.spaceBases)
      expect(terrainChecksum(host)).toBe(terrainChecksum(guest))

      const bases = host.spaceBases ?? []
      placed += bases.length
      expect(bases.length, `${planetId} places at most 2 space bases`).toBeLessThanOrEqual(2)
      if (bases.length === 2) {
        expect(bases[0].archetype, `${planetId} uses distinct archetypes for 2 stations`).not.toBe(bases[1].archetype)
      }

      const sampler = new HeightSampler(host)
      const wet = betaSettings.dry === 0
      for (const sb of bases) {
        // Seated smoothly on graded plinth
        expect(Math.abs(sampler.heightAt(sb.x, sb.z) - sb.y), `${planetId} plinth seated`).toBeLessThan(0.5)
        if (wet) expect(sb.y, `${planetId} stays cleanly above sea level`).toBeGreaterThanOrEqual(2.0)

        // Clear of every spawn pad
        for (const sp of host.layout.spawns) {
          const d = Math.hypot(wrapDelta(sb.x, sp.x, host.size), wrapDelta(sb.z, sp.z, host.size))
          expect(d, `${planetId} clear of spawn pad`).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + sb.footprintRadius)
        }
        // Clear of monument
        if (host.monument) {
          const md = Math.hypot(wrapDelta(sb.x, host.monument.x, host.size), wrapDelta(sb.z, host.monument.z, host.size))
          expect(md, `${planetId} clear of monument`).toBeGreaterThanOrEqual(host.monument.radius + sb.footprintRadius)
        }
      }
    }

    expect(placed, 'the five worlds place at least one base a world').toBeGreaterThanOrEqual(5)

    // Distinct archetype helper sanity
    expect(selectSpaceBaseArchetype(8, 0, 101)).not.toBe(selectSpaceBaseArchetype(8, 1, 101))
    applyPlanet('volcanic', 1)
  })

  it('mounts SpaceBaseSystem cleanly with <= 4 draws/station, boot precompile, WATER_RENDER_ORDER & zero DynamicDrawUsage', () => {
    applyPlanet('swamp', 23)
    const data = generateTerrain(23, { ...currentTerrainSettings(), spaceBases: 1 })
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const system = new SpaceBaseSystem(scene, world, sampler, camera)
    try {
      const baseCount = (data.spaceBases ?? []).length
      expect(baseCount).toBeGreaterThanOrEqual(1)
      expect(system.drawCallCount()).toBeLessThanOrEqual(baseCount * 4)
      expect(system.triangleCount()).toBeGreaterThan(1000)

      // Boot precompile (#408) yields all 4 unique materials (solid, glass, mist, butterflies)
      const warmed = [...system.precompileMeshes()]
      expect(warmed.length).toBe(4)
      expect([...system.precompileQualityMeshes()].length).toBe(4)

      // Every transparent mesh participates in WATER_RENDER_ORDER and zero attributes use DynamicDrawUsage
      const tracked = trackedAcrossWater()
      const transparentMeshes: THREE.Mesh[] = []
      scene.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return
        const mat = obj.material as THREE.Material
        if (mat.transparent) {
          transparentMeshes.push(obj)
          expect(tracked.get(obj), `${obj.name} registered with registerAcrossWater`).toBe('above')
          expect(obj.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
        }
        for (const [attrName, attr] of Object.entries(obj.geometry.attributes)) {
          if (attr instanceof THREE.BufferAttribute) {
            expect(attr.usage, `${obj.name}.${attrName} must not use DynamicDrawUsage`).not.toBe(THREE.DynamicDrawUsage)
          }
        }
      })
      expect(transparentMeshes.length).toBeGreaterThanOrEqual(3)

      system.update(0.016)
      system.syncColliders(0, 0)
      system.dispose()
      for (const m of transparentMeshes) {
        expect(tracked.has(m), `${m.name} unregistered on dispose`).toBe(false)
      }
    } finally {
      system.dispose()
      world.free()
      applyPlanet('volcanic', 1)
    }
  })

  it('compiles all 4 Space Base & Biosphere TSL shaders cleanly to WGSL (zero reserved keywords) and GLSL', () => {
    const plan = generateBaseArchetype('geodesic-overpass', 101)
    const built = buildSpaceBaseGeometry(plan)
    const clock = uniform(0)
    const glassTint = uniform(new THREE.Color(plan.palette.glass))

    const pairs: Array<[string, THREE.Mesh]> = [
      ['solid', new THREE.Mesh(buildMergedSolidBuffer(built), createSpaceBaseSolidMaterial(clock))],
      ['glass', new THREE.Mesh(buildGlassBuffer(built)!, createGeodesicGlassMaterial(glassTint))],
      ['mist', new THREE.Mesh(buildBiosphereMistGeometry(built.biosphereDomes)!, createBiosphereMistMaterial(clock))],
      ['butterflies', new THREE.Mesh(buildBiosphereButterflyGeometry(built.biosphereDomes)!, createBiosphereButterflyMaterial(clock))],
    ]

    try {
      for (const [label, mesh] of pairs) {
        const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${label} WGSL scope errors`).toEqual([])
        expect(wgslReservedKeywordErrors(wgsl.vertex, `${label}.vertex`), `${label} WGSL vertex reserved keywords`).toEqual([])
        expect(wgslReservedKeywordErrors(wgsl.fragment, `${label}.fragment`), `${label} WGSL fragment reserved keywords`).toEqual([])

        const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} GLSL scope errors`).toEqual([])
      }
    } finally {
      for (const [, mesh] of pairs) {
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
      }
    }
  })
})
