/**
 * Goat trails (#820). The bugs a player would see: a trail that wanders off where no goat ever
 * walks, a world with goats and no trails, grass left standing on the worn tread, trails that
 * change the ground a vehicle drives on, a trail that jumps metres in one step and draws a dark
 * wedge across the snow, or a strip of brown soil lying on snow.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { goatBands, goatLinger, goatPace, goatScurry } from '../../shared/faunaParams'
import { wrapDelta } from '../../shared/wrap'
import { goatLedgesOf, planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { applyPlanet } from '../../src/world/planets'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { PINCH_REACH, TrailMap, goatTrailLines, treadsTrail } from '../../src/world/terrain/goatTrails/lines'
import { GoatTrails, goatTrailWidth, ribbon } from '../../src/world/terrain/goatTrails/GoatTrails'
import { JointSlots } from '../../src/world/terrain/goatTrails/JointSlots'
import * as THREE from 'three/webgpu'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const TUNING = { bands: goatBands.def.default, scurry: goatScurry.def.default, linger: goatLinger.def.default, pace: goatPace.def.default }
const SEEDS = [894493, 4242]
const worlds = new Map<number, { data: TerrainData; sampler: HeightSampler; heights: Float32Array }>()

beforeAll(() => {
  for (const seed of SEEDS) {
    applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    worlds.set(seed, { data, sampler: new HeightSampler(data), heights: data.heights.slice() })
  }
}, 120_000)

describe('goat trails', () => {
  for (const seed of SEEDS) {
    it(`runs where the goats walk and nowhere else, seed ${seed}`, () => {
      const { data, sampler, heights } = worlds.get(seed)!
      const trees = forestOccupancy(data)
      const bands = planGoats(data, sampler, TUNING, (x, z, r) => !trees.overlaps(x, z, r))
      expect(bands.plan.groups.length, 'this world has goats').toBeGreaterThan(0)
      const ground = (x: number, z: number) => sampler.heightAt(x, z)
      const lines = goatTrailLines(bands, goatLedgesOf(data), ground, data.size, { half: goatTrailWidth.def.default, trees: data.trees })
      const map = new TrailMap(lines, data.size)
      expect(map.empty).toBe(false)
      // Every leader's step is beside a trail: on it, or within the reach where side-by-side threads
      // pinch together (a thread may be drawn onto its neighbour by up to that much).
      let steps = 0, near = 0
      const pts = lines.flatMap(l => Array.from(l.pts))
      for (const group of bands.plan.groups) for (const leg of group.members[0].legs) {
        if (!treadsTrail(leg)) continue
        for (let i = 0; i < leg.path.n; i += 4) {
          steps++
          const x = leg.path.x[i], z = leg.path.z[i]
          for (let k = 0; k < pts.length; k += 2) if (Math.hypot(wrapDelta(x, pts[k], data.size), wrapDelta(z, pts[k + 1], data.size)) < PINCH_REACH) { near++; break }
        }
      }
      expect(near / steps).toBeGreaterThan(0.97)
      // Far from every band's home there is no trail.
      const homes = bands.homes
      let checked = 0
      for (let k = 0; k < 400; k++) {
        const x = (k * 97.31) % data.size - data.size / 2, z = (k * 53.77) % data.size - data.size / 2
        if (homes.some(h => Math.hypot(wrapDelta(h.x, x, data.size), wrapDelta(h.z, z, data.size)) < h.radius + 160)) continue
        checked++
        expect(map.wearAt(x, z), `${x}, ${z}`).toBe(0)
      }
      expect(checked).toBeGreaterThan(50)
      // A trail goes round a trunk: no tread passes over one (the phone frame of 23 December showed a
      // conifer standing in the middle of a trail).
      const t = data.trees
      let through = 0
      for (const line of lines) for (let i = 0; i < line.pts.length; i += 2) {
        const x = line.pts[i], z = line.pts[i + 1]
        for (let k = 0; k < t.length; k += 5) {
          const dx = wrapDelta(x, t[k], data.size), dz = wrapDelta(z, t[k + 2], data.size)
          if (Math.abs(dx) < 3 && Math.abs(dz) < 3 && Math.hypot(dx, dz) < t[k + 3] * 0.4 + line.half) through++
        }
      }
      expect(through, 'trail points over a trunk').toBe(0)
      // No trail jumps or doubles back: the ribbon stretched or folded there and showed as a dark wedge.
      const steps1 = lines.flatMap(({ pts: p }) => Array.from({ length: p.length / 2 - 1 }, (_, i) => Math.hypot(p[2 * i + 2] - p[2 * i], p[2 * i + 3] - p[2 * i + 1])))
      const turns = lines.flatMap(({ pts: p }) => Array.from({ length: p.length / 2 - 2 }, (_, i) => {
        const [a, b, c, d] = [p[2 * i + 2] - p[2 * i], p[2 * i + 3] - p[2 * i + 1], p[2 * i + 4] - p[2 * i + 2], p[2 * i + 5] - p[2 * i + 3]]
        return Math.abs(Math.atan2(a * d - b * c, a * c + b * d)) * 180 / Math.PI
      }))
      expect(Math.max(...steps1), 'longest step, metres').toBeLessThanOrEqual(1.5)
      expect(Math.max(...turns), 'sharpest turn, degrees').toBeLessThanOrEqual(60)
      // A look only: building the trails leaves the ground the colliders use untouched.
      expect(data.heights).toEqual(heights)
      console.log(`seed ${seed}: ${bands.plan.groups.length} bands, ${lines.length} lines, ${lines.reduce((n, l) => n + l.pts.length / 2, 0)} points`)
    })
  }

  it('knows the snow it crosses, and is built before it is seen', () => {
    // Half the hillside under snow: every point of the ribbon carries the share drawn where it lies.
    const at = (x: number) => x > 0 ? 1 : 0
    const g = ribbon([{ pts: new Float32Array([-2, 0, -1, 0, 1, 0, 2, 0]), wear: 1, half: .2 }], () => 0, undefined, undefined, true, at)
    const snow = g.getAttribute('snow')
    expect(Array.from({ length: snow.count }, (_, i) => snow.getX(i))).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
    // The mesh that builds the pipeline at entry has the ribbon's own layout, or the first trail or crack in view builds one there.
    const scene = new THREE.Scene(), trails = new GoatTrails(scene, worlds.get(SEEDS[0])!.sampler, { at, sun: new THREE.Vector3(0, 1, 0) })
    const layout = (geometry: THREE.BufferGeometry) => Object.entries(geometry.attributes).map(([name, a]) => `${name} ${a.itemSize}`).sort()
    const slots = new JointSlots(scene, worlds.get(SEEDS[0])!.sampler, at)
    for (const drawn of [trails, slots]) {
      expect(layout((drawn.group.children[0] as THREE.Mesh).geometry)).toEqual(layout(g))
      drawn.dispose()
    }
  })
})
