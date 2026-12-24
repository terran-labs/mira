/**
 * The roads pass, cold: what one world costs a player (#1009).
 *
 * A player builds one world in a fresh worker, so the code that builds it has never run. The
 * census and the world build report time many worlds in one process, and by the second or third
 * the engine has optimised the planner: on 24 December 2026 the same stage read 8.3 ms on the
 * first kind of a run and 1.9 ms on the fourth. Those are warm figures and flatter the game.
 *
 * This builds ONE world in a fresh process for each kind, once with the classic roads and once
 * with the roads that arrive, and prints every stage of the pass. Milliseconds on the clock, so
 * run it alone on a quiet machine, and name the machine when quoting it. A phone takes several
 * times longer. It reports and never judges.
 *
 *   npx tsx tools/road-pass-cold.ts                       every kind, seed 349433, five processes a row
 *   npx tsx tools/road-pass-cold.ts --runs 3              fewer
 *   npx tsx tools/road-pass-cold.ts --seed 4 --only desert,alpine
 *   npx tsx tools/road-pass-cold.ts --set=terrain.alpineGeomorph:2
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { params } from '../shared/params'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { generateTerrain } from '../src/world/terrain/generate'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const setArg = process.argv.find(a => a.startsWith('--set='))
const sets = (setArg?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const seed = Number(arg('--seed') ?? 349433)

const child = arg('--child')
if (child) {
  // One world, and nothing built before it.
  const arrive = process.argv.includes('--arrive')
  applyPlanet(child, seed, { nameSeed: 0, fresh: true })
  for (const [id, value] of sets) params.set(id, value)
  const data = generateTerrain(seed, { ...currentTerrainSettings(), ...(arrive && { roadArrivals: 1 }) })
  const plan = data.roadPlanStats
  const stages = Object.fromEntries(Object.entries(plan?.ms ?? {}).map(([name, ms]) => [name, +ms.toFixed(1)]))
  console.log(JSON.stringify({
    kind: child, roads: arrive ? 'arrive' : 'classic', pass: +(data.timings.roads ?? 0).toFixed(1),
    searches: plan?.searches ?? 0, searchMs: +(plan?.searchMs ?? 0).toFixed(1), ...stages,
  }))
} else {
  const only = arg('--only')?.split(',')
  const kinds = PLANETS.map(p => p.id).filter(id => !only || only.includes(id))
  const script = fileURLToPath(import.meta.url)
  const runs = Math.max(1, Number(arg('--runs') ?? 5))
  const rows: Record<string, string | number>[] = []
  const median = (values: number[]) => { const v = [...values].sort((p, q) => p - q); return v[(v.length - 1) >> 1] }
  for (const kind of kinds) for (const arrive of [false, true]) {
    const samples: Record<string, number>[] = []
    for (let run = 0; run < runs; run++) {
      // The same node and loader this process runs under, so the child reads TypeScript as it does.
      const made = spawnSync(process.execPath, [
        ...process.execArgv, script, '--child', kind, '--seed', String(seed), ...(arrive ? ['--arrive'] : []), ...(setArg ? [setArg] : []),
      ], { encoding: 'utf8' })
      const line = made.stdout.trim().split('\n').pop() ?? ''
      if (made.status !== 0 || !line.startsWith('{')) {
        console.error(`${kind} ${arrive ? 'arrive' : 'classic'}: child failed (exit ${made.status})\n${made.stderr}`)
        process.exitCode = 1
        continue
      }
      samples.push(JSON.parse(line))
    }
    if (!samples.length) continue
    // One cold sample is not a number (24 December 2026: the same row read 104 and 164 ms on two
    // runs). The least is what the code can do; the median is what to expect.
    const row: Record<string, string | number> = { kind, roads: arrive ? 'arrive' : 'classic', runs: samples.length }
    const passes = samples.map(sample => sample.pass)
    row.passLeast = Math.min(...passes)
    row.passMedian = median(passes)
    row.passMost = Math.max(...passes)
    for (const name of Object.keys(samples[0])) {
      if (name === 'kind' || name === 'roads' || name === 'pass' || typeof samples[0][name] !== 'number') continue
      row[name] = median(samples.map(sample => sample[name] ?? 0))
    }
    rows.push(row)
  }
  console.log(`The roads pass, cold: one world (seed ${seed}) in a fresh process, ${runs} processes a row, ms on the clock. passLeast, passMedian and passMost are the whole roads pass over those processes; every stage after them is its median, so the stages no longer sum exactly to a pass. This is what a player pays; figures from a run of many worlds are warm and two to four times lower. Run it alone.`)
  console.table(rows)
}
