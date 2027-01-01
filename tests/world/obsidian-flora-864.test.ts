import * as T from 'three/webgpu'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { obsidianFloraBudget, obsidianFloraDensity, obsidianFloraReach } from '../../shared/obsidianFloraParams'
import { params } from '../../shared/params'
import { lavaBankMargin, lavaBankStyle } from '../../shared/previewParams'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { presetFor } from '../../src/core/quality'
import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import { plateClearings, singerClearings } from '../../src/world/chime/sites'
import { plantsLeaveBareForTortoises } from '../../src/world/creatures/volcanicFauna/leaveBare'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { nearEnclosurePlan } from '../../src/world/terrain/caves/enclosurePlan'
import { shadowQuality } from '../../src/world/sky/skyParams'
import { FIRE_BANK_MARGIN, fireRadius, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { bankAt, bankMarginNow } from '../../src/world/terrain/lavaBanks'
import { glassRichness } from '../../src/world/terrain/obsidianFlora/country'
import { createObsidianGrove, obsidianGroveSteps } from '../../src/world/terrain/obsidianFlora/grove'
import { ObsidianFlora } from '../../src/world/terrain/obsidianFlora/ObsidianFlora'
import { emberSprouts } from '../../src/world/terrain/obsidianFlora/sprouts'
import { growPlant } from '../../src/world/terrain/obsidianFlora/plants'
import {
  ARRIVAL_CLEAR, LANE_HALF, LANE_LENGTH, LAVA_CLEAR, MOSS_COVERS, OBSIDIAN_KINDS, OBSIDIAN_SHAPE, PAD_CLEAR_LOW, PAD_CLEAR_TALL, SPOT_CLEAR,
  arrivalForward, obsidianPlantSites,
} from '../../src/world/terrain/obsidianFlora/sites'
import { ROOT_SOIL } from '../../src/world/terrain/regionalGeology'
import { FIRE_DRAWN_SOIL, volcanicSoilShareAt } from '../../src/world/terrain/surface'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { TERRAIN_PARAM_IDS, currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { validateShaderMesh } from '../lib/shaderScope'
import { animalGround } from './firePlants'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1]
/** Obsidian is a region of the Fire world (#1093); `obsidian` is a world saved with the old look. */
type Planet = 'obsidian' | 'volcanic' | 'alpine'
/** Fire worlds whose tortoises live where the glass would grow. */
const HERD_ON_GLASS = [982014, 7]
const WORLDS: [Planet, number][] = [['obsidian', 373048], ['obsidian', 1], ['volcanic', 373048], ['volcanic', 7]]
function world(seed: number, share = 1, planet: Planet = 'obsidian') {
  applyPlanet(planet, seed)
  params.set(obsidianFloraDensity.def.id, share)
  snapSeaLevel()
  return new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
}
/** What Fire's own forest needs to know of the lava to stand where it stands in the game. */
function fireGround(sampler: HeightSampler) {
  const { lava, size } = sampler.data
  return {
    liquid: (x: number, z: number) => lavaSurfaceAt(lava, x, z, 0),
    banks: {
      worldSize: size, strips: lava.rivers.map(r => ({ points: r.points, half: r.width / 2 })),
      discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])],
    },
  }
}
function fireForest(sampler: HeightSampler) {
  const { liquid, banks } = fireGround(sampler)
  return fireSites(sampler, liquid, banks).map(p => ({ x: p.x, z: p.z, radius: fireRadius(p.kind, p.scale) }))
}
afterAll(() => {
  for (const p of [obsidianFloraDensity, lavaBankMargin, lavaBankStyle, obsidianFloraReach, obsidianFloraBudget, shadowQuality]) params.set(p.def.id, p.def.default)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('the shapes', () => {
  it('stay inside the room the placement keeps for them, so no crown grows through its neighbour', () => {
    for (const kind of OBSIDIAN_KINDS) for (const tier of [0, 1, 2] as const) {
      const geo = growPlant(kind, tier), p = geo.getAttribute('position')
      let reach = 0
      for (let i = 0; i < p.count; i++) reach = Math.max(reach, Math.hypot(p.getX(i), p.getZ(i)))
      expect(reach, `${kind} ${tier}`).toBeLessThanOrEqual(OBSIDIAN_SHAPE[kind].radius)
      expect(geo.boundingBox!.max.y, `${kind} ${tier}`).toBeLessThanOrEqual(OBSIDIAN_SHAPE[kind].height)
      // Rooted under the ground.
      expect(geo.boundingBox!.min.y, `${kind} ${tier}`).toBeLessThan(0)
      for (const name of ['position', 'normal', 'pigment', 'flesh'])
        expect((geo.getAttribute(name).array as Float32Array).every(Number.isFinite), `${kind} ${tier} ${name}`).toBe(true)
      geo.dispose()
    }
  })
})

describe('the lights after dark', () => {
  /** Light over all of a shape, and its area. surface.ts cubes a reed's rings and takes a globe's coals (below 0) as they are. */
  const light = (geo: T.BufferGeometry) => {
    const at = geo.getAttribute('position'), flesh = geo.getAttribute('flesh'), index = geo.index!.array
    const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3()
    let given = 0, area = 0
    for (let i = 0; i < index.length; i += 3) {
      a.fromBufferAttribute(at, index[i]); b.fromBufferAttribute(at, index[i + 1]).sub(a); c.fromBufferAttribute(at, index[i + 2]).sub(a)
      const [u, v, w] = [0, 1, 2].map(k => flesh.getY(index[i + k])), own = b.cross(c).length() / 2
      area += own
      // The mean of a line's cube over a triangle, from its three corners.
      given += own * (u < 0 || v < 0 || w < 0 ? -(u + v + w) / 3
        : (u ** 3 + v ** 3 + w ** 3 + u * u * (v + w) + v * v * (u + w) + w * w * (u + v) + u * v * w) / 10)
    }
    return { given, area }
  }
  it('are small parts of a plant and as bright in all three shapes, so no stand glows whole or goes out as a player nears it', () => {
    for (const kind of OBSIDIAN_KINDS) {
      const shapes = ([0, 1, 2] as const).map(tier => light(growPlant(kind, tier)))
      for (const [tier, { given, area }] of shapes.entries()) {
        expect(given / area, `${kind} ${tier} lit`).toBeLessThan(0.15)
        expect(Math.abs(given - shapes[0].given), `${kind} ${tier} against near`).toBeLessThanOrEqual(shapes[0].given * 0.1)
      }
    }
  })
})

describe.each(WORLDS)('%s, seed %i', (planet, seed) => {
  let sampler: HeightSampler
  let sites: ReturnType<typeof obsidianPlantSites>, forest: ReturnType<typeof fireForest>
  beforeAll(() => {
    sampler = world(seed, 1, planet)
    forest = fireForest(sampler)
    sites = obsidianPlantSites(sampler.data, sampler, [], forest)
  })

  it('gives every player the same plants, of every kind', () => {
    expect(obsidianPlantSites(sampler.data, sampler, [], forest)).toEqual(sites)
    expect(new Set(sites.map(s => s.kind)).size).toBe(OBSIDIAN_KINDS.length)
  })

  it('never stands a plant on a pad, in the arrival lane, on a road or base, in lava or on its banks', () => {
    const { data } = sampler, start = materializationPointOf(sampler), f = arrivalForward(start.heading)
    const banks = {
      worldSize: data.size, strips: data.lava.rivers.map(r => ({ points: r.points, half: r.width / 2 })),
      discs: [...data.lava.pools, ...(data.lava.lake ? [data.lava.lake] : [])],
    }
    const hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    const wrong: string[] = [], parts = (data.spaceBases ?? []).flatMap(b => spaceBaseDiscs(b))
    const spots = (data.spaceBases ?? []).flatMap(b => b.featured?.spots ?? [])
    for (const s of sites) {
      const low = s.kind === 'fern' || s.kind === 'moss', at = `${s.kind} ${s.x.toFixed(1)} ${s.z.toFixed(1)}`
      for (const pad of [start, ...data.layout.spawns]) {
        const clear = wrapDistance(pad.x, pad.z, start.x, start.z, data.size) < 1 ? ARRIVAL_CLEAR : low ? PAD_CLEAR_LOW : PAD_CLEAR_TALL
        if (wrapDistance(pad.x, pad.z, s.x, s.z, data.size) < clear + s.radius - 1e-6) wrong.push(`${at} pad`)
      }
      const dx = wrapDelta(start.x, s.x, data.size), dz = wrapDelta(start.z, s.z, data.size)
      const along = dx * f.x + dz * f.z, side = Math.abs(dx * f.z - dz * f.x)
      if (along > 0 && along < LANE_LENGTH && side < LANE_HALF + s.radius - 1e-6) wrong.push(`${at} lane`)
      const ix = Math.min(data.resolution - 1, Math.round((s.x + data.size / 2) / data.cell))
      const iz = Math.min(data.resolution - 1, Math.round((s.z + data.size / 2) / data.cell))
      if (data.roadDist[iz * data.resolution + ix] < ROAD_FLAT_HALF + s.radius) wrong.push(`${at} road`)
      if (parts.some(d => wrapDistance(d.x, d.z, s.x, s.z, data.size) < d.r + s.radius)) wrong.push(`${at} base`)
      if (spots.some(p => wrapDistance(p.x, p.z, s.x, s.z, data.size) < SPOT_CLEAR + s.radius)) wrong.push(`${at} where a friend is set down`)
      if (nearEnclosurePlan(data, s.x, s.z, s.radius)) wrong.push(`${at} cave`)
      if (bankAt(banks, s.x, s.z, LAVA_CLEAR + s.radius - 1e-3, hit)) wrong.push(`${at} lava`)
    }
    expect(wrong).toEqual([])
  })

  it('stands every plant whole on dry ground, and none through another', () => {
    const { data } = sampler, wrong: string[] = []
    const cells = new Map<string, typeof sites>()
    for (const s of sites) {
      if (![s.x, s.y, s.z, s.scale, s.tall, s.yaw, s.radius, s.leanX, s.leanZ, s.tint].every(Number.isFinite)) wrong.push('not a number')
      if (s.y !== sampler.heightAt(s.x, s.z) || s.y <= 1) wrong.push(`${s.kind} at ${s.y}`)
      const cx = Math.floor(s.x / 4), cz = Math.floor(s.z / 4)
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of cells.get(`${cx + i} ${cz + j}`) ?? [])
        if (wrapDistance(o.x, o.z, s.x, s.z, data.size) < o.radius + s.radius) wrong.push(`${o.kind} through ${s.kind}`)
      const key = `${cx} ${cz}`
      cells.set(key, [...cells.get(key) ?? [], s])
    }
    expect(wrong).toEqual([])
  })

  it('roots every tree and understory plant in ash, including the gardens inside obsidian country', () => {
    const roots = [...sites, ...forest]
    const { trees } = sampler.data
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      if (trees[i + 4] !== SPECIES.crystal) roots.push({ x: trees[i], z: trees[i + 2], radius: 0 })
    }
    expect(roots.length).toBeGreaterThan(0)
    expect(roots.filter(p => !(volcanicSoilShareAt(sampler, p.x, p.z) >= (sampler.data.settings.look === 0 ? FIRE_DRAWN_SOIL : ROOT_SOIL)))).toEqual([])
  })

  it('keeps the native plants in their province and clear of Fire trees and ferns', () => {
    const { size, settings } = sampler.data, wrong: string[] = []
    for (const s of sites) {
      if (!(glassRichness(settings.look, s.x, s.z, size) > 0)) wrong.push(`${s.kind} outside obsidian country`)
      if (forest.some(o => wrapDistance(o.x, o.z, s.x, s.z, size) < o.radius + s.radius)) wrong.push(`${s.kind} through a Fire plant`)
    }
    expect(wrong).toEqual([])
    expect(forest.length > 0).toBe(planet === 'volcanic')
  })

  if (planet === 'volcanic') it("leaves the Chime's plates readable and its two walking paths bare", () => {
    const { data } = sampler, bare = [...plateClearings(data), ...singerClearings(data)]
    expect(bare.length).toBeGreaterThan(0)
    const wide = (s: typeof sites[number]) => s.kind === 'moss' ? s.scale * MOSS_COVERS : s.radius
    expect(sites.filter(s => bare.some(c => wrapDistance(s.x, s.z, c.x, c.z, data.size) < c.radius + wide(s)))).toEqual([])
  })

  if (planet === 'volcanic') it('lays moss between the ember sprouts, so none comes up through a cushion', () => {
    const ground = fireGround(sampler), scene = new T.Scene(), grove = createObsidianGrove(scene, sampler, [], ground)!
    const sprouting = emberSprouts(sampler, ground.banks), moss = grove.sites.filter(s => s.kind === 'moss')
    expect(moss.length).toBeGreaterThan(0)
    expect(moss.filter(s => sprouting(s.x, s.z, s.scale * MOSS_COVERS)).length).toBe(0)
    grove.dispose()
  })

  if (planet === 'obsidian') it('opens onto a garden where the arrival lane meets soil', () => {
    const start = materializationPointOf(sampler), f = arrivalForward(start.heading)
    const seen = sites.filter(s => {
      const dx = wrapDelta(start.x, s.x, sampler.data.size), dz = wrapDelta(start.z, s.z, sampler.data.size)
      const along = dx * f.x + dz * f.z, side = Math.abs(dx * f.z - dz * f.x)
      return along > 0 && along < LANE_LENGTH && side < 45
    })
    expect(seen.length).toBeGreaterThan(0)
  })
})

