// Paired GPU cost of each pass: two or more arms (a build with settings), alternated, on one machine.
//
//   node tools/pass-cost-pair.mjs --arm A=<built checkout> --arm B=<built checkout> \
//     [--set 'sun.timeOfDay=12'] [--set-A 'sky.paintedDeck=0'] [--set-B 'sky.paintedDeck=1'] \
//     [--levels 0,1,2] [--covers 0.15,0.85] [--rounds 3] [--frames 24] [--sky] [--out <folder>]
//
// An arm is a name, a built checkout (a folder with dist/) and settings. --set goes to every arm, --set-NAME
// to one. Two arms on one folder with different settings cost a setting; two arms on one folder with the
// same settings are the noise floor. The first arm is the baseline every other arm is compared with.
// Each round runs every arm at every cover in a fresh browser, and odd rounds run the arms in reverse
// (A B, B A, A B), so drift in the machine falls on both. A comparison is made inside a round only.
//
// It writes pass-cost.json (every sample) and pass-cost.md (the tables) to --out, and prints one RESULT
// line per level, cover and arm. Timings are observations, never a gate. Run it alone on a quiet machine:
// it prints the load before every run and does not decide for you whether that was quiet enough.
//
// What the numbers are: tools/lib/pass-gpu-time.mjs. The scene, the pose and the four parked vehicles are
// the frame cost rig's (tools/quality-frame-cost.mjs): Alpine seed 4, 1280x720 at DPR 1, WebGPU.
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cpus, loadavg } from 'node:os'
import { passGpuSample, TOTAL_LINES } from './lib/pass-gpu-time.mjs'

/** Passes counted as atmosphere, by name, until the first real run settles the names. */
export const ATMOSPHERE = 'cloud|sky|froxel|fog|shaft|aerial|atmo|haze|lut|scatter|\\bgi\\b'
/** Settings read back with every row, so a table says what was in effect at that level. */
const WATCH = ['weather.cloudCoverage', 'sun.timeOfDay', 'post.on', 'post.clouds', 'post.cloudScale', 'post.cloudSteps', 'post.cloudLightTaps',
  'post.cloudHighRes', 'post.cloudTemporal', 'post.cloudUpsample', 'post.temporal', 'post.taauScale', 'weather.cloudShadows', 'sky.limbShafts',
  'sky.atmoRaySteps', 'sky.viewLut', 'post.shafts', 'post.volumetricFog', 'post.volumetricFogSteps', 'post.froxelFog', 'post.froxelSun',
  'post.froxelSlices', 'post.gi', 'gfx.fogBanks', 'light.landShadow']

/** 'a.b=1,c.d=true,e.f=name' as { 'a.b': 1, 'c.d': true, 'e.f': 'name' }. A part without '=' is an error, never dropped. */
export function parseSettings(text) {
  const out = {}
  for (const part of (text ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const at = part.indexOf('=')
    if (at < 1) throw Error(`Setting "${part}" is not id=value`)
    const raw = part.slice(at + 1).trim()
    out[part.slice(0, at).trim()] = raw === 'true' ? true : raw === 'false' ? false : raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw
  }
  return out
}

/** Read the command line into { arms: [{ name, dir, params }], levels, covers, rounds, frames, sky, out, atmosphere }. */
export function parseArgs(argv) {
  const options = { arms: [], levels: [0, 1, 2, 3, 4, 5], covers: [null], rounds: 3, frames: 24, sky: false, out: 'pass-cost', atmosphere: ATMOSPHERE }
  const shared = {}, own = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--sky') { options.sky = true; continue }
    const value = argv[++i]
    if (value === undefined) throw Error(`${flag} needs a value`)
    const numbers = () => value.split(',').map((n) => { if (!Number.isFinite(Number(n)) || n.trim() === '') throw Error(`${flag}: "${n}" is not a number`); return Number(n) })
    if (flag === '--arm') {
      const at = value.indexOf('=')
      if (at < 1) throw Error('--arm is NAME=folder')
      options.arms.push({ name: value.slice(0, at), dir: value.slice(at + 1) })
    } else if (flag === '--set') Object.assign(shared, parseSettings(value))
    else if (flag.startsWith('--set-')) Object.assign(own[flag.slice(6)] ??= {}, parseSettings(value))
    else if (flag === '--levels') options.levels = numbers()
    else if (flag === '--covers') options.covers = numbers()
    else if (flag === '--rounds') options.rounds = numbers()[0]
    else if (flag === '--frames') options.frames = numbers()[0]
    else if (flag === '--out') options.out = value
    else if (flag === '--atmosphere') options.atmosphere = value
    else throw Error(`Unknown option ${flag}`)
  }
  if (!options.arms.length) throw Error('Give at least one --arm NAME=folder')
  const names = options.arms.map((a) => a.name)
  if (new Set(names).size !== names.length) throw Error('Arm names must differ')
  for (const name of Object.keys(own)) if (!names.includes(name)) throw Error(`--set-${name} names no arm`)
  for (const arm of options.arms) arm.params = { ...shared, ...own[arm.name] }
  return options
}

