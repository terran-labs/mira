/**
 * Granite shelves (#820). What must stay true:
 *  - Off (kept for tuning), the ground is exactly what it was without the pass.
 *  - On is the default for every revision 2 Alpine world, saved or new; it carries no link row (#1054).
 *  - On, the ground is finite, seamless and the same twice. (Seam steps, NaN collisions, two
 *    players on different ground.)
 *  - On the finished world, after every later pass has had its say: each shelf floor is level
 *    enough to park on, no tree stands on a shelf or its approach, and every shelf is joined to
 *    the arrival pad by ground a vehicle can climb (the drive test holds an Omega's width). (A ledge you cannot reach, or one
 *    you drive onto and cannot leave.)
 *
 * The climbing limit is the Buggy's own tested ramp (tests/vehicles2/buggy-shared-chassis-570:
 * a 14 degree climb), not a number of this test's choosing.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet, applyWorldLink, encodeWorld } from '../../src/world/planets'
import { alpineShelves } from '../../shared/previewParams'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapePass, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { alpineGlaciatedPass } from '../../src/world/terrain/alpineGeo/landformPass'
import { graniteShelvesPass } from '../../src/world/terrain/alpineGeo/pass'
import { nearWeldedRock } from '../../src/world/terrain/caves/cavernLayout'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { defaultPasses } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { plantTalus } from '../../src/world/terrain/graniteBoulders/talus'
import { alpineRoadClearance } from '../../src/world/terrain/alpineLandform'
import { carveGraniteShelves, GOAT_LEDGES, ROAD_ENVELOPE, SHELVES, type GraniteShelf } from '../../src/world/terrain/alpineGeo/shelves'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

/** The Buggy's tested climb (buggy-shared-chassis-570.test.ts), as rise over run. */
const TESTED_CLIMB = Math.tan(14 * Math.PI / 180)
/** The owner's world in #820, two more, and the review's repro worlds (42: a later approach cut an
 * earlier shelf by 2.2 m and the pass lowered ground beside a road; 4242: talus on a shelf; 2024: a
 * finished shelf is cut off and given up, so the rest are carved again). */
const SEEDS = [894493, 4, 7, 42, 4242, 2024]

/** Shelves, then goat ledges (prototype): the same shape and the same rules. */
const benches = (d: TerrainData) => [...(d.graniteShelves ?? []), ...(d.goatLedges ?? [])]

function alpine(seed: number, shelves: number) {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  return { ...currentTerrainSettings(), alpineShelves: shelves }
}

const worlds = new Map<number, TerrainData>()
function world(seed: number): TerrainData {
  let d = worlds.get(seed)
  if (!d) { d = generateTerrain(seed, alpine(seed, 1)); worlds.set(seed, d) }
  return d
}

/**
 * The ground joined to the arrival pad by steps between neighbouring 4 m cells within the tested
 * climb, over cells whose own slope across 8 m is within it too (no zig-zagging up a hillside). The Omega's width on the carved approaches is held by the drive test
 * (tests/vehicles2/granite-shelf-drive-820), which drives one up and down.
 */
function joined(d: TerrainData, startX: number, startZ: number): Uint8Array {
  const n = d.resolution, m = n - 1, h = d.heights, c = d.cell
  const at = (i: number, j: number) => h[((j % m) + m) % m * n + ((i % m) + m) % m]
  const seen = new Uint8Array(m * m), queue = new Int32Array(m * m)
  let head = 0, tail = 0
  const start = cellOf(d, startX, startZ)
  const ground = new HeightSampler(d)
  seen[start] = 1; queue[tail++] = start
  while (head < tail) {
    const k = queue[head++], i = k % m, j = (k - i) / m, y = at(i, j)
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue
      const q = ((j + dj + m) % m) * m + (i + di + m) % m
      if (seen[q] || Math.abs(at(i + di, j + dj) - y) / (c * Math.hypot(di, dj)) > TESTED_CLIMB) continue
      // A diagonal step may cross the ridge between a cell's two triangles: ask the ground itself, halfway.
      if (di && dj) {
        const half = ground.heightAt((i + di / 2) * c - d.size / 2, (j + dj / 2) * c - d.size / 2), run = c * Math.SQRT1_2
        if (Math.max(Math.abs(half - y), Math.abs(at(i + di, j + dj) - half)) / run > TESTED_CLIMB) continue
      }
      // The cell itself must be ground a vehicle can hold (its slope across 8 m within the climb).
      const ii = i + di, jj = j + dj
      if (Math.hypot(at(ii + 1, jj) - at(ii - 1, jj), at(ii, jj + 1) - at(ii, jj - 1)) / (2 * c) > TESTED_CLIMB) continue
      seen[q] = 1; queue[tail++] = q
    }
  }
  return seen
}