describe('two friends in one world', () => {
  it('have the same plants in the same places when one keeps wider lava banks bare: some are hidden, none is moved', () => {
    // Many trees must stand by the lava here. On a world with one or two, any change of the ground empties the sample.
    const sampler = world(29, 1, 'volcanic'), ground = fireGround(sampler), hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    const mine = () => {
      const grove = createObsidianGrove(new T.Scene(), sampler, [], ground)!, glass = [...grove.sites]
      grove.dispose()
      return { fire: fireSites(sampler, ground.liquid, ground.banks).map(p => ({ ...p, radius: fireRadius(p.kind, p.scale) })), glass }
    }
    const usual = mine()
    params.set(lavaBankStyle.def.id, 3); params.set(lavaBankMargin.def.id, 2)
    const wide = mine(), margin = bankMarginNow()
    for (const p of [lavaBankMargin, lavaBankStyle]) params.set(p.def.id, p.def.default)
    for (const forest of ['fire', 'glass'] as const) {
      const kept = new Set(wide[forest].map(p => JSON.stringify(p))), all = usual[forest].map(p => JSON.stringify(p))
      expect([...kept].filter(p => !all.includes(p)), `${forest} moved`).toEqual([])
      expect(usual[forest].filter((p, i) => !kept.has(all[i]) && !bankAt(ground.banks, p.x, p.z, margin + p.radius, hit)), `${forest} hidden away from the lava`).toEqual([])
      expect(wide[forest].filter(p => bankAt(ground.banks, p.x, p.z, margin + p.radius, hit)), `${forest} left standing by the lava`).toEqual([])
    }
    expect(wide.fire.length).toBeLessThan(usual.fire.length)
  })

  it('keep the rest of the glass country when something stands in the way of one plant', () => {
    const sampler = world(7, 1, 'volcanic'), { data } = sampler, forest = fireForest(sampler), start = materializationPointOf(sampler)
    const before = obsidianPlantSites(data, sampler, [], forest)
    const p = before.find(s => wrapDistance(s.x, s.z, start.x, start.z, data.size) > 300)!
    const after = obsidianPlantSites(data, sampler, [], [...forest, { x: p.x, z: p.z, radius: 1 }])
    const away = (sites: typeof before) => sites.filter(s => wrapDistance(s.x, s.z, p.x, p.z, data.size) > 60)
    expect(after).not.toContainEqual(p)
    expect(away(after)).toEqual(away(before))
  })
})

