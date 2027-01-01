// On Nexus, use a retained snapshot (the directory containing dist and server).
// node tools/gl-error-probe.mjs SNAPSHOT beta desktop --ledger new.json [--backend webgl] [--smoke]
// node tools/shader-ledger.mjs diff baseline.json new.json [--json]
// Findings are advisory. Bad inputs and incomplete visits are tool errors, never clean receipts.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { WORLD_IDS } from '../shared/recipes.ts'
import { visit, start } from './lib/shader-tour.mjs'

const read = async file => JSON.parse(await readFile(file, 'utf8'))
const validBackend = value => ['webgpu', 'webgl'].includes(value)
function revision(commit) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) throw Error('Expected full snapshot commit SHA')
  return commit
}

export function ledgerArgs([dir, channel, device, ...args], env = {}) {
  const { values: { ledger, backend = 'webgpu', smoke = false } } = parseArgs({ args, options: {
    ledger: { type: 'string' }, backend: { type: 'string' }, smoke: { type: 'boolean' },
  } })
  if (!dir || channel !== 'beta' || device !== 'desktop' || !ledger || !validBackend(backend))
    throw Error('Expected SNAPSHOT beta desktop --ledger FILE [--backend webgpu|webgl] [--smoke]')
  if (Object.keys(env).some(k => k.startsWith('MIRA_PROBE_') && env[k]))
    throw Error('Unset MIRA_PROBE_* for a reproducible ledger tour')
  return { dir, ledger, backend, smoke }
}

export async function openLedger(args) {
  const { dir, ledger, backend, smoke } = ledgerArgs(args, process.env)
  const commit = revision((await read(join(dir, 'dist/build.json'))).commit)
  const stages = []
  return {
    backend, start,
    // Glacial and Tropic share a page. The remaining worlds get cold starts.
    planets: smoke ? ['ice'] : ['ice', ...WORLD_IDS.filter(p => p !== 'ice' && p !== 'archipelago')],
    async visit(page, planet, errors) {
      const { route, rows, openings } = await visit(page, planet, backend, errors)
      stages.push(...lateStages(route, rows, openings[0]))
    },
    async save() {
      const receipt = { version: 1, commit, backend, profile: 'desktop-cinematic', stages }
      await writeFile(ledger, serialize(receipt))
      console.log(`Shader ledger (report only) ${commit} ${backend}, ${stages.length} stages, ${entries(receipt).size} late names`)
    },
  }
}

// Use the probe's exposure at request or completion, including work that straddles reveal.
// A graph that reused a ready pipeline did not compile a shader. Three adds a page-local
// material id to WebGPU render pipeline labels, even when the shader is identical.
export function lateStages(route, rows, firstOpening) {
  const stages = route.map(stage => ({ ...stage, names: [] }))
  const byPhase = new Map(stages.map(s => [s.stage, s]))
  const seen = new Set()
  for (const row of rows) {
    if (row.kind === 'graph_only') continue
    const point = [row.request, row.nativeFinish, row.finish].find(p => p?.exposed)
    if (!point) continue
    // The origin may still be drawn while its menu opens.
    const first = point.phase === 'loading' || (point.phase === 'second world' && point.opening === firstOpening)
    const stage = byPhase.get(first ? 'entry' : point.phase)
    if (!stage) throw Error('Unknown shader phase ' + point.phase)
    const name = row.what.replace(/(renderPipeline_.*)_\d+$/, '$1')
    const key = JSON.stringify([stage.world, name])
    if (seen.has(key)) continue
    seen.add(key)
    stage.names.push(name)
  }
  return stages
}

function canonical(receipt) {
  const { version, commit, backend, profile, stages } = receipt
  if (version !== 1 || !validBackend(backend) || profile !== 'desktop-cinematic' || !Array.isArray(stages) || !stages.length)
    throw Error('Invalid shader ledger')
  return { version, commit: revision(commit), backend, profile,
    stages: stages.map(({ world, seed, stage, names }) => {
      if (!WORLD_IDS.includes(world) || !Number.isInteger(seed) || seed < 1 || typeof stage !== 'string' || !stage ||
          !Array.isArray(names) || names.some(n => typeof n !== 'string' || !n)) throw Error('Invalid ledger stage')
      return { world, seed, stage, names: [...new Set(names)].sort() }
    }) }
}
export const serialize = receipt => JSON.stringify(canonical(receipt)) + '\n'

function entries(receipt) {
  const map = new Map()
  for (const { world, seed, stage, names } of receipt.stages) for (const name of names) {
    const entry = { world, seed, stage, name }
    map.set(JSON.stringify(entry), entry)
  }
  return map
}

export function diffLedger(baseline, current) {
  const [a, b] = [baseline, current].map(canonical)
  const route = r => JSON.stringify([r.backend, r.stages.map(s => [s.world, s.seed, s.stage])])
  if (route(a) !== route(b)) throw Error('Cannot compare different backends or tour routes')
  const before = entries(a), after = entries(b)
  const difference = (left, right) => [...left.keys()].filter(k => !right.has(k)).map(k => left.get(k))
  const added = difference(after, before)
  return { baseline: a.commit, current: b.commit, backend: b.backend,
    added, removed: difference(before, after), unchanged: after.size - added.length }
}

function markdown({ baseline, current, backend, added, removed, unchanged }) {
  const lines = [`## Late shader names on ${backend} Desktop Cinematic`, '',
    `Baseline \`${baseline}\` compared with \`${current}\`.`, '',
    `**${added.length} added, ${removed.length} removed, ${unchanged} unchanged.** Report only.`]
  for (const [title, list] of [['Added', added], ['Removed', removed]]) {
    if (!list.length) continue
    lines.push('', '### ' + title, '')
    for (const { world, seed, stage, name } of list)
      lines.push(`* ${world} ${seed}, ${stage} · \`${name.replace(/[\r\n`]/g, ' ')}\``)
  }
  return lines.join('\n')
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' } } })
  if (positionals[0] !== 'diff' || positionals.length !== 3) throw Error('Expected diff BASELINE NEW [--json]')
  const result = diffLedger(await read(positionals[1]), await read(positionals[2]))
  console.log(values.json ? JSON.stringify(result) : markdown(result))
}
