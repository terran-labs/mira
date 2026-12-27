// The Badlands' native plants (#864). Each test is named for the bug a player would meet.
import * as THREE from 'three/webgpu'
import { afterAll, describe, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { presetCell } from '../../src/core/quality'
import { curveParam, updateCurve } from '../../src/world/curve'
import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { BadlandsFlora } from '../../src/world/terrain/badlandsFlora/BadlandsFlora'
import { createGrove, plantMatrix } from '../../src/world/terrain/badlandsFlora/grove'
import { badlandsFloraReach, badlandsFloraTriangles } from '../../src/world/terrain/badlandsFlora/params'
import { growPlant, type Tier } from '../../src/world/terrain/badlandsFlora/plants'
import { ARRIVAL_CLEAR, arrivalFrame, badlandsPlantSites, KINDS, LANE, PAD_CLEAR, SHAPE, type PlantSite } from '../../src/world/terrain/badlandsFlora/sites'
import { SEA_LEVEL } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { validateShaderMesh } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
const worlds = new Map<number, { sampler: HeightSampler; sites: PlantSite[] }>()
function world(seed: number) {
  let w = worlds.get(seed)
  if (!w) {
    applyPlanet('badlands', seed)
    snapSeaLevel()
    const data = sharedTerrain(seed, { ...currentTerrainSettings(), livingArrival: 1 }), sampler = new HeightSampler(data)
    worlds.set(seed, w = { sampler, sites: badlandsPlantSites(data, sampler) })
  }
  return w
}
/** Names of the plants a rule refuses, a few of them, so a failure says which and where. */
const broken = (sites: readonly PlantSite[], bad: (p: PlantSite) => boolean) =>
  sites.filter(bad).slice(0, 4).map(p => `${p.kind} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`)

describe('Badlands native plants (#864)', () => {
  afterAll(() => worlds.clear())

  it('a player never finds a plant in a pad, the arrival lane, a road, a base, a river or lava', () => {
    for (const seed of SEEDS) {
      const { sampler, sites } = world(seed), { data } = sampler, a = arrivalFrame(sampler), half = data.size / 2
      const gap = (p: PlantSite, d: { x: number; z: number }) => Math.hypot(wrapDelta(d.x, p.x, data.size), wrapDelta(d.z, p.z, data.size)) - p.radius
      expect(broken(sites, p => gap(p, a) < ARRIVAL_CLEAR[p.kind] - 1e-6 || data.layout.spawns.some(s => Math.hypot(wrapDelta(s.x, a.x, data.size), wrapDelta(s.z, a.z, data.size)) > 1 && gap(p, s) < (SHAPE[p.kind].tall ? PAD_CLEAR.tall : PAD_CLEAR.low) - 1e-6)), `${seed} pad`).toEqual([])
      expect(broken(sites, p => {
        const dx = wrapDelta(a.x, p.x, data.size), dz = wrapDelta(a.z, p.z, data.size), along = dx * a.fx + dz * a.fz
        return along > 0 && along < LANE.length && Math.abs(dx * a.fz - dz * a.fx) - p.radius < LANE.half - 1e-6
      }), `${seed} lane`).toEqual([])
      expect(broken(sites, p => {
        const cell = (v: number) => Math.min(data.resolution - 1, Math.max(0, Math.round((v + half) / data.cell)))
        return data.roadDist[cell(p.z) * data.resolution + cell(p.x)] < ROAD_FLAT_HALF + p.radius
      }), `${seed} road`).toEqual([])
      // What a base stands on: its decks, domes and roads. The ground between them is open (#1200).
      const parts = (data.spaceBases ?? []).flatMap(b => spaceBaseDiscs(b))
      expect(broken(sites, p => parts.some(d => gap(p, d) < d.r)), `${seed} base`).toEqual([])
      expect(broken(sites, p => data.lava.rivers.some(r => gap(p, r.pool) < r.pool.radius || distanceToPolyline(r.points, false, p.x, p.z) - p.radius < r.width / 2)
        || data.lava.pools.some(l => gap(p, l) < l.radius) || (!!data.lava.lake && gap(p, data.lava.lake) < data.lava.lake.radius)), `${seed} liquid`).toEqual([])
    }
  })

  it('no plant grows through another one', () => {
    for (const seed of SEEDS) {
      const { sampler, sites } = world(seed), size = sampler.data.size, cell = 16, buckets = new Map<string, PlantSite[]>(), bad: string[] = []
      const n = Math.round(size / cell), at = (v: number, o = 0) => ((Math.floor((v + size / 2) / cell) + o) % n + n) % n
      for (const p of sites) {
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of buckets.get(`${at(p.x, i)},${at(p.z, j)}`) ?? [])
          if (Math.hypot(wrapDelta(p.x, q.x, size), wrapDelta(p.z, q.z, size)) < p.radius + q.radius) bad.push(`${p.kind} and ${q.kind} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`)
        const k = `${at(p.x)},${at(p.z)}`
        buckets.set(k, [...(buckets.get(k) ?? []), p])
      }
      expect(Math.max(...sites.map(p => p.radius)) * 2, `${seed} widest pair fits the search`).toBeLessThan(cell)
      expect(bad.slice(0, 4), `${seed}`).toEqual([])
    }
  })

  it('no plant floats, drowns or has a broken position', () => {
    for (const seed of SEEDS) {
      const { sampler, sites } = world(seed)
      expect(broken(sites, p => !Object.values(p).every(v => typeof v === 'string' || Number.isFinite(v))), `${seed} finite`).toEqual([])
      expect(broken(sites, p => {
        const ground = sampler.heightAt(p.x, p.z)
        return p.y > ground || p.y < ground - SHAPE[p.kind].height * p.scale * .35
      }), `${seed} on the ground`).toEqual([])
      expect(broken(sites, p => sampler.heightAt(p.x, p.z) <= lavaSurfaceAt(sampler.data.lava, p.x, p.z, SEA_LEVEL)), `${seed} dry`).toEqual([])
    }
  })

  it('no plant on a slope has a side of its foot hanging in the air', () => {
    const m = new THREE.Matrix4(), p = new THREE.Vector3()
    for (const seed of SEEDS) {
      const { sampler, sites } = world(seed)
      expect(broken(sites, s => {
        // Trees stand on their bole; a shrub, a rosette and a cactus touch the ground across half their width.
        const foot = SHAPE[s.kind].trunk?.radius ?? SHAPE[s.kind].radius * .5
        plantMatrix(s, s.x, s.z, 1, m)
        // Every model goes on for at least 6 cm below its own zero, so less than that is never seen.
        for (let i = 0; i < 8; i++) {
          p.set(Math.cos(i * Math.PI / 4) * foot, 0, Math.sin(i * Math.PI / 4) * foot).applyMatrix4(m)
          if (p.y > sampler.heightAt(p.x, p.z) + .06) return true
        }
        return false
      }), `${seed}`).toEqual([])
    }
  })

  it('a player who arrives sees living plants ahead', () => {
    for (const seed of SEEDS) {
      const { sampler, sites } = world(seed), a = arrivalFrame(sampler), size = sampler.data.size
      const ahead = sites.filter(p => {
        const dx = wrapDelta(a.x, p.x, size), dz = wrapDelta(a.z, p.z, size), r = Math.hypot(dx, dz)
        return r < 110 && (dx * a.fx + dz * a.fz) / r > Math.SQRT1_2
      })
      expect(ahead.length, `${seed}`).toBeGreaterThan(0)
      // Both sides of the lane have a tree with sage and a flower near it, not one side only. A base's landing may push the tree on (#1119).
      for (const side of [-1, 1]) {
        const near = new Set(sites.filter(p => {
          const dx = wrapDelta(a.x, p.x, size), dz = wrapDelta(a.z, p.z, size), along = dx * a.fx + dz * a.fz, off = (dz * a.fx - dx * a.fz) * side - LANE.half
          return Math.hypot(dx, dz) < (SHAPE[p.kind].tall ? 104 : 62) && along > 12 && off > 0
        }).map(p => p.kind))
        expect([near.has('cottonwood') || near.has('juniper'), near.has('sage'), near.has('soapweed') || near.has('pear')], `${seed} side ${side}: tree, sage, accent`).toEqual([true, true, true])
      }
    }
  })

  it('two players in one world get the same solid trunks, and homes given to the planner stay clear', () => {
    const { sampler, sites } = world(373048)
    expect(badlandsPlantSites(sampler.data, sampler)).toEqual(sites)
    const home = { x: sites[0].x, z: sites[0].z, radius: 4.5 }
    const moved = badlandsPlantSites(sampler.data, sampler, [home]), size = sampler.data.size
    expect(moved.length).toBeGreaterThan(0)
    expect(broken(moved, p => Math.hypot(wrapDelta(home.x, p.x, size), wrapDelta(home.z, p.z, size)) < home.radius + p.radius)).toEqual([])
  })

  it('every model is whole, stays inside its own clearance and gets cheaper with distance', () => {
    for (const kind of KINDS) {
      let last = Infinity
      for (const tier of [0, 1, 2] as Tier[]) {
        const g = growPlant(kind, tier), p = g.getAttribute('position'), label = `${kind} ${tier}`
        for (const name of Object.keys(g.attributes)) expect(Array.from(g.getAttribute(name).array).every(Number.isFinite), `${label} ${name}`).toBe(true)
        let reach = 0, low = Infinity
        for (let i = 0; i < p.count; i++) { reach = Math.max(reach, Math.hypot(p.getX(i), p.getZ(i))); low = Math.min(low, p.getY(i)) }
        expect(reach, label).toBeLessThanOrEqual(SHAPE[kind].radius + 1e-4)
        expect(low, `${label} is rooted`).toBeLessThanOrEqual(-.06)
        expect(g.index!.count, label).toBeLessThan(last)
        last = g.index!.count
        g.dispose()
      }
    }
  })

  it('a flight through the upper trunk hits both cottonwood and juniper', async () => {
    await initPhysics()
    const sim = createWorld(0)
    const grove = createGrove(new THREE.Scene(), world(373048).sampler, [], sim)!
    try {
      for (const kind of ['cottonwood', 'juniper'] as const) {
        const p = grove.sites.find(s => s.kind === kind)!
        const model = growPlant(kind, 0)
        model.computeBoundingBox()
        const top = model.boundingBox!.max.y * p.scale
        model.dispose()
        grove.syncColliders(p.x, p.z)
        sim.step()
        const ray = new RAPIER.Ray({ x: p.x, y: p.y + top * .9, z: p.z + 1 }, { x: 0, y: 0, z: -1 })
        expect(sim.castRay(ray, 2, true), kind).not.toBeNull()
      }
    } finally {
      grove.dispose()
      sim.free()
    }
  })

  it('plants stay within their triangle and draw budgets, sway only while time runs, and leave nothing behind', () => {
    const { sampler } = world(373048), scene = new THREE.Scene(), a = arrivalFrame(sampler)
    const saved = [badlandsFloraTriangles.value, badlandsFloraReach.value]
    const grove = createGrove(scene, sampler)!
    try {
      const camera = new THREE.PerspectiveCamera(65, 16 / 9, .1, 4000), y = sampler.heightAt(a.x, a.z) + 3
      camera.position.set(a.x, y, a.z)
      camera.lookAt(a.x + a.fx * 50, y, a.z + a.fz * 50)
      grove.update(0, camera)
      const flat = grove.stats.plants
      // On the round planet, as in the game: a flat world draws plants the horizon would hide.
      curveParam.value = .71
      updateCurve(camera.position, sampler.data.size)
      for (const [triangles, reach] of [[45000, 1], [24000, .6]]) {
        badlandsFloraTriangles.value = triangles
        badlandsFloraReach.value = reach
        grove.update(0, camera)
        expect(grove.stats.plants).toBeGreaterThan(0)
        expect(grove.stats.triangles).toBeLessThanOrEqual(triangles)
        expect(grove.stats.draws).toBeLessThanOrEqual(8)
        console.log(`arrival, ${triangles} allowed at reach ${reach}: ${JSON.stringify(grove.stats)}`)
      }
      // The bug: on the round planet every plant was judged by where the curve puts a point near the
      // world's middle, so with the pad 830 m from it the whole world stood empty.
      badlandsFloraTriangles.value = saved[0]
      badlandsFloraReach.value = saved[1]
      grove.update(0, camera)
      expect(grove.stats.plants, 'plants seen on the round planet').toBeGreaterThan(flat * .25)
      curveParam.value = curveParam.def.default
      updateCurve(new THREE.Vector3(), sampler.data.size)
      const still = grove.clocks()
      grove.update(0, camera)
      expect(grove.clocks()).toEqual(still)
      grove.update(1 / 60, camera)
      expect(grove.clocks()).not.toEqual(still)
    } finally {
      grove.dispose()
      badlandsFloraTriangles.value = saved[0]
      badlandsFloraReach.value = saved[1]
    }
    expect(scene.children.length).toBe(0)
  })

  it('the graphics levels keep the phone and desktop allowances the plants were approved with', () => {
    expect(presetCell('flora.badlandsTriangles', 3, 'desktop')).toBeLessThanOrEqual(90000)
    expect(presetCell('flora.badlandsTriangles', 2, 'mobile')).toBeLessThanOrEqual(25000)
  })

  it('the plants draw at all: their shader is valid on WebGPU and WebGL', () => {
    const { sampler } = world(373048), scene = new THREE.Scene(), grove = createGrove(scene, sampler)!
    try {
      const [mesh] = grove.precompileMeshes(new THREE.PerspectiveCamera())
      expect(validateShaderMesh(mesh)).toEqual([])
    } finally { grove.dispose() }
  })

  it('with the setting off, or on another world, nothing is loaded or drawn', async () => {
    const { sampler } = world(373048)
    for (const change of [{ livingArrival: 0 }, { look: 0 }]) {
      const scene = new THREE.Scene()
      const quiet = new HeightSampler({ ...sampler.data, settings: { ...sampler.data.settings, livingArrival: 1, ...change } })
      const flora = new BadlandsFlora(scene, quiet, new THREE.PerspectiveCamera(), () => true, () => [])
      let yields = 0
      await flora.warmCpuDuringBatch(async () => { yields++ })
      flora.update(1 / 60)
      expect(scene.children.length).toBe(0)
      expect([...flora.precompileMeshes()].length).toBe(0)
      expect(flora.colliderCount()).toBe(0)
      expect(yields).toBe(0)
      flora.dispose()
    }
  })
})
