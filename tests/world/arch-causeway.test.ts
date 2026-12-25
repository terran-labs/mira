/**
 * The causeways of a world arch that stands in water (#993), one off each end.
 *
 * The bugs this catches: a driver arriving from another world comes out of the back, where there was
 * only a ramp down to the sea bed; and the ground kept for the way through ended 84 m from the ring,
 * where a causeway may reach its shore well past that, so a tree or a rock stood at its foot.
 */
import { describe, expect, it } from 'vitest'
import { wrapCoord } from '../../shared/wrap'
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
/** The top of the stone's floor at a place, over its deck: its boxes, level or lying along a ramp. -Infinity where there is none. */
function floorAt(colliders: readonly MonumentCollider[], right: number, along: number): number {
  let top = -Infinity
  for (const c of colliders) {
    if (c.kind !== 'box' || c.p[1] > 0 || Math.abs(right - c.p[0]) > c.h[0]) continue
    const turn = c.q ? 2 * Math.atan2(c.q[0], c.q[3]) : 0
    const off = along - (c.p[2] + Math.sin(turn) * c.h[1])
    if (Math.abs(off) <= c.h[2] * Math.cos(turn)) top = Math.max(top, c.p[1] + Math.cos(turn) * c.h[1] - Math.tan(turn) * off)
  }
  return top + ARCH_OPENING_HEIGHT / 2
}
/** From the opening to land and on, both ways and a car's width to each side: never deeper than wheels can go, nor a step they cannot take. */
function expectDryBothWays(on: ArchGround, site: ArchSite) {
  const { shape, ground, liquid } = built(on, site)
  for (const [end, side, foot] of [['front', 1, site.causeways!.front], ['back', -1, site.causeways!.back]] as const) for (const right of [-5, 0, 5]) {
    let deepest = 0, step = 0, last = 0
    for (let out = 0; out <= foot + 8; out++) {
      const floor = floorAt(shape.colliders, right, out * side), top = Math.max(floor, ground(right, out * side))
      deepest = Math.max(deepest, liquid(right, out * side) - top)
      if (right === 0) step = Math.max(step, Math.abs(top - last))
      last = top
    }
    expect(deepest, `${end}, ${right} m to the side: how deep`).toBeLessThan(0.7)
    expect(step, `${end}: the tallest step`).toBeLessThan(1)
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

  it('takes a driver ashore from either side of it', () => { expectDryBothWays(COAST, wet) })

  it('passes over a place where either way off it would end over open water', () => {
    // An island off the coast, and two places without a road: one straight ahead with the coast before it and
    // the open sea behind, which would win, and one farther off, turned to stand between the coast and the island.
    const island = (x: number, z: number): number => beach(Math.max(20 - wrapCoord(x, SIZE), Math.min(x - 140, 330 - x, z - 140, 440 - z)))
    const sea: ArchGround = {
      ...COAST, heightAt: island, liquidAt: (x, z) => island(x, z) < 0 ? 0 : -Infinity,
      roadDistance: (x, z) => Math.min(Math.hypot(x - 130, z), Math.hypot(x - 80, z - 290)) < 10 ? 999 : 0,
    }
    const site = archSite(sea, 'archipelago', 1)
    expect(site.wet).toBe(true)
    expectDryBothWays(sea, site)
  })

  it('does so on a real world with its islands drowned', () => {
    const world = { recipe: 'archipelago', seed: 2, spaceBases: 0 }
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
