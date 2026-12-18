import { beforeAll, describe, expect, it } from 'vitest'
import { ALPINE_PLAYABLE_ENTRIES } from '../../src/dev/theLab/alpine/entry'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { ALPINE_LOOKOUT_RUNOUT, alpineLakeSightlines, alpineLookoutLine, type AlpineAscentRegion } from '../../src/world/terrain/alpineAscent'
import {
  ALPINE_VALLEY_SEED, ALPINE_VALLEY_START, alpineAscentActive, alpineAscentBranchRoute, alpineAscentRoute,
  alpineLandscapeEnabled, alpineValleyActive, sampleAlpineAscentRoute,
} from '../../src/world/terrain/alpineValley'
import { alpineIceLine, terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf, SPAWN_CLEARANCE } from '../../src/world/terrain/spawn'
import { ROAD_FLAT_HALF, MAX_GRADE } from '../../src/world/terrain/roadConstants'

const alpine = PLANETS.find(planet => planet.id === 'alpine')!
const settings = { ...settingsForRecipe(alpine), alpineAscent: 1, treeCover: .7 }

describe('Alpine ascent playtest', () => {
  let data: ReturnType<typeof generateTerrain>
  beforeAll(() => { data = generateTerrain(ALPINE_VALLEY_SEED, settings) })

  it('uses the Alpine landscape on seed 1 while keeping the surveyed route in its own valley', () => {
    const enabled = { seed: ALPINE_VALLEY_SEED, settings }
    const first = { seed: 1, settings }
    expect(alpineLandscapeEnabled(first)).toBe(true)
    expect(alpineAscentActive(first)).toBe(false)
    expect(alpineValleyActive(first)).toBe(false)
    expect(alpineLandscapeEnabled({ settings: { ...settings, kind: 0 } })).toBe(false)
    expect(alpineLandscapeEnabled({ settings: { ...settings, alpineAscent: 0 } })).toBe(false)
    expect(alpineLandscapeEnabled(enabled)).toBe(true)
    expect(alpineAscentActive(enabled)).toBe(true)
    expect(alpineValleyActive(enabled)).toBe(true)
    expect(alpineAscentActive({ ...enabled, seed: enabled.seed + 1 })).toBe(false)
    expect(alpineAscentActive({ ...enabled, settings: { ...settings, kind: 0 } })).toBe(false)
    expect(alpineAscentActive({ ...enabled, settings: { ...settings, alpineAscent: 0 } })).toBe(false)
  })

  it('seats the player on a dry pad, and connects the stock roads to a reversible snowy turnaround', () => {
    const region = data.alpineAscent
    expect(region).toBeDefined()
    if (!region) return
    const sampler = new HeightSampler(data)
    const start = sampleAlpineAscentRoute(data, 0)!
    const finish = sampleAlpineAscentRoute(data, region.length)!
    const returnStart = sampleAlpineAscentRoute(data, 0, true)!
    const returnFinish = sampleAlpineAscentRoute(data, region.length, true)!
    const arrival = materializationPointOf(sampler)
    expect(start).toMatchObject(ALPINE_VALLEY_START)
    expect(arrival).toMatchObject({ x: start.x, z: start.z, heading: start.heading })
    expect(arrival.y).toBeCloseTo(sampler.heightAt(start.x, start.z) + SPAWN_CLEARANCE)
    expect(returnStart).toMatchObject({ x: finish.x, z: finish.z })
    expect(returnFinish).toMatchObject({ x: start.x, z: start.z })
    expect(Math.cos(returnStart.heading - finish.heading)).toBeCloseTo(-1)
    expect(alpineAscentRoute(data, true)).toEqual([...alpineAscentRoute(data)].reverse())
    expect(finish.y).toBeGreaterThan(terrainSnowHeight(data))
    expect(region.crest.turnRadius).toBeGreaterThan(ROAD_FLAT_HALF)

    function expectDryTurnaround(turn: AlpineAscentRegion['crest']) {
      const centreHeight = sampler.heightAt(turn.x, turn.z)
      const reach = turn.turnRadius - data.cell
      for (let i = 0; i < 12; i++) {
        const angle = i * Math.PI / 6
        const x = turn.x + Math.cos(angle) * reach, z = turn.z + Math.sin(angle) * reach
        const height = sampler.heightAt(x, z)
        expect(height).toBeGreaterThan(lavaSurfaceAt(data.lava, x, z, -Infinity))
        expect(Math.abs(height - centreHeight) / reach).toBeLessThanOrEqual(MAX_GRADE)
      }
    }

    expectDryTurnaround(region.crest)

    const lookoutLine = alpineLookoutLine(region)
    expect(lookoutLine[0]).toMatchObject({ x: region.road.points[0].x, z: region.road.points[0].z })
    expect(lookoutLine[lookoutLine.length - 1]).toMatchObject({ x: finish.x, z: finish.z })
    let joint = sampleAlpineAscentRoute(data, region.lookoutStation - 4)!
    for (let d = -3; d <= 24; d++) {
      const next = sampleAlpineAscentRoute(data, region.lookoutStation + d)!
      // The collider may resolve the verge differently from the road's design
      // grade. Avoid a sudden step where the Buggy leaves the existing road.
      expect(Math.abs(next.y - joint.y)).toBeLessThanOrEqual(MAX_GRADE * 1.5)
      joint = next
    }
    for (const lateral of [-2, 0, 2]) {
      let previous = sampler.heightAt(finish.x + lateral * Math.cos(finish.heading), finish.z - lateral * Math.sin(finish.heading))
      for (let d = 1; d <= ALPINE_LOOKOUT_RUNOUT; d++) {
        const x = finish.x - d * Math.sin(finish.heading) + lateral * Math.cos(finish.heading)
        const z = finish.z - d * Math.cos(finish.heading) - lateral * Math.sin(finish.heading)
        const y = sampler.heightAt(x, z)
        expect(y).toBeGreaterThan(lavaSurfaceAt(data.lava, x, z, -Infinity))
        expect(Math.abs(y - previous)).toBeLessThanOrEqual(MAX_GRADE)
        previous = y
      }
    }

    for (let i = 1; i < region.road.points.length; i++) {
      const a = region.road.points[i - 1], b = region.road.points[i]
      const dist = Math.hypot(b.x - a.x, b.z - a.z)
      expect(Math.abs(b.y - a.y) / dist).toBeLessThanOrEqual(MAX_GRADE)
      expect(lavaSurfaceAt(data.lava, b.x, b.z, -Infinity)).toBeLessThan(sampler.heightAt(b.x, b.z))
    }
    for (let i = 0; i < 8; i++) {
      const theta = i * Math.PI / 4
      const x = start.x + 6.8 * Math.cos(theta), z = start.z + 6.8 * Math.sin(theta)
      expect(lavaSurfaceAt(data.lava, x, z, -Infinity)).toBeLessThan(sampler.heightAt(x, z))
      expect(Math.abs(sampler.heightAt(x, z) - start.y)).toBeLessThan(.15)
    }

    const lake = region.lake
    expect(lake).not.toBeNull()
    if (lake) {
      expect(data.lava.pools).toContain(lake)
      expect(lavaSurfaceAt(data.lava, lake.x, lake.z, -Infinity)).toBe(lake.surface)
      expect(lake.surface).toBeGreaterThan(sampler.heightAt(lake.x, lake.z))
      expect(lake.surface).toBeLessThan(alpineIceLine(data))
    }

    expect(region.branches.map(branch => branch.id)).toEqual(['shoulder', 'spine'])
    expect(new Set(region.branches.map(branch => branch.junctionStation)).size).toBe(2)
    const [shoulder, spine] = region.branches
    expect(Math.hypot(shoulder.turnaround.x - spine.turnaround.x, shoulder.turnaround.z - spine.turnaround.z))
      .toBeGreaterThan(shoulder.turnaround.turnRadius + spine.turnaround.turnRadius)
    for (const branch of region.branches) {
      const onward = alpineAscentBranchRoute(data, branch.id)
      const wayBack = alpineAscentBranchRoute(data, branch.id, true)
      const junction = sampleAlpineAscentRoute(data, branch.junctionStation)!
      expect(onward[0]).toMatchObject({ x: junction.x, z: junction.z, y: junction.y })
      expect(branch.junctionStation).toBeLessThan(region.length)
      expect(wayBack).toEqual([...onward].reverse())
      expect(wayBack[0]).toMatchObject({ x: branch.turnaround.x, z: branch.turnaround.z })
      expect(branch.turnaround.turnRadius).toBeGreaterThan(ROAD_FLAT_HALF)
      expect(branch.turnaround.y).toBeGreaterThan(terrainSnowHeight(data))
      expectDryTurnaround(branch.turnaround)
      let station = 0
      for (let i = 1; i < onward.length; i++) {
        const a = onward[i - 1], b = onward[i]
        const length = Math.hypot(b.x - a.x, b.z - a.z)
        expect(length).toBeGreaterThan(0)
        expect(Number.isFinite(b.y)).toBe(true)
        const steps = Math.ceil(length)
        let previous = sampler.heightAt(a.x, a.z)
        for (let j = 1; j <= steps; j++) {
          const x = a.x + (b.x - a.x) * j / steps, z = a.z + (b.z - a.z) * j / steps
          const height = sampler.heightAt(x, z)
          expect(height).toBeGreaterThan(lavaSurfaceAt(data.lava, x, z, -Infinity))
          expect(Math.abs(height - previous) * steps / length).toBeLessThanOrEqual(MAX_GRADE * 1.5)
          if (branch.id === 'shoulder' && station + j * length / steps <= 33) {
            // The departure crosses the old graded verge. A safe centreline
            // alone can miss a steep step from one Buggy tyre to the other.
            const dx = 1.1 * (b.z - a.z) / length, dz = 1.1 * (a.x - b.x) / length
            const left = sampler.heightAt(x + dx, z + dz), right = sampler.heightAt(x - dx, z - dz)
            expect(Math.abs(left - right) / 2.2).toBeLessThanOrEqual(.15)
          }
          previous = height
        }
        station += length
      }
    }
  })

  it.each([0, 1, 2])('offers relief %i only if the lake is hidden on approach and revealed at the stop', relief => {
    const routeData = relief === 0 ? data : generateTerrain(ALPINE_VALLEY_SEED, { ...settings, alpineRelief: relief })
    const region = routeData.alpineAscent!
    const lake = region.lake!
    expect(lake).toBeTruthy()
    const offered = ALPINE_PLAYABLE_ENTRIES.some(launch => launch.kind === 'ascent' && launch.seed === ALPINE_VALLEY_SEED)
    const finish = sampleAlpineAscentRoute(routeData, region.length)!
    const towardLake = Math.atan2(finish.x - lake.x, finish.z - lake.z)
    const facesLake = Math.cos(finish.heading - towardLake) > Math.cos(Math.PI / 4)
    const sheltered = sampleAlpineAscentRoute(routeData, region.length - 32)!
    const approach = alpineLakeSightlines(routeData, sheltered, lake, sheltered.heading).map(view => view.visible)
    const views = alpineLakeSightlines(routeData, finish, lake, finish.heading)
    expect(offered && !facesLake, 'offered stop must face within 45 degrees of the lake').toBe(false)
    expect(offered && approach.some(visible => visible !== 0), `offered approach exposes ${approach.join(', ')} lake targets`).toBe(false)
    for (const camera of ['driver', 'chase']) {
      const visible = views.find(view => view.camera === camera)!.visible
      expect(offered && visible < 2, `offered stop shows only ${visible} lake targets from the ${camera} camera`).toBe(false)
    }
  })
})