// Fire's tortoises may live on the glass beside the start (#863), and Fire's own forest is planned before both.
describe.each(HERD_ON_GLASS)('the herd on Fire %i', seed => {
  it('walks through no plant of the glass, and none stands before it so high that it hides the herd', () => {
    const sampler = world(seed, 1, 'volcanic'), { data } = sampler, ground = fireGround(sampler), clear = animalGround(data)
    const forest = fireSites(sampler, ground.liquid, ground.banks, FIRE_BANK_MARGIN).map(fireFootprint)
    const bare = plantsLeaveBareForTortoises(data, sampler, 0, clear, forest)
    /** Plants that reach into the circles and are too high for them, as wide and as high as they are drawn. */
    const wrong = (animals?: { clear: typeof clear; sea: number }) => {
      const grove = createObsidianGrove(new T.Scene(), sampler, [], { ...ground, animals })!
      const found = grove.sites.filter(s => bare.some(c =>
        wrapDistance(s.x, s.z, c.x, c.z, data.size) < c.radius + OBSIDIAN_SHAPE[s.kind].radius * s.scale &&
        OBSIDIAN_SHAPE[s.kind].height * s.scale * s.tall > c.under))
      grove.dispose()
      return found.map(s => `${s.kind} at ${s.x.toFixed(1)} ${s.z.toFixed(1)}`)
    }
    // Glass paths may already be empty. Put a clearance on a real root as a positive control.
    const plant = obsidianPlantSites(data, sampler)[0]
    expect(plant).toBeDefined()
    const herd = [{ x: plant.x, z: plant.z, radius: 2, under: 0 }]
    const kept = obsidianPlantSites(data, sampler, [], [], undefined, herd)
    expect(kept.some(s => wrapDistance(s.x, s.z, plant.x, plant.z, data.size) < 2)).toBe(false)
    expect(bare.length).toBeGreaterThan(0)
    expect(wrong({ clear, sea: 0 })).toEqual([])
  })
})

