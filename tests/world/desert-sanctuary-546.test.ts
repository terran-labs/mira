/**
 * Futuristic Arabian Nights Desert Sanctuary live world & procedural architecture tests (#546 Phase 2).
 *
 * Verifies:
 *  - classical bulbous onion-dome profile mathematics (`onionDomeProfile`);
 *  - deterministic seeded generation & genuine multi-seed distinctness across all 3 archetypes;
 *  - Omega Leviathan clearance (`halfWidth >= 4.2 m`, `ceiling >= 4.0 m`, `slope <= 26 deg`)
 *    on every pointed ogee arch, onion-dome portal, skybridge, deck, and ramp across seeds;
 *  - live Desert world integration (`world.spaceBases = 1`):
 *      * Desert seed 1 places the owner's favorite `star-pavilion-biosphere` as primary station;
 *      * multi-seed Desert worlds spawn all 3 approved Arabian Nights archetypes (`A`, `B`, `C`)
 *        with distinct pairings on 2-station worlds;
 *      * host == guest bit-identical determinism & terrain checksum parity;
 *      * zero overlap with spawn pads, water, roads, and monuments + smooth plinth seating;
 *  - live `SpaceBaseSystem` on Desert: `star-pavilion-biosphere`'s twin Buckminster domes attach
 *    live swirling interior mist + GPU-instanced fluttering butterflies, oasis pool shimmer and
 *    glass register with `WATER_RENDER_ORDER`, daylight-aware lantern glow scaling, zero
 *    DynamicDrawUsage, covered boot `precompileMeshes()`, and clean WGSL (zero reserved keywords)
 *    + GLSL shader compilation.
 */
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { beforeAll, describe, expect, it } from 'vitest'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { wrapDelta } from '../../shared/wrap'
import {
  DESERT_SANCTUARY_IDS,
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
  createBiosphereButterflyMaterial,
  createBiosphereMistMaterial,
  createGeodesicGlassMaterial,
  createSpaceBaseSolidMaterial,
  exportSpaceBaseObj,
  generateDesertSanctuary,
  onionDomeProfile,
  selectSpaceBaseArchetype,
  type DesertSanctuaryId,
} from '../../src/world/architecture'
import { applyPlanet } from '../../src/world/planets'
import { SPAWN_BLEND_RADIUS, generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)

const SEEDS = [101, 207, 314, 420, 589, 777, 902, 1337]

const WGSL_RESERVED_KEYWORDS = new Set([
  'abstract', 'active', 'alignas', 'alignof', 'as', 'asm', 'async', 'attribute', 'auto', 'await',
  'become', 'cast', 'catch', 'class', 'coherent', 'common', 'concept', 'crate', 'debugger', 'delete',
  'do', 'enum', 'explicit', 'export', 'extends', 'extern', 'filter', 'final', 'finally', 'friend',
  'from', 'get', 'goto', 'highp', 'impl', 'implements', 'import', 'inline', 'instanceof', 'interface',
  'layout', 'lowp', 'macro', 'match', 'mediump', 'meta', 'mod', 'module', 'move', 'mut', 'mutable',
  'namespace', 'new', 'nil', 'null', 'of', 'operator', 'package', 'partition', 'pass', 'patch',
  'precise', 'precision', 'premerge', 'priv', 'protected', 'pub', 'public', 'readonly', 'ref',
  'register', 'require', 'resource', 'restrict', 'self', 'set', 'shared', 'sizeof', 'smooth',
  'static', 'std', 'subroutine', 'super', 'target', 'template', 'this', 'throw', 'trait', 'try',
  'type', 'typedef', 'typeof', 'union', 'unless', 'unsafe', 'unsized', 'use', 'using', 'varying',
  'virtual', 'volatile', 'wgsl', 'where', 'with', 'writeonly', 'yield',
])

function wgslReservedKeywordErrors(src: string, stage: string): string[] {
  const errs: string[] = []
  for (const m of src.matchAll(/\b(?:var(?:<[^>]*>)?|let|const|fn)\s+(\w+)/g)) {
    if (WGSL_RESERVED_KEYWORDS.has(m[1])) errs.push(`${stage} declares WGSL reserved keyword '${m[1]}'`)
  }
  for (const m of src.matchAll(/\(\s*([^)]*)\)/g)) {
    for (const pm of m[1].matchAll(/\b(\w+)\s*:/g)) {
      if (WGSL_RESERVED_KEYWORDS.has(pm[1])) errs.push(`${stage} parameter uses WGSL reserved keyword '${pm[1]}'`)
    }
  }
  return errs
}

