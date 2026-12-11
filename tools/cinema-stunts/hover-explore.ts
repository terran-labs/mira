/**
 * A submerged hovercraft that explores: after the approach and dive of a solved take (kept exactly
 * up to `--keepUntil` film seconds), a few long, purposeful inputs instead of a tracking pilot's
 * corrections: up to three broad steering curves held for seconds with coasting between, one dive
 * held, one rise held, a steady throttle. Each change eases over `--ease` seconds. The values are
 * searched in the headless stage (with the game's wind), judged on clearances (bed, kelp fronds,
 * surface), a clear dive and rise, speed, and how much kelp the path passes near.
 *
 *   npx tsx tools/cinema-stunts/hover-explore.ts --base hover-shelf-19k.json --keepUntil 3.5 --out 19q.json
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
import { parseArgs } from '../cinema-scout/scout'
import { makeStage, type AxisKey, type RunSpec, type Sample } from './sim'
import { search, robust, perturb } from './solve'
import type { Goal, Verdict } from './goals'

const { opt } = parseArgs(process.argv.slice(2))
const base = JSON.parse(readFileSync(String(opt.base), 'utf8')).fragment
const lead = base.lead as number, keepUntil = Number(opt.keepUntil ?? 3.5), film = Number(opt.film ?? 12.5), ease = Number(opt.ease ?? 1.2)
const tKeep = lead + keepUntil
const w = loadWorld({ kind: base.world.planet, seed: base.world.seed, params: base.world.params })
const sc = scenery(w)
const kept: AxisKey[] = (base.axes as AxisKey[]).filter(k => k.at <= tKeep + 1e-6)
const last = kept[kept.length - 1]
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const r2 = (v: number) => Math.round(v * 100) / 100, r3 = (v: number) => Math.round(v * 1000) / 1000

/** Build keys for one axis from a list of [time, value] holds, each reached by an eased ramp. */
function holds(axis: 'x' | 'y' | 'z', from: number, list: [number, number][]): AxisKey[] {
  const out: AxisKey[] = []
  let v = from
  for (const [t, val] of list) {
    out.push({ at: r2(t), [axis]: r3(v), ease: 'inOut' } as AxisKey)
    out.push({ at: r2(t + ease), [axis]: r3(val), ease: 'linear' } as AxisKey)
    v = val
  }
  return out
}

