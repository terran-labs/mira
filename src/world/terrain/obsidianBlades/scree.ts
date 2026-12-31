import { Vector3 } from 'three/webgpu'
import { wrapCoord } from '../../../../shared/wrap'
import { nearCavern } from '../caves/cavernLayout'
import type { TerrainData } from '../generate'
import { type BankStone, plantBank } from '../LavaBankRocks'
import type { BankSources } from '../lavaBanks'
import { builtOn, keepPlants } from '../madeGround'
import { hash2, length2D, rng } from '../noise'
import { structuralOccupancy } from '../sceneryOccupancy'
import { rootClear } from './ramps'
import { glassWave, spread, type Direction } from './direction'
import type { Ground, Shard } from './shape'

export interface Chip extends Direction {
  x: number; z: number; seed: number; length: number
}
export interface Scree {
  x: number; z: number; chips: Chip[]
}

const tile = 32
export const screeRadius = tile * Math.SQRT1_2 + 1

/** A fractured plate. Four irregular sides taper off towards one
 * polished face. A slant shared by the two rings keeps each face planar. */
export function flake(c: Chip, ground: Ground): Shard {
  const { x, z, seed, dirX, dirZ, length } = c
  const next = rng(seed)
  const foot = ground(x, z)
  const width = length * (.39 + .51 * next())
  const height = width * (.51 + .54 * next())
  const taper = .27 + next() * .65, shift = (.5 - next()) * (1 - taper)
  const tilt = (next() - .5) * .66
  const dx = (ground(x + .5, z) - ground(x - .5, z)) * .75
  const dz = (ground(x, z + .5) - ground(x, z - .5)) * .75
  const incline = .8 / Math.max(1, length2D(dx, dz))
  const ends = [[-.5, -.5 + next() * .38], [.5 - next() * .4, -.5], [.5, .5 - next() * .31], [-.5 + next() * .58, .5]]
  const points: Vector3[] = []
  for (const top of [false, true]) for (const [u, v] of ends) {
    const along = length * (top ? v * taper + shift : v)
    const across = width * u * (top ? taper : 1)
    const a = dirX * along + dirZ * across, b = dirZ * along - dirX * across
    const y = foot + incline * (dx * a + dz * b) + tilt * across + height * (top ? .84 : -.4)
    points.push(new Vector3(x + a, y, z + b))
  }
  // Size is the longest corner pair, including any tilt along a bank.
  let span2 = 0
  for (let i = 1; i < points.length; i++) for (let j = 0; j < i; j++) {
    span2 = Math.max(span2, points[i].distanceToSquared(points[j]))
  }
  const scale = length / Math.sqrt(span2)
  let gap = Infinity
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    p.set(x + (p.x - x) * scale, foot + (p.y - foot) * scale, z + (p.z - z) * scale)
    if (i < 4) gap = Math.min(gap, p.y - ground(p.x, p.z))
  }
  if (gap > -.01) for (const p of points) p.y -= gap + .01
  const faces = [{ loop: [0, 1, 2, 3], broken: .83 }, { loop: [7, 6, 5, 4], broken: .04 }]
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4
    faces.push({ loop: [i, i + 4, j + 4, j], broken: .51 + .32 * next() })
  }
  return { points, faces, seed, height: height * scale, foot, dirX, dirZ, driftX: 0, driftZ: 0 }
}

/** Visual study. Fragments use the same clearance and bank contact as
 * the old clinker. The glass draw bakes the heat for them at their feet. */
