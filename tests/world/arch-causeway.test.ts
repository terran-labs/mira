/**
 * The causeways of a world arch that stands in water (#993), one off each end.
 *
 * The bugs this catches: a driver arriving from another world comes out of the back, where there was
 * only a ramp down to the sea bed; and the ground kept for the way through ended 84 m from the ring,
 * where a causeway may reach its shore well past that, so a tree or a rock stood at its foot.
 */
import { describe, expect, it } from 'vitest'
import { Ray, Vector3 } from 'three/webgpu'
import { wrapCoord } from '../../shared/wrap'
import type { BuildPiece } from '../../src/build/playerBase'
import { pieceInArchWay } from '../../src/world/arch/archPieces'
import type { TerrainData } from '../../src/world/terrain/generate'
import { groundIsHeld } from '../../src/world/terrain/heldGround'
import { SCULPT, sculptPass } from '../../src/world/terrain/sculpt'
import {
  ARCH_APPROACH, ARCH_APPROACH_FLARE, ARCH_CORRIDOR_HALF_WIDTH, ARCH_RUNOUT, archClearingDiscs, archFootprintRadius, inArchClearing,
} from '../../src/world/arch/archClearing'
import { archGroundOf, type ArchGround, archSillY, archSite } from '../../src/world/arch/archLayout'
import { archWorldSettings, asPlayed } from '../../src/world/arch/archGround'
import { buildArchShape } from '../../src/world/arch/archShapes'
import { ARCH_OPENING_HEIGHT, type ArchSite } from '../../src/world/arch/contract'
import { generateTerrain } from '../../src/world/terrain/generate'
import type { MonumentCollider } from '../../src/world/terrain/monumentShapes'

const SIZE = 1024
/** So far inland from a shore: a beach up out of a sea bed three metres deep to land four metres over the sea. */
const beach = (inland: number): number => Math.max(-3, Math.min(4, inland * 0.3))
/** Land to the west, and more across a strait to the east. */
const bed = (x: number): number => beach(Math.max(20 - wrapCoord(x, SIZE), wrapCoord(x, SIZE) - 260))
/**
 * The landing is on that land and looks out to sea. There is a road everywhere but round one place 130 m
 * offshore, so the arch can stand nowhere else: near a beach it takes the shallows, a few metres from land.
 */
const COAST: ArchGround = {
  size: SIZE, landing: { x: 0, z: 0, heading: -Math.PI / 2 },
  heightAt: bed, liquidAt: x => bed(x) < 0 ? 0 : -Infinity,
  structureClearance: () => 999, buildingsAt: () => {}, roadDistance: (x, z) => Math.hypot(x - 150, z) < 10 ? 999 : 0,
}
const wet = archSite(COAST, 'archipelago', 1), FEET = wet.causeways!
const { causeways: _, ...forgotten } = wet
/** The same place as it was before anybody counted its causeways. */
const uncounted: ArchSite = forgotten
/** A place so far out in front of the ring, and so far to the side. */
const out = (along: number, side = 0) => {
  const { p, n } = wet.pose
  return { x: p[0] + n[0] * along - n[2] * side, z: p[2] + n[2] * along + n[0] * side }
}
/** How far in front of its ring (1) or behind it (-1) a site keeps the ground, metres. */
const kept = (site: ArchSite, side: 1 | -1) => Math.max(...archClearingDiscs(site).map(d => ((d.x - site.pose.p[0]) * site.pose.n[0] + (d.z - site.pose.p[2]) * site.pose.n[2]) * side + d.radius))
/** The stone as the game builds it at a site, and the ground there: heights over its deck, metres right and out in the arch's own frame. */
function built(on: ArchGround, site: ArchSite) {
  const { p, n } = site.pose, sill = archSillY(site)
  const place = (right: number, along: number): [number, number] => [p[0] + n[0] * along + n[2] * right, p[2] + n[2] * along - n[0] * right]
  const ground = (right: number, along: number) => on.heightAt(...place(right, along)) - sill
  const shape = buildArchShape(0, { look: 3, designation: 'VELMORA-0417', wet: site.wet, groundDrop: sill - site.groundY, ground })
  return { shape, ground, liquid: (right: number, along: number) => on.liquidAt(...place(right, along)) - sill }
}
/** The top of the stone's floor over its deck, including the fitted ramp at the shore. */
function floorAt(colliders: readonly MonumentCollider[], right: number, along: number): number {
  let top = -Infinity
  for (const c of colliders) {
    if (c.kind === 'trimesh' && c.points && c.indices) {
      const down = new Ray(new Vector3(right, ARCH_OPENING_HEIGHT, along), new Vector3(0, -1, 0))
      const at = (i: number) => new Vector3().fromArray(c.points!, 3 * c.indices![i])
      const hit = new Vector3()
      for (let i = 0; i < c.indices.length; i += 3) {
        if (down.intersectTriangle(at(i), at(i + 1), at(i + 2), false, hit)) top = Math.max(top, hit.y + c.p[1])
      }
    }
    if (c.kind !== 'box' || c.p[1] > 0 || Math.abs(right - c.p[0]) > c.h[0]) continue
    const turn = c.q ? 2 * Math.atan2(c.q[0], c.q[3]) : 0
    const off = along - (c.p[2] + Math.sin(turn) * c.h[1])
    if (Math.abs(off) <= c.h[2] * Math.cos(turn)) top = Math.max(top, c.p[1] + Math.cos(turn) * c.h[1] - Math.tan(turn) * off)
  }
  return top + ARCH_OPENING_HEIGHT / 2
}
/**
 * From the opening to land and 16 m on, both ways: the middle, and at least one side of the way, are never deeper than
 * wheels can go nor have a step they cannot take, and no rock stands through the causeway on the way there.
 */
