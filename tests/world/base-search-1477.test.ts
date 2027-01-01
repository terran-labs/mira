import { expect, it } from 'vitest'
import { groundFromPad } from '../../src/world/architecture/fitFeaturedSite'
import { applySiteGrade, gradeSpares, sampleSiteGrade, type SiteGrade } from '../../src/world/architecture/siteGrading'
import { askedBySquare } from '../../src/world/architecture/spaceBaseLayout'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import type { TerrainData } from '../../src/world/terrain/generate'
import { rng } from '../../src/world/terrain/noise'
import { HeightSampler } from '../../src/world/terrain/sampler'

// The search for a base's place takes short cuts. Each must give the answer of the long way, or a room's players would
// find its base in different places (#1477).

const size = 512, cell = 4, resolution = size / cell + 1

/** Rolling ground that repeats with the world, cut in two by a cliff with one gap in it. */
function land(cliff: boolean): TerrainData {
  const heights = new Float32Array(resolution * resolution), wave = 2 * Math.PI / size
  for (let j = 0; j < resolution; j++) for (let i = 0; i < resolution; i++) {
    const x = i * cell - size / 2, z = j * cell - size / 2
    const wall = cliff && Math.abs(x - 40) < 6 && Math.abs(z + 60) > 14
    heights[j * resolution + i] = 20 + 4 * Math.sin(3 * wave * x) + 3 * Math.cos(2 * wave * z) + (wall ? 30 : 0)
  }
  return {
    size, cell, resolution, heights, roads: [], lava: { rivers: [], pools: [], lake: null }, layout: { spawns: [{ x: -100, z: 0 }] },
  } as unknown as TerrainData
}

it('answers for a whole square of free ground only where every point in it is free', () => {
  const next = rng(1477), at = () => (next() - 0.5) * size
  const things = Array.from({ length: 24 }, () => ({ x: at(), z: at(), r: 4 + next() * 30 }))
  let asked = 0
  const free = (x: number, z: number, spare: number) => {
    asked++
    return things.every(t => wrapDistance(x, z, t.x, t.z, size) >= t.r + spare)
  }
  const quick = askedBySquare(size, free)
  const points = Array.from({ length: 40000 }, (_, i): [number, number] => {
    if (i % 2) return [at() * 1.1, at() * 1.1] // Some lie off the edge of the world's tile.
    const t = things[i / 2 % things.length], a = next() * 2 * Math.PI, r = t.r + (next() - 0.5) * 0.2
    return [wrapCoord(t.x + r * Math.cos(a), size), wrapCoord(t.z + r * Math.sin(a), size)]
  })
  const answers = points.map(([x, z]) => quick(x, z)), spent = asked
  expect(points.filter(([x, z], i) => free(x, z, 0) !== answers[i])).toEqual([])
  // Open country, asked again and again, costs one question a square.
  asked = 0
  const open = askedBySquare(size, (_x, _z, _spare) => { asked++; return true })
  for (const [x, z] of points) open(wrapCoord(x, size), wrapCoord(z, size))
  expect(asked).toBeLessThanOrEqual(256 * 256)
  expect(spent).toBeGreaterThan(0)
})

it('shapes every height sample round a base as asking the whole grade at each one does', () => {
  // Beside the edge of the tile, so that parts of it lie on both sides.
  const grade: SiteGrade = {
    cx: 236, cz: -240, y: 23, plinthRadius: 18, plinthTaper: 12, radius: 120,
    lanes: [
      { x: 262, z: -240, dx: 1, dz: 0, halfWidth: 4, length: 24, rise: 3, sideTaper: 8 },
      { x: 236, z: -205, dx: 0.6, dz: 0.8, halfWidth: 5, length: 32, rise: -4, toeY: 22, sideTaper: 6 },
    ],
    terraces: [{ x: 180, z: -262, r: 14, taper: 9 }],
    cuts: [{ pts: [[262, 23, -240], [252, 25, -238], [244, 28, -236], [240, 34, -230]], halfWidth: 4 }],
    landing: { x: 250.4, z: -185.8, y: 21, radius: 12, dx: 0.6, dz: 0.8 },
  }
  const before = land(false), shaped = { ...before, heights: before.heights.slice() }
  const asked = sampleSiteGrade(new HeightSampler(before), grade), wrong: string[] = [], moved = new Set<string>()
  applySiteGrade(shaped, grade)
  for (let j = 0; j < resolution; j++) for (let i = 0; i < resolution; i++) {
    const x = i * cell - size / 2, z = j * cell - size / 2, k = j * resolution + i
    if (shaped.heights[k] !== asked(x, z)) wrong.push(`${x}, ${z}`)
    if (Math.abs(shaped.heights[k] - before.heights[k]) > 0.05) moved.add(`${wrapCoord(x, size)}, ${wrapCoord(z, size)}`)
  }
  expect(wrong).toEqual([])
  expect(moved.size).toBeGreaterThan(200)
  // And it spares a place exactly where it moves nothing there.
  const refuses = (place: string) => !gradeSpares(before, grade, (x, z) => `${wrapCoord(x, size)}, ${wrapCoord(z, size)}` !== place)
  for (const [i, place] of [...moved].entries()) if (i % 7 === 0) expect(refuses(place), place).toBe(true)
  expect(refuses(`${-100}, ${0}`)).toBe(false)
})

it('finds the way to one place wherever a search of all the ground finds it, and nowhere else', () => {
  const data = land(true), all = groundFromPad(data, -100)
  let there = 0, not = 0
  for (let z = -240; z < 250; z += 20) for (let x = -240; x < 250; x += 20) {
    const way = groundFromPad(data, -100, { x, z })(x, z)
    expect(way, `${x}, ${z}`).toBe(all(x, z))
    if (way) there++; else not++
  }
  expect(there).toBeGreaterThan(0)
  expect(not).toBeGreaterThan(0)
})