const goal: Goal = {
  name: 'hover-explore', dims: 12,
  take(p) {
    const t0 = tKeep
    // Steering: curve 1 from t0+0.3, held; a coast (wheel straight); curve 2, held; then curve 3 to the end.
    const x1 = lerp(-0.6, 0.6, p[0]), h1 = lerp(1.5, 3.5, p[1]), gap = lerp(0.3, 1.5, p[3]), x2 = lerp(-0.6, 0.6, p[2]), h2 = lerp(1.5, 3.5, p[4]), x3 = lerp(-0.5, 0.5, p[5])
    const s1 = t0 + 0.3, e1 = s1 + ease + h1, s2 = e1 + ease + gap, e2 = s2 + ease + h2
    const steer = holds('x', last.x ?? 0, [[s1, x1], [e1, 0], [s2, x2], [e2, x3]])
    // Depth: a dive trim held, then a rise trim held, then a gentle hold.
    const zd = lerp(-0.55, -0.1, p[6]), sd = t0 + lerp(1.0, 3.0, p[7]), hd = lerp(1.5, 3.0, p[8])
    const zr = lerp(0.1, 0.55, p[9]), hr = lerp(1.0, 2.5, p[10]), zh = lerp(-0.2, 0.05, p[11] ?? 0.5)
    const depth = holds('z', last.z ?? 0, [[sd, zd], [sd + ease + hd, zr], [sd + 2 * ease + hd + hr, zh]])
    const y = holds('y', last.y ?? 0.3, [[t0 + 0.2, lerp(0.25, 0.45, (p[11] ?? 0.5))]])
    const axes = [...kept, ...steer, ...depth, ...y].filter(k => k.at > tKeep || kept.includes(k)).sort((a, b) => a.at - b.at)
    return { kind: 'hovercraft', start: base.start, axes, input: base.input, duration: r2(lead + film), settle: base.preroll - lead, wind: { epochMs: Date.UTC(2026, 11, 9) } }
  },
  judge(s): Verdict {
    const under = s.filter(x => x.t >= tKeep)
    if (under.length < 10) return { score: 1e4, success: false, notes: {} }
    let minBed = Infinity, minFrond = Infinity, minDepth = Infinity, maxDepth = -Infinity, tMax = 0, kelpNear = new Set<unknown>()
    for (const x of under) {
      minBed = Math.min(minBed, x.y - w.ground(x.x, x.z))
      const d = w.liquid(x.x, x.z) - x.y
      minDepth = Math.min(minDepth, d)
      if (d > maxDepth) { maxDepth = d; tMax = x.t }
      for (const k of sc.kelp.near(x.x, x.z, 12)) { const c = Math.hypot(k.x - x.x, k.z - x.z) - 1.3 - k.girth; minFrond = Math.min(minFrond, c); if (c < 8) kelpNear.add(k) }
    }
    // The rise: how much it comes up after its deepest point.
    const after = under.filter(x => x.t > tMax)
    const minAfter = after.length ? Math.min(...after.map(x => w.liquid(x.x, x.z) - x.y)) : maxDepth
    const rise = maxDepth - minAfter
    const speeds = under.filter(x => x.t > tKeep + 1).map(x => Math.hypot(x.vx, x.vz))
    const vmin = Math.min(...speeds), vmax = Math.max(...speeds)
    const ok = minBed >= 1 && minFrond >= 2 && minDepth >= 1.2 && maxDepth >= 4 && rise >= 1.5 && vmin >= 5 && vmax <= 9.5
    const score = Math.max(0, 1 - minBed) * 40 + Math.max(0, 2 - minFrond) * 30 + Math.max(0, 1.2 - minDepth) * 40 + Math.max(0, 4 - maxDepth) * 8
      + Math.max(0, 1.5 - rise) * 8 + Math.max(0, 5 - vmin) * 5 + Math.max(0, vmax - 9.5) * 5 - Math.min(kelpNear.size, 40) * 0.15
    return { score, success: ok, notes: { minBed: +minBed.toFixed(2), minFrond: +minFrond.toFixed(2), minDepthBelowSurface: +minDepth.toFixed(2), maxDepth: +maxDepth.toFixed(2), maxDepthFilm: +(tMax - lead).toFixed(2), rise: +rise.toFixed(2), speed: `${vmin.toFixed(1)}-${vmax.toFixed(1)}`, kelpPassedNear: kelpNear.size } }
  },
}

const stage = await makeStage(w, -237.9, 325.5, 400)
const run = (spec: RunSpec): Sample[] => stage.run(spec)
const found = search(goal, run, Number(opt.budget ?? 400), Number(opt.rngSeed ?? 1), true)
const best = robust(goal, run, found, Number(opt.refine ?? 30), Number(opt.refineTrials ?? 6), true)
let n = 11; const rr = () => ((n = (n * 16807) % 2147483647) / 2147483647)
const trials = Array.from({ length: Number(opt.trials ?? 16) }, () => { const s = perturb(best.spec, rr); return goal.judge(run(s), s) })
const ok = trials.filter(v => v.success).length
const samples = run(best.spec)
const byFilm = samples.filter(x => x.t >= lead && Math.abs((x.t - lead) * 2 - Math.round((x.t - lead) * 2)) < 0.011).map(x => [+(x.t - lead).toFixed(1), +(w.liquid(x.x, x.z) - x.y).toFixed(2), +x.x.toFixed(1), +x.z.toFixed(1)])
const fragment = { ...base, duration: film, axes: best.spec.axes }
const report = { solved: best.verdict.success, outcome: best.verdict.notes, margin: `${ok}/${trials.length}`, newKeys: best.spec.axes.filter(k => k.at > tKeep).length, depthAndPlaceByFilmHalfSecond: byFilm }
console.log(JSON.stringify(report, null, 1))
if (opt.out) writeFileSync(String(opt.out), JSON.stringify({ fragment, report }, null, 2))
