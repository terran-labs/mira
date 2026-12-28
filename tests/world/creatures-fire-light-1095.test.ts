import { Group, Vector3, Vector4, type WebGPURenderer } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { fireLightAt, fireLightFor } from '../../src/world/creatures/fireLight'
import { GLIDE_SECONDS, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { worldSeaKind } from '../../src/world/terrain/settings'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { seamShift } from '../../src/world/terrain/seamShift'
import { LavaBankField } from '../../src/world/terrain/lavaBanks'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { fissureAt } from '../../src/world/terrain/fireFissures'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { sharedTerrain } from './sharedTerrain'

it('loses the warm reflection behind a ridge and away from the lava', () => {
  // A cold, level road with a pool just beyond its end.
  const flat = new Float32Array(9)
  const land = new HeightSampler({ cell: 64, resolution: 3, size: 128, heights: flat, roadDist: flat } as TerrainData)
  const banks = { worldSize: 128, strips: [], discs: [{ x: 10, z: 0, radius: 10, surface: 0 }] }
  const see = (distance: number) => fireLightAt(land, banks, -distance, 2, 0, false, new Vector4())
  const near = see(5), far = see(20)
  expect(near.x).toBeGreaterThan(0)
  expect(near.y).toBeLessThan(0)
  expect(near.w).toBeGreaterThan(far.w)
  expect(far.w).toBeGreaterThan(0)
  expect(see(35).w).toBe(0)
  land.heightAt = x => Math.abs(x+2) < 1 ? 5 : 0
  expect(see(5).w).toBe(0)
  // The ridge hides only the nearer pool to the right.
  banks.discs.push({ x: -22, z: 0, radius: 5, surface: 0 })
  expect(see(5).x).toBeLessThan(0)
  expect(see(5).w).toBeGreaterThan(0)
  // The same can happen at a bend of a single river.
  const bend = [{ x: 1, y: 0, z: -8 }, { x: 1, y: 0, z: 8 }, { x: -18, y: 0, z: 8 }]
  const river = { worldSize: 128, discs: [], strips: [{ half: 1, points: bend }] }
  expect(fireLightAt(land,river,-5,2,0,false,new Vector4()).z).toBeGreaterThan(0)
})

/** Hold the idle task until the test has moved the shore or crossed the seam. */
function atNight(run: (field: LavaBankField, idle: (() => void)[]) => void) {
  const night = skyAccessLight.night, shift = seamShift.value.clone()
  const field = new LavaBankField(), idle: (() => void)[] = []
  vi.stubGlobal('requestIdleCallback', (work: () => void) => idle.push(work))
  try {
    skyAccessLight.night = 1
    seamShift.value.set(0,0)
    run(field, idle)
  } finally {
    vi.unstubAllGlobals()
    skyAccessLight.night = night
    seamShift.value.copy(shift)
    field.dispose()
  }
}

it('a stationary animal follows the banks drawn after a lava level change', () => atNight((field, idle) => {
  const flat = new Float32Array(9)
  const land = new HeightSampler({ cell: 64, resolution: 3, size: 128, heights: flat, roadDist: flat } as TerrainData)
  const root = new Group()
  new Group().add(root)
  const level = (surface: number) => field.setSources({ worldSize: 128, strips: [],
    discs: surface < 2 ? [{ x: 10, z: 0, radius: 5, surface }] : [] })
  level(0)
  const update = fireLightFor(root, land, 2, {} as WebGPURenderer, field, new Vector3())
  update(0)
  idle.shift()!()
  const first = update(1).w
  expect(first).toBeGreaterThan(0)
  expect(idle).toHaveLength(0)
  level(1)
  update(.5)
  expect(idle).toHaveLength(1)
  level(2) // The last pool is covered before the queued search runs.
  idle.shift()!()
  expect(update(1).w).toBeLessThan(first / 10)
  expect(idle).toHaveLength(0)
}))

it('reflects a moving lava sea at a fixed perch, but not water or lava behind a ridge', () => atNight((field, idle) => {
  const initialSea = worldLavaAltitude.value, initialKind = worldSeaKind.value
  const settings = settingsForRecipe(PLANETS.find(p => p.id === 'volcanic')!)
  const flat = new Float32Array(9)
  const land = new HeightSampler({ settings, cell:64, resolution:3, size:128, heights:flat, roadDist:flat } as TerrainData)
  const root = new Group()
  new Group().add(root)
  root.position.y = 1
  field.setSources({worldSize:128, strips:[], discs:[]})
  const update = fireLightFor(root,land,1,{} as WebGPURenderer,field,new Vector3())
  let now = 0
  const ground = vi.spyOn(land,'heightAt').mockImplementation(x => x > 5 ? -2 : 1)
  const settle = () => {
    update(.5)
    expect(idle).toHaveLength(1)
    idle.shift()!()
    return update(10).w
  }
  try {
    setSeaClock(() => now)
    params.set(worldSeaKind.def.id,0,'local')
    params.set(worldLavaAltitude.def.id,-4,'local')
    snapSeaLevel()
    update(0)
    expect(ground).not.toHaveBeenCalled()
    idle.shift()!()
    expect(update(1).w).toBe(0)
    params.set(worldLavaAltitude.def.id,0,'local')
    expect(update(.5).w).toBe(0)
    expect(idle).toHaveLength(0) // The drawn sea is still low.
    now += GLIDE_SECONDS
    expect(settle()).toBeGreaterThan(0)
    expect(update(0).x).toBeGreaterThan(0)
    params.set(worldLavaAltitude.def.id,-4,'local')
    now += GLIDE_SECONDS
    expect(settle()).toBeCloseTo(0)
    params.set(worldLavaAltitude.def.id,0,'local')
    now += GLIDE_SECONDS
    expect(settle()).toBeGreaterThan(0)
    params.set(worldSeaKind.def.id,1,'local')
    expect(settle()).toBeCloseTo(0)
    ground.mockImplementation(x => x > 5 ? -2 : x > 1 ? 4 : 1)
    params.set(worldSeaKind.def.id,0,'local')
    expect(settle()).toBeCloseTo(0)
  } finally {
    params.set(worldSeaKind.def.id,initialKind,'local')
    params.set(worldLavaAltitude.def.id,initialSea,'local')
    snapSeaLevel()
    setSeaClock()
  }
}))

it('catches the light of a fissure beside it, the same in every copy of the world, and none far from one', () => {
  const data = sharedTerrain(982014, settingsForRecipe(PLANETS.find(p => p.id === 'volcanic')!))
  const land = new HeightSampler(data), size = data.size, none = { worldSize: size, strips: [], discs: [] }
  // The hottest place on any traced line (#898): the ground's own source, fireFissures.ts.
  let x = 0, z = 0, heat = 0
  for (const line of data.fireFissures!.lines) for (let s = 0; s < line.points.length; s += 4) {
    if (line.points[s + 3] > heat) { heat = line.points[s + 3]; x = line.points[s]; z = line.points[s + 2] }
  }
  expect(heat).toBeGreaterThan(0.4)
  const sample = (px: number, pz: number) => fireLightAt(land, none, px, land.heightAt(px, pz) + 1.5, pz, false, new Vector4(), 0, 0, -Infinity)
  const here = sample(x + 1, z)
  expect(here.w).toBeGreaterThan(0)
  expect(here.y).toBeLessThan(0)
  expect(sample(x + 1 + size, z - size).toArray()).toEqual(here.toArray().map(v => expect.closeTo(v, 5)))
  // Most of the mountain is dark: an animal well away from every line catches nothing from the glass.
  const { distance } = fissureAt(data.fireFissures!, x + 60, z + 60)
  if (distance > 30) expect(sample(x + 60, z + 60).w).toBe(0)
})
