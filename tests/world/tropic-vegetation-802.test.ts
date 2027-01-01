import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { GLIDE_SECONDS, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildSpaceCrabColonies } from '../../src/world/terrain/SpaceCrabs'
import { sampleGrid } from '../../src/world/terrain/surface'
import {
  TROPIC_ATLAS_H,
  TROPIC_ATLAS_W,
  paintTropicAtlasLevels,
  tropicAtlasByteSize,
} from '../../src/world/terrain/tropicFlora/tropicAtlasPaint'
import {
  TROPIC_CRAB_CLEAR,
  TROPIC_ROAD_CLEAR,
  TROPIC_SPACEBASE_MARGIN,
  TROPIC_SPAWN_CLEAR,
  buildTropicFloraLayout,
} from '../../src/world/terrain/tropicFlora/tropicLayout'
import {
  createTropicAtlasTexture,
  createTropicLagoonMaterial,
  createTropicLandMaterial,
} from '../../src/world/terrain/tropicFlora/tropicMaterial'
import { grow, species } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { TROPIC_UNIFORMS } from '../../src/world/terrain/tropicFlora/tropicMaterial'
import { placeSurfBreaks } from '../../shared/water/surfBreaks'
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'
import { spaceBaseBlocker } from './spaceBaseBlocker'

const savedParams = params.snapshot('all')
afterEach(() => {
  vi.unstubAllGlobals()
  setSeaClock()
  params.applySnapshot(savedParams)
  snapSeaLevel()
})

function expectFiniteGeometry(g: THREE.BufferGeometry): void {
  const pos = g.getAttribute('position')
  const nor = g.getAttribute('normal')
  const uv = g.getAttribute('uv')
  const col = g.getAttribute('color')
  expect(pos).toBeDefined()
  expect(nor).toBeDefined()
  expect(uv).toBeDefined()
  expect(col).toBeDefined()
  // Strict WebGPU vertex buffer budget: <= 3 unique per-vertex buffers (+ instanceMatrix + instanceColor
  // + lodFade + previousInstanceMatrix at Cinematic/Ultra = 7 <= 8).
  expect(Object.keys(g.attributes).length).toBeLessThanOrEqual(5)
  const uniqueBuffers = new Set(Object.values(g.attributes).map((a) => ('data' in a ? a.data : a)))
  expect(uniqueBuffers.size).toBeLessThanOrEqual(3)
  expect(g.getAttribute('botanics').itemSize).toBe(2)
  expect(pos.count).toBeGreaterThan(20)
  for (const attr of Object.values(g.attributes)) expect(attr.array.every(Number.isFinite)).toBe(true)
  expect(g.index!.array.every((i) => i < pos.count)).toBe(true)
  g.computeBoundingBox()
  const b = g.boundingBox!
  expect(b.max.x - b.min.x).toBeGreaterThan(0.1)
  expect(b.max.y - b.min.y).toBeGreaterThan(0.05)
  expect(b.max.z - b.min.z).toBeGreaterThan(0.1)
}

