/**
 * 19s: the 19q explorer with the owner's notes on 19r. The first descent starts at the kept part's end
 * and is steeper (2.5 to 3 m down by film 5); the final curve brings the nose round toward an orbit
 * camera (bearing --camAngle0 + --camRate * timeline seconds, the rig's orbit.angle) by film 11 to 12.5;
 * kelp 3 m from the hull, the bed 3 m below, east of x --wallX.
 *
 * Adapted from hover-explore.ts. A submerged hovercraft that explores: after the approach and dive of a solved take (kept exactly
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
// --shift S --shiftFrom T: move every key and input at or after timeline T by S seconds (19t: the
// opening 0.07 s earlier, so the craft goes under on film 1.84).
{
  const sh = Number(opt.shift ?? 0), from = Number(opt.shiftFrom ?? 6)
  if (sh) {
    base.axes = base.axes.map((k: { at: number }) => (k.at >= from ? { ...k, at: Math.round((k.at + sh) * 1000) / 1000 } : k))
    base.input = base.input.map((k: { at: number }) => (k.at >= from ? { ...k, at: Math.round((k.at + sh) * 1000) / 1000 } : k))
  }
}
const lead = base.lead as number, keepUntil = Number(opt.keepUntil ?? 3.5), film = Number(opt.film ?? 12.5), ease = Number(opt.ease ?? 1.2)
const tKeep = lead + keepUntil
const [d5Lo, d5Hi] = String(opt.d5 ?? '2.5,3.0').split(',').map(Number), dAt = Number(opt.dAt ?? 5)
const noseFrom = Number(opt.noseFrom ?? 11), noseTo = Number(opt.noseTo ?? 12.5), noseLimit = Number(opt.noseMax ?? 40), noseEndMin = Number(opt.noseEndMin ?? 0)
const vCap = Number(opt.vmax ?? 9.5)
const camA0 = Number(opt.camAngle0 ?? 300), camRate = Number(opt.camRate ?? 14), wallX = Number(opt.wallX ?? -330)
const wrap = (a: number) => ((a % 360) + 540) % 360 - 180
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
  name: 'hover-19s', dims: 15,
  take(p) {
    const t0 = tKeep
    // Steering: curve 1 from t0+0.3, held; a coast (wheel straight); curve 2, held; then curve 3 to the end.
    const x1 = lerp(-0.6, 0.6, p[0]), h1 = lerp(1.0, 3.5, p[1]), gap = lerp(0.3, 1.5, p[3]), x2 = lerp(-0.6, 0.6, p[2]), h2 = lerp(0.5, 3.0, p[4]), x3 = lerp(-0.6, 0.6, p[5])
    const s1 = t0 + 0.3, e1 = s1 + ease + h1, s2 = e1 + ease + gap, e2 = s2 + ease + h2
    const steer = holds('x', last.x ?? 0, [[s1, x1], [e1, 0], [s2, x2], [e2, x3]])
    // Depth: a dive trim held; a pitch-up trim held (the craft settling, option (c) on 19s); a level
    // trim held; then a gentle trim to the end as the water deepens.
    const zd = lerp(-0.6, 0, p[6]), sd = t0 + lerp(0, 0.3, p[7]), hd = lerp(0, 1.2, p[8])
    const zu = lerp(0.15, 1.0, p[9]), hu = lerp(0.3, 1.5, p[13]), zl = lerp(-0.15, 0.15, p[10]), hl = lerp(1.0, 3.0, p[14]), zh = lerp(-0.25, 0.05, p[11])
    const tU = sd + ease + hd, tL = tU + ease + hu, tH = tL + ease + hl
    const depth = holds('z', last.z ?? 0, [[sd, zd], [tU, zu], [tL, zl], [tH, zh]])
    const y = holds('y', last.y ?? 0.3, [[t0 + 0.2, lerp(0.12, 0.35, p[12])]])
    const axes = [...kept, ...steer, ...depth, ...y].filter(k => k.at > tKeep || kept.includes(k)).sort((a, b) => a.at - b.at)
    return { kind: 'hovercraft', start: base.start, axes, input: base.input, duration: r2(lead + film), settle: base.preroll - lead, wind: { epochMs: Date.UTC(2026, 11, 9) } }
  },
  judge(s): Verdict {
    const under = s.filter(x => x.t >= tKeep)
    if (under.length < 10) return { score: 1e4, success: false, notes: {} }
    let minBed = Infinity, minFrond = Infinity, minDepth = Infinity, minX = Infinity, kelpNear = new Set<unknown>()
    for (const x of under) {
      minBed = Math.min(minBed, x.y - w.ground(x.x, x.z))
      minDepth = Math.min(minDepth, w.liquid(x.x, x.z) - x.y)
      minX = Math.min(minX, x.x)
      for (const k of sc.kelp.near(x.x, x.z, 12)) { const c = Math.hypot(k.x - x.x, k.z - x.z) - 1.3 - k.girth; minFrond = Math.min(minFrond, c); if (c < 8) kelpNear.add(k) }
    }
    const at = (film: number) => s.reduce((b, x) => (Math.abs(x.t - lead - film) < Math.abs(b.t - lead - film) ? x : b), s[0])
    const depthAt = (film: number) => { const x = at(film); return w.liquid(x.x, x.z) - x.y }
    const d5 = depthAt(dAt)
    // Nose to camera: the craft's heading against the orbit's bearing (same convention: 0 is -Z, 90 is -X).
    const nose = under.filter(x => x.t - lead >= noseFrom && x.t - lead <= noseTo).map(x => Math.abs(wrap(x.heading * 180 / Math.PI - (camA0 + camRate * x.t))))
    const noseMax = Math.max(...nose), noseEnd = nose.length ? nose[nose.length - 1] : 0
    const speeds = under.filter(x => x.t > tKeep + 1).map(x => Math.hypot(x.vx, x.vz))
    const vmin = Math.min(...speeds), vmax = Math.max(...speeds)
    const ok = minBed >= 3 && minFrond >= 3 && minDepth >= 1.0 && d5 >= d5Lo && d5 <= d5Hi && noseMax <= noseLimit && noseEnd >= noseEndMin && minX >= wallX && vmin >= 5 && vmax <= vCap
    const score = Math.max(0, 3 - minBed) * 40 + Math.max(0, 3 - minFrond) * 30 + Math.max(0, 1.0 - minDepth) * 40 + Math.max(0, d5Lo - d5) * 80 + Math.max(0, d5 - d5Hi) * 30
      + Math.max(0, noseMax - noseLimit) * 1.5 + Math.max(0, noseEndMin - noseEnd) * 1.5 + noseMax * 0.05 + Math.max(0, wallX - minX) * 10 + Math.max(0, 5 - vmin) * 5 + Math.max(0, vmax - vCap) * 15 - Math.min(kelpNear.size, 40) * 0.1
    return { score, success: ok, notes: { minBed: +minBed.toFixed(2), minKelpFromHull: +minFrond.toFixed(2), minDepthBelowSurface: +minDepth.toFixed(2), depthAtCheck: +d5.toFixed(2), checkFilm: dAt, noseToCameraMaxDeg: +noseMax.toFixed(1), noseToCameraAtEnd: +noseEnd.toFixed(1), minX: +minX.toFixed(1), speed: `${vmin.toFixed(1)}-${vmax.toFixed(1)}`, kelpPassedNear: kelpNear.size } }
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
const byFilm = samples.filter(x => x.t >= lead && Math.abs((x.t - lead) - Math.round(x.t - lead)) < 0.011).map(x => ({ film: Math.round(x.t - lead), heading: Math.round(x.heading * 180 / Math.PI), depth: +(w.liquid(x.x, x.z) - x.y).toFixed(2), at: [+x.x.toFixed(1), +x.z.toFixed(1)] }))
const noseToCamera = samples.filter(x => x.t - lead >= Math.max(0, film - 4) && Math.abs((x.t - lead) * 2 - Math.round((x.t - lead) * 2)) < 0.011).map(x => ({ film: +(x.t - lead).toFixed(1), deg: Math.round(wrap(x.heading * 180 / Math.PI - (camA0 + camRate * x.t))) }))
const fragment = { ...base, duration: film, axes: best.spec.axes }
const report = { solved: best.verdict.success, outcome: best.verdict.notes, margin: `${ok}/${trials.length}`, newKeys: best.spec.axes.filter(k => k.at > tKeep).length, headingDepthPlaceByFilmSecond: byFilm, noseToCameraDeg: noseToCamera }
console.log(JSON.stringify(report, null, 1))
if (opt.out) writeFileSync(String(opt.out), JSON.stringify({ fragment, report }, null, 2))
