import { alpineIceLine } from '../../terrain/alpineIce'
import { findDrops } from '../../terrain/lava'
import { MAX_RIVERS } from '../../terrain/playerPaths'
import { waterRiverLines } from '../../water/falls'
import { meetView, type MeetAbout } from '../meet'
import type { WorldFaunaContext } from '../worldFauna'

type Habitat = Pick<WorldFaunaContext, 'data' | 'sampler' | 'stillWater' | 'liquidHeightAt' | 'clear' | 'bare'>
export interface Run {
  x: number
  z: number
  dx: number
  dz: number
  length: number
}
export interface Pool {
  x: number
  y: number
  z: number
  runs: Run[]
  view?: MeetAbout['view']
  drop?: boolean
}

// Keep a whole swimming lane wet, including the turn and the tips of the fins.
function open(ctx: Habitat, run: Run, lake?: number) {
  const water = ctx.stillWater ?? ctx.liquidHeightAt
  for (let i = -4; i <= 4; i++) {
    const along = i * .41
    const x = run.x + run.dx * along, z = run.z + run.dz * along
    if (ctx.clear?.(x, z, .61) === false || ctx.bare?.(x, z, .61) === false) return false
    for (const s of [-.5, 0, .5]) {
      const a = x - run.dz * s, b = z + run.dx * s, h = water(a, b)
      if (!(h > ctx.sampler.heightAt(a, b) + .65) || (lake !== undefined && Math.abs(h - lake) > .06)) return false
    }
  }
  return true
}

const LAKES = 2, SHOAL = 27, LANES = [-1.65, -.55, .55, 1.65] as const
// One school serves every later course of the rivers, including springs
// painted after arrival. Each cascade can claim at most one pool per river.
export const troutCapacity = (ctx: Habitat) =>
  LAKES * SHOAL + LANES.length * ((ctx.data.made ?? ctx.data).lava.rivers.length + MAX_RIVERS)

export function* troutHomes(ctx: Habitat) {
  const { data, sampler, clear } = ctx, water = ctx.stillWater ?? ctx.liquidHeightAt
  const ice = alpineIceLine(data), homes: Pool[] = []
  const ground = {
    heightAt: (x: number, z: number) => sampler.heightAt(x, z), liquidHeightAt: water,
    upAt: (x: number, z: number) => sampler.normalAt(x, z, { x: 0, y: 1, z: 0 }).y,
    size: data.size, lavaAt: () => false, clear,
  }
  for (const lake of data.inlandLakes ?? []) {
    if (lake.surface >= ice || lake.radius < 20) continue
    for (let k = 0; k < 64; k++) {
      yield
      const angle = k * 2.399963 + .4, ox = Math.cos(angle), oz = Math.sin(angle)
      const out = (r: number) => ({ x: lake.x + ox * r, z: lake.z + oz * r })
      let lo = 0, hi = lake.radius * 1.6
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) * .5, p = out(mid)
        if (water(p.x, p.z) > sampler.heightAt(p.x, p.z)) lo = mid
        else hi = mid
      }
      const y = lake.surface, aim = { ...out(lo - 6), y: y + .08 }, lens = out(lo + 2.6)
      const eye = { ...lens, y: Math.max(y + 3.1, sampler.heightAt(lens.x, lens.z) + 1.65) }
      const view = { eye, aim, entry: out(lo + 8.8) }
      if (!meetView(view, [aim], ground, .46) || !meetView(view, [aim], ground)) continue
      const runs: Run[] = []
      for (let row = 0; row < 6 && runs.length < SHOAL; row++) {
        yield
        // Stagger the shallows like overlapping scales. Neighbours can
        // turn broadside in the same instant without touching tails.
        for (const col of [0, -1, 1, -2, 2, -3, 3]) {
          const p = out(lo - 3.42 - row * 1.21)
          const across = col * 2.96 + .94 * Math.sin(4 * row) + .12 * Math.sin(3 * col + row)
          const run = { x: p.x - oz * across, z: p.z + ox * across, dx: -oz, dz: ox, length: .41 + .1 * Math.abs(Math.sin(runs.length * 4)) }
          if (open(ctx, run, y)) runs.push(run)
          if (runs.length === SHOAL) break
        }
      }
      if (runs.length < 24 || Math.hypot(runs[0].x - aim.x, runs[0].z - aim.z) > 2.8) continue
      runs[runs.length - 1].length = .7
      homes.push({ ...aim, y, runs, view })
      break
    }
    if (homes.length === LAKES) break
  }

  // At the foot of a real cascade, find the last ledge that can be cleared
  // from the pool. Never infer a waterfall from the slope of the riverbed.
  for (const line of waterRiverLines(data, sampler, -Infinity) ?? []) {
    let chosen: Pool | undefined
    for (const drop of findDrops(line)) {
      for (let i = Math.min(drop.end, line.length - 2); i >= Math.max(2, drop.start); i--) {
        yield
        const foot = line[i], lip = line[i - 2]
        if (lip.y >= ice || foot.y - line[i + 1].y > .32 || lip.y - foot.y < .65 || lip.y - foot.y > 2.3) continue
        const d = Math.hypot(lip.x - foot.x, lip.z - foot.z)
        if (d < 2 || d > 3) continue
        const dx = (lip.x - foot.x) / d, dz = (lip.z - foot.z) / d
        const x = foot.x + .62 * dx, z = foot.z + .62 * dz
        const runs: Run[] = []
        for (const s of LANES) {
          const run = { x: x - dz * s, z: z + dx * s, dx, dz, length: .46 }
          const climb = water(run.x + dx, run.z + dz) - water(run.x - dx, run.z - dz)
          if (climb > .55 && climb < 2 && open(ctx, run)) runs.push(run)
        }
        if (runs.length >= 3) {
          runs[runs.length - 1].length = .35
          chosen = { x, y: water(x, z), z, runs, drop: true }
          break
        }
      }
      if (chosen) break
    }
    if (chosen) homes.push(chosen)
  }
  return homes
}
