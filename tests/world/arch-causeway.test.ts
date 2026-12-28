/**
 * The causeway of a world arch that stands in water (#993).
 *
 * The bug this catches: the ground kept for the way through ended 84 m in front of the ring, and a
 * causeway may reach its shore well past that. A tree or a rock at its foot stood in the way in.
 */
import { describe, expect, it } from 'vitest'
import { wrapCoord } from '../../shared/wrap'
import type { BuildPiece } from '../../src/build/playerBase'
import { pieceInArchWay } from '../../src/world/arch/archPieces'
import type { TerrainData } from '../../src/world/terrain/generate'
import { groundIsHeld } from '../../src/world/terrain/heldGround'
import { SCULPT, sculptPass } from '../../src/world/terrain/sculpt'
import {
  ARCH_APPROACH, ARCH_APPROACH_FLARE, ARCH_CORRIDOR_HALF_WIDTH, ARCH_RUNOUT, archClearingDiscs, archFootprintRadius, inArchClearing,
} from '../../src/world/arch/archClearing'
import { type ArchGround, archSillY, archSite } from '../../src/world/arch/archLayout'
import { buildArchShape } from '../../src/world/arch/archShapes'
import { type ArchSite, archShore } from '../../src/world/arch/contract'

const SIZE = 1024
/** Flat land to the west, four metres over the sea, and a sea bed three metres under it to the east. */
const bed = (x: number): number => wrapCoord(x, SIZE) < 30 ? 4 : -3
/**
 * The landing is on that land and looks out to sea. There is a road everywhere but round one place 120 m
 * offshore, so the arch can stand nowhere else: near a beach it takes the shallows, a few metres from land.
 */
const COAST: ArchGround = {
  size: SIZE, landing: { x: 0, z: 0, heading: -Math.PI / 2 },
  heightAt: bed, liquidAt: x => bed(x) < 0 ? 0 : -Infinity,
  structureClearance: () => 999, buildingsAt: () => {}, roadDistance: (x, z) => Math.hypot(x - 150, z) < 10 ? 999 : 0,
}
const wet = archSite(COAST, 'archipelago', 1), FOOT = wet.causeway!
const { causeway: _, ...forgotten } = wet
/** The same place as it was before anybody counted its causeway. */
const uncounted: ArchSite = forgotten
/** A place so far out in front of the ring, and so far to the side. */
const out = (along: number, side = 0) => {
  const { p, n } = wet.pose
  return { x: p[0] + n[0] * along - n[2] * side, z: p[2] + n[2] * along + n[0] * side }
}
/** How far in front of its ring a site keeps the ground, metres. */
const kept = (site: ArchSite) => Math.max(...archClearingDiscs(site).map(d => (d.x - site.pose.p[0]) * site.pose.n[0] + (d.z - site.pose.p[2]) * site.pose.n[2] + d.radius))

describe('an arch that stands in water', () => {
  it('has a causeway longer than the way every arch keeps, or nothing here is tested', () => {
    expect(wet.wet).toBe(true)
    expect(FOOT).toBeGreaterThan(kept(uncounted))
  })

  it('keeps the way as far past the foot of its own stone as a dry one does past its approach', () => {
    const sill = archSillY(wet)
    const stone = buildArchShape(0, {
      look: 3, designation: 'VELMORA-0417', wet: true, groundDrop: sill - wet.groundY,
      ground: (right, along) => { const at = out(along, -right); return bed(at.x) - sill },
    }).lods[0].position
    let end = 0
    for (let i = 2; i < stone.length; i += 3) end = Math.max(end, stone[i])
    expect(end, 'where the stone ends').toBeCloseTo(FOOT, 2)
    expect(kept(wet) - end).toBeCloseTo(kept(uncounted) - ARCH_APPROACH, 2)
  })

  it('keeps its ground where somebody digs at the foot of the causeway', () => {
    const n = SIZE / 4 + 1, foot = out(FOOT)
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
    const a = out(FOOT, -30), b = out(FOOT, 30)
    const wall: BuildPiece = { id: 1, k: 'span', x: a.x, y: 6, z: a.z, r: 0, s: 1, g: 0, x2: b.x, y2: 6, z2: b.z, g2: 0 }
    const refused = (site: ArchSite) => pieceInArchWay(site, wall, { look: 3, ground: bed }, SIZE)
    expect(refused(uncounted), 'before the causeway was counted').toBe(false)
    expect(refused(wet)).toBe(true)
  })

  it('comes ashore: a place whose causeway would end over open water is passed over', () => {
    // Shallows anyone could wade, and two places without a road: one straight ahead, 220 m offshore, which would
    // win, and one to the side with land in reach.
    const flat = (x: number): number => bed(x) < 0 ? -0.5 : 4
    const site = archSite({ ...COAST, heightAt: flat, roadDistance: (x, z) => Math.min(Math.hypot(x - 250, z), Math.hypot(x - 60, z - 290)) < 10 ? 999 : 0 }, 'archipelago', 1)
    const { p, n } = site.pose, over = (out: number) => flat(p[0] + n[0] * out) - archSillY(site)
    expect(site.wet).toBe(true)
    expect(over(archShore(over))).toBeGreaterThan(-1)
  })

  it('clears plants by the same ground the rest is kept off', () => {
    const discs = archClearingDiscs(wet), [x, , z] = wet.pose.p
    let cleared = 0
    for (let along = -ARCH_RUNOUT; along <= FOOT + 40; along += 3) for (let side = -40; side <= 40; side += 3) {
      const at = out(along, side)
      if (!inArchClearing(wet, at.x - x, at.z - z)) continue
      if (along > ARCH_APPROACH) cleared++
      expect(discs.some(d => Math.hypot(d.x - at.x, d.z - at.z) <= d.radius), `${along} m out, ${side} m to the side`).toBe(true)
    }
    expect(cleared).toBeGreaterThan(0)
    const past = out(FOOT + 20)
    expect(inArchClearing(wet, past.x - x, past.z - z), 'past the foot').toBe(true)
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
    expect('causeway' in found).toBe(false)
    // One on level ground, one on tall terraces, and one turned across the grid.
    const terraced: ArchSite = { ...found, groundY: found.groundY - 9 }
    const turned: ArchSite = { ...found, pose: { ...found.pose, p: [-300.5, 40, 212.25], n: [0.6, 0, -0.8] }, groundY: 25 }
    for (const site of [found, terraced, turned]) expect(archClearingDiscs(site)).toEqual(before(site))
  })
})