describe('the setting', () => {
  it('loads nothing on a world with no obsidian country', async () => {
    const sampler = world(1, 1, 'alpine'), scene = new T.Scene()
    expect(obsidianPlantSites(sampler.data, sampler)).toEqual([])
    const flora = new ObsidianFlora(scene, sampler, new T.PerspectiveCamera(), () => true, () => [])
    flora.rebuild()
    flora.update(1 / 60)
    await flora.warmCpuDuringBatch(async () => {})
    expect([...flora.precompileMeshes()].length).toBe(0)
    expect(scene.children.length).toBe(0)
    flora.dispose()
  })

  // They are planned and built over many frames (#866), and a player may leave the world, or change it, in any of them.
  it('takes back what was begun when the world goes away, and plants the next one whole', async () => {
    const sampler = world(7, 1, 'volcanic'), scene = new T.Scene(), ground = fireGround(sampler)
    const steps = obsidianGroveSteps(scene, sampler, [], ground)
    expect(steps.next().done).toBe(false)
    expect(scene.children[0].children.map(mesh => mesh.visible)).toEqual([false, false])
    steps.return(null)
    expect(scene.children.length).toBe(0)

    const flora = new ObsidianFlora(scene, sampler, new T.PerspectiveCamera(), () => true, () => [], () => ground)
    flora.prepareEntryMaterials()
    await vi.waitFor(() => expect(scene.children.length).toBe(1), { timeout: 20_000, interval: 1 })
    // A quality draw can arrive first. It cannot stand in for the main target.
    const alternate = [...flora.precompileQualityMeshes()]
    expect(alternate.map(mesh => mesh.castShadow)).toEqual([true, false])
    expect([...flora.precompileReliefMeshes()]).toEqual(alternate)
    const primary = vi.fn(() => [...flora.precompileLongestMeshes()])
    await flora.warmCovered({ draw: primary, yieldFrame: async () => {} })
    expect(primary).toHaveBeenCalledOnce()
    expect(primary.mock.results[0].value).toEqual(alternate)
    flora.rebuild()
    expect(scene.children.length).toBe(0)
    // The first world sweep can run before the sliced build has a mesh to submit.
    flora.prepareCoveredDraw()
    expect([...flora.precompileMeshes()]).toHaveLength(0)
    const draw = vi.fn(() => [...flora.precompileMeshes()])
    const warm = { draw, yieldFrame: async () => {} }
    await flora.warmCovered(warm)
    expect(draw.mock.results[0].value).toHaveLength(2)
    await flora.warmCovered(warm)
    expect(draw).toHaveBeenCalledTimes(1)
    await flora.warmCpuDuringBatch(async () => {})
    expect(scene.children[0].children.length).toBeGreaterThan(2)
    expect([...flora.precompileMeshes()]).toEqual(draw.mock.results[0].value)
    expect(scene.children.length).toBe(1)
    expect([...flora.precompileMeshes()].length).toBe(2)
    flora.dispose()
    expect(scene.children.length).toBe(0)
  })

  // As a setting of the terrain it made the whole world again for everybody at each step, seated them anew and ended their race.
  it('takes plants away and brings them back in play, with the same ground and nothing built', () => {
    expect(TERRAIN_PARAM_IDS.has(obsidianFloraDensity.def.id)).toBe(false)
    const sampler = world(7, 0, 'volcanic'), grove = createObsidianGrove(new T.Scene(), sampler, [], fireGround(sampler))!, { size } = sampler.data
    const goes = grove.sites.find(s => s.turn >= 0.5 && grove.sites.some(o => o.turn < 0.5 && wrapDistance(s.x, s.z, o.x, o.z, size) < 40))!
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 3000), matrix = new T.Matrix4(), parts = [...grove.group.children]
    camera.position.set(goes.x, goes.y + 12, goes.z)
    camera.lookAt(goes.x, goes.y, goes.z)
    camera.updateMatrixWorld()
    const drawn = (share: number) => {
      params.set(obsidianFloraDensity.def.id, share)
      grove.update(1 / 60, camera)
      return (parts as T.InstancedMesh[]).flatMap(mesh => Array.from({ length: mesh.count }, (_, i) => {
        mesh.getMatrixAt(i, matrix)
        const [x, z] = [matrix.elements[12], matrix.elements[14]]
        return grove.sites.find(s => Math.abs(wrapDelta(s.x, x, size)) < 0.01 && Math.abs(wrapDelta(s.z, z, size)) < 0.01)!
      }))
    }
    expect(drawn(0)).toEqual([])
    const full = drawn(1), half = drawn(0.5)
    expect(full).toContain(goes)
    expect(half.length).toBeGreaterThan(0)
    expect(half.filter(s => !(s.turn < 0.5)), 'left standing').toEqual([])
    expect(drawn(1)).toEqual(full)
    expect(grove.group.children).toEqual(parts)
    grove.dispose()
  })
})