export const median = (values) => {
  const ordered = values.filter((v) => Number.isFinite(v)).toSorted((a, b) => a - b)
  return ordered.length ? ordered[Math.ceil(ordered.length / 2) - 1] : null
}
const least = (values) => (values.length ? Math.min(...values) : null)
const most = (values) => (values.length ? Math.max(...values) : null)

/**
 * One line per cover, level, pass and arm from the runs: the arm's median over its runs, the spread of
 * its runs, and against the baseline arm the difference inside each round. `holds` is true only when
 * there are three rounds or more and every round's difference has the same sign: one round proves nothing.
 * A run is { round, arm, cover, levels: { [level]: { name, passes: { name: p50 } } } }.
 */
export function comparePasses(runs, armNames) {
  const base = armNames[0], lines = []
  const cells = new Map()
  for (const run of runs) for (const [level, row] of Object.entries(run.levels ?? {})) for (const [pass, ms] of Object.entries(row.passes ?? {})) {
    const key = JSON.stringify([run.cover, Number(level), pass])
    const cell = cells.get(key) ?? { cover: run.cover, level: Number(level), levelName: row.name, pass, arms: {} }
    ;(cell.arms[run.arm] ??= new Map()).set(run.round, ms)
    cells.set(key, cell)
  }
  for (const cell of cells.values()) for (const arm of armNames) {
    const mine = cell.arms[arm]
    if (!mine) continue
    const values = [...mine.values()]
    const line = { cover: cell.cover, level: cell.level, levelName: cell.levelName, pass: cell.pass, arm, runs: values.length, p50: median(values), low: least(values), high: most(values) }
    if (arm !== base && cell.arms[base]) {
      const deltas = [...mine].filter(([round]) => cell.arms[base].has(round)).map(([round, ms]) => ms - cell.arms[base].get(round))
      Object.assign(line, { delta: median(deltas), deltaLow: least(deltas), deltaHigh: most(deltas),
        holds: deltas.length >= 3 && (deltas.every((d) => d > 0) || deltas.every((d) => d < 0)) })
    }
    lines.push(line)
  }
  return lines
}

const ms = (value) => (value === null || value === undefined ? 'n/a' : value.toFixed(3))
const signed = (value) => (value === null || value === undefined ? 'n/a' : `${value >= 0 ? '+' : ''}${value.toFixed(3)}`)
const coverLabel = (cover) => (cover === null ? 'the world\'s own cover' : `cover ${cover}`)

