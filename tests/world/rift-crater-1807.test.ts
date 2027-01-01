import { expect, it, vi } from 'vitest'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { LAUNCH_FADE, LAUNCH_LENGTH, launchPoint, raceTracks } from '../../src/world/riftTraffic/raceTracks'
import * as race from '../../src/world/riftTraffic/raceCrater'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_WIDTH } from '../../src/world/terrain/roads'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { riftPlanningSea } from '../../src/world/terrain/terrainWorkerClient'

it.each([1018, 679662])('keeps the drive out of the Rift bowl dry and clear on %i', (seed) => {
  applyPlanet('ares', seed, { fresh: true, nameSeed: canonicalNameSeed('ares'), resetWorld: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sea = riftPlanningSea()
  // Capture the finished streets and cuts just before the extra earthwork.
  const build = race.shapeRaceCrater
  let before!: Float32Array
  const spy = vi.spyOn(race, 'shapeRaceCrater').mockImplementationOnce((terrain, level) => {
    before = terrain.heights.slice()
    return build(terrain, level)
  })
  try {
    finishRift(data, sea)
  } finally {
    spy.mockRestore()
  }
  const crater = data.raceCrater
  expect(crater).toBeDefined()
  if (!crater) return
  const streets = data.roads.slice(),
    distance = data.roadDist.slice()
  const painted = raceTracks(data)
  expect(data.roads).toEqual(streets)
  expect(data.roadDist.every((v, i) => v === distance[i])).toBe(true)
  expect(painted.roads.length).toBeGreaterThan(streets.length)
  const paintDistance = (x: number, z: number) => {
    const { size, cell, resolution: n } = data
    const index = (v: number) => (Math.floor((v + size / 2) / cell + 0.5) + n - 1) % (n - 1)
    return painted.roadDist[index(z) * n + index(x)]
  }
  const onTrack = (x: number, z: number) => paintDistance(x, z) <= ROAD_WIDTH / 2
  const fadeAt = 1 - LAUNCH_FADE / LAUNCH_LENGTH
  for (let i = 0; i <= 20; i++) {
    const p = launchPoint(crater, (fadeAt * i) / 20)
    expect(onTrack(p.x, p.z)).toBe(true)
  }
  const lip = launchPoint(crater, 1),
    start = launchPoint(crater, fadeAt)
  expect(paintDistance(lip.x, lip.z)).toBeGreaterThan(paintDistance(start.x, start.z))
  const spur = crater.spur
  if (seed === 1018) expect(spur).toBeDefined()
  if (spur) {
    const ground = new HeightSampler(data)
    const steps = Math.ceil(spur.length / 2),
      step = spur.length / steps
    let steepest = 0
    for (const side of [-1, 0, 1]) {
      let last = 0
      for (let i = 0; i <= steps; i++) {
        const x = spur.x + spur.dx * i * step - side * spur.dz,
          z = spur.z + spur.dz * i * step + side * spur.dx
        const y = ground.heightAt(x, z)
        if (i) steepest = Math.max(steepest, Math.abs(y - last) / step)
        if (!side) expect(onTrack(x, z)).toBe(true)
        last = y
      }
    }
    expect(steepest).toBeLessThanOrEqual(MAX_GRADE + 0.001)
  }
  const { heights, size, resolution } = data
  let change = 0,
    clearance = Infinity,
    lowest = Infinity
  for (let i = 0; i < heights.length; i++) {
    if (heights[i] === before[i]) continue
    change = Math.max(change, Math.abs(heights[i] - before[i]))
    clearance = Math.min(clearance, data.roadDist[i])
    lowest = Math.min(lowest, heights[i], before[i])
  }
  expect(change).toBeGreaterThan(0)
  expect(change).toBeLessThanOrEqual(race.MAX_RACE_CUT)
  expect(clearance).toBeGreaterThanOrEqual(ROAD_FLAT_HALF)
  expect(lowest).toBeGreaterThan(sea)
  expect(heights.subarray(0, resolution)).toEqual(heights.subarray(-resolution))
  for (let row = 0; row < resolution; row++) {
    expect(heights[row * resolution]).toBe(heights[(row + 1) * resolution - 1])
  }
  for (const rock of data.marsRocks ?? []) {
    expect(race.onRaceCourse(crater, size, rock.x, rock.z, rock.radius)).toBe(false)
  }
})
