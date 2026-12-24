// The Nexus result collector (#1063). Each test names the fault it is for.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { failedTests, meantToFail, merge, passedTests, resultLine, rowOf, stateOf, testsNamed, unreachable, whoQueued } from './nexus-collector.mjs'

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

const A = 'tests/world/a.test.ts', B = 'tests/world/b.test.ts'
const ran = (command, ...evidence) => job('a', { args: [command], evidence: [evidence] })

// Bug: a hidden failure was cleared by a later job that never ran the failed file.
test('the files a command names are read as written, and a script is unreadable', () => {
  assert.deepEqual(testsNamed('run', [`npx vitest run ${A} -t "a name; with | signs" --maxWorkers 2 2>&1 | tail -5; npx vitest run goats`]), [A, 'goats'])
  assert.deepEqual(testsNamed('run', ['node --test tools/x.test.mjs']), ['tools/x.test.mjs'])
  assert.deepEqual(testsNamed('run', ['npx vitest run > out.log']), ['*'])
  assert.deepEqual(testsNamed('suite', []), ['*'])
  assert.equal(testsNamed('run', ['bash tools/check.sh']), null)
})

test('the failed files are those on lines that report a failure', () => {
  assert.deepEqual(failedTests(ran('', ` FAIL  ${B} > x > y`, ` FAIL  ${B} > x > z`, 'test at tools/x.test.mjs:9:1', ` \u2713 ${A} (3 tests) 5ms`)), [B, 'tools/x.test.mjs'])
  assert.deepEqual(rowOf(job('a')).failedTests, [])
})

// Bug: a pass was taken as proof for tests it skipped, for a source it had edited, or for another commit's tests.
test('a job proves only the files that passed whole, on its own commit', () => {
  const ticks = [` \u2713 ${A} (3 tests) 5ms`, ` \u2713 ${B} (9 tests | 8 skipped) 5ms`, ' Test Files  2 passed (2)']
  assert.deepEqual(passedTests(ran(`npx vitest run ${A} ${B} -t x`, ...ticks), 'passed'), [A])
  assert.deepEqual(passedTests(ran(`npx vitest run ${A} ${B} | tail -5`, ' Test Files  2 passed (2)'), 'passed'), [A, B])
  assert.deepEqual(passedTests(ran(`npx vitest run ${A} ${B} | tail -5`, ' Test Files  1 passed (1)'), 'passed'), [])
  assert.deepEqual(passedTests(ran('npx vitest run', ' Test Files  900 passed (900)'), 'passed'), ['*'])
  assert.deepEqual(passedTests(ran('npx vitest run -t x', ' Test Files  900 passed (900)'), 'passed'), [])
  assert.deepEqual(passedTests(job('a', { type: 'suite' }), 'passed'), ['*'])
  for (const first of ["sed -i '' s/a/b/ src/x.ts", 'git checkout abc -- src/x.ts', 'git show abc:src/x.ts > src/x.ts']) assert.deepEqual(passedTests(ran(`${first}; npx vitest run ${A}`, ...ticks), 'passed'), [], first)
  assert.deepEqual(passedTests(ran('bash tools/check.sh', ...ticks), 'passed'), [])
  assert.deepEqual(passedTests(ran(`npx vitest run ${A}`, ...ticks), 'failed'), [])
})

// Bug: a test proved to fail without its fix read as a fault nobody had seen, or a real fault hid behind such a proof.
test('a failure is on purpose only when the job says so, once for each run that failed', () => {
  const one = '      Tests  1 failed (1)', two = '      Tests  2 failed | 1 passed (3)'
  assert.match(meantToFail(ran(`npx vitest run ${A}; echo "== without the fix"; npx vitest run ${A}`, one), 'failed'), /without the fix/)
  assert.match(meantToFail(ran(`git show HEAD~1:src/x.ts > src/x.ts; npx vitest run ${A}`, one), 'failed'), /^git show/)
  assert.equal(meantToFail(ran(`echo "== without the fix"; npx vitest run ${A}; npx vitest run ${B}`, one, two), 'failed'), null)
  assert.equal(meantToFail(ran(`npx vitest run ${A} -t 'draws without the glass'`, ` FAIL  ${A} > draws without the glass at x=1`, one), 'failed'), null)
  assert.equal(meantToFail(ran(`npx vitest run ${A}`, one), 'failed'), null)
  assert.equal(meantToFail(ran('echo "should fail"', '      Tests  1 passed (1)'), 'passed'), null)
})

// Bug: a record written before a field existed was read as if the field were empty.
test('every row carries the fields the ledger clears a failure by, and the record says which it has', () => {
  const record = merge(null, { now: T, jobs: [job('a'), job('w', { folder: 'waiting', rc: undefined, finished: undefined })] }, at(0))
  for (const row of record.rows) for (const field of ['tests', 'failedTests', 'passedTests', 'meantToFail']) assert.ok(field in row, `${row.job} ${field}`)
  assert.equal(typeof record.fields, 'number')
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
    // Bug: a failure written only to the job's own file was missed, or an earlier job's file, left in the same output folder, was read as this one's.
    mkdirSync(join(home, 'out'))
    writeFileSync(join(home, 'out', 'mine.log'), `      Tests  1 failed (1)\n FAIL  ${A} > x\n`)
    writeFileSync(join(home, 'out', 'earlier.log'), ` FAIL  ${B} > y\n`)
    utimesSync(join(home, 'out', 'mine.log'), T + 5, T + 5)
    utimesSync(join(home, 'out', 'earlier.log'), T - 500, T - 500)
    assert.equal(spawnSync('tar', ['-czf', join(home, 'mira-queue', 'results', 'kept.tgz'), '-C', home, 'out']).status, 0)
    rmSync(join(home, 'out'), { recursive: true })
    put('done', 'kept', { rc: 0, started: T, finished: T + 9 })
    writeFileSync(join(home, 'mira-queue', 'results', 'kept.txt'), 'rc=0\n')
    const kept = rowOf(JSON.parse(read(0).stdout).jobs.find((j) => j.id === 'kept'))
    assert.deepEqual([kept.state, kept.failedTests], ['failed', [A]])
    for (const f of ['done/kept.json', 'results/kept.tgz', 'results/kept.txt']) rmSync(join(home, 'mira-queue', f))
    // Bug: every read every minute carried two days of results again.
    assert.deepEqual(JSON.parse(read(Date.now() / 1000 + 60).stdout).jobs.map((j) => j.id).sort(), ['r', 'w'])
    assert.deepEqual(readdirSync(home, { recursive: true }).sort(), before)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
