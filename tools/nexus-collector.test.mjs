// The Nexus result collector (#1063). Each test names the fault it is for.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { merge, resultLine, rowOf, stateOf, unreachable, whoQueued } from './nexus-collector.mjs'

const T = 1798139594 // 24 December 2026
const at = (s) => new Date((T + s) * 1000).toISOString()
const job = (id, more = {}) => ({ id, type: 'run', name: `${id}-tests`, branch: 'fix/1008-x', issues: ['1008'], commit: 'c'.repeat(40), folder: 'done', added: T, started: T + 5, finished: T + 60, rc: 0, lines: ['NEXUS CAPTURE DONE abc rc=0 wall=5s out=/private/place', 'rc=0'], ...more })

// Bug: `vitest ... | tail` ends 0 with failed tests, so a builder was told its broken change passed.
test('a job that ends 0 with failed tests is failed, and its line says why', () => {
  const lines = ['      Tests  2 failed | 59 passed (61)', 'NEXUS CAPTURE DONE abc rc=0 wall=39s']
  assert.equal(stateOf(job('a'), lines), 'failed')
  assert.match(resultLine(job('a'), lines), /^rc=0, but tests failed; Tests 2 failed \| 59 passed \(61\)/)
  assert.equal(stateOf(job('a'), ['ℹ fail 3']), 'failed')
  // Bug: the line quoted the last of several test runs, which had passed, beside the word failed.
  assert.match(resultLine(job('a'), ['  Tests  1 failed | 17 passed (18)', '  Tests  29 passed (29)']), /Tests 1 failed/)
  assert.equal(stateOf(job('a'), ['      Tests  61 passed (61)', 'ℹ fail 0']), 'passed')
})

// Bug: a frame cost measured on a loaded box, or a job cut off twice, read as a result.
test('a job with no usable result is lost, never passed', () => {
  assert.equal(stateOf(job('a', { unmeasured: true }), []), 'lost')
  assert.equal(stateOf(job('a', { rc: 'unmeasured' }), []), 'lost')
  assert.equal(stateOf(job('a', { rc: 'interrupted' }), []), 'lost')
  assert.equal(stateOf(job('a', { rc: 'time limit' }), []), 'failed')
  assert.equal(stateOf(job('a', { rc: 'replaced' }), []), 'replaced')
})

// Bug: a result that was read once vanished from the page before anybody acted on it, or a job that was withdrawn stayed waiting for ever.
test('finished jobs stay for 48 hours; waiting and running ones are only those there now', () => {
  const first = merge(null, { now: T + 100, jobs: [job('done1'), job('gone', { folder: 'waiting', rc: undefined, finished: undefined }), job('busy', { folder: 'running', rc: undefined, finished: undefined })] }, at(100))
  const second = merge(first, { now: T + 200, jobs: [job('busy', { finished: T + 150 })] }, at(200))
  assert.deepEqual(second.rows.map((r) => [r.job, r.state]).sort(), [['busy', 'passed'], ['done1', 'passed']])
  assert.deepEqual(merge(second, { now: T, jobs: [] }, at(49 * 3600)).rows, [])
})

// Bug: Nexus was out of reach and an empty list read as "nothing is waiting".
test('when Nexus cannot be read the old rows stay, with their real age', () => {
  const good = merge(null, { now: T, jobs: [job('a')] }, at(0))
  const bad = unreachable(good, 'Nexus could not be read: timed out', at(3600))
  assert.equal(bad.ok, false)
  assert.equal(bad.goodAt, at(0))
  assert.equal(bad.at, at(3600))
  assert.equal(bad.rows.length, 1)
  assert.equal(unreachable(null, 'x', at(0)).goodAt, null)
})

// Bug: a guess at who queued a job sends a result to the wrong thread.
test('the thread is named only when the queue recorded it', () => {
  assert.equal(rowOf(job('a')).thread, null)
  assert.match(whoQueued(rowOf(job('a'))), /not recorded/)
  assert.equal(whoQueued(rowOf(job('a', { by: '34a95840' }))), 'thread 34a95840')
})

test('the reader reports every state, writes nothing, and fails when there is no queue', () => {
  const home = mkdtempSync(join(tmpdir(), 'collector-'))
  const read = (since) => spawnSync('python3', ['-I', '-', String(since)], { input: readFileSync(new URL('./lib/nexus-read-queue.py', import.meta.url)), env: { ...process.env, HOME: home }, encoding: 'utf8' })
  try {
    // Bug: a wrong home folder or an unmounted disk read as an empty queue.
    assert.notEqual(read(0).status, 0)
    for (const d of ['waiting', 'running', 'done', 'results']) mkdirSync(join(home, 'mira-queue', d), { recursive: true })
    const put = (folder, id, more) => writeFileSync(join(home, 'mira-queue', folder, `${id}.json`), JSON.stringify({ id, type: 'run', args: ['f'.repeat(40), id], added: T, ...more }))
    put('waiting', 'w'); put('running', 'r', { started: T }); put('done', 'd', { rc: 0, finished: T }); put('done', 'nofile', { rc: 1, finished: T })
    writeFileSync(join(home, 'mira-queue', 'done', '.half.json.1'), '{"id":') // a record being written
    writeFileSync(join(home, 'mira-queue', 'results', 'd.txt'), 'Tests  5 passed (5)\nrc=0\n')
    const before = readdirSync(home, { recursive: true }).sort()
    const { jobs } = JSON.parse(read(0).stdout)
    assert.deepEqual(jobs.map((j) => [j.id, j.folder]).sort(), [['d', 'done'], ['nofile', 'done'], ['r', 'running'], ['w', 'waiting']])
    assert.equal(rowOf(jobs.find((j) => j.id === 'd')).text, 'Tests 5 passed (5)')
    assert.match(rowOf(jobs.find((j) => j.id === 'nofile')).text, /result file is missing/)
    // Bug: every read every minute carried two days of results again.
    assert.deepEqual(JSON.parse(read(Date.now() / 1000 + 60).stdout).jobs.map((j) => j.id).sort(), ['r', 'w'])
    assert.deepEqual(readdirSync(home, { recursive: true }).sort(), before)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
