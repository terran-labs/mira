// nexus-noise.mjs [--write] <cost.json>...: the limits nexus-cost.mjs judges by, from runs of one build against itself.
// All three arms are the same build, so any difference is noise. Draw rounds at random, hand the labels
// A, A2 and B out at random inside each, and see how large the reported medians get. The limit is what 99
// in 100 draws stay under in the worst run given, at least 1%. The control, one measurement against one,
// is noisier than the comparison, one against the mean of two, so each has its own. Each scene has its own too.
// cost.json is written as a run goes, before nexus-cost.mjs judges it, so a run that never became a result is refused here.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, homedir } from 'node:os'
import { join } from 'node:path'
import { cubeCount } from './nexus-cube.mjs'
const files = process.argv.slice(2).filter((a) => a !== '--write')
const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
let seed = 1
const rand = (n) => { seed = (seed * 48271) % 2147483647; return seed % n } // the same limits from the same runs
const scenes = {}
for (const file of files) {
  const run = JSON.parse(readFileSync(file, 'utf8'))
  if (run.dirA !== run.dirB) throw new Error(`${file} compares two builds`)
  if (run.paramsB) throw new Error(`${file} gives B settings of its own, so its arms are not the same`)
  const loads = run.runs.flatMap((r) => [r.before.load, r.loadAfter ?? r.before.load]), n = run.rounds, cores = run.cores ?? cpus().length
  if (run.smoke) throw new Error(`${file} is a smoke run, never a result`)
  if (!(n >= 5) || run.runs.length < n * 3) throw new Error(`${file} is not a whole run: ${run.runs.length} measurements, and it takes three in each of at least five rounds`)
  if (Math.max(...loads) > cores) throw new Error(`${file} is unmeasured: the load reached ${Math.max(...loads)} on ${cores} cores`)
  if (run.runs.some((r) => Object.keys(r.gpuErrors ?? {}).some((place) => place !== 'entry'))) throw new Error(`${file} had graphics errors, so its frames cost too little`)
  if (run.cube && !cubeCount(run.runs, run.levels).whole) throw new Error(`${file} did not hold its reflection cube refresh in every frame, so it is not that scene`)
  const scene = JSON.stringify([run.sky === true, run.params ?? {}, ...(run.cube ? ['cube'] : [])]), limits = scenes[scene] ??= {}
  console.log(`${file}: ${scene}, ${n} rounds, load ${Math.min(...loads)} to ${Math.max(...loads)}`)
  for (const level of run.levels) for (const metric of ['gpu', 'script', 'total']) {
    const rounds = Array.from({ length: n }, (_, r) => run.runs.filter((x) => x.round === r).map((x) => x.levels[level][metric]))
    const all = rounds.flat(), worst = []
    for (let i = 0; i < 20000; i++) {
      const change = [], control = []
      for (let k = 0; k < n; k++) {
        const [a, a2, b] = [...rounds[rand(n)]].map((v) => [rand(1e6), v]).sort((x, y) => x[0] - y[0]).map((x) => x[1])
        change.push((b / ((a + a2) / 2) - 1) * 100); control.push((a2 / a - 1) * 100)
      }
      worst.push([Math.abs(median(change)), Math.abs(median(control))])
    }
    const p99 = (j) => worst.map((w) => w[j]).sort((a, b) => a - b)[Math.floor(worst.length * 0.99)]
    const [change, control] = [0, 1].map((j) => Math.max(1, Math.ceil(p99(j) * 2) / 2))
    limits[level] ??= {}
    const was = limits[level][metric]
    limits[level][metric] = { change: Math.max(was?.change ?? 0, change), control: Math.max(was?.control ?? 0, control) }
    console.log(`  ${run.runs[0].levels[level].name} ${metric}: median ${median(all).toFixed(3)} ms, single measurements ${Math.min(...all).toFixed(3)} to ${Math.max(...all).toFixed(3)}, limit ${change}%, control ${control}%`)
  }
}
console.log(JSON.stringify(scenes))
if (process.argv.includes('--write')) {
  const out = join(homedir(), 'mira-runner/nexus-noise.json')
  const kept = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {}
  for (const [scene, limits] of Object.entries(scenes)) kept[scene] = { ...limits, from: files, at: new Date().toISOString() }
  writeFileSync(out, JSON.stringify(kept, null, 1) + '\n')
}
