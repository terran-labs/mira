/**
 * #631 A7: the air ends where a sight line meets inland water. A failure here means mist is drawn through
 * a lake to its bed, or the sea's stop (#612) changed, or dry land lost air it should keep.
 */
import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { curveOffsetAt } from '../../src/world/curve'
import { WATER_LEVEL_DRY, WATER_LEVEL_SEA, flatFromDrawnCpu, inlandAirStopCpu, waterLevelTexel } from '../../src/world/weather/waterLevelMap'
import { seaShieldDistance } from '../../src/world/water/seaShield'

const norm = (x: number, y: number, z: number) => { const l = Math.hypot(x, y, z); return { x: x / l, y: y / l, z: z / l } }

describe('where the air ends over inland water (#631)', () => {
  it('codes each place: dry, frozen, the sea, or an inland level', () => {
    expect(waterLevelTexel(-Infinity, 10, 0)).toBe(WATER_LEVEL_DRY) // ice
    expect(waterLevelTexel(5, 12, 0)).toBe(WATER_LEVEL_DRY) // ground above the level
    expect(waterLevelTexel(0, -20, 0)).toBe(WATER_LEVEL_SEA)
    expect(waterLevelTexel(83, 74, 0)).toBe(83) // a caldera lake
  })

  it('finds the flat place behind a drawn point, undoing the curve exactly', () => {
    const R = 770, bend = new Vector3(40, -30, 1 / R), off = { x: 0, y: 0, z: 0 }
    for (const [x, y, z] of [[40, 0, -30], [300, 12, 100], [-500, 83, -451], [900, -20, 600]]) {
      curveOffsetAt(bend, x, y, z, off)
      const flat = flatFromDrawnCpu({ x: x + off.x, y: y + off.y, z: z + off.z }, bend.x, bend.y, R)
      expect(flat.x).toBeCloseTo(x, 4); expect(flat.y).toBeCloseTo(y, 4); expect(flat.z).toBeCloseTo(z, 4)
    }
  })

  it('never shortens the air path over the sea or dry land, so the sea keeps #612 exactly', () => {
    const cam = { x: 0, y: 30, z: 0 }
    for (const R of [0, 770]) for (const code of [WATER_LEVEL_SEA, WATER_LEVEL_DRY]) for (const dy of [-0.5, -0.1, 0.05]) {
      const ray = norm(0.3, dy, -1)
      for (const dist of [20, 200, 900]) {
        expect(inlandAirStopCpu(cam, ray, dist, code, 0, 0, R)).toBe(dist)
        const sea = seaShieldDistance(cam.y, ray.y, -0.5, R > 0 ? 1 / R : 0)
        expect(Math.min(dist, sea, inlandAirStopCpu(cam, ray, dist, code, 0, 0, R))).toBe(Math.min(dist, sea))
      }
    }
  })

  it('stops the air on the inland water level, flat and on the globe', () => {
    const cam = { x: 0, y: 140, z: 0 }, level = 83
    for (const R of [0, 770]) {
      // Steep enough to reach the level on a 770 m globe, which curves away under a shallow ray.
      const ray = norm(0, R > 0 ? -0.8 : -0.33, -1)
      // A bed 8 m under the level, behind the pixel along this ray.
      let dist = 0
      for (let t = 1; t < 2000; t += 0.25) {
        const p = { x: cam.x + ray.x * t, y: cam.y + ray.y * t, z: cam.z + ray.z * t }
        if (flatFromDrawnCpu(p, 0, 0, R).y <= level - 8) { dist = t; break }
      }
      expect(dist).toBeGreaterThan(0)
      const stop = inlandAirStopCpu(cam, ray, dist, level, 0, 0, R)
      expect(stop).toBeLessThan(dist)
      const at = flatFromDrawnCpu({ x: cam.x + ray.x * stop, y: cam.y + ray.y * stop, z: cam.z + ray.z * stop }, 0, 0, R)
      expect(at.y).toBeCloseTo(level, 3)
      // A bed above the level (a dry bank behind a lake cell) is left alone.
      expect(inlandAirStopCpu(cam, ray, 20, level, 0, 0, R)).toBe(20)
    }
  })
})

describe('building the inland level map without a long frame (#631)', () => {
  it('yields on elapsed work, and limiting it to the inland box changes no cell', async () => {
    const THREE = await import('three/webgpu')
    const { buildWaterLevelMapSteps, WATER_LEVEL_CHECK_CELLS } = await import('../../src/world/weather/waterLevelMap')
    const size = 512, res = 64
    // A lake at 20 m round (50, -60), sea elsewhere below 0, land rising to the east.
    const ground = (x: number, z: number) => (Math.hypot(x - 50, z + 60) < 40 ? 12 : x * 0.05 - 5)
    // A shallow stream follows the sloping bed. A neighbouring cell's height would put mist through it.
    const level = (x: number, z: number, bed: number) => {
      if (x > 100 && x < 150 && Math.abs(z + 60) < 5) return bed + 1
      return Math.hypot(x - 50, z + 60) < 40 ? 20 : 0
    }
    // A zero budget yields at every check: the work is spread across many slices.
    const whole = buildWaterLevelMapSteps(size, 0, (x, z) => level(x, z, ground(x, z)), ground, null, res, undefined, undefined, 0)
    let wholeYields = 0
    while (!whole.next().done) wholeYields++
    expect(wholeYields).toBe(res * res / WATER_LEVEL_CHECK_CELLS - 1)
    // Compare cell by cell through the map's texture data.
    const { waterLevelMapData } = await import('../../src/world/weather/waterLevelMap')
    const all = Array.from(waterLevelMapData())
    const boxed = buildWaterLevelMapSteps(size, 0, level, ground, { any: true, minX: 5, maxX: 150, minZ: -105, maxZ: -15 }, res)
    while (!boxed.next().done) { /* slices */ }
    expect(Array.from(waterLevelMapData())).toEqual(all)
    expect(all.some((v) => THREE.DataUtils.fromHalfFloat(v) === 20)).toBe(true)
  })
})