function expectDryBothWays(on: ArchGround, site: ArchSite) {
  const { shape, ground, liquid } = built(on, site)
  for (const [end, side, foot] of [['front', 1, site.causeways!.front], ['back', -1, site.causeways!.back]] as const) {
    const [middle, ...sides] = [0, -5, 5].map(right => {
      let deepest = 0, step = 0, through = -Infinity, last = 0
      for (let out = 0; out <= foot + 16; out++) {
        const floor = floorAt(shape.colliders, right, out * side), land = ground(right, out * side), top = Math.max(floor, land)
        deepest = Math.max(deepest, liquid(right, out * side) - top)
        step = Math.max(step, Math.abs(top - last))
        // Out over the water, short of the last metres before the shore.
        if (Math.abs(floor) < 0.01 && ground(0, out * side) < -1 && ground(0, (out + 4) * side) < -1) through = Math.max(through, land)
        last = top
      }
      return { deepest, step, through }
    })
    expect(middle.deepest, `${end}: how deep down the middle`).toBeLessThan(0.7)
    expect(middle.step, `${end}: the tallest step down the middle`).toBeLessThan(1)
    expect(sides.some(lane => lane.deepest < 0.7 && lane.step < 1), `${end}: a side to keep to`).toBe(true)
    expect(Math.max(...[middle, ...sides].map(lane => lane.through)), `${end}: rock through the causeway`).toBeLessThan(0.01)
  }
}

