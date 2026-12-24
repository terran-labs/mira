/**
 * World build report: how long each planet's ground takes to generate, and where the time goes.
 * It reports and never judges: nothing here blocks a release. It exists because world building
 * became two to four times slower in nine days in December 2026 and nothing showed it (#840).
 * Paste the Markdown into a release report; a doubling is then visible the day it lands.
 *
 *   npx tsx tools/world-build-report.ts                 Markdown to stdout, every planet, seeds 4 and 7
 *   npx tsx tools/world-build-report.ts --seeds 4,7,42  other seeds
 *   npx tsx tools/world-build-report.ts --only alpine,volcanic
 *   npx tsx tools/world-build-report.ts --json          JSON to stdout
 *   npx tsx tools/world-build-report.ts --versus=terrain.roadArrivals:1
 *                                                       each world again with settings changed, and
 *                                                       every stage that moved, before to after
 *   npx tsx tools/world-build-report.ts --set=terrain.roadArrivals:1,terrain.x:2
 *                                                       set world settings after the recipe
 *
 * The figure is processor time for generateTerrain (the best of three builds after one to warm
 * up), not time on the clock, so a busy machine moves it far less. It is still this machine's
 * number: compare two builds on the same machine, and name the machine when quoting it. A phone
 * takes several times longer; the Pixel's own figures are in the release's performance notes.
 */
import { cpus } from 'node:os'
import { params } from '../shared/params'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { generateTerrain } from '../src/world/terrain/generate'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const seeds = (arg('--seeds') ?? '4,7').split(',').map(Number).filter(Number.isFinite)
const only = arg('--only')?.split(',')
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const planets = PLANETS.map(p => p.id).filter(id => !only || only.includes(id))

const versusArg = process.argv.find(a => a.startsWith('--versus='))
const versus = (versusArg?.slice(9) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
interface Row { planet: string; seed: number; cpuMs: number; size: number; passes: [string, number][]; versus?: { cpuMs: number; passes: [string, number][] } }
const rows: Row[] = []
for (const planet of planets) for (const seed of seeds) {
  applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  for (const [id, value] of sets) params.set(id, value)
  const measure = () => {
    const settings = { ...currentTerrainSettings() }
    let best = Infinity, passes: [string, number][] = [], size = 0
    for (let run = 0; run < 4; run++) {
      const before = process.cpuUsage()
      const data = generateTerrain(seed, settings)
      const used = process.cpuUsage(before)
      const ms = (used.user + used.system) / 1000
      // The first build warms the engine up and is not counted.
      if (run > 0 && ms < best) {
        best = ms; size = data.size
        passes = Object.entries(data.timings).filter((e): e is [string, number] => typeof e[1] === 'number').sort((a, b) => b[1] - a[1])
      }
    }
    return { cpuMs: best, size, passes }
  }
  const base = measure()
  const row: Row = { planet, seed, ...base }
  if (versus.length) {
    // The same world again with the settings changed, in the same process, so each stage can be
    // set beside itself.
    for (const [id, value] of versus) params.set(id, value)
    const other = measure()
    row.versus = { cpuMs: other.cpuMs, passes: other.passes }
  }
  rows.push(row)
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ machine: cpus()[0]?.model ?? 'unknown', node: process.version, rows }, null, 2))
} else {
  console.log(`World build time, processor milliseconds, best of three (${cpus()[0]?.model ?? 'unknown machine'}, Node ${process.version}). Reported, never a gate.`)
  console.log('')
  console.log('| Planet | Seed | Size (m) | Build (ms) | Slowest stages (ms on the clock) |')
  console.log('|---|---|---|---|---|')
  for (const r of rows) {
    const top = r.passes.slice(0, 3).map(([name, ms]) => `${name} ${ms.toFixed(0)}`).join(', ')
    console.log(`| ${r.planet} | ${r.seed} | ${r.size} | ${r.cpuMs.toFixed(0)} | ${top} |`)
  }
  if (versus.length) {
    console.log('')
    console.log(`With ${versus.map(([id, value]) => `${id} ${value}`).join(', ')}: the whole build, then every stage that moved by 3 ms or more (ms on the clock, before to after).`)
    console.log('')
    console.log('| Planet | Seed | Build (ms) | Stages that moved |')
    console.log('|---|---|---|---|')
    for (const r of rows) {
      if (!r.versus) continue
      const was = new Map(r.passes), now = new Map(r.versus.passes)
      const moved = [...new Set([...was.keys(), ...now.keys()])]
        .map(name => [name, was.get(name) ?? 0, now.get(name) ?? 0] as const)
        .filter(([, a, b]) => Math.abs(b - a) >= 3)
        .sort((p, q) => Math.abs(q[2] - q[1]) - Math.abs(p[2] - p[1]))
        .map(([name, a, b]) => `${name} ${a.toFixed(0)} to ${b.toFixed(0)}`).join(', ')
      console.log(`| ${r.planet} | ${r.seed} | ${r.cpuMs.toFixed(0)} to ${r.versus.cpuMs.toFixed(0)} | ${moved || 'none'} |`)
    }
  }
}