describe('the arrival view', () => {
  it('keeps to the triangles and draws a desktop at High and a phone at Medium can afford', () => {
    for (const seed of SEEDS) {
      const sampler = world(seed), scene = new T.Scene()
      const grove = createObsidianGrove(scene, sampler, [])!
      const start = materializationPointOf(sampler), f = arrivalForward(start.heading)
      for (const [level, profile, triangles, draws, aspect] of [[3, 'desktop', 90000, 9, 16 / 9], [2, 'mobile', 25000, 9, 9 / 19]] as const) {
        const preset = presetFor(level, profile)
        for (const p of [obsidianFloraReach, obsidianFloraBudget, shadowQuality]) params.set(p.def.id, preset[p.def.id] as number)
        const camera = new T.PerspectiveCamera(60, aspect, 0.1, 3000)
        camera.position.set(start.x - f.x * 8, start.y + 3, start.z - f.z * 8)
        camera.lookAt(start.x + f.x * 40, start.y + 1, start.z + f.z * 40)
        camera.updateMatrixWorld()
        grove.update(1 / 60, camera)
        const drawn = grove.stats()
        console.log(`seed ${seed} ${profile} level ${level}: ${drawn.triangles} triangles in ${drawn.draws} draws, ${drawn.shadows} in each shadow cascade`)
        expect(drawn.triangles).toBeGreaterThan(0)
        expect(drawn.triangles).toBeLessThanOrEqual(triangles)
        expect(drawn.draws).toBeLessThanOrEqual(draws)
      }
      grove.dispose()
      expect(scene.children.length).toBe(0)
    }
  })

  it('casts shadows only while they are on, and prepares them before play so the first one does not freeze it', () => {
    const sampler = world(1), scene = new T.Scene(), grove = createObsidianGrove(scene, sampler, [])!
    const start = materializationPointOf(sampler), camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 3000)
    const plant = grove.sites.find(s => s.kind === 'globe')!
    camera.position.set(plant.x, plant.y + 1, plant.z + 4)
    camera.lookAt(plant.x, start.y, plant.z)
    camera.updateMatrixWorld()
    expect([...grove.precompileMeshes(camera)].map(mesh => mesh.castShadow).sort()).toEqual([false, true])
    for (const on of [1, 0]) {
      params.set(shadowQuality.def.id, on)
      grove.update(1 / 60, camera)
      expect(grove.stats().shadows > 0).toBe(on > 0)
    }
    grove.dispose()
  })

  it('grows on Fire itself, the world a new game offers, and keeps to its budget there', () => {
    const sampler = world(7, 1, 'volcanic'), scene = new T.Scene()
    const grove = createObsidianGrove(scene, sampler, [], fireGround(sampler))!
    const spire = grove.sites.find(s => s.kind === 'spire')!
    for (const [level, profile, triangles] of [[3, 'desktop', 90000], [2, 'mobile', 25000]] as const) {
      const preset = presetFor(level, profile)
      for (const p of [obsidianFloraReach, obsidianFloraBudget, shadowQuality]) params.set(p.def.id, preset[p.def.id] as number)
      const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 3000)
      camera.position.set(spire.x, spire.y + 3, spire.z + 14)
      camera.lookAt(spire.x, spire.y + 1, spire.z)
      camera.updateMatrixWorld()
      grove.update(1 / 60, camera)
      expect(grove.stats().triangles).toBeGreaterThan(0)
      expect(grove.stats().triangles).toBeLessThanOrEqual(triangles)
    }
    grove.dispose()
  })

  it('holds the wind still while the game is paused', () => {
    const sampler = world(1), grove = createObsidianGrove(new T.Scene(), sampler, [])!, camera = new T.PerspectiveCamera()
    grove.update(1, camera)
    const phase = grove.skin.windPhase.value, bend = grove.skin.windBend.value
    grove.update(0, camera)
    expect(grove.skin.windPhase.value).toBe(phase)
    expect(grove.skin.windBend.value).toBe(bend)
    grove.dispose()
  })

  it('compiles, so the plants are not missing on a real graphics card', () => {
    const sampler = world(1), grove = createObsidianGrove(new T.Scene(), sampler, [])!
    for (const mesh of grove.precompileMeshes(new T.PerspectiveCamera())) expect(validateShaderMesh(mesh)).toEqual([])
    grove.dispose()
  })
})