function cellOf(d: TerrainData, x: number, z: number): number {
  const m = d.resolution - 1, half = d.size / 2
  const i = ((Math.round((x + half) / d.cell) % m) + m) % m, j = ((Math.round((z + half) / d.cell) % m) + m) % m
  return j * m + i
}

/** The approach's height beside (x, z), when the nearest point of the whole carved line lies on it; else null. */
function rampLevel(s: GraniteShelf, x: number, z: number): number | null {
  let best = Infinity, level: number | null = null
  for (let k = 0; k + 1 < s.path.length / 4; k++) {
    const [ax, az, ay, , bx, bz, by] = s.path.subarray(4 * k, 4 * k + 8)
    const ex = bx - ax, ez = bz - az, t = Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)))
    const d = Math.hypot(x - ax - ex * t, z - az - ez * t)
    if (d < best) { best = d; level = k + 1 >= s.approachStart && t > 0 ? ay + (by - ay) * t : null }
  }
  return level
}

describe('granite shelves (#820)', () => {
  // The owner (#1054): terrain that is better in every way reaches every world, saved ones too. A link
  // made before the shelves, or after, opens on shelved ground, and no link names the setting.
  it('opens old and new Alpine links on shelved ground', () => {
    expect(alpineShelves.def.default).toBe(1)
    applyWorldLink('alpine.894493~terrain.alpineRevision=2')
    expect(currentTerrainSettings()).toMatchObject({ alpineRevision: 2, alpineShelves: 1 })
    applyPlanet('alpine', 894493, { nameSeed: 0, fresh: true })
    const link = encodeWorld()
    expect(link).not.toContain('terrain.alpineShelves=')
    applyWorldLink(link)
    expect(currentTerrainSettings().alpineShelves).toBe(1)
  })

  it('leaves the ground unchanged when off', () => {
    const off = alpine(4, 0)
    const withPass = generateTerrain(4, off, { passes: [shapePass, alpineGlaciatedPass, graniteShelvesPass] })
    const without = generateTerrain(4, off, { passes: [shapePass, alpineGlaciatedPass] })
    expect(terrainChecksum(withPass)).toBe(terrainChecksum(without))
    expect(withPass.graniteShelves).toBeUndefined()
  })

  // Bug caught: a cut wall that ends in mid air under steeper ground (review N1: seed 894493 at
  // x 748 z -548 dropped 38 m beside untouched ground, 4242 at (152, 516) 40 m). Wherever a carved cell
  // meets one the pass left alone, the step between them may not exceed what the hill already had
  // there or the pass's own limit (SHELVES.maxStep, the wall's rise across one and a half cells),
  // whichever is greater.
  it('leaves no new step against untouched ground and keeps the rock joined at cave mouths', () => {
    const limit = SHELVES.maxStep + 0.01
    for (const seed of [...SEEDS, 373048]) {
      const on = world(seed), off = generateTerrain(seed, alpine(seed, 0))
      const n = on.resolution, m = n - 1, a = on.heights, b = off.heights
      expect(on.cell).toBe(4)
      const at = (h: Float32Array, i: number, j: number) => h[((j % m) + m) % m * n + ((i % m) + m) % m]
      let worst = 0, where = '', moved = 0
      for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
        if (a[j * n + i] === b[j * n + i]) continue
        // A cave is cut and joined to the mountain before the shelves. Moving a cell
        // beneath the join opens a crack or leaves a step across the entrance.
        if (nearWeldedRock(off, i * on.cell - on.size / 2, j * on.cell - on.size / 2)) moved++
        if (Math.abs(at(a, i, j) - at(b, i, j)) < 0.01) continue
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (Math.abs(at(a, i + di, j + dj) - at(b, i + di, j + dj)) >= 0.01) continue
          const step = Math.abs(at(a, i, j) - at(a, i + di, j + dj))
          const before = Math.abs(at(b, i, j) - at(b, i + di, j + dj))
          const over = step - Math.max(before, limit)
          if (over > worst) { worst = over; where = `cell (${i}, ${j}): ${step.toFixed(1)} m, was ${before.toFixed(1)} m` }
        }
      }
      expect(moved, `seed ${seed} cells moved at a cave mouth`).toBe(0)
      expect(worst, `seed ${seed} ${where}`).toBe(0)
    }
  }, 180_000)

  // Bug caught: ledges taken back out of the ground left scars, walls across a neighbour, or floors nothing
  // could use again. A shelf that no ground can join makes every ledge give way, so nothing may be left.
  it('leaves the hill as it was when every ledge has to go', () => {
    const d = generateTerrain(4, alpine(4, 0))
    const carve = (keepJoined: GraniteShelf[]) => {
      const heights = d.heights.slice(), claimed = new Float32Array(heights.length).fill(NaN)
      claimed[5] = 12
      const out = carveGraniteShelves({ ...d, heights }, { seed: 4, keep: [], pads: d.layout.spawns, claimed, keepJoined, approach: false }, GOAT_LEDGES)
      return { heights, claimed, out }
    }
    expect(carve([]).out.shelves.length).toBeGreaterThan(1)
    const never: GraniteShelf = { x: 0, z: 0, y: 0, length: 0, width: 0, approachWidth: 0, path: new Float32Array(0), approachStart: 0 }
    const { heights, claimed, out } = carve([never])
    expect(out.shelves).toHaveLength(0)
    expect(heights.findIndex((h, k) => h !== d.heights[k])).toBe(-1)
    expect(out.clear.includes(1)).toBe(false)
    expect(claimed.findIndex((c, k) => k === 5 ? c !== 12 : c === c)).toBe(-1)
  }, 120_000)

  // Bug caught: a shelf that had to go left its neighbour with a wall or a hole where the two crossed. The first
  // of two crossing floors cannot be reached and goes; the ground where they crossed was a knoll, or a dip the
  // first could fill and the second, half a metre higher, could not.
  it.each([['a knoll', 104], ['a dip too deep to fill', 97.75]])('leaves no fault in a neighbour when a shelf goes, over %s', (_, ground) => {
    const n = 65, cell = 4, size = 256, heights = new Float32Array(n * n).fill(100.5)
    const at = (x: number, z: number) => (z + 128) / cell * n + (x + 128) / cell
    heights[at(20, 0)] = ground
    // Water either side of the first floor's middle: no way to it.
    const water = new Uint8Array(n * n)
    for (let x = -128; x <= 128; x += cell) for (const z of [16, 20, 108, 112]) water[at(x, z)] = 1
    const line = (points: number[][], y: number): GraniteShelf => ({ x: 0, z: 0, y, length: 0, width: 12, approachWidth: 12,
      path: new Float32Array(points.flatMap(([x, z]) => [x, z, y, 6])), approachStart: points.length })
    const run = Array.from({ length: 24 }, (_, k) => k * cell)
    const first = line(run.map(k => [20, k - 8]), 100), second = line(run.map(k => [k - 44, 0]), 100.5)
    const { shelves } = carveGraniteShelves({ resolution: n, cell, size, heights },
      { seed: 1, keep: [], pads: [{ x: -80, z: -60 }], prepare: () => ({ water }), lines: [first, second] })
    expect(shelves).not.toContain(first)
    if (ground > 100) expect(shelves).toEqual([second])
    expect(heights[at(20, 0)]).toBe(shelves.includes(second) ? 100.5 : ground)
  })

  it('is finite, seamless and repeatable', () => {
    const on = alpine(4, 1)
    const a = generateTerrain(4, on, { passes: [shapePass, alpineGlaciatedPass, graniteShelvesPass] })
    const b = generateTerrain(4, on, { passes: [shapePass, alpineGlaciatedPass, graniteShelvesPass] })
    expect(terrainChecksum(a)).toBe(terrainChecksum(b))
    const { heights, resolution: n } = a
    for (let k = 0; k < heights.length; k++) if (!Number.isFinite(heights[k])) throw new Error(`non-finite height at ${k}`)
    for (let i = 0; i < n; i++) {
      expect(heights[i * n + n - 1]).toBe(heights[i * n])
      expect(heights[(n - 1) * n + i]).toBe(heights[i])
    }
  })

  it.each(SEEDS)('seed %i: shelves are level, clear of trees and reachable from the pad', seed => {
    const d = world(seed)
    const shelves = d.graniteShelves ?? []
    // How many shelves a world has is tuning, and a world may have none; the owner's world, where he
    // asked for them, must have some.
    if (seed === 894493) expect(shelves.length, 'shelves on the owner\'s world').toBeGreaterThanOrEqual(1)
    const faults: string[] = []
    const ground = (x: number, z: number) => {
      const half = d.size / 2, m = d.resolution - 1
      const fx = (x + half) / d.cell, fz = (z + half) / d.cell, i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
      const at = (a: number, b: number) => d.heights[((b % m) + m) % m * d.resolution + ((a % m) + m) % m]
      return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
    }
    // Reachable from the pad over climbable ground.
    const pad = d.layout.spawns[0]
    const seen = joined(d, pad.x, pad.z)
    // Goat ledges (prototype) are held to every shelf rule.
    for (const [index, s] of benches(d).entries()) {
      const label = `${index < shelves.length ? 'shelf' : 'ledge'} ${index} at (${s.x.toFixed(0)}, ${s.z.toFixed(0)})`
      // Level: inside the floor band (2 m in from its edges and ends) the ground sits on the floor's
      // height and no step between neighbouring samples exceeds half the tested climb.
      let worst = 0, dip = 0
      // Steps of one heightfield cell: the ground has no finer slope than that.
      const step = 4
      // Centreline points far enough from both ends that the sampled disc stays on the floor.
      const margin = Math.ceil(s.width / 4) + 1
      for (let k = margin; k < s.approachStart - margin; k++) {
        const x = s.path[4 * k], z = s.path[4 * k + 1], r = s.path[4 * k + 3] - 2
        for (let ox = -r; ox <= r; ox += step) for (let oz = -r; oz <= r; oz += step) {
          if (Math.hypot(ox, oz) > r) continue
          const y = ground(x + ox, z + oz)
          dip = Math.max(dip, Math.abs(y - s.y))
          // Only steps whose far end is on the floor too.
          if (Math.hypot(ox + step, oz) <= r) worst = Math.max(worst, Math.abs(ground(x + ox + step, z + oz) - y) / step)
          if (Math.hypot(ox, oz + step) <= r) worst = Math.max(worst, Math.abs(ground(x + ox, z + oz + step) - y) / step)
        }
      }
      if (worst > TESTED_CLIMB * 0.5) faults.push(`${label}: floor grade ${worst.toFixed(2)}`)
      if (dip > 0.6) faults.push(`${label}: floor strays ${dip.toFixed(2)} m from its level`)
      // No tree on the floor or the approach.
      for (let t = 0; t < d.trees.length; t += TREE_STRIDE) {
        const tx = d.trees[t], tz = d.trees[t + 2]
        for (let k = 0; k < s.path.length; k += 4) {
          if (Math.hypot(tx - s.path[k], tz - s.path[k + 1]) < s.path[k + 3] - 1) { faults.push(`${label}: tree at (${tx.toFixed(0)}, ${tz.toFixed(0)})`); break }
        }
      }
      // Reachable: some cell of the floor's middle third lies in the pad's drivable region. A goat
      // ledge has no approach (approachWidth 0); the drive test holds that a vehicle can drive off one.
      if (s.approachWidth === 0) continue
      let reached = false
      for (let k = Math.floor(s.approachStart / 3); k < Math.ceil(2 * s.approachStart / 3) && !reached; k++) {
        if (seen[cellOf(d, s.path[4 * k], s.path[4 * k + 1])]) reached = true
      }
      if (!reached) faults.push(`${label}: not reachable from the pad`)
    }
    expect(faults, faults.join('\n')).toEqual([])
  }, 120_000)

  it.each(SEEDS)('seed %i: every shelf keeps its floor across its stated width, approach included', seed => {
    // A later carve may not take a bench away (the review's A2: seed 42 lost 2.2 m of a floor).
    const d = world(seed)
    const n = d.resolution, m = n - 1, half = d.size / 2
    const roadClear = alpineRoadClearance(d, { firstX: 1, lastX: n - 2, firstZ: 1, lastZ: n - 2 }, ROAD_ENVELOPE + 1)
    const at = (x: number, z: number) => (((Math.round((z + half) / d.cell) % m) + m) % m) * n + (((Math.round((x + half) / d.cell) % m) + m) % m)
    const faults: string[] = []
    for (const [index, s] of benches(d).entries()) {
      const count = s.path.length / 4
      let worst = 0, where = ''
      // Every grid cell well inside the stated width (1.5 m in from its edge) around each centreline
      // point sits at that point's floor level; an 8 m goat ledge has only a couple of cells across.
      for (let k = 0; k < count; k++) {
        const px = s.path[4 * k], pz = s.path[4 * k + 1], r = s.path[4 * k + 3] - 1.5
        const i0 = Math.round((px + half) / d.cell), j0 = Math.round((pz + half) / d.cell), reach = Math.ceil(r / d.cell)
        for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
          const x = (i0 + di) * d.cell - half, z = (j0 + dj) * d.cell - half, off = Math.hypot(x - px, z - pz)
          if (off > r) continue
          const c = at(x, z)
          // The approach may end inside a road's envelope, which the carve leaves as the road graded it.
          if (roadClear[c] < ROAD_ENVELOPE) continue
          // A shelf's floor is level; an approach is a ramp, which may tilt across a bend as far as a
          // vehicle can hold (the tested climb over the offset) and differs along it by its grade.
          // A cell near the floor's end that lies on the ramp itself is held to the ramp's height there.
          const level = k < s.approachStart ? rampLevel(s, x, z) ?? s.path[4 * k + 2] : s.path[4 * k + 2]
          const e = Math.abs(d.heights[c] - level) - (k >= s.approachStart ? TESTED_CLIMB * off : 0)
          if (e > worst) { worst = e; where = `path ${k}/${count}` }
        }
      }
      if (worst > 0.8) faults.push(`shelf ${index} at (${s.x.toFixed(0)}, ${s.z.toFixed(0)}): ${worst.toFixed(1)} m beyond what its floor allows at ${where}`)
    }
    expect(faults, faults.join('\n')).toEqual([])
  }, 120_000)

  it.each(SEEDS)('seed %i: the shelves leave every road\'s envelope as the road graded it', seed => {
    // The review's A3: seed 42 had ground beside a road lowered by up to 3.6 m.
    applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
    const settings = currentTerrainSettings()
    const all = defaultPasses(), i = all.findIndex(p => p.name === 'graniteShelves')
    const before = generateTerrain(seed, settings, { passes: all.slice(0, i) })
    const after = generateTerrain(seed, settings, { passes: all.slice(0, i + 1) })
    const n = before.resolution
    const roadClear = alpineRoadClearance(before, { firstX: 1, lastX: n - 2, firstZ: 1, lastZ: n - 2 }, ROAD_ENVELOPE + 1)
    let changed = 0
    for (let k = 0; k < before.heights.length; k++) if (roadClear[k] < ROAD_ENVELOPE && before.heights[k] !== after.heights[k]) changed++
    expect(changed, 'cells inside a road envelope the shelves changed').toBe(0)
  }, 120_000)

  it.each(SEEDS)('seed %i: solid scenery keeps off every shelf and approach', seed => {
    // The shared keep-out every solid placer consults (SceneryOccupancy and onGraniteShelf) covers
    // every shelf and approach point...
    const d = world(seed)
    const shelves = benches(d)
    const keepOut = structuralOccupancy(d)
    let uncovered = 0
    for (const s of shelves) for (let k = 0; k < s.path.length; k += 4) if (!keepOut.overlaps(s.path[k], s.path[k + 1], 0.5)) uncovered++
    expect(uncovered, 'shelf points the shared keep-out misses').toBe(0)
    // ...and the Alpine rock placers, run on the finished world, leave the floors and approaches open
    // (the review's A1: an erratic on seed 894493, cliffs on seed 4, talus on seed 4242).
    const sampler = new HeightSampler(d)
    const outcrops = composeBands(sampler, plantAlpineOutcroppings(d, sampler))
    const solids = [
      ...plantGlacialErratics(d, sampler).filter(r => r.solid).map(r => ({ x: r.x, z: r.z, r: r.radius })),
      ...outcrops.map(o => ({ x: o.x, z: o.z, r: Math.max(o.sx, o.sz) })),
      ...plantTalus(d, sampler, outcrops).filter(t => t.solid).map(t => ({ x: t.x, z: t.z, r: t.radius })),
    ]
    const faults: string[] = []
    for (const f of solids) for (const [index, s] of shelves.entries()) {
      for (let k = 0; k < s.path.length; k += 4) {
        if (Math.hypot(f.x - s.path[k], f.z - s.path[k + 1]) < f.r + s.path[k + 3] - 1) { faults.push(`rock r ${f.r.toFixed(1)} at (${f.x.toFixed(0)}, ${f.z.toFixed(0)}) on shelf ${index}`); break }
      }
    }
    expect(faults, faults.join('\n')).toEqual([])
  }, 120_000)
})