describe('Tropic procedural vegetation (#802)', () => {
  it('keeps all four species finite and drawable within every tier budget', () => {
    species.forEach((name, kind) => {
      let previous = Infinity
      ;[14000, 3500, 550].forEach((limit, lod) => {
        const g = grow(kind, lod)
        expectFiniteGeometry(g)
        const tris = g.index!.count / 3
        expect(tris, name).toBeLessThanOrEqual(limit)
        expect(tris, name).toBeLessThan(previous)
        previous = tris
        g.dispose()
      })
    })
  })

  it('keeps the same crown and fern scars through the first fade (#1015)', () => {
    // One outer corner per frond captures its reach, height and colour even
    // when the number of strips inside it changes. Leaves use the lower atlas
    // row. A bark patch starts at the same UV as the trunk's first vertex.
    function landmarks(kind: number, level: number) {
      const g = grow(kind, level)
      const { position, color, uv } = g.attributes
      const leaves = new Set<string>(), scars = new Set<number>()
      let right = 0, tip = 0
      for (let i = 0; i < uv.count; i++) {
        if (uv.getY(i) >= 0.5) continue
        right = Math.max(right, uv.getX(i))
        tip = Math.max(tip, uv.getY(i))
      }
      for (let i = 1; i < uv.count; i++) {
        if (uv.getX(i) === right && uv.getY(i) === tip) {
          const p = new THREE.Vector3().fromBufferAttribute(position, i)
          const c = new THREE.Color().fromBufferAttribute(color, i)
          leaves.add([...p.toArray(), ...c.toArray()].join(','))
        }
        if (kind === 0 && uv.getX(i) === uv.getX(0) && uv.getY(i) === uv.getY(0)) scars.add(position.getY(i))
      }
      g.dispose()
      return { leaves, scars }
    }
    for (const kind of [0, 1]) {
      const near = landmarks(kind, 0)
      expect(near.leaves.size).toBeGreaterThan(0)
      if (kind === 0) expect(near.scars.size).toBeGreaterThan(0)
      expect(landmarks(kind, 1), species[kind]).toEqual(near)
      const far = landmarks(kind, 2)
      expect(far.leaves.size).toBeGreaterThan(0)
      for (const leaf of far.leaves) expect(near.leaves.has(leaf), species[kind]).toBe(true)
    }
  })

  it('points every tube normal out of its tube, so stems, veins and stamens are lit and hazed from the side they face (#1013)', () => {
    species.forEach((name, kind) => {
      for (const lod of [0, 1, 2]) {
        const g = grow(kind, lod)
        const pos = g.getAttribute('position'), normal = g.getAttribute('normal')
        const at = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, i)
        let out = 0, inward = 0, closed = -1
        // Every tube the builder makes, whatever its tile: trunks, roots and boughs, the fern's
        // croziers, the lily's veins and rim, the lotus's stamens. A tube is rings of up to 17
        // vertices, each a true circle round its centre and closed by a copy of its first vertex.
        // The circle test drops two fronds that merely start at the same point.
        for (let i = 3; i < pos.count; i++) {
          let start = -1
          for (let back = 3; back <= 17 && i - back > closed; back++)
            if (at(i).distanceTo(at(i - back)) < 1e-6) { start = i - back; break }
          if (start < 0) continue
          const ring = Array.from({ length: i - start }, (_, k) => start + k)
          const centre = ring.reduce((sum, k) => sum.add(at(k)), new THREE.Vector3()).divideScalar(ring.length)
          const spokes = ring.map((k) => at(k).distanceTo(centre)), widest = Math.max(...spokes)
          if (widest < 1e-4 || widest - Math.min(...spokes) > 1e-4 * widest) continue
          closed = i
          for (const k of ring) {
            if (at(k).sub(centre).dot(new THREE.Vector3().fromBufferAttribute(normal, k)) > 0) out++
            else inward++
          }
        }
        expect(inward, `${name} level ${lod}`).toBe(0)
        // Every plant has tubes at every level, so a plant that passes on nothing fails here.
        expect(out, `${name} level ${lod}`).toBeGreaterThan(0)
        g.dispose()
      }
    })
  })

  it('paints a single 1024x1024 coverage-preserving procedural atlas and shares it across opaque alpha-tested materials', () => {
    const levels = paintTropicAtlasLevels(1)
    expect(levels[0].width).toBe(TROPIC_ATLAS_W)
    expect(levels[0].height).toBe(TROPIC_ATLAS_H)
    expect(levels[levels.length - 1].width).toBe(1)
    expect(levels[levels.length - 1].height).toBe(1)

    const atlas = createTropicAtlasTexture(1)
    const landMat = createTropicLandMaterial(atlas.texture, false)
    const lagoonMat = createTropicLagoonMaterial(atlas.texture, false)
    try {
      expect(landMat.map).toBe(atlas.texture)
      expect(lagoonMat.map).toBe(atlas.texture)
      // #736: opaque alpha-tested pass (never unsorted transparent)
      expect(landMat.transparent).toBe(false)
      expect(lagoonMat.transparent).toBe(false)
      expect(landMat.alphaTest).toBeGreaterThan(0.4)
      expect(lagoonMat.alphaTest).toBeGreaterThan(0.4)
    } finally {
      landMat.dispose()
      lagoonMat.dispose()
      atlas.texture.dispose()
    }
  })

  it('lays out lush drivable Tropic groves & sheltered lagoon gardens clear of spawn, roads, space bases, crabs, and sea caves', () => {
    applyPlanet('archipelago', 42)
    snapSeaLevel()
    const data = generateTerrain(42, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const layout = buildTropicFloraLayout(data, 0, 1, false)

    // Both canopy species present with broad non-collider drivable corridors
    const ferns = layout.canopy.filter((s) => s.kind === 'sunscroll')
    const figs = layout.canopy.filter((s) => s.kind === 'cathedral-fig')
    expect(ferns.length).toBeGreaterThan(0)
    expect(figs.length).toBeGreaterThan(0)
    expect(layout.openCorridorShare).toBeGreaterThanOrEqual(0.3)

    const pads = layout.lagoon.filter((s) => s.kind === 'tidewheel')
    const flowers = layout.lagoon.filter((s) => s.kind === 'moonfire')
    expect(layout.coveCount).toBeGreaterThanOrEqual(4)
    expect(pads.length).toBeGreaterThanOrEqual(12)
    expect(flowers.length).toBeGreaterThanOrEqual(10)
    const breaks = placeSurfBreaks(data, 0)
    expect(TROPIC_SPAWN_CLEAR).toBeGreaterThanOrEqual(26)
    expect(TROPIC_ROAD_CLEAR).toBeGreaterThanOrEqual(14)
    // Plants grow between a base's structures (#542), never in one, on its roads or where a ramp ends.
    const blocked = spaceBaseBlocker(data.spaceBases, d => wrapDelta(0, d, data.size))
    const offBase = (x: number, z: number, margin: number) => !blocked(x, z, margin)
    // Verify exclusion invariants for every canopy tree
    const crabs = buildSpaceCrabColonies(data, 0, 1)
    for (const t of layout.canopy) {
      expect(Number.isFinite(t.x + t.y + t.z)).toBe(true)
      expect(t.y).toBeGreaterThan(0.7)
      expect(sampleGrid(data, data.roadDist, t.x, t.z)).toBeGreaterThanOrEqual(TROPIC_ROAD_CLEAR)
      for (const sp of data.layout.spawns) {
        const d = Math.hypot(wrapDelta(t.x, sp.x, data.size), wrapDelta(t.z, sp.z, data.size))
        expect(d).toBeGreaterThanOrEqual(TROPIC_SPAWN_CLEAR)
      }
      expect(offBase(t.x, t.z, TROPIC_SPACEBASE_MARGIN - 0.5)).toBe(true)
      for (const cs of crabs.seeds) {
        const d = Math.hypot(wrapDelta(t.x, cs.homeX, data.size), wrapDelta(t.z, cs.homeZ, data.size))
        expect(d).toBeGreaterThanOrEqual(TROPIC_CRAB_CLEAR - 0.5)
      }
      expect(nearCavern(data, t.x, t.z, 17)).toBe(false)
    }

    // Verify floating lagoon sites sit strictly over open shallow water & clear of spawn/caverns
    for (const l of layout.lagoon) {
      expect(Number.isFinite(l.x + l.z + l.radius)).toBe(true)
      const depth = -sampler.heightAt(l.x, l.z)
      expect(depth).toBeGreaterThanOrEqual(0.32)
      expect(sampleGrid(data, data.roadDist, l.x, l.z)).toBeGreaterThanOrEqual(TROPIC_ROAD_CLEAR + l.radius)
      const r = l.radius + 0.45
      for (const [dx, dz] of [
        [r, 0],
        [-r, 0],
        [0, r],
        [0, -r],
      ])
        expect(sampler.heightAt(l.x + dx, l.z + dz)).toBeLessThanOrEqual(-0.16)
      for (const sb of breaks)
        expect(
          Math.hypot(wrapDelta(l.x, sb.cx, data.size), wrapDelta(l.z, sb.cz, data.size)),
        ).toBeGreaterThanOrEqual(Math.max(sb.rx, sb.rz) + 16)
      expect(offBase(l.x, l.z, TROPIC_SPACEBASE_MARGIN + l.radius - 1e-3)).toBe(true)
      expect(depth).toBeLessThanOrEqual(4.2)
      for (const sp of data.layout.spawns) {
        const d = Math.hypot(wrapDelta(l.x, sp.x, data.size), wrapDelta(l.z, sp.z, data.size))
        expect(d).toBeGreaterThanOrEqual(TROPIC_SPAWN_CLEAR + 7.5)
      }
      expect(nearCavern(data, l.x, l.z, 15)).toBe(false)
    }
  })

  it('loads on Tropic only, after entry, has room for every plant at every level, uses StreamDrawUsage, and leaves nothing behind', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)

    // 1. Non-Tropic world (Alpine): zero work, zero atlas memory, zero instances
    applyPlanet('alpine', 11)
    snapSeaLevel()
    const alpineData = generateTerrain(11, currentTerrainSettings())
    const sampler = new HeightSampler(alpineData)
    const flora = new TropicFlora(scene, sampler, camera)
    expect(flora.getStats().active).toBe(false)
    expect(flora.getStats().atlasBytes).toBe(0)
    expect(flora.getStats().canopyPlanted).toBe(0)
    expect(flora.group.children.length).toBe(0)

    // 2. Switch to live Tropic world: activates lazily, with nothing drawn before entry
    applyPlanet('archipelago', 42)
    snapSeaLevel()
    const tropicData = generateTerrain(42, currentTerrainSettings())
    sampler.data = tropicData
    const home = tropicData.layout.spawns[0] ?? { x: 0, z: 0 }
    camera.position.set(home.x + 25, sampler.heightAt(home.x + 25, home.z) + 4, home.z)
    camera.lookAt(home.x + 65, sampler.heightAt(home.x + 65, home.z) + 3, home.z)
    camera.updateMatrixWorld()

    params.set(qualityProfile.def.id, 1) // mobile (Phone)
    // A selected Tropic world must stay cold until entry, then compile both
    // materials before the shell reveals the first playable frame.
    const shell = { classList: { contains: (name: string) => name === 'is-galaxy' } }
    let entering = false
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === '.mira-shell' ? shell : selector === '.entry-warm-progress' && entering ? {} : null,
    })
    flora.prepareCoveredDraw()
    expect(flora.getStats().atlasBytes).toBe(0)
    expect(flora.group.children).toHaveLength(0)
    expect(flora.getStats().drawCalls).toBe(0)
    entering = true
    flora.prepareCoveredDraw()
    const covered = new Set(flora.precompileMeshes())
    expect(new Set([...covered].map(mesh => mesh.material)).size).toBe(2)
    const resources = new Set<THREE.InstancedMesh | THREE.BufferGeometry | THREE.Material>()
    for (const mesh of covered) {
      if (!(mesh instanceof THREE.InstancedMesh)) throw new Error(mesh.name)
      resources.add(mesh)
      resources.add(mesh.geometry)
      resources.add(mesh.material as THREE.Material)
    }
    const disposals = [...resources].map(resource => vi.spyOn(resource, 'dispose'))
    vi.unstubAllGlobals()
    const phoneStats = flora.getStats()
    expect(phoneStats.active).toBe(true)
    expect(phoneStats.atlasBytes).toBe(tropicAtlasByteSize(paintTropicAtlasLevels(1)))

    const origin = flora.getLayout().lagoon[0]
    camera.position.set(origin.x, 4, origin.z + 10)
    camera.lookAt(origin.x, 1, origin.z)
    flora.update(1 / 60)
    const time = TROPIC_UNIFORMS.time.value
    flora.update(0)
    expect(TROPIC_UNIFORMS.time.value).toBe(time)
    const stats = flora.getStats()
    expect(stats.activeHeroLagoon + stats.activeMidLagoon + stats.activeFarLagoon).toBeGreaterThan(0)
    expect(stats.drawCalls).toBeLessThanOrEqual(12)
    let submitted = 0
    const { canopy, lagoon } = flora.getLayout()
    // Every instanced mesh uses StreamDrawUsage, is opaque, and has room for every plant at every level.
    let instancedCount = 0
    flora.group.traverse((obj) => {
      if ((obj as THREE.InstancedMesh).isInstancedMesh) {
        const im = obj as THREE.InstancedMesh
        // The first drive may reach any LOD, including ones absent at landing.
        expect(covered.has(im), im.name).toBe(true)
        instancedCount++
        expect(im.count).toBeLessThanOrEqual(im.instanceMatrix.count)
        expect(im.instanceColor!.usage).toBe(THREE.StreamDrawUsage)
        // A plant picks its level by its own size on screen (#1015), so any number of them may
        // share one. A level short of slots would leave plants out of a dense grove.
        const kind = (species as readonly string[]).indexOf(im.name.replace(/ (hero|mid|far)$/, ''))
        expect(kind, im.name).toBeGreaterThanOrEqual(0)
        expect(im.instanceMatrix.count, im.name).toBeGreaterThanOrEqual(kind < 2 ? canopy.length : lagoon.length)
        if (im.visible) submitted += (im.geometry.index!.count / 3) * im.count
        expect((im.material as THREE.Material).transparent).toBe(false)
      }
    })
    expect(submitted).toBe(stats.activeTriangles)
    expect(instancedCount).toBeGreaterThan(0)

    // At the halfway point a ten metre drop has drained every original cove.
    // No stranded pad should remain visible while waiting for the settled layout.
    let now = 0
    setSeaClock(() => now)
    params.set(worldLavaAltitude.def.id, -10)
    now = GLIDE_SECONDS / 2
    flora.update(1 / 60)
    const drained = flora.getStats()
    expect(drained.activeHeroLagoon + drained.activeMidLagoon + drained.activeFarLagoon).toBe(0)
    snapSeaLevel()
    flora.syncSeaLevel()
    for (const site of flora.getLayout().lagoon) {
      const depth = -10 - sampler.heightAt(site.x, site.z)
      expect(depth).toBeGreaterThanOrEqual(0.32)
      expect(depth).toBeLessThanOrEqual(4.2)
    }

    // 3. Switch back to Desert: tears down cleanly with zero retained GPU memory
    applyPlanet('desert', 7)
    snapSeaLevel()
    sampler.data = generateTerrain(7, currentTerrainSettings())
    flora.rebuild()
    expect(flora.getStats().active).toBe(false)
    expect(flora.getStats().atlasBytes).toBe(0)
    expect(flora.group.children.length).toBe(0)

    // 4. Final dispose removes group cleanly from scene
    flora.dispose()
    expect(flora.group.parent).toBeNull()
    expect([...flora.precompileMeshes()]).toHaveLength(0)
    for (const mesh of covered) expect(mesh.parent).toBeNull()
    for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps the warmed atlas and live batches across direct-entry handoff and yields layout in warmCpuDuringBatch', async () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    params.set(qualityProfile.def.id, 1) // mobile
    applyPlanet('archipelago', 42)
    snapSeaLevel()
    const tropicData = generateTerrain(42, currentTerrainSettings())
    const sampler = new HeightSampler(tropicData)
    const flora = new TropicFlora(scene, sampler, camera, () => undefined)

    const classes = new Set<string>(['is-galaxy'])
    const overlay = { inert: false }
    let progressMounted = false
    const progressEl = {}
    const shell = {
      classList: { contains: (name: string) => classes.has(name) },
      querySelector: (selector: string) => (selector === '.shell-overlay' ? overlay : null),
    }
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === '.mira-shell' ? shell : selector === '.entry-warm-progress' && progressMounted ? progressEl : null,
    })

    try {
      // Idle lobby stays cold.
      flora.prepareCoveredDraw()
      expect(flora.getStats().active).toBe(false)
      expect([...flora.precompileMeshes()]).toHaveLength(0)

      // Covered discovery must leave empty batches empty until layout is ready.
      overlay.inert = true
      progressMounted = true
      flora.prepareCoveredDraw()
      const warmMeshes = [...flora.precompileMeshes()] as THREE.InstancedMesh[]
      expect(warmMeshes.length).toBeGreaterThanOrEqual(2)
      expect(new Set(warmMeshes.map((m) => m.material)).size).toBe(2)
      for (const m of warmMeshes) {
        expect(m.parent).toBe(flora.group)
        expect(m.count).toBe(0)
        expect(m.visible).toBe(false)
      }

      // Layout runs asynchronously in warmCpuDuringBatch.
      const yields: string[] = []
      await flora.warmCpuDuringBatch(async (label) => { yields.push(label) })
      expect(yields.length).toBeGreaterThanOrEqual(1)
      expect(flora.getStats().canopyPlanted).toBeGreaterThan(0)
      expect(flora.getStats().lagoonPlanted).toBeGreaterThan(0)
      const atlasBeforeReveal = flora.getStats().atlasBytes

      // Direct-entry handoff (progress removed before is-playing arrives while overlay is inert) keeps atlas intact.
      progressMounted = false
      flora.update(1 / 60)
      expect(flora.getStats().active).toBe(true)
      expect(flora.getStats().atlasBytes).toBe(atlasBeforeReveal)

      // Entering playing keeps the warmed state; returning to idle lobby releases cleanly.
      classes.delete('is-galaxy')
      classes.add('is-playing')
      flora.update(1 / 60)
      expect(flora.getStats().active).toBe(true)

      classes.delete('is-playing')
      classes.add('is-galaxy')
      overlay.inert = false
      flora.update(1 / 60)
      expect(flora.getStats().active).toBe(false)
      expect(flora.getStats().atlasBytes).toBe(0)
    } finally {
      vi.unstubAllGlobals()
      flora.dispose()
      expect(scene.children).toHaveLength(0)
    }
  })
})
