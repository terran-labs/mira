import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { alpineRevisionParam, terrainSierraShoreStones, weatherAlpineValleyMist } from '../../shared/previewParams'
import { sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { alpineValleyMistFactorCpu, alpineValleyMistStrengthNow } from '../../src/world/weather/fog'
import { sierraShoreBoulderProximity } from '../../src/world/terrain/sceneryFootprints'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { forestOccupancy, SPECIES } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, KIND_DESERT } from '../../src/world/terrain/settings'
import { plantGlacialErratics, glacialErraticClearsArrival } from '../../src/world/terrain/MarsRocks'
import { SIERRA_BANK_THICKET_MAX, SIERRA_BANK_THICKET_SLOT, sierraBankThicketSites, sierraShoreOpen } from '../../src/world/terrain/glacialShore'
import { plantShoreBoulders, SHORE_BOULDER_CAP, SHORE_COBBLE_CAP, SHORE_SOLID_CAP } from '../../src/world/terrain/shoreBoulderLayout'
import { buildShoreStoneGeometry, SHORE_DETAIL, ShoreBoulders } from '../../src/world/terrain/ShoreBoulders'
import { validateShaderMesh } from '../lib/shaderScope'
import { createWorld, initPhysics } from '../../src/core/physics'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { SIERRA_ISLET_GROVE_SLOT, sierraIsletFootprint, sierraIsletGroveSites, sierraShorePlantClear } from '../../src/world/terrain/forestLayout'

beforeAll(async () => { await initPhysics() })
const previous = params.snapshot('world')
afterEach(() => params.applySnapshot(previous, 'preset'))

const worlds = new Map<1 | 373048, TerrainData>()
function sierra(seed: 1 | 373048): TerrainData {
  let data = worlds.get(seed)
  if (!data) {
    applyWorldLink(sierraPlaytestURL(new URL('https://example.test/lab.html'), seed).searchParams.get('world')!)
    data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 1 })
    worlds.set(seed, data)
  }
  return data
}

