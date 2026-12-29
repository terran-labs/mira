/**
 * Goat trails (#820). The bugs a player would see: a trail that wanders off where no goat ever
 * walks, a world with goats and no trails, grass left standing on the worn tread, trails that
 * change the ground a vehicle drives on, a trail that jumps metres in one step and draws a dark
 * wedge across the snow, a strip of brown soil lying on snow or painted across bare granite, or two
 * trails crossing in a clean X.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { goatBands, goatLinger, goatPace, goatScurry } from '../../shared/faunaParams'
import { wrapDelta } from '../../shared/wrap'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { applyPlanet } from '../../src/world/planets'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { PINCH_REACH, TrailMap, goatTrailLines, joinCrossings, showsAsX, trailCrossings, trailLedges, treadsTrail } from '../../src/world/terrain/goatTrails/lines'
import { hardGround } from '../../src/world/terrain/goatTrails/hardGround'
import { GoatTrails, goatTrailWidth, ribbon } from '../../src/world/terrain/goatTrails/GoatTrails'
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
      const lines = goatTrailLines(bands, trailLedges(data), ground, data.size, { half: goatTrailWidth.def.default, trees: data.trees })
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
      // Where two trails meet they join: none runs clean across another.
      const meet = trailCrossings(lines, data.size)
      expect(meet.filter(c => showsAsX(lines, c)), 'trails that cross in an X').toEqual([])
      // No soil line on rock: steep granite and the floor of every shelf are hard, with either look of the rock, and
      // level meadow is not. (Right at the foot of a wall the drawn rock and the collider part ways by a metre or two.)
      const normal = { x: 0, y: 1, z: 0 }, points = lines.flatMap(l => Array.from({ length: l.pts.length / 2 }, (_, i) => [l.pts[2 * i], l.pts[2 * i + 1]]))
      const steep: number[][] = [], level: number[][] = []
      for (let k = 0; k < 20000; k++) {
        const x = (k * 97.31) % data.size - data.size / 2, z = (k * 53.77) % data.size - data.size / 2
        if (sampler.heightAndNormalAt(x, z, normal) < 5) continue
        if (normal.y < .5) steep.push([x, z]); else if (normal.y > .985) level.push([x, z])
      }
      for (const pbr of [true, false]) {
        const hard = hardGround(data, ground, 0, { pbr, useF16: false, shift: { x: 0, y: 0 } })
        const share = (of: number[][], is: (h: number) => boolean) => of.filter(([x, z]) => is(hard(x, z))).length / Math.max(1, of.length)
        expect(share(steep, h => h > .8), `steep rock, of ${steep.length} places`).toBeGreaterThan(.95)
        expect(share(level, h => h < .35), `level ground, shelves and all, of ${level.length} places`).toBeGreaterThan(.75)
        for (const { path, approachStart } of data.graniteShelves ?? []) for (let k = 0; k < approachStart; k++) {
          if (path[4 * k + 3] > 3) expect(hard(path[4 * k], path[4 * k + 1]), 'the middle of a shelf').toBeGreaterThan(.8)
        }
        const [soil, rock] = [share(points, h => h < .35), share(points, h => h > .8)]
        // A whole circuit can be on granite. Lay a metre of tread on each surface and check
        // the hardness the trail actually sends to the shader, regardless of where this band lives.
        const tread = ([x, z]: number[]) => {
          const line = { pts: new Float32Array([x, z, x + 1, z]), wear: 1, half: goatTrailWidth.def.default }
          const strip = ribbon([line], ground, undefined, undefined, true, () => 0, hard)
          const hardness = strip.getAttribute('lies').getZ(1)
          strip.dispose()
          return hardness
        }
        expect(tread(level.find(([x, z]) => hard(x, z) < .35)!), 'worn soil on meadow').toBeLessThan(.35)
        expect(tread(steep.find(([x, z]) => hard(x, z) > .8)!), 'polish on granite').toBeGreaterThan(.8)
        console.log(`seed ${seed}, ${pbr ? 'textured' : 'plain'} rock: ${Math.round(100 * soil)} % of the trails on soil, ${Math.round(100 * rock)} % on rock or a tread; ${steep.length} steep and ${level.length} level places`)
      }
      // A look only: building the trails leaves the ground the colliders use untouched.
      expect(data.heights).toEqual(heights)
      console.log(`seed ${seed}: ${bands.plan.groups.length} bands, ${lines.length} lines, ${lines.reduce((n, l) => n + l.pts.length / 2, 0)} points, ${meet.length} meetings`)
    })
  }

  it('joins a trail it meets, and goes on beyond it', () => {
    const straight = (dx: number, dz: number) => new Float32Array(Array.from({ length: 61 }, (_, i) => [dx * (i - 30.5), dz * (i - 30.5)]).flat())
    const crossed = [{ pts: straight(1, 0), wear: .4, half: .2 }, { pts: straight(0, 1), wear: 1, half: .2 }]
    expect(trailCrossings(crossed, 2048).filter(c => showsAsX(crossed, c))).toHaveLength(1)
    const [faint, strong] = joinCrossings(crossed, 2048)
    expect(trailCrossings([faint, strong], 2048).filter(c => showsAsX([faint, strong], c))).toEqual([])
    expect(Array.from(strong.along!), 'the stronger runs on').toEqual(Array(61).fill(1))
    expect(Array.from(faint.along!.slice(0, 31)), 'the fainter reaches it').toEqual(Array(31).fill(1))
    expect(faint.along![45], 'and is back beyond it').toBe(1)
    expect(faint.pts).toEqual(crossed[0].pts)
  })

  it.each([true, false])('plants against the final map and draws the same trails with a warm-up of %s', async warm => {
    const { data, sampler } = worlds.get(SEEDS[0])!
    const trees = forestOccupancy(data)
    const bands = planGoats(data, sampler, TUNING, (x, z, r) => !trees.overlaps(x, z, r))
    const camera = new THREE.PerspectiveCamera()
    const trails = new GoatTrails(new THREE.Scene(), sampler, { at: () => 0, sun: new THREE.Vector3(0, 1, 0) })
    try {
      trails.update(bands, camera, false)
      const planted = trails.map!
      expect(planted.empty).toBe(false)
      trails.update(bands, camera, false)
      expect(trails.triangles()).toBe(0)
      if (warm) await trails.warm(async () => {})
      else {
        const line = planted.lines[0]
        camera.position.set(line.pts[0], 1, line.pts[1])
        await vi.waitFor(() => {
          trails.update(bands, camera, true)
          expect(trails.group.children.some(m => m.name === 'goat trail' && m.visible)).toBe(true)
        }, { timeout: 5000, interval: 10 })
      }
      expect(trails.map).toBe(planted)
      const triangles = trails.triangles()
      expect(triangles).toBeGreaterThan(0)
      trails.snowMoved()
      trails.update(bands, camera)
      expect(trails.triangles()).toBe(triangles)
    } finally { trails.dispose() }
  })

  it('knows the snow it crosses, and is built before it is seen', () => {
    // Half the hillside under snow: every point of the ribbon carries the share drawn where it lies.
    const at = (x: number) => x > 0 ? 1 : 0
    const g = ribbon([{ pts: new Float32Array([-2, 0, -1, 0, 1, 0, 2, 0]), wear: 1, half: .2 }], () => 0, undefined, undefined, true, at)
    const snow = g.getAttribute('lies')
    expect(Array.from({ length: snow.count }, (_, i) => snow.getX(i))).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
    // The mesh that builds the pipeline at entry has the ribbon's own layout, or the first trail in view builds one there.
    const scene = new THREE.Scene(), trails = new GoatTrails(scene, worlds.get(SEEDS[0])!.sampler, { at, sun: new THREE.Vector3(0, 1, 0) })
    const layout = (geometry: THREE.BufferGeometry) => Object.entries(geometry.attributes).map(([name, a]) => `${name} ${a.itemSize}`).sort()
    expect(layout((trails.group.children[0] as THREE.Mesh).geometry)).toEqual(layout(g))
    trails.dispose()
  })
})
