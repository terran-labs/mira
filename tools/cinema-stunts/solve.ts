/**
 * Stunt solver (issue 619, item 8).
 *
 *   npx tsx tools/cinema-stunts/solve.ts slide --world alpine --seed 7 --kind omega --crest 296,880 --bearing 90
 *        [--runout 40] [--sideways 90] [--budget 500] [--trials 16] [--out take.json]
 *   npx tsx tools/cinema-stunts/solve.ts cap --world archipelago --seed 7 --kind buggy --cap -282,-639 [--bearing 45]
 *
 * Searches the take's parameters in headless fixed-step physics (sim.ts) with random sampling
 * then a shrinking local search, re-scores the best distinct candidates under perturbation and
 * refines the most reliable on its mean perturbed score (`--refine`, `--refineTrials`), and
 * measures the final take's margin: the same take run
 * `--trials` times with the start nudged up to 0.3 m and 0.6 degrees and every control key
 * shifted by up to one frame. Writes a scene fragment (`start`, `playerChoice`, `axes`, `input`,
 * `duration`, `preroll`) the capture tool runs, plus the measured outcome.
 */
import { writeFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
import { parseArgs, worldParams } from '../cinema-scout/scout'
import { makeStage, type RunSpec, type Sample } from './sim'
import { capBounce, landAndSlide, type Goal, type Verdict } from './goals'

/** A small seeded generator, so a solve is repeatable. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

export interface Solution { params: number[]; spec: RunSpec; verdict: Verdict; evaluations: number; history: { p: number[]; score: number }[] }

export function search(goal: Goal, run: (spec: RunSpec) => Sample[], budget: number, seed = 1, log = false): Solution {
  const r = rng(seed)
  const evalP = (p: number[]) => { const spec = goal.take(p, run); return { spec, verdict: goal.judge(run(spec), spec) } }
  let best: Solution | null = null, n = 0
  const history: { p: number[]; score: number }[] = []
  const consider = (p: number[]) => {
    const { spec, verdict } = evalP(p); n++
    history.push({ p, score: verdict.score })
    if (!best || verdict.score < best.verdict.score) {
      best = { params: p, spec, verdict, evaluations: n, history }
      if (log) console.error(`  eval ${n}: score ${verdict.score.toFixed(2)} ${verdict.success ? 'SUCCESS' : ''} ${JSON.stringify(verdict.notes)}`)
    }
  }
  const explore = Math.round(budget * 0.45)
  for (let i = 0; i < explore; i++) consider(Array.from({ length: goal.dims }, r))
  let sigma = 0.15
  for (let i = explore; i < budget; i++) {
    const b = best!
    consider(b.params.map(v => Math.min(1, Math.max(0, v + (r() * 2 - 1) * sigma))))
    if ((i - explore) % 40 === 39) sigma = Math.max(0.01, sigma * 0.6)
  }
  return { ...best!, evaluations: n, history }
}

/**
 * Robustness: a take that works once is not a take. Re-score the best distinct candidates under
 * perturbation (start nudged, keys shifted a frame), then refine the most reliable one on its
 * mean perturbed score. Returns the chosen parameters.
 */
export function robust(goal: Goal, run: (spec: RunSpec) => Sample[], found: Solution, iterations: number, trials: number, log = false): Solution {
  const r = rng(7)
  const pilot = run
  const rate = (p: number[], k: number) => {
    const spec = goal.take(p, pilot)
    const v = Array.from({ length: k }, () => { const s = perturb(spec, r); return goal.judge(run(s), s) })
    const ok = v.filter(x => x.success).length
    return { spec, ok, mean: v.reduce((a, x) => a + x.score, 0) / k, value: -ok * 100 + v.reduce((a, x) => a + x.score, 0) / k }
  }
  const sorted = [...found.history].sort((a, b) => a.score - b.score)
  const pool: number[][] = []
  for (const h of sorted) { if (pool.length >= 10) break; if (!pool.some(q => q.every((v, i) => Math.abs(v - h.p[i]) < 0.02))) pool.push(h.p) }
  let bestP = pool[0], bestR = rate(bestP, trials)
  for (const p of pool.slice(1)) { const rr = rate(p, trials); if (rr.value < bestR.value) { bestP = p; bestR = rr } }
  if (log) console.error(`  robust start: ${bestR.ok}/${trials} succeed, mean score ${bestR.mean.toFixed(2)}`)
  let sigma = 0.06
  for (let i = 0; i < iterations; i++) {
    const p = bestP.map(v => Math.min(1, Math.max(0, v + (r() * 2 - 1) * sigma)))
    const rr = rate(p, trials)
    if (rr.value < bestR.value) { bestP = p; bestR = rr; if (log) console.error(`  robust ${i}: ${rr.ok}/${trials} succeed, mean score ${rr.mean.toFixed(2)}`) }
    if (i % 15 === 14) sigma = Math.max(0.01, sigma * 0.7)
  }
  const spec = goal.take(bestP, pilot)
  return { ...found, params: bestP, spec, verdict: goal.judge(run(spec), spec) }
}

/** The take nudged: start moved and turned slightly, every key time shifted by up to one frame. */
export function perturb(spec: RunSpec, r: () => number, fps = 60): RunSpec {
  const j = () => (r() * 2 - 1)
  const frame = 1 / fps
  return {
    ...spec,
    start: { ...spec.start, x: spec.start.x + 0.3 * j(), z: spec.start.z + 0.3 * j(), heading: spec.start.heading + 0.0105 * j() },
    axes: spec.axes.map((k, i) => ({ ...k, at: i === 0 ? 0 : Math.max(0, k.at + frame * j()) })).sort((a, b) => a.at - b.at),
    input: spec.input?.map(k => ({ ...k, at: Math.max(0, k.at + frame * j()) })),
  }
}

async function main() {
  const { pos, opt } = parseArgs(process.argv.slice(2))
  const goalName = pos[0]
  const kind = String(opt.world ?? 'alpine'), seed = Number(opt.seed ?? 7)
  const params = worldParams(opt.param as string[] | undefined)
  const w = loadWorld({ kind, seed, params })
  const pair = (v: unknown) => String(v).split(',').map(Number) as [number, number]
  const vehicle = String(opt.kind ?? (goalName === 'cap' ? 'buggy' : 'omega')) as RunSpec['kind']
  let goal: Goal, cx: number, cz: number
  if (goalName === 'slide') {
    const [x, z] = pair(opt.crest)
    const heading = Number(opt.bearing ?? 0) * Math.PI / 180
    goal = landAndSlide(w, { kind: vehicle, crest: { x, z }, heading, runout: Number(opt.runout ?? 40), halfWidth: Number(opt.halfWidth ?? 7), sideways: Number(opt.sideways ?? 90), runIn: opt.runIn ? pair(opt.runIn) : undefined,
      hot: opt.hot ? { airtime: Number(opt.airtime ?? 0.5), tipUp: [Number(opt.tipMin ?? 0.57), Number(opt.tipMax ?? 0.9)] as [number, number], slideMetres: Number(opt.slide ?? 10) } : undefined })
    cx = x; cz = z
  } else if (goalName === 'cap') {
    const [x, z] = pair(opt.cap)
    const caps = scenery(w).mushrooms.filter(m => m.giant)
    const cap = caps.reduce((b, m) => (Math.hypot(m.x - x, m.z - z) < Math.hypot(b.x - x, b.z - z) ? m : b), caps[0])
    goal = capBounce(w, { kind: vehicle, cap, heading: opt.bearing !== undefined ? Number(opt.bearing) * Math.PI / 180 : undefined, reach: Number(opt.reach ?? 160) })
    cx = cap.x; cz = cap.z
    console.error(`cap at (${cap.x.toFixed(1)}, ${cap.z.toFixed(1)}): top ${(cap.y + cap.height).toFixed(1)} m, radius ${cap.cap.toFixed(1)} m`)
  } else {
    console.log('goals: slide, cap'); process.exitCode = 1; return
  }
  const stage = await makeStage(w, cx, cz, 500)
  const run = (spec: RunSpec) => stage.run(spec)
  const t0 = Date.now()
  const found = search(goal, run, Number(opt.budget ?? 400), Number(opt.rngSeed ?? 1), true)
  const best = robust(goal, run, found, Number(opt.refine ?? 40), Number(opt.refineTrials ?? 6), true)
  const r = rng(99), trials = Number(opt.trials ?? 16)
  const outcomes = Array.from({ length: trials }, () => { const s = perturb(best.spec, r); return goal.judge(run(s), s) })
  const ok = outcomes.filter(v => v.success).length
  const fragment = {
    world: { planet: kind, seed, params: { ...params } },
    duration: best.spec.duration, preroll: 1, lead: 0,
    start: { x: +best.spec.start.x.toFixed(2), z: +best.spec.start.z.toFixed(2), heading: +best.spec.start.heading.toFixed(4), clearance: 1.2 },
    playerChoice: { vehicleKind: vehicle },
    axes: best.spec.axes,
    ...(best.spec.input?.length ? { input: best.spec.input } : {}),
  }
  const report = {
    goal: goal.name, solved: best.verdict.success, score: +best.verdict.score.toFixed(3), evaluations: best.evaluations,
    seconds: +((Date.now() - t0) / 1000).toFixed(1), outcome: best.verdict.notes,
    margin: { trials, succeeded: ok, rate: +(ok / trials).toFixed(2), perturbation: 'start +-0.3 m and +-0.6 deg, every key +-1 frame at 60 fps',
      spread: summarise(outcomes.map(v => v.notes)) },
    limits: 'Headless: no wind or weather forces, no kelp or reef drag, liquid at rest (no waves), no inland ice; the capture steps the same physics at 50 Hz with keys applied once a frame.',
  }
  const out = { fragment, report }
  console.log(JSON.stringify(out, null, 2))
  if (opt.out) writeFileSync(String(opt.out), JSON.stringify(out, null, 2))
}

/** Min and max of each numeric note across the trials. */
function summarise(notes: Verdict['notes'][]) {
  const out: Record<string, [number, number]> = {}
  for (const k of Object.keys(notes[0] ?? {})) {
    const vals = notes.map(n => n[k]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    if (vals.length) out[k] = [Math.min(...vals), Math.max(...vals)]
  }
  return out
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1) })
