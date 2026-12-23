/**
 * Granite shelves (#820). What must stay true:
 *  - Off (the default on every channel, and every saved world without the stamp), the ground is
 *    exactly what it was. (Saved worlds shifting under parked vehicles.)
 *  - A fresh Alpine world stamps it on. An Alpine link shared before shelves existed (the compact
 *    `terrain.alpineRevision=2` form, which expands to the Sierra preset) opens without them and on
 *    the same ground; a link shared from a world with shelves carries link version 1 (#827) and opens
 *    with them.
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
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapePass, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { alpineGeomorphPass, graniteShelvesPass } from '../../src/world/terrain/alpineGeo/pass'
import { TREE_STRIDE } from '../../src/world/terrain/forest'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

/** The Buggy's tested climb (buggy-shared-chassis-570.test.ts), as rise over run. */
const TESTED_CLIMB = Math.tan(14 * Math.PI / 180)
/** The owner's world in #820, and two more. */
const SEEDS = [894493, 4, 7]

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
  seen[start] = 1; queue[tail++] = start
  while (head < tail) {
    const k = queue[head++], i = k % m, j = (k - i) / m, y = at(i, j)
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue
      const q = ((j + dj + m) % m) * m + (i + di + m) % m
      if (seen[q] || Math.abs(at(i + di, j + dj) - y) / (c * Math.hypot(di, dj)) > TESTED_CLIMB) continue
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

describe('granite shelves (#820)', () => {
  it('is off by default and stamped on fresh Alpine worlds', () => {
    expect(alpineShelves.def.default).toBe(0)
    expect(ALPINE_SIERRA_SETTINGS['terrain.alpineShelves']).toBe(1)
  })

  it('keeps an older compact link on its ground and carries shelves in new links', () => {
    applyWorldLink('alpine.894493~terrain.alpineRevision=2')
    const old = currentTerrainSettings()
    expect(old).toMatchObject({ alpineRevision: 2, alpineGeomorph: 1, alpineShelves: 0 })
    const linked = generateTerrain(894493, old)
    const before = generateTerrain(894493, { ...old, alpineShelves: undefined })
    expect(terrainChecksum(linked)).toBe(terrainChecksum(before))
    applyPlanet('alpine', 894493, { nameSeed: 0, fresh: true })
    // A fresh world's link carries the link version (#827), not the setting itself.
    const link = encodeWorld()
    expect(link).toMatch(/(?:~|,)v=1(?:,|$)/)
    expect(link).not.toContain('terrain.alpineShelves=')
    applyWorldLink(link)
    expect(currentTerrainSettings().alpineShelves).toBe(1)
  }, 120_000)

  it('leaves the ground unchanged when off', () => {
    const off = alpine(4, 0)
    const withPass = generateTerrain(4, off, { passes: [shapePass, alpineGeomorphPass, graniteShelvesPass] })
    const without = generateTerrain(4, off, { passes: [shapePass, alpineGeomorphPass] })
    expect(terrainChecksum(withPass)).toBe(terrainChecksum(without))
    expect(withPass.graniteShelves).toBeUndefined()
  })

  it('is finite, seamless and repeatable', () => {
    const on = alpine(4, 1)
    const a = generateTerrain(4, on, { passes: [shapePass, alpineGeomorphPass, graniteShelvesPass] })
    const b = generateTerrain(4, on, { passes: [shapePass, alpineGeomorphPass, graniteShelvesPass] })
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
    // How many shelves a world has is tuning (tools/alpine-geomorph-lab.ts reports it); that it has some is not.
    expect(shelves.length, 'shelves on the world').toBeGreaterThanOrEqual(1)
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
    for (const [index, s] of shelves.entries()) {
      const label = `shelf ${index} at (${s.x.toFixed(0)}, ${s.z.toFixed(0)})`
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
      // Reachable: some cell of the floor's middle third lies in the pad's drivable region.
      let reached = false
      for (let k = Math.floor(s.approachStart / 3); k < Math.ceil(2 * s.approachStart / 3) && !reached; k++) {
        if (seen[cellOf(d, s.path[4 * k], s.path[4 * k + 1])]) reached = true
      }
      if (!reached) faults.push(`${label}: not reachable from the pad`)
    }
    expect(faults, faults.join('\n')).toEqual([])
  }, 120_000)
})