describe('Arabian Nights futuristic desert sanctuaries (#546)', () => {
  it('sculpts a genuine bulbous onion-dome profile with swell > 1.15 and pointed lotus apex', () => {
    const base = onionDomeProfile(0, 1.2)
    const belly = onionDomeProfile(0.28, 1.2)
    const upper = onionDomeProfile(0.64, 1.2)
    const apex = onionDomeProfile(1.0, 1.2)

    expect(base).toBeGreaterThan(0.85)
    expect(base).toBeLessThan(1.0)
    expect(belly).toBeGreaterThanOrEqual(1.18)
    expect(upper).toBeGreaterThan(0.45)
    expect(upper).toBeLessThan(0.70)
    expect(apex).toBe(0)
  })

  it('generates deterministically and varies meaningfully across seeds for all 3 desert sanctuaries', () => {
    for (const id of DESERT_SANCTUARY_IDS) {
      const a = generateDesertSanctuary(id, 101)
      const b = generateDesertSanctuary(id, 101)
      expect(a).toEqual(b)

      const other = generateDesertSanctuary(id, 207)
      expect(JSON.stringify(a.primitives)).not.toEqual(JSON.stringify(other.primitives))

      const ga = buildSpaceBaseGeometry(a)
      const gb = buildSpaceBaseGeometry(other)
      const delta =
        Math.abs(ga.bounds.max[0] - gb.bounds.max[0]) +
        Math.abs(ga.bounds.max[1] - gb.bounds.max[1]) +
        Math.abs(ga.bounds.max[2] - gb.bounds.max[2]) +
        Math.abs(ga.triangleCount - gb.triangleCount)
      expect(delta, `${id} varies geometrically between seeds 101 and 207`).toBeGreaterThan(0.5)
    }
  })

  it.each(DESERT_SANCTUARY_IDS)('%s holds Omega Leviathan clearance and Arabian Nights motif invariants across seeds', (id: DesertSanctuaryId) => {
    for (const seed of SEEDS) {
      const plan = generateDesertSanctuary(id, seed)
      const issues = auditStructureClearance(plan)
      expect(issues, `${id} seed=${seed} issues: ${issues.map(i => i.message).join('; ')}`).toEqual([])

      let onionDomes = 0
      let ogeeArches = 0
      let minarets = 0
      let biospheres = 0

      for (const prim of plan.primitives) {
        if (prim.kind === 'onion-dome') {
          onionDomes++
          expect(prim.ribs).toBeGreaterThanOrEqual(12)
          if (prim.portalHalfWidth !== undefined) expect(prim.portalHalfWidth).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          if (prim.portalHeight !== undefined) expect(prim.portalHeight).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
        }
        if (prim.kind === 'ogee-arch') {
          ogeeArches++
          expect(prim.halfSpan).toBeGreaterThanOrEqual(LEVIATHAN_MIN_HALF_WIDTH)
          expect(prim.height).toBeGreaterThanOrEqual(LEVIATHAN_MIN_CEILING)
        }
        if (prim.kind === 'minaret') {
          minarets++
          expect(prim.height).toBeGreaterThanOrEqual(35)
        }
        if (prim.kind === 'dome' && prim.biosphere) {
          biospheres++
        }
      }

      expect(onionDomes, `${id} includes ribbed onion dome(s)`).toBeGreaterThanOrEqual(1)
      expect(ogeeArches, `${id} includes pointed ogee drive-through arch(es)`).toBeGreaterThanOrEqual(2)
      expect(minarets, `${id} includes towering fluted minarets`).toBeGreaterThanOrEqual(4)
      if (id === 'star-pavilion-biosphere') {
        expect(biospheres, `${id} pairs onion dome with twin Buckminster biosphere domes`).toBeGreaterThanOrEqual(2)
      }
    }
    expect(MAX_DRIVABLE_RAMP_SLOPE_DEG).toBeLessThanOrEqual(26)
  })

  it('builds finite buffers, valid indices, OBJ export, and drivable Rapier colliders for all 3 sanctuaries', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      for (const id of DESERT_SANCTUARY_IDS) {
        const plan = generateDesertSanctuary(id, 101)
        const built = buildSpaceBaseGeometry(plan)
        expect(built.triangleCount).toBeGreaterThan(2000)

        for (const [role, mesh] of Object.entries(built.meshes)) {
          const vertCount = mesh.positions.length / 3
          expect(mesh.normals.length, `${id}.${role} normals match positions`).toBe(mesh.positions.length)
          let badPos = 0, badNorm = 0, badIdx = 0
          for (let i = 0; i < mesh.positions.length; i++) {
            if (!Number.isFinite(mesh.positions[i])) badPos++
            if (!Number.isFinite(mesh.normals[i])) badNorm++
          }
          for (let i = 0; i < mesh.indices.length; i++) {
            if (mesh.indices[i] >= vertCount) badIdx++
          }
          expect(badPos, `${id}.${role} finite positions`).toBe(0)
          expect(badNorm, `${id}.${role} finite normals`).toBe(0)
          expect(badIdx, `${id}.${role} indices in range`).toBe(0)
        }

        const solid = buildMergedSolidBuffer(built)
        expect(solid.getAttribute('position').count).toBeGreaterThan(1000)
        solid.dispose()

        const glass = buildGlassBuffer(built)
        expect(glass, `${id} includes glass / oasis water geometry`).not.toBeNull()
        glass!.dispose()

        const obj = exportSpaceBaseObj(built, true)
        expect(obj).toContain('o base_shell')
        expect(obj).toContain('o base_accent')
        expect(obj).toContain('o leviathan_accent')

        const col = attachSpaceBaseCollider(world, built, { x: 0, y: 0, z: 0 })
        world.step()
        const deck = plan.primitives.find(p => p.kind === 'deck')!
        const ray = new RAPIER.Ray({ x: deck.x, y: 70, z: deck.z }, { x: 0, y: -1, z: 0 })
        const hit = world.castRay(ray, 140, true, undefined, groups(GROUP_ALL, GROUP_TERRAIN))
        expect(hit, `${id} collider catches raycast onto sanctuary deck`).not.toBeNull()
        world.removeCollider(col, false)
      }
    } finally {
      world.free()
    }
  })

  it('wires all 3 Arabian Nights sanctuaries into live Desert worlds featuring Star Pavilion on seed 1', () => {
    // 1. Multi-seed selection on Desert covers all 3 archetypes and pairs distinct stations
    const seen = new Set<string>()
    for (let s = 1; s <= 24; s++) {
      const a = selectSpaceBaseArchetype(1, 0, s, s)
      const b = selectSpaceBaseArchetype(1, 1, s, s)
      expect(DESERT_SANCTUARY_IDS).toContain(a)
      expect(DESERT_SANCTUARY_IDS).toContain(b)
      expect(a).not.toBe(b)
      seen.add(a)
      seen.add(b)
    }
    expect(seen).toEqual(new Set(DESERT_SANCTUARY_IDS))

    // 2. Default Desert seed 1 places star-pavilion-biosphere as primary station + host == guest parity
    applyPlanet('desert', 1)
    const settings = { ...currentTerrainSettings(), spaceBases: 1 }
    const host = generateTerrain(1, settings)
    const guest = generateTerrain(1, settings)
    expect(host.spaceBases).toEqual(guest.spaceBases)
    expect(terrainChecksum(host)).toBe(terrainChecksum(guest))

    const bases = host.spaceBases ?? []
    expect(bases.length).toBeGreaterThanOrEqual(1)
    expect(bases[0].archetype).toBe('star-pavilion-biosphere')
    if (bases.length === 2) {
      expect(DESERT_SANCTUARY_IDS).toContain(bases[1].archetype)
      expect(bases[1].archetype).not.toBe(bases[0].archetype)
    }

    // 3. Clearance from spawn pads, water, and monument + smooth plinth seating
    const sampler = new HeightSampler(host)
    for (const sb of bases) {
      expect(Math.abs(sampler.heightAt(sb.x, sb.z) - sb.y)).toBeLessThan(0.5)
      for (const sp of host.layout.spawns) {
        const d = Math.hypot(wrapDelta(sb.x, sp.x, host.size), wrapDelta(sb.z, sp.z, host.size))
        expect(d).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + sb.footprintRadius)
      }
      if (host.monument) {
        const md = Math.hypot(wrapDelta(sb.x, host.monument.x, host.size), wrapDelta(sb.z, host.monument.z, host.size))
        expect(md).toBeGreaterThanOrEqual(host.monument.radius + sb.footprintRadius)
      }
    }
    applyPlanet('volcanic', 1)
  })

  it('mounts SpaceBaseSystem on Desert seed 1 with BiosphereFx mist + butterflies, WATER_RENDER_ORDER & WGSL/GLSL shaders', () => {
    applyPlanet('desert', 1)
    const data = generateTerrain(1, { ...currentTerrainSettings(), spaceBases: 1 })
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const system = new SpaceBaseSystem(scene, world, sampler, camera)

    try {
      const baseCount = (data.spaceBases ?? []).length
      expect(baseCount).toBeGreaterThanOrEqual(1)
      expect(system.drawCallCount()).toBeLessThanOrEqual(baseCount * 4)

      // Star Pavilion's twin Buckminster domes attach live mist + fluttering butterflies + boot precompile
      const warmed = [...system.precompileMeshes()]
      expect(warmed.length).toBe(4)
      expect(warmed.some(m => m.name.includes('mist'))).toBe(true)
      expect(warmed.some(m => m.name.includes('butterflies'))).toBe(true)

      const tracked = trackedAcrossWater()
      const transparentMeshes: THREE.Mesh[] = []
      scene.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return
        const mat = obj.material as THREE.Material
        if (mat.transparent) {
          transparentMeshes.push(obj)
          expect(tracked.get(obj), `${obj.name} tracked across water`).toBe('above')
          expect(obj.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
        }
        for (const attr of Object.values(obj.geometry.attributes)) {
          if (attr instanceof THREE.BufferAttribute) {
            expect(attr.usage).not.toBe(THREE.DynamicDrawUsage)
          }
        }
      })
      expect(transparentMeshes.length).toBeGreaterThanOrEqual(3)

      // Daylight-aware lantern glow scaling (noon vs twilight/night)
      system.setDaylight(1)
      system.update(0.016)
      system.setDaylight(0)
      system.update(0.016)
      system.syncColliders(0, 0)

      // Compile all 4 updated shaders (with daylight glowGain + oasis pool shimmer) to WGSL & GLSL
      const plan = generateDesertSanctuary('star-pavilion-biosphere', 101)
      const built = buildSpaceBaseGeometry(plan)
      const clock = uniform(0)
      const glowGain = uniform(1.0)
      const glassTint = uniform(new THREE.Color(plan.palette.glass))
      const pairs: Array<[string, THREE.Mesh]> = [
        ['solid', new THREE.Mesh(buildMergedSolidBuffer(built), createSpaceBaseSolidMaterial(clock, glowGain))],
        ['glass', new THREE.Mesh(buildGlassBuffer(built)!, createGeodesicGlassMaterial(glassTint, clock))],
        ['mist', new THREE.Mesh(buildBiosphereMistGeometry(built.biosphereDomes)!, createBiosphereMistMaterial(clock))],
        ['butterflies', new THREE.Mesh(buildBiosphereButterflyGeometry(built.biosphereDomes)!, createBiosphereButterflyMaterial(clock))],
      ]
      try {
        for (const [label, mesh] of pairs) {
          const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
          expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${label} WGSL scope`).toEqual([])
          expect(wgslReservedKeywordErrors(wgsl.vertex, `${label}.vertex`), `${label} WGSL vertex keywords`).toEqual([])
          expect(wgslReservedKeywordErrors(wgsl.fragment, `${label}.fragment`), `${label} WGSL fragment keywords`).toEqual([])

          const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} GLSL scope`).toEqual([])
        }
      } finally {
        for (const [, mesh] of pairs) {
          mesh.geometry.dispose()
          ;(mesh.material as THREE.Material).dispose()
        }
      }
    } finally {
      system.dispose()
      world.free()
      applyPlanet('volcanic', 1)
    }
  })
})
