import { hash2, rng } from '../noise'
import { ROAD_FLAT_HALF } from '../roadConstants'
import type { TerrainData } from '../generate'
import type { GraniteInstance } from '../ShoreBoulders'
import type { HeightSampler } from '../sampler'
import { builtOn, madeGround } from '../madeGround'
import { CLEAR_LANE_HALF, centreline, clearLaneDistance, floorAt, groundBefore, planDistance, toWorld, type CavernPlacement } from '../caves/cavernShape'

/** Under open sky before the arch, and a step behind it: further in these stones, which know nothing of the cave's dusk, would glow. */
const BEFORE = 6, BEHIND = 1
/** The least height (m) of the wall a stone fell from. */
const WALL = 0.9
/** Largest radius, m. Anything wider is solid among the hill's own stones, and nothing in a mouth may stop a wheel. */
const LARGEST = 0.56

/**
 * A few loose stones along the foot of the walls at each cave mouth (#1842), from the scree's own shapes and drawer. None is
 * solid, and none lies where somebody drives. They stand on the cave's floor, which the terrain grid does not know of in a
 * cave that owns its ground, so each brings its own (`floor`).
 */
export function plantMouthStones(data: TerrainData, now: HeightSampler): GraniteInstance[] {
  const out: GraniteInstance[] = []
  for (const c of data.caverns ?? []) {
    if (c.submerged) continue
    strew(data, now, c, c.portal, 1, out)
    if (c.through && c.exitPortal !== undefined) strew(data, now, c, c.exitPortal, -1, out)
  }
  return out
}

/** The stones of one mouth. `inward`: which way along the axis the cave lies. */
function strew(data: TerrainData, now: HeightSampler, c: CavernPlacement, portal: number, inward: 1 | -1, out: GraniteInstance[]): void {
  const random = rng(hash2(Math.floor(portal * 8), c.seed, data.seed)), made = madeGround(now), at = { x: 0, z: 0 }
  function seat(s: number, side: number, r: number, off: number): void {
    const middle = centreline(c, s), t = middle + side * (-planDistance(c, s, middle) - off)
    const turn = random() * Math.PI * 2, tip = (random() - 0.5) * 0.7, lean = (random() - 0.5) * 0.7
    const sy = r * (0.66 + random() * 0.4), sz = r * (0.73 + random() * 0.31), rank = random() * 0.76, form = random() < 0.55 ? 6 : 7
    // A side gallery opens there, or the bend brings the wall nearer: no wall to lie against.
    if (Math.abs(planDistance(c, s, t) + off) > 0.15 || clearLaneDistance(c, s, t) < CLEAR_LANE_HALF + r + 0.3) return
    const floor = floorAt(c, s)
    toWorld(c, s, middle + side * (Math.abs(t - middle) + off + 1), at)
    if (groundBefore(c, data.cell, data.size / 2, at.x, at.z) - floor < WALL) return
    toWorld(c, s, t, at)
    const { x, z } = at, n = data.resolution, half = data.size / 2
    if (Math.max(Math.abs(x), Math.abs(z)) > half - data.cell - r) return
    if (data.roadDist[Math.round((z + half) / data.cell) * n + Math.round((x + half) / data.cell)] < ROAD_FLAT_HALF + r) return
    // Shaped ground, or a piece set down there, takes them away.
    if (builtOn(data, x, z, r) || (made !== now && now.heightAt(x, z) !== made.heightAt(x, z))) return
    out.push({ x, y: floor - sy * 0.12, z, radius: r * 1.17, sx: r, sy, sz, pitch: tip, yaw: turn, roll: lean, form, kind: r < 0.41 ? 1 : 0, rank, solid: false, floor })
  }
  for (const side of [-1, 1]) {
    const heaps = 1 + Math.floor(random() * 2)
    for (let i = 0; i < heaps; i++) {
      const s = portal + inward * (BEHIND - random() * (BEFORE + BEHIND)), r = 0.32 + random() * (LARGEST - 0.32)
      seat(s, side, r, r * (0.35 + random() * 0.5))
      const chips = 1 + Math.floor(random() * 3)
      for (let k = 0; k < chips; k++) {
        const small = 0.11 + random() * 0.17
        seat(s + (random() < 0.5 ? -1 : 1) * (r + small * (0.4 + random() * 2.5)), side, small, small * 0.4 + random() ** 2 * 0.8)
      }
    }
  }
}