describe('an arch that stands in water', () => {
  it('has causeways longer than the way every arch keeps, or nothing here is tested', () => {
    expect(wet.wet).toBe(true)
    expect(FEET.front).toBeGreaterThan(kept(uncounted, 1))
    expect(FEET.back).toBeGreaterThan(kept(uncounted, -1))
  })

  it('keeps the way as far past the feet of its own stone as a dry one does past its approach', () => {
    const stone = built(COAST, wet).shape.lods[0].position
    for (const [side, foot] of [[1, FEET.front], [-1, FEET.back]] as const) {
      let end = 0
      for (let i = 2; i < stone.length; i += 3) end = Math.max(end, stone[i] * side)
      expect(end, 'where the stone ends').toBeCloseTo(foot, 2)
      expect(kept(wet, side) - end).toBeCloseTo(kept(uncounted, side) - ARCH_APPROACH, 2)
    }
  })

  it('keeps its ground where somebody digs at the foot of the causeway', () => {
    const n = SIZE / 4 + 1, foot = out(FEET.front)
    const world = (worldArch: ArchSite) => ({
      size: SIZE, resolution: n, cell: 4, heights: Float32Array.from({ length: n * n }, (_, i) => bed((i % n) * 4 - SIZE / 2)), worldArch,
      layout: { summitHeight: 4, spawns: [] }, lava: { lake: null, rivers: [], pools: [] }, roads: [], vents: [],
    }) as unknown as TerrainData
    const at = Math.round((foot.z + SIZE / 2) / 4) * n + Math.round((foot.x + SIZE / 2) / 4)
    /** Metres dug out at the foot by a brush there. */
    const dug = (site: ArchSite) => {
      const d = world(site), before = d.heights[at]
      sculptPass([{ t: SCULPT.carve, ...foot, r: 20, a: 12 }]).run(d)
      return before - d.heights[at]
    }
    expect(dug(uncounted), 'before the causeway was counted').toBeGreaterThan(6)
    expect(dug(wet)).toBe(0)
    // What build mode asks, to say why under the brush.
    expect(groundIsHeld(world(wet), foot.x, foot.z)).toBe(true)
  })

  it('refuses a wall laid across the causeway at its far end', () => {
    const a = out(FEET.front, -30), b = out(FEET.front, 30)
    const wall: BuildPiece = { id: 1, k: 'span', x: a.x, y: 6, z: a.z, r: 0, s: 1, g: 0, x2: b.x, y2: 6, z2: b.z, g2: 0 }
    const refused = (site: ArchSite) => pieceInArchWay(site, wall, { look: 3, ground: bed }, SIZE)
    expect(refused(uncounted), 'before the causeway was counted').toBe(false)
    expect(refused(wet)).toBe(true)
  })

  it('takes a driver ashore from either side of it', () => { expectDryBothWays(COAST, wet) })

  it.each([['open sea', 0], ['a bank six metres wide in deep water', 6]] as const)('passes over a place with %s behind it', (_, width) => {
    // An island off the coast, and two places without a road: one straight ahead with the coast before it, which
    // would win, and one farther off, turned to stand between the coast and the island.
    const island = (x: number, z: number): number => beach(Math.max(20 - wrapCoord(x, SIZE), Math.min(x - 140, 330 - x, z - 140, 440 - z), Math.min(x - 190, 190 + width - x)))
    const sea: ArchGround = {
      ...COAST, heightAt: island, liquidAt: (x, z) => island(x, z) < 0 ? 0 : -Infinity,
      roadDistance: (x, z) => Math.min(Math.hypot(x - 130, z), Math.hypot(x - 80, z - 290)) < 10 ? 999 : 0,
    }
    const site = archSite(sea, 'archipelago', 1)
    expect(site.wet).toBe(true)
    expectDryBothWays(sea, site)
  })

  it('has no rock standing through the edge of its causeway', () => {
    // A pillar at one side of the straight way ashore, past the sixty metres every approach is looked over for.
    const rocky = (x: number, z: number): number => Math.hypot(x - 80, z - 5) < 4 ? 3 : bed(x)
    const sea: ArchGround = { ...COAST, heightAt: rocky, liquidAt: (x, z) => rocky(x, z) < 0 ? 0 : -Infinity }
    const site = archSite(sea, 'archipelago', 1)
    expect(site.wet).toBe(true)
    expectDryBothWays(sea, site)
  })

  it('does so over inland water on the public Archipelago seed with the sea raised', () => {
    const world = { recipe: 'archipelago', seed: 8526, spaceBases: 0 }
    const ground = archGroundOf(asPlayed(generateTerrain(world.seed, archWorldSettings(world))), { level: 30, frozen: false })
    const site = archSite(ground, world.recipe, world.seed)
    expect(site.wet).toBe(true)
    expectDryBothWays(ground, site)
  })

  it('clears plants by the same ground the rest is kept off', () => {
    const discs = archClearingDiscs(wet), [x, , z] = wet.pose.p
    let cleared = 0
    for (let along = -FEET.back - 40; along <= FEET.front + 40; along += 3) for (let side = -40; side <= 40; side += 3) {
      const at = out(along, side)
      if (!inArchClearing(wet, at.x - x, at.z - z)) continue
      if (Math.abs(along) > ARCH_APPROACH) cleared++
      expect(discs.some(d => Math.hypot(d.x - at.x, d.z - at.z) <= d.radius), `${along} m out, ${side} m to the side`).toBe(true)
    }
    expect(cleared).toBeGreaterThan(0)
    for (const along of [FEET.front + 20, -FEET.back - 20]) {
      const past = out(along)
      expect(inArchClearing(wet, past.x - x, past.z - z), 'past the foot').toBe(true)
    }
  })
})

describe('an arch on dry ground', () => {
  /** The list as it was before causeways were counted. */
  const before = (site: ArchSite) => {
    const [x, , z] = site.pose.p, [nx, , nz] = site.pose.n, footprint = archFootprintRadius(site)
    const list = [{ x, z, radius: footprint }]
    for (let d = -ARCH_RUNOUT; d <= ARCH_APPROACH; d += 8) {
      if (d > -footprint + 9 && d < footprint - 9) continue
      list.push({ x: x + nx * d, z: z + nz * d, radius: Math.max(9, ARCH_CORRIDOR_HALF_WIDTH + ARCH_APPROACH_FLARE * Math.abs(d) + 1) })
    }
    return list
  }
  it('has no causeway, and keeps exactly the ground it kept', () => {
    const found = archSite({ ...COAST, heightAt: () => 5, liquidAt: () => -Infinity, roadDistance: () => 999 }, 'archipelago', 1)
    expect(found.wet).toBe(false)
    expect('causeways' in found).toBe(false)
    // One on level ground, one on tall terraces, and one turned across the grid.
    const terraced: ArchSite = { ...found, groundY: found.groundY - 9 }
    const turned: ArchSite = { ...found, pose: { ...found.pose, p: [-300.5, 40, 212.25], n: [0.6, 0, -0.8] }, groundY: 25 }
    for (const site of [found, terraced, turned]) expect(archClearingDiscs(site)).toEqual(before(site))
  })
})