export function* layScree(data: TerrainData, heightAt: Ground, banks: BankSources, sea: number) {
  const { cell, heights, size, resolution: n } = data
  const half = size / 2, patches = new Map<number, Scree>()
  // Let loose glass come up to the roots, but keep the full shelf
  // approaches empty on both sides of each jump.
  const occupied = structuralOccupancy({ ...data, bladeClusters: [] })
  for (const s of data.fireShelves ?? []) for (let d = 18; d <= 48; d += 10) {
    occupied.register({ x: s.x - s.dirX * d, z: s.z - s.dirZ * d, radius: s.width * .5 + 5, clearance: 0, category: 'runway' })
  }
  const laid: Chip[] = []
  const group = (x: number, z: number, dirX: number, dirZ: number, seed: number, size: number) => {
    // Even the outer splinter stays within 5.4 m of this anchor.
    if (!rootClear(data, x, z, 5.4 + size)) return
    const next = rng(seed), count = 4 + Math.floor(5 * next())
    for (let i = 0; i < count; i++) {
      const run = i ? (next() - .4) * (2 + 5 * next()) : 0
      const across = i ? (next() - .5) * (1 + Math.abs(run)) : 0
      const a = wrapCoord(x + dirX * run + dirZ * across, data.size)
      const b = wrapCoord(z + dirZ * run - dirX * across, data.size)
      let length = size
      if (i === 1) length *= .6 + .34 * next()
      else if (i > 1) length = .095 + size * .74 * next() ** 2
      const direction = spread({ dirX, dirZ }, (next() - .5) * 2.5, next() < .5 ? -1 : 1)
      if (occupied.overlaps(a, b, length, 2.9) || nearCavern(data, a, b, length + .35) || heightAt(a, b) < sea) continue
      const chip = { ...direction, x: a, z: b, length, seed: hash2(seed, i, data.seed) }
      laid.push(chip)
      if (builtOn(data, a, b, length)) continue
      const u = Math.floor(a / tile), v = Math.floor(b / tile), key = u + v * 65536
      let patch = patches.get(key)
      if (!patch) {
        patch = { x: (u + .5) * tile, z: (v + .5) * tile, chips: [] }
        patches.set(key, patch)
      }
      patch.chips.push(chip)
    }
  }
  // Test the native grades for a change from wall to floor. A cut
  // contributes only on its low side, with occasional shed stones below.
  for (let j = 1; j < n - 1; j++) {
    for (let i = 1; i < n - 1; i++) {
      const k = j * n + i, y = heights[k]
      if (y < sea || y > 180) continue
      const a = heights[k + 1], b = heights[k - 1], c = heights[k + n], d = heights[k - n]
      const rise = (Math.max(a, b, c, d) - y) / cell
      if (rise < .26 || rise > 1.6) continue
      const x = i * cell - half, z = j * cell - half
      const h = hash2(i, j, data.seed ^ 0x326a)
      // Chips collect under the broken edges around a tunnel as well.
      // The lane itself is excluded per fragment, even at the mouth.
      const lip = nearCavern(data, x, z, 9) && !nearCavern(data, x, z, 1)
      if (!lip && h % 13) continue
      const breakAt = (Math.max(a + b, c + d) - y * 2) / cell
      const bias = lip ? .66 : Math.min(.48, breakAt * .89 + .32 * rise - .085)
      if ((h >>> 16) / 65536 > bias) continue
      const len = length2D(a - b, c - d) || 1
      const dx = (a - b) / len, dz = (c - d) / len
      const offset = lip ? 0 : 1
      group(x - dx * offset, z - dz * offset, dz, -dx, h, 1.02 + .46 * (h & 255) / 255)
    }
    if (j % 8 === 0) yield
  }
  for (const root of data.bladeClusters ?? []) {
    if (!root.blades.length) continue
    const next = rng(root.blades[0].seed)
    for (let i = 0; i < 12; i++) {
      const { dirX, dirZ } = spread(root, (next() - .5) * 3.1, i % 2 ? 1 : -1)
      const r = root.radius * (.45 + next() * .56)
      group(root.x + dirX * r, root.z + dirZ * r, dirX, dirZ, hash2(root.x, root.z, i), .53 + next() * .96)
    }
    yield
  }
  const ground = {
    size, heightAt, roadDistanceAt: (x: number, z: number) => data.roadDist[
      Math.round((wrapCoord(x, size) + half) / cell) + n * Math.round((wrapCoord(z, size) + half) / cell)],
  }
  for (const bank of [...banks.strips, ...banks.discs]) {
    const deposits: BankStone[] = []
    yield* plantBank(bank, ground, data.seed, deposits)
    for (const s of deposits) {
      if (s.sz < .6) continue
      const seed = hash2(Math.round(s.x * 3), Math.round(s.z * 3), data.seed)
      if (seed % 4) continue
      group(s.x, s.z, glassWave(s.yaw), glassWave(s.yaw + Math.PI / 2), seed, Math.min(1.49, s.sz))
    }
    yield
  }
  keepPlants(data, 'lava stones', laid, s => s.length)
  return [...patches.values()]
}
