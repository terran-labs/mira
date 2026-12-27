import { beforeAll, expect, it } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { isVolcanoChamber, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { MAX_VOLCANO_ENTRY_GRADE } from '../../src/world/terrain/caves/volcanoChambers'
import { packClipmap, SMOOTH_FLAG } from '../../src/world/terrain/clipmapField'
import { MICRO_FLAG } from '../../src/world/terrain/clipmapMicro'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { RIVER_DRAPE_DEPTH, waterRiverLines } from '../../src/world/water/falls'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'

beforeAll(async () => { await initPhysics() })

const worlds = PLANETS.filter(p => p.id === 'volcanic' || p.id === 'obsidian')
  .flatMap(recipe => [805284, 4821].map(seed => ({ recipe, seed })))

it.each(worlds)('$recipe.id $seed has a broken skyline, one open spillway and a rideable summit', ({ recipe, seed }) => {
  const data = sharedTerrain(seed, settingsForRecipe(recipe))
  const { cell, layout: { volcano: v } } = data
  const ground = new HeightSampler(data)
  const lake = data.lava.lake!
  const outlets = data.lava.rivers.filter(r => r.overflow)
  expect(outlets).toHaveLength(1)
  const river = outlets[0]
  expect(ground.heightAt(v.x, v.z)).toBeLessThan(lake.surface)

  const skyline: number[] = []
  for (let i = 0; i < 360; i++) {
    const a = i * Math.PI / 180, dx = Math.cos(a), dz = Math.sin(a)
    const x = v.x + lake.radius * dx, z = v.z + lake.radius * dz
    // The entire disc edge must be buried except where the carved channel crosses it.
    if (distanceToPolyline(river.points, false, x, z) > river.width / 2 + 2 * cell) {
      expect(ground.heightAt(x, z), 'exposed lake edge at ' + i).toBeGreaterThan(lake.surface)
    }
    let peak = -Infinity
    for (let r = lake.radius; r < lake.radius + v.radius * 0.25; r += cell / 2) {
      peak = Math.max(peak, ground.heightAt(v.x + dx * r, v.z + dz * r))
    }
    skyline.push(peak)
  }
  // A smooth dome or a single pair of horns fails. Count separate crests
  // with a sharp drop on both sides over a short arc, relative to grid scale.
  const horns = skyline.filter((y, i) => y > skyline[(i + 359) % 360] && y >= skyline[(i + 1) % 360]
    && y - Math.max(skyline[(i + 355) % 360], skyline[(i + 5) % 360]) > 2 * cell)
  expect(horns.length).toBeGreaterThan(2)
  expect(Math.max(...skyline) - Math.min(...skyline)).toBeGreaterThan(lake.radius)

  // The planned path stays level over a drop. Physics and the renderer both
  // use the draped line, including extra samples where the spillway breaks.
  const line = waterRiverLines(data, ground, 0)![data.lava.rivers.indexOf(river)]
  expect(line.some(p => Math.hypot(p.x - lake.x, p.z - lake.z) > lake.radius * 2)).toBe(true)
  for (const p of line) {
    if (Math.hypot(p.x - lake.x, p.z - lake.z) > lake.radius * 2) break
    const depth = p.y - ground.heightAt(p.x, p.z)
    expect(depth).toBeGreaterThan(0)
    // drapeRiver keeps the upstream level up to the last 5 cm of support.
    expect(depth).toBeLessThanOrEqual(RIVER_DRAPE_DEPTH + 0.051)
  }
  const climb = data.roads.find(r => r.kind === 'volcano')!
  const rim = data.roads.find(r => r.kind === 'rim')!
  expect(rim.points[0]).toMatchObject(climb.points[climb.points.length - 1])
  for (const road of [climb, rim]) {
    for (let i = 2; i < road.points.length; i++) {
      const a = road.points[i - 2], b = road.points[i]
      const rise = Math.abs(ground.heightAt(b.x, b.z) - ground.heightAt(a.x, a.z))
      expect(rise).toBeLessThanOrEqual(Math.tan(Math.PI / 12) * Math.hypot(b.x - a.x, b.z - a.z))
    }
  }
  for (const c of (data.caverns ?? []).filter(isVolcanoChamber)) {
    const p = toWorld(c, -8, 0, { x: 0, z: 0 })
    expect(Math.abs(ground.heightAt(p.x, p.z) - c.y) / 8).toBeLessThanOrEqual(MAX_VOLCANO_ENTRY_GRADE + 0.01)
  }
})

it.each(worlds)('$recipe.id $seed renders both triangles of each rim cell on the Rapier surface', ({ recipe, seed }) => {
  const data = sharedTerrain(seed, settingsForRecipe(recipe))
  const { cell, size, resolution, layout: { volcano: v } } = data
  const atlas = packClipmap(data), n = resolution - 1
  const world = createWorld(9.81)
  try {
    createTerrainColliders(world, data)
    world.step()
    let error = 0, mismatch = 0, offsets = 0
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const x = ix * cell - size / 2, z = iz * cell - size / 2
      const radius = Math.hypot(x - v.x, z - v.z)
      if (radius < v.calderaRadius - cell || radius > v.calderaRadius + 0.2 * v.radius) continue
      const k = iz * n + ix
      for (const j of [k, k + 1, k + n, k + n + 1]) {
        if (atlas[4 * j] !== data.heights[j + Math.floor(j / n)]) mismatch++
        offsets |= atlas[j * 4 + 3] & (MICRO_FLAG | SMOOTH_FLAG)
      }
      const diagonal = atlas[4 * (k + 1)] + atlas[4 * (k + n)]
      for (const t of [0.25, 0.75]) {
        const height = 0.25 * diagonal + 0.5 * atlas[4 * (t < 0.5 ? k : k + n + 1)]
        const ray = new RAPIER.Ray({ x: x + cell * t, y: 1000, z: z + cell * t }, { x: 0, y: -1, z: 0 })
        const hit = world.castRay(ray, 1200, true)!
        error = Math.max(error, Math.abs(1000 - hit.timeOfImpact - height))
      }
    }
    expect(mismatch).toBe(0)
    expect(offsets).toBe(0)
    // Vertex heights above are bit-identical. Allow the same f32 raycast
    // rounding as the terrain collider tests, particularly on steep faces.
    expect(error).toBeLessThan(0.01)
  } finally {
    world.free()
  }
})
