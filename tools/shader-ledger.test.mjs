// A missing stage or a false clean comparison hides a shader hitch a player will see.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WORLD_IDS } from '../shared/recipes.ts'
import { vehicleRoute } from './lib/shader-tour.mjs'
import { diffLedger, lateStages, ledgerArgs, openLedger, serialize } from './shader-ledger.mjs'

const entry = { world: 'ice', seed: 406384, stage: 'entry' }
const landing = { world: 'archipelago', seed: 803437, stage: 'second world' }
const receipt = names => ({ version: 1, commit: 'a'.repeat(40), profile: 'desktop-cinematic',
  backend: 'webgpu', stages: [{ ...entry, names }] })
const temp = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shader-ledger-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('the first exposed stage owns a name in each world, including a completion across reveal', () => {
  const covered = { phase: 'loading', exposed: false }
  const first = { phase: 'second world', exposed: true, opening: 4 }
  const second = { ...first, opening: 70 }
  const drive = { ...second, phase: 'drive' }
  const rows = [
    { what: 'covered', request: covered, finish: covered },
    { what: 'graph cached', kind: 'graph_only', request: first },
    { what: 'pipeline ice', request: { ...first, phase: 'loading' } },
    { what: 'pipeline glass', request: first },
    { what: 'pipeline glass', request: covered, nativeFinish: second, finish: drive },
    { what: 'pipeline glass', request: drive },
    { what: 'createRenderPipelineAsync mesh/glass renderPipeline_glass_41', request: drive },
    { what: 'createRenderPipelineAsync mesh/glass renderPipeline_glass_91', request: drive },
  ]
  const stages = lateStages([entry, landing, { ...landing, stage: 'drive' }], rows, 4)
  assert.deepEqual(stages.map(s => s.names), [
    ['pipeline ice', 'pipeline glass'], ['pipeline glass'], ['createRenderPipelineAsync mesh/glass renderPipeline_glass'],
  ])
})

test('canonical JSON ignores event order, duplicate names and timing but preserves the exact SHA', () => {
  const a = serialize({ ...receipt(['z', 'A', 'z']), timing: 500 })
  assert.equal(a, serialize(receipt(['A', 'z'])))
  assert.deepEqual(JSON.parse(a), receipt(['A', 'z']))
  assert.throws(() => serialize({ ...receipt([]), commit: 'deadbeef' }), /full snapshot/)
})

test('diff counts unique stage names and refuses missing coverage or a changed backend', () => {
  const base = receipt(['glass', 'ice']), next = receipt(['ice', 'mesh', 'mesh'])
  const result = diffLedger(base, next)
  assert.deepEqual(result.added, [{ ...entry, name: 'mesh' }])
  assert.deepEqual(result.removed, [{ ...entry, name: 'glass' }])
  assert.equal(result.unchanged, 1)
  assert.throws(() => diffLedger(base, { ...next, backend: 'webgl' }), /different/)
  next.stages.push({ ...landing, names: [] })
  assert.throws(() => diffLedger(base, next), /different/)
})

test('tour uses snapshot identity, covers current worlds and rejects conflicting flags', async t => {
  const dir = await temp(t)
  const args = [dir, 'beta', 'desktop', '--ledger', 'receipt.json']
  assert.equal(ledgerArgs(args).backend, 'webgpu')
  assert.equal(ledgerArgs([...args, '--backend', 'webgl']).backend, 'webgl')
  assert.throws(() => ledgerArgs([...args, '--backend', 'unknown']))
  assert.throws(() => ledgerArgs(args, { MIRA_PROBE_AUTO: '1' }))
  assert.throws(() => ledgerArgs([...args, '--force']))
  assert.throws(() => ledgerArgs(args.slice(0, 4)))
  await mkdir(join(dir, 'dist'))
  const build = join(dir, 'dist/build.json')
  await writeFile(build, '{}')
  await assert.rejects(openLedger(args), /full snapshot/)
  await writeFile(build, JSON.stringify({ commit: receipt([]).commit }))
  assert.deepEqual(new Set([...(await openLedger(args)).planets, landing.world]), new Set(WORLD_IDS))
  assert.deepEqual((await openLedger([...args, '--smoke'])).planets, ['ice'])
})

test('each playable vehicle can arrive from each other vehicle', () => {
  const path = vehicleRoute()
  const pairs = new Set(path.slice(1).map((to, i) => path[i] + '/' + to))
  const kinds = ['buggy', 'jet', 'hovercraft', 'cyber', 'omega', 'rey']
  for (const from of kinds) for (const to of kinds) if (from !== to) assert.ok(pairs.has(from + '/' + to))
  assert.equal(path.length, pairs.size + 1)
  assert.equal(path[0], 'hovercraft')
})

test('new late work exits zero in Markdown and JSON, malformed input fails', async t => {
  const dir = await temp(t)
  const a = join(dir, 'old.json'), b = join(dir, 'new.json')
  await writeFile(a, serialize(receipt(['ice'])))
  await writeFile(b, serialize({ ...receipt(['ice', 'glass']), commit: 'b'.repeat(40) }))
  const diff = (...args) => spawnSync(process.execPath, [
    fileURLToPath(new URL('./shader-ledger.mjs', import.meta.url)), 'diff', a, b, ...args,
  ], { encoding: 'utf8' })
  const md = diff(), json = diff('--json')
  assert.equal(md.status, 0, md.stderr)
  assert.match(md.stdout, /1 added, 0 removed, 1 unchanged/)
  assert.match(md.stdout, /glass/)
  assert.equal(json.status, 0, json.stderr)
  assert.equal(JSON.parse(json.stdout).added[0].name, 'glass')
  await writeFile(b, '{}')
  assert.notEqual(diff().status, 0)
})
