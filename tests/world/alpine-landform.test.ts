import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { alpineLandformPass, alpineRoadClearance } from '../../src/world/terrain/alpineLandform'
import { alpineFinCapPass } from '../../src/world/terrain/alpineGeo/finCap'
import { limitAlpineCutDifferences } from '../../src/world/terrain/alpineErosion'
import { defaultPasses, generateTerrain, ROAD_DIST_CAP, type TerrainData } from '../../src/world/terrain/generate'
import { smoothstep } from '../../src/world/terrain/noise'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf, PAD_CLEAR_RADII, resolveMaterializationSpot, SPAWN_CLEARANCE } from '../../src/world/terrain/spawn'

const alpine = PLANETS.find(planet => planet.id === 'alpine')!

describe('Alpine launch landforms', () => {
  it.each([[1, 1], [373048, 1], [1, 2], [373048, 2]])(
    'shapes seed %i with relief %i while preserving road shoulders, occupied arrivals and water beds', (seed, alpineRelief) => {
    const snapshot: { heights?: Float32Array; roadDist?: Float32Array } = {}
    // This holds what the landform pass itself moves. The fin cap runs after it, lowers blades beside
    // roads on purpose, and is held by alpine-fin-cap.test.ts.
    const passes = defaultPasses().filter(pass => pass !== alpineFinCapPass).map(pass => pass === alpineLandformPass ? {
      name: pass.name,
      run(data: TerrainData) {
        snapshot.heights = data.heights.slice()
        snapshot.roadDist = data.roadDist.slice()
        pass.run(data)
      },
    } : pass)
    const legacy = { ...settingsForRecipe(alpine), alpineAscent: 1, treeCover: 0.7 }
    delete legacy.alpineRelief
    const settings = { ...legacy, alpineRelief }
    const data = generateTerrain(seed, settings, { passes })
    const native = snapshot.heights
    expect(native).toBeDefined()
    if (!native) return
    for (const oldSettings of [legacy, { ...settings, alpineRelief: 0 }]) {
      const heights = native.slice()
      alpineLandformPass.run({ ...data, settings: oldSettings, heights })
      expect(heights.every((height, i) => height === native[i])).toBe(true)
    }
    const changed = data.heights.some((height, i) => height !== native[i])
    expect(changed).toBe(true)
    expect(data.heights.every((height, i) => height <= native[i])).toBe(true)
    expect(data.roadDist.every((distance, i) => distance === snapshot.roadDist?.[i])).toBe(true)

    const { cell, resolution: n } = data
    const shoulder = ROAD_FLAT_HALF + ROAD_SHOULDER, core = shoulder + cell * Math.SQRT2
    const feather = core + 31
    const clearance = alpineRoadClearance(data, { firstX: 0, lastX: n - 1, firstZ: 0, lastZ: n - 1 }, feather)
    let protectedSentinels = 0, taperedSentinels = 0, changedProtected = 0, exceededTaper = 0, steepenedGentle = 0
    for (let z = 0; z < n - 1; z++) for (let x = 0; x < n - 1; x++) {
      const i = z * n + x
      if (clearance[i] <= core - 0.001) {
        if (data.roadDist[i] === ROAD_DIST_CAP && clearance[i] > shoulder) protectedSentinels++
        if (data.heights[i] !== native[i]) changedProtected++
      } else if (data.roadDist[i] === ROAD_DIST_CAP && clearance[i] > core && clearance[i] < feather - 0.001) {
        taperedSentinels++
        if (native[i] - data.heights[i] > 28 * smoothstep(core, feather, clearance[i]) + 0.001) exceededTaper++
      }
      if ([i, i + 1, i + n, i + n + 1].every(j => data.heights[j] === native[j])) continue
      for (const [corner, xLeg, zLeg] of [[i, i + 1, i + n], [i + n + 1, i + n, i + 1]]) {
        const oldGrade = Math.hypot(native[xLeg] - native[corner], native[zLeg] - native[corner]) / cell
        if (oldGrade > MAX_GRADE) continue
        const newGrade = Math.hypot(data.heights[xLeg] - data.heights[corner], data.heights[zLeg] - data.heights[corner]) / cell
        if (newGrade > MAX_GRADE + 0.0001) steepenedGentle++
      }
    }
    expect(protectedSentinels).toBeGreaterThan(0)
    expect(taperedSentinels).toBeGreaterThan(0)
    expect(changedProtected).toBe(0)
    expect(exceededTaper).toBe(0)
    expect(steepenedGentle).toBe(0)

    const previous = new HeightSampler({ ...data, heights: native })
    const current = new HeightSampler(data)
    const pad = materializationPointOf(current)
    expect(pad).toEqual(materializationPointOf(previous))
    const rings = [6.8, ...PAD_CLEAR_RADII]
    for (const centre of [pad, ...data.layout.spawns]) for (const radius of rings) {
      const steps = Math.max(8, Math.round((2 * Math.PI * radius) / 6))
      for (let i = 0; i < steps; i++) {
        const angle = pad.heading + i * Math.PI * 2 / steps
        const x = centre.x - Math.sin(angle) * radius, z = centre.z - Math.cos(angle) * radius
        expect(current.heightAt(x, z)).toBe(previous.heightAt(x, z))
        for (let tyre = 0; tyre < 8; tyre++) {
          const heading = tyre * Math.PI / 4
          const tx = x + Math.sin(heading) * 4, tz = z + Math.cos(heading) * 4
          expect(current.heightAt(tx, tz)).toBe(previous.heightAt(tx, tz))
        }
      }
    }
    const outer = PAD_CLEAR_RADII[PAD_CLEAR_RADII.length - 1]
    const occupied = (sampler: HeightSampler) => resolveMaterializationSpot({
      pad, occupants: [{ ...pad, human: true }],
      probe(x, z) {
        if (Math.hypot(x - pad.x, z - pad.z) < outer - 0.01) return null
        const surfaceY = sampler.heightAt(x, z)
        return { surfaceY, baseY: surfaceY + SPAWN_CLEARANCE }
      },
    })
    const spot = occupied(current)
    expect(spot?.stacked).toBe(false)
    expect(Math.hypot((spot?.x ?? pad.x) - pad.x, (spot?.z ?? pad.z) - pad.z)).toBeCloseTo(outer)
    expect(spot).toEqual(occupied(previous))
    for (const pool of [data.lava.lake, ...data.lava.pools]) {
      if (!pool) continue
      for (const [dx, dz] of [[0, 0], [.75, 0], [-.75, 0], [0, .75], [0, -.75]]) {
        const px = pool.x + pool.radius * dx, pz = pool.z + pool.radius * dz
        expect(current.heightAt(px, pz)).toBe(previous.heightAt(px, pz))
      }
    }
  })

  it('keeps coherent excavation on a gentle slope and feathers it around fixed ground', () => {
    const resolution = 5, cell = 4
    const heights = Float32Array.from({ length: resolution ** 2 }, (_, i) => 20 + i % resolution * cell * .15)
    const grid = { heights, resolution, cell }
    const bounds = { firstX: 1, lastX: 3, firstZ: 1, lastZ: 3 }
    const cuts = new Float32Array(heights.length).fill(8)
    expect(limitAlpineCutDifferences(grid, cuts, bounds)).toBe(true)
    expect(cuts.every(cut => cut === 8)).toBe(true)

    cuts[12] = 0
    expect(limitAlpineCutDifferences(grid, cuts, bounds)).toBe(true)
    expect(cuts[12]).toBe(0)
    expect(cuts[11]).toBeGreaterThan(0)
    expect(cuts[11]).toBeLessThanOrEqual((MAX_GRADE - .15) * cell / Math.SQRT2)
  })

  it('measures a capped cross-section through the road sentinel and across the world seam', () => {
    const size = 256, cell = 4, resolution = size / cell + 1
    const roads: TerrainData['roads'] = [{ kind: 'plain', closed: false, width: ROAD_WIDTH, fords: [], points: [
      { x: 116, y: 20, z: 0 }, { x: -116, y: 20, z: 0 },
    ] }]
    const cap = ROAD_FLAT_HALF + ROAD_SHOULDER + cell * Math.SQRT2 + 31
    const distance = alpineRoadClearance({ size, cell, resolution, roads },
      { firstX: 0, lastX: resolution - 1, firstZ: 0, lastZ: resolution - 1 }, cap)
    const at = (x: number, z: number) => distance[((z + size / 2) / cell) * resolution + (x + size / 2) / cell]
    for (const x of [-124, 124]) {
      expect(at(x, 0)).toBe(0)
      expect(at(x, 24)).toBe(24) // Beyond the paint raster's 21.5 m reach.
      expect(at(x, 40)).toBe(40)
      expect(at(x, 64)).toBeCloseTo(cap)
    }
    expect(at(0, 0)).toBeCloseTo(cap)
  })
})