/** The Markdown report: conditions, one whole-frame table, then one pass table per cover and level. */
export function formatReport({ options, machine, runs, catalogue }) {
  const names = options.arms.map((a) => a.name), base = names[0]
  const lines = comparePasses(runs, names)
  const atmosphere = new RegExp(options.atmosphere, 'i')
  const out = [
    `GPU time per pass (ms). ${machine.cpu}, ${machine.cores} cores, ${machine.platform} ${machine.arch}, Chrome ${machine.browser ?? 'unknown'}, WebGPU, 1280x720 at DPR 1.`,
    `Scene: the frame cost rig (Alpine seed 4, four parked vehicles${options.sky ? ', camera tilted to the sky' : ''}). ${options.rounds} rounds, arms alternated, ${options.frames * 2} timed frames a level in each run.`,
    `One minute load before each run: ${ms(least(runs.map((r) => r.load)))} to ${ms(most(runs.map((r) => r.load)))}. A figure taken above the core count is not evidence.`,
    'Passes overlap on Apple GPUs, so the passes do not add up to the frame. Share is of the pass sum.',
    '',
    ...options.arms.map((a) => `Arm ${a.name}: ${a.dir}${a.release ? ` (${a.release})` : ''}; settings ${JSON.stringify(a.params)}`),
    '',
    '## Whole frame and what was drawn',
    '| Cover | Level | Arm | Canvas | Pixel ratio | Post tier | Script p50 | GPU span p50 | Pass sum p50 | Atmosphere passes | Runs |',
    '|---|---|---|---|---:|---|---:|---:|---:|---:|---:|',
  ]
  const failed = runs.filter((r) => r.error)
  const levelNames = new Map()
  for (const run of runs) for (const [level, row] of Object.entries(run.levels ?? {})) levelNames.set(Number(level), row.name)
  const pick = (cover, level, arm, field) => runs.filter((r) => r.cover === cover && r.arm === arm && r.levels?.[level]).map((r) => field(r.levels[level]))
  for (const cover of options.covers) for (const level of [...levelNames.keys()].sort((a, b) => a - b)) for (const arm of names) {
    const facts = pick(cover, level, arm, (row) => row.facts)[0]
    if (!facts) continue
    const air = pick(cover, level, arm, (row) => Object.entries(row.passes ?? {}).filter(([name]) => !TOTAL_LINES.includes(name) && atmosphere.test(name)).reduce((sum, [, v]) => sum + v, 0))
    out.push(`| ${coverLabel(cover)} | ${levelNames.get(level)} | ${arm} | ${facts.canvas} | ${facts.pixelRatio} | ${facts.postTier} | ${ms(median(pick(cover, level, arm, (row) => row.scriptP50)))} | ${ms(median(pick(cover, level, arm, (row) => row.gpuSpanP50)))} | ${ms(median(pick(cover, level, arm, (row) => row.passes?.['pass sum'])))} | ${ms(median(air))} | ${air.length} |`)
  }
  out.push('', `Atmosphere passes: the sum of the medians of every pass whose name matches /${options.atmosphere}/i. Work inside the scene pass (sky dome, cloud shadow on the ground, aerial haze) is not in it.`)
  for (const cover of options.covers) for (const level of [...levelNames.keys()].sort((a, b) => a - b)) {
    const here = lines.filter((l) => l.cover === cover && l.level === level)
    if (!here.length) continue
    const sum = here.find((l) => l.pass === 'pass sum' && l.arm === base)?.p50
    const effect = pick(cover, level, base, (row) => row.facts)[0]?.params ?? {}
    out.push('', `## ${levelNames.get(level)}, ${coverLabel(cover)}`, `In effect on ${base}: ${Object.entries(effect).map(([id, v]) => `${id} ${v}`).join(', ')}`,
      `| Pass | ${names.map((n) => (n === base ? `${n} p50 | ${n} runs low to high | Share` : `${n} p50 | ${n} less ${base} | low to high | Every round`)).join(' | ')} |`,
      `|---|${names.map((n) => (n === base ? '---:|---|---:' : '---:|---:|---|---')).join('|')}|`)
    const passes = [...new Set(here.map((l) => l.pass))].sort((a, b) => (here.find((l) => l.pass === b && l.arm === base)?.p50 ?? 0) - (here.find((l) => l.pass === a && l.arm === base)?.p50 ?? 0))
    for (const pass of passes) {
      const cells = names.map((n) => {
        const l = here.find((x) => x.pass === pass && x.arm === n)
        if (n === base) return l ? `${ms(l.p50)} | ${ms(l.low)} to ${ms(l.high)} | ${sum && !TOTAL_LINES.includes(pass) ? `${(100 * l.p50 / sum).toFixed(1)}%` : ''}` : 'not drawn | | '
        return l ? `${ms(l.p50)} | ${signed(l.delta)} | ${signed(l.deltaLow)} to ${signed(l.deltaHigh)} | ${l.delta === undefined ? '' : l.holds ? 'same sign' : 'not in every round'}` : 'not drawn | | | '
      })
      out.push(`| ${pass} | ${cells.join(' | ')} |`)
    }
  }
  out.push('', '## What each name is', '| Name | Kind | Target | Size | Draws | Materials or compute nodes |', '|---|---|---|---|---:|---|',
    ...Object.entries(catalogue).sort(([a], [b]) => a.localeCompare(b)).map(([name, c]) => `| ${name} | ${c.kind}${c.passes > 1 ? ` x${c.passes}` : ''} | ${c.target || 'unnamed'} | ${c.size} | ${c.draws} | ${c.materials.join(', ')} |`))
  if (failed.length) out.push('', '## Runs that failed', ...failed.map((r) => `- round ${r.round}, arm ${r.arm}, ${coverLabel(r.cover)}: ${r.error}`))
  return out.join('\n')
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  // Loaded here so the pure parts above can be tested without a browser installed.
  const { measureSnapshot } = await import('./quality-frame-cost.mjs')
  const out = resolve(options.out)
  await mkdir(out, { recursive: true })
  const machine = { cpu: cpus()[0].model, cores: cpus().length, platform: process.platform, arch: process.arch, browser: null }
  const runs = [], catalogue = {}
  const watch = [...new Set([...WATCH, ...options.arms.flatMap((a) => Object.keys(a.params))])]
  // The page's own logging stays off stdout, which carries the RESULT lines.
  const report = console.log
  console.log = console.error
  const save = async () => {
    await writeFile(join(out, 'pass-cost.json'), JSON.stringify({ options, machine, runs, catalogue }))
    await writeFile(join(out, 'pass-cost.md'), formatReport({ options, machine, runs, catalogue }) + '\n')
  }
  try {
    for (let round = 0; round < options.rounds; round++) for (const cover of options.covers) {
      for (const arm of round % 2 ? options.arms.toReversed() : options.arms) {
        const run = { round, arm: arm.name, cover, load: loadavg()[0], started: new Date().toISOString() }
        runs.push(run)
        report(`RESULT run round=${round} arm=${arm.name} ${coverLabel(cover)} load=${run.load.toFixed(1)} of ${machine.cores} cores`)
        try {
          const params = { 'sun.timeOfDay': 12, ...(cover === null ? {} : { 'weather.cloudCoverage': cover }), ...arm.params }
          const measurement = await measureSnapshot({ dir: arm.dir, backends: ['webgpu'], levels: options.levels, params, sky: options.sky, watch,
            onLevel: async (page) => {
              const sample = await passGpuSample(page, { frames: options.frames })
              if (sample) Object.assign(catalogue, sample.catalogue)
              return sample?.times ?? null
            } })
          machine.browser = measurement.browserVersion
          arm.release = measurement.release?.version ?? null
          run.loadMax = measurement.loadMax
          run.levels = {}
          for (const row of measurement.rows) {
            const passes = Object.fromEntries(Object.entries(row.passes ?? {}).map(([name, values]) => [name, median(values)]))
            run.levels[row.level] = { name: row.name, facts: row.facts, scriptP50: row.scriptP50, totalP50: row.totalP50, gpuSpanP50: row.gpuSpanP50, passes,
              frames: Object.fromEntries(Object.entries(row.passes ?? {}).map(([name, values]) => [name, values.length])), raw: row.passes }
            report(`RESULT level round=${round} arm=${arm.name} ${coverLabel(cover)} ${row.name}: canvas ${row.facts?.canvas} ratio ${row.facts?.pixelRatio} tier ${row.facts?.postTier}, script ${ms(row.scriptP50)} span ${ms(row.gpuSpanP50)} pass sum ${ms(passes['pass sum'])} ms, ${Object.keys(passes).length - TOTAL_LINES.length} pass names`)
          }
        } catch (error) {
          run.error = String(error?.message ?? error).split('\n')[0]
          report(`RESULT failed round=${round} arm=${arm.name} ${coverLabel(cover)}: ${run.error}`)
        }
        await save()
      }
    }
    report(`RESULT report ${join(out, 'pass-cost.md')}`)
    report(`RESULT runs ${runs.filter((r) => !r.error).length} measured, ${runs.filter((r) => r.error).length} failed`)
    report(formatReport({ options, machine, runs, catalogue }))
  } finally {
    console.log = report
  }
  if (runs.some((r) => r.error)) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