describe('Alpine lake shore stones', () => {
  it.each([1, 373048] as const)('crowds the waterline with seeded granite and keeps the lanes open on seed %i', seed => {
    const data = sierra(seed), sampler = new HeightSampler(data), frame = sierraBasinFrame(data)
    const erratics = plantGlacialErratics(data, sampler)
    const stones = plantShoreBoulders(data, sampler, erratics)
    expect(stones).toEqual(plantShoreBoulders(data, sampler, erratics))
    const boulders = stones.filter(s => s.kind === 0), cobbles = stones.filter(s => s.kind === 1)
    expect(boulders.length).toBeGreaterThan(60)
    expect(boulders.length).toBeLessThanOrEqual(SHORE_BOULDER_CAP)
    expect(cobbles.length).toBeGreaterThan(80)
    expect(cobbles.length).toBeLessThanOrEqual(SHORE_COBBLE_CAP)
    const solid = stones.filter(s => s.solid)
    expect(solid.length).toBeGreaterThan(0)
    expect(solid.length).toBeLessThanOrEqual(SHORE_SOLID_CAP)
    expect(solid.every(s => s.rank === 0 && s.kind === 0)).toBe(true)
    // Half-submerged stones: their crowns stand out of the water and their bodies reach below it.
    const wading = boulders.filter(s => sampler.heightAt(s.x, s.z) < -0.1 && s.y + s.sy * 0.86 > 0.04)
    expect(wading.length).toBeGreaterThan(5)
    const forest = forestOccupancy(data)
    for (const s of stones) {
      expect(Object.values(s).filter(v => typeof v === 'number').every(Number.isFinite)).toBe(true)
      expect(sierraShoreOpen(s.x, s.z, frame)).toBe(false)
      expect(glacialErraticClearsArrival(s.x, s.z, s.radius, frame)).toBe(true)
      // Never floating: the underside is below the ground at the stone's centre.
      expect(s.y - s.sy * 0.6).toBeLessThanOrEqual(sampler.heightAt(s.x, s.z))
      if (s.kind === 0) expect(forest.overlaps(s.x, s.z, s.radius, 0)).toBe(false)
      for (const rock of erratics) expect(Math.hypot(s.x - rock.x, s.z - rock.z)).toBeGreaterThan(rock.radius * 0.5)
    }
  })

  it('plants nothing on any other world', () => {
    const data = sierra(1)
    const desert = { ...data, settings: { ...data.settings, kind: KIND_DESERT } }
    expect(plantShoreBoulders(desert, new HeightSampler(desert))).toEqual([])
    const older = { ...data, settings: { ...data.settings, alpineRelief: 3 } }
    expect(plantShoreBoulders(older, new HeightSampler(older))).toEqual([])
    // A basin saved before revision 1 keeps its collision as it was.
    const saved = { ...data, settings: { ...data.settings, alpineRevision: 0 } }
    expect(plantShoreBoulders(saved, new HeightSampler(saved))).toEqual([])
  })

  it('builds finite indexed stones in discrete levels and a valid shader', () => {
    for (const [name, detail] of Object.entries(SHORE_DETAIL)) for (const form of (name.startsWith('boulder') ? [0, 1, 2, 3] : [0]) as (0 | 1 | 2 | 3)[]) {
      const geometry = buildShoreStoneGeometry(detail, name.startsWith('boulder') ? 0 : 1, form)
      expect(geometry.index!.count % 3, name).toBe(0)
      expect(geometry.getAttribute('normal').array.every(Number.isFinite)).toBe(true)
      expect(Array.from(geometry.getAttribute('position').array).every(Number.isFinite)).toBe(true)
      geometry.dispose()
    }
    const group = new THREE.Group()
    const stones = new ShoreBoulders(group)
    const data = sierra(1), sampler = new HeightSampler(data)
    stones.rebuild(plantShoreBoulders(data, sampler), data.size)
    const meshes = [...stones.precompileMeshes()]
    // One per form and detail present (four boulder forms in three details, two cobble details),
    // and a shadow caster for each boulder form.
    expect(meshes.length).toBeGreaterThanOrEqual(8)
    expect(meshes.length).toBeLessThanOrEqual(18)
    expect(validateShaderMesh(meshes[0])).toEqual([])
    stones.update({ x: 0, y: 0, z: -120 })
    stones.dispose()
  })

  it('draws every solid stone at the lowest share and leaves out the rest', () => {
    // A collider a vehicle can hit must never be one the level leaves undrawn.
    const data = sierra(373048), sampler = new HeightSampler(data)
    const planted = plantShoreBoulders(data, sampler)
    const stones = new ShoreBoulders(new THREE.Group())
    stones.rebuild(planted, data.size)
    const drawnBoulders = () => {
      let n = 0
      stones.group.traverse(o => { if (o instanceof THREE.InstancedMesh && o.visible && !/cobble|shadow/.test(o.name)) n += o.count })
      return n
    }
    stones.setDrawDistance(data.size)
    const middle = { x: 0, y: 0, z: 0 }
    params.set(terrainSierraShoreStones.def.id, 0)
    stones.update(middle)
    // Rank 0 is every solid stone and each islet's heart stone.
    expect(planted.filter(s => s.solid).every(s => s.rank === 0)).toBe(true)
    expect(drawnBoulders()).toBe(planted.filter(s => s.kind === 0 && s.rank === 0).length)
    params.set(terrainSierraShoreStones.def.id, 1)
    stones.update(middle)
    expect(drawnBoulders()).toBe(planted.filter(s => s.kind === 0).length)
    stones.dispose()
  })
  it('adds shore collision only to worlds made at Alpine revision 1', () => {
    const base = sierra(1)
    for (const revision of [0, 1]) {
      const data = { ...base, settings: { ...base.settings, alpineRevision: revision } }
      const sampler = new HeightSampler(data)
      const world = createWorld(9.81)
      const rocks = new MarsRocks(new THREE.Scene(), world, sampler, new THREE.PerspectiveCamera(), false)
      try {
        // The glacial erratics are unchanged by the revision; only the shore stones depend on it.
        const planted = plantGlacialErratics(data, sampler)
        const erratics = planted.filter(r => r.solid).length
        const shore = plantShoreBoulders(data, sampler, planted).filter(s => s.solid).length
        if (revision) expect(shore).toBeGreaterThan(40)
        else expect(shore).toBe(0)
        expect(rocks.solidPlanted).toBe(erratics + shore)
        expect(world.colliders.len()).toBe(rocks.solidPlanted)
        expect(rocks.obstacles()).toHaveLength(rocks.solidPlanted)
        expect(rocks.shoreBoulders?.stats.solid ?? 0).toBe(shore + erratics)
        // A wrapped collider must stay on the rendered rock, including rotated
        // and scaled faces, as seen by a player standing at the stone: the
        // camera sits on it, so the stone draws its near level (#821: coarser
        // levels of a curved stone are not on the collider, and draw only
        // beyond reach). Match by actual instance origin, then probe the mesh.
        const group = rocks.shoreBoulders!
        group.setDrawDistance(data.size)
        rocks.syncColliders(data.size, 0)
        const matrix = new THREE.Matrix4(), vertex = new THREE.Vector3()
        world.forEachCollider(collider => {
          const center = collider.translation()
          // Long enough for a stone seen from afar a moment ago to finish both hand-overs.
          for (let k = 0; k < 5; k++) group.update(center, 1)
          const meshes = [...group.precompileMeshes()].filter(m => m.visible) as THREE.InstancedMesh[]
          for (const mesh of meshes) for (let i = 0; i < mesh.count; i++) {
            mesh.getMatrixAt(i, matrix)
            if (vertex.setFromMatrixPosition(matrix).distanceTo(center) > 0.001) continue
            const p = mesh.geometry.getAttribute('position')
            let gap = 0
            for (let j = 0; j < p.count; j++) {
              vertex.fromBufferAttribute(p, j).applyMatrix4(matrix)
              const hit = collider.projectPoint(vertex, false)
              if (!hit) throw new Error('Rapier missed a wrapped vertex')
              gap = Math.max(gap, vertex.distanceTo(hit.point))
            }
            expect(gap).toBeLessThan(0.001)
            return
          }
          throw new Error('Solid boulder missing after wrapping')
        })
      } finally {
        rocks.dispose()
        world.free()
      }
    }
  })

  it.each([1, 373048] as const)('offers a small seeded alder grove on the islet core on seed %i', seed => {
    const data = sierra(seed), sampler = new HeightSampler(data)
    const frame = sierraBasinFrame(data)
    const sites = sierraIsletGroveSites((x, z) => sampler.heightAt(x, z), seed, 1, frame)
    expect(sites).toEqual(sierraIsletGroveSites((x, z) => sampler.heightAt(x, z), seed, 1, frame))
    const slots = new Set(sites.map(site => site.slot))
    expect(slots.size).toBeGreaterThanOrEqual(3)
    for (const site of sites) {
      expect(site.slot).toBeGreaterThanOrEqual(SIERRA_ISLET_GROVE_SLOT)
      expect(site.species).toBe(SPECIES.broadleaf)
      expect(site.scale).toBeGreaterThanOrEqual(0.5)
      expect(sierraIsletFootprint(site.x, site.z, frame)).toBe(true)
      expect(sampler.heightAt(site.x, site.z)).toBeGreaterThan(0.42)
      expect(sierraShorePlantClear(site.x, site.z, 1, frame)).toBe(true)
    }
    expect(sierraIsletGroveSites(() => 2, seed, 0)).toEqual([])
  })
  it.each([1, 373048] as const)('offers spaced low alder thickets along the dry bank on seed %i', seed => {
    const data = sierra(seed), sampler = new HeightSampler(data)
    const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
    const frame = sierraBasinFrame(data)
    const sites = sierraBankThicketSites(heightAt, seed, 1, frame)
    expect(sites).toEqual(sierraBankThicketSites(heightAt, seed, 1, frame))
    expect(sites.length).toBeGreaterThan(12)
    expect(sites.length).toBeLessThanOrEqual(SIERRA_BANK_THICKET_MAX)
    for (const [i, site] of sites.entries()) {
      expect(site.slot).toBe(SIERRA_BANK_THICKET_SLOT + i)
      expect(site.species).toBe(SPECIES.broadleaf)
      // Below 0.5 the alder draws as a multi-stemmed thicket.
      expect(site.scale).toBeGreaterThanOrEqual(0.3)
      expect(site.scale).toBeLessThan(0.5)
      expect(heightAt(site.x, site.z)).toBeGreaterThan(0.42)
      expect(sierraIsletFootprint(site.x, site.z, frame)).toBe(false)
      for (const other of sites.slice(i + 1)) expect(Math.hypot(site.x - other.x, site.z - other.z)).toBeGreaterThanOrEqual(13)
    }
    expect(sierraBankThicketSites(heightAt, seed, 0)).toEqual([])
  })

  it('bakes base-seam contact AO on boulders, exposes boulder-collar proximity and plants monumental headland anchors', () => {
    const geom = buildShoreStoneGeometry(SHORE_DETAIL.boulderFine, 0, 0)
    const pos = geom.getAttribute('position')
    const ao = geom.getAttribute('aStoneAo')
    expect(ao).toBeDefined()
    expect(ao.count).toBe(pos.count)
    let minY = Infinity, maxY = -Infinity, lowAo = 1, highAo = 0
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i), v = ao.getX(i)
      expect(Number.isFinite(v) && v >= 0 && v <= 1).toBe(true)
      if (y < minY) { minY = y; lowAo = v }
      if (y > maxY) { maxY = y; highAo = v }
    }
    expect(lowAo).toBeLessThan(0.15)
    expect(highAo).toBeGreaterThan(0.9)
    geom.dispose()

    const data = sierra(373048), sampler = new HeightSampler(data)
    const erratics = plantGlacialErratics(data, sampler)
    const stones = plantShoreBoulders(data, sampler, erratics)
    const boulders = stones.filter(s => s.kind === 0)
    const hero = boulders.reduce((a, b) => (b.radius > a.radius ? b : a))
    // Hero headland granite boulders span at least 3.5 m across (radius >= 1.75 m).
    expect(hero.radius).toBeGreaterThanOrEqual(1.75)

    const proximity = sierraShoreBoulderProximity(data)
    expect(proximity).not.toBeNull()
    const out = { inside: false, rim: 0 }
    proximity!(hero.x, hero.z, out)
    expect(out.inside).toBe(true)
    proximity!(hero.x + hero.radius * 1.05, hero.z, out)
    expect(out.inside).toBe(false)
    expect(out.rim).toBeGreaterThan(0.5)
  })

  it('keeps Alpine valley mist height-banded across three depth planes and off on revision 0', () => {
    expect(alpineValleyMistFactorCpu(3, 5, 100, 0, 1)).toBe(0)
    const midPines = alpineValleyMistFactorCpu(3, 12, 340, 0, 1)
    const highCliff = alpineValleyMistFactorCpu(3, 220, 680, 0, 1)
    expect(midPines).toBeGreaterThan(0.16)
    expect(midPines).toBeLessThanOrEqual(0.31)
    expect(highCliff).toBeLessThan(midPines * 0.3)
    expect(alpineValleyMistFactorCpu(3, 12, 340, 0, 0)).toBe(0)

    params.set(weatherAlpineValleyMist.def.id, 1)
    params.set(alpineRevisionParam.def.id, 0)
    expect(alpineValleyMistStrengthNow()).toBe(0)
    params.set(alpineRevisionParam.def.id, 1)
    expect(alpineValleyMistStrengthNow()).toBe(1)
    params.set(weatherAlpineValleyMist.def.id, 0)
    expect(alpineValleyMistStrengthNow()).toBe(0)
  })

  it('populates weathered shoreline boulders and cobbles across elevated Alpine rev-2 lakes relative to each lake waterY', () => {
    for (const seed of [373048, 1]) {
      applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
      const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 2, landlocked: 1 })
      const sampler = new HeightSampler(data)
      const stones = plantShoreBoulders(data, sampler)
      const boulders = stones.filter(s => s.kind === 0)
      const solids = stones.filter(s => s.solid)
      const cobbles = stones.filter(s => s.kind === 1)

      expect(boulders.length, `seed ${seed} rev-2 boulders`).toBeGreaterThanOrEqual(50)
      expect(solids.length, `seed ${seed} rev-2 solids`).toBeGreaterThanOrEqual(30)
      expect(solids.length, `seed ${seed} rev-2 solid cap`).toBeLessThanOrEqual(SHORE_SOLID_CAP)
      expect(cobbles.length, `seed ${seed} rev-2 cobbles`).toBeGreaterThanOrEqual(50)

      // Stones span multiple elevated lakes (waterY > 5 m) and never sit mis-anchored at y = 0.
      const distinctElevs = new Set(boulders.map(s => Math.round((s.waterY ?? 0) * 10) / 10))
      expect(distinctElevs.size, `seed ${seed} multi-lake elevations`).toBeGreaterThanOrEqual(3)
      for (const s of stones) {
        const wy = s.waterY ?? 0
        expect(wy, `seed ${seed} elevated lake waterY`).toBeGreaterThan(5)
        const h = sampler.heightAt(s.x, s.z)
        expect(h, `seed ${seed} stone above lake bed`).toBeGreaterThanOrEqual(wy - 2.6)
        expect(h, `seed ${seed} stone within shore bank of its lake`).toBeLessThanOrEqual(wy + 8.1)
        expect(s.y - s.sy, `seed ${seed} stone grounded`).toBeLessThanOrEqual(h + 0.15)
      }

      // One shader for every stone drawn and one for every shadow, so none is built in view.
      const shore = new ShoreBoulders(new THREE.Scene())
      try {
        shore.rebuild(stones, data.size)
        const all = [...shore.precompileMeshes()], arr = all.filter(m => !m.castShadow), casters = all.filter(m => m.castShadow)
        expect(arr.length).toBeGreaterThanOrEqual(8)
        expect(arr.length).toBeLessThanOrEqual(14)
        expect(new Set(arr.map(m => m.material)).size).toBe(1)
        expect(casters.length).toBe(new Set(boulders.map(s => s.form)).size)
        expect(new Set(casters.map(m => m.material)).size).toBe(1)
        expect(arr[0].geometry.getAttribute('aStoneWaterY')).toBeDefined()
        expect(validateShaderMesh(arr[0])).toEqual([])
      } finally {
        shore.dispose()
      }
    }
  })
})
